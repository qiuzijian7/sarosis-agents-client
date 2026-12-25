/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * N-1：**整层种子同步**时保护按来源账本判定应保留的已装插件。
 *
 * `_syncProfilePluginLayerFromSeed` 会调用 `syncProfilePluginLayer` 把种子顶层条目（含
 * `node_modules` / `package.json` / `pnpm-lock.yaml`）复制覆盖到 profile，随后
 * `_recordSeedPluginSources` 把种子内插件账本改写成 `bundled-seed`。检测阶段虽然跳过
 * 应保留的 marketplace / hot-patch 插件，但只要**另一个**插件漂移触发整层同步，被保留插件
 * 也会被整层覆盖。这里在同步前快照、同步后恢复这类插件的四处状态：
 *
 *  ① `node_modules/<name>` 已装副本；② `plugin-sources.json` 账本条目；
 *  ③ profile `package.json` 的 `dependencies[name]` spec；④ `pnpm-lock.yaml` 的对应记录。
 *
 * 只按 `shouldPreserveNewerInstalled` 统一口径挑选（已装存在、来源 marketplace / hot-patch、
 * `installed >= bundled`）；随包版本更高或已装缺失时不保护，允许应用升级 / 自愈。
 * 任何一步失败都只记日志并退回「无保护」或跳过该步，**绝不阻断启动**。
 */

import { existsSync, readFileSync, promises as fsp } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { IDshPluginSourceEntry, IDshPluginSourcesLedger, shouldPreserveNewerInstalled } from '../common/dshPluginSources.js';
import { ILockBlock, lockSections, unquote } from './dshProfileLockfile.js';
import { recordPluginSources } from './dshPluginSourcesStore.js';
import { isBundledRepoPluginName } from './dshProfileRuntimeSync.js';

const MANIFEST = 'package.json';
const LOCK_FILE = 'pnpm-lock.yaml';

export interface IPluginLayerPreservation {
	/** 本次整层同步确定要保留的插件名（供调用方从 bundled-seed 记账中排除）。 */
	readonly names: ReadonlySet<string>;
	/** 同步后恢复受保护状态；自身吞掉所有异常，只记日志。 */
	readonly restore: () => Promise<void>;
}

interface IPluginSnapshot {
	readonly name: string;
	readonly installedDir: string;
	readonly backupDir?: string;
	readonly spec?: string;
}

interface ILockRecord extends ILockBlock {
	readonly key: string;
}

function readJson(file: string): Record<string, unknown> | undefined {
	try {
		const value = JSON.parse(readFileSync(file, 'utf8'));
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

/** 读插件副本的 package.json 版本（读不到 ⇒ undefined ⇒ 不保留，允许自愈）。 */
function readVersion(pluginDir: string): string | undefined {
	const version = readJson(join(pluginDir, MANIFEST))?.version;
	return typeof version === 'string' && version ? version : undefined;
}

/** 种子清单：种子 package.json 的 dependencies 中属于随包仓库插件的条目。 */
function seedPluginNames(seedDir: string): string[] {
	const deps = readJson(join(seedDir, MANIFEST))?.dependencies;
	if (!deps || typeof deps !== 'object' || Array.isArray(deps)) {
		return [];
	}
	return Object.keys(deps as Record<string, unknown>).filter(name => isBundledRepoPluginName(name));
}

/**
 * 纯判定（无写盘、可单测）：按 `shouldPreserveNewerInstalled` 口径挑出整层同步要保留的插件。
 * `bundledVersion` 取种子内该插件副本的 package.json 版本，与整层同步实际写入的随包版本一致。
 */
export function collectPreservedPluginNames(
	profileDir: string,
	seedDir: string,
	ledger: IDshPluginSourcesLedger,
	missingOrCorrupt: boolean,
): Set<string> {
	const names = new Set<string>();
	for (const name of seedPluginNames(seedDir)) {
		if (name.includes('..') || name.includes('\\') || name.startsWith('/')) {
			continue;
		}
		const installed = readVersion(join(profileDir, 'node_modules', ...name.split('/')));
		const bundled = readVersion(join(seedDir, 'node_modules', ...name.split('/')));
		const decision = shouldPreserveNewerInstalled(name, ledger, missingOrCorrupt, installed, bundled);
		if (decision.preserve) {
			names.add(name);
		}
	}
	return names;
}

/** 找出 parent 块内 indent 层、键等于或以 prefix 开头的记录块。 */
function lockRecords(lines: string[], parent: ILockBlock | undefined, indent: number, key: string, exact: boolean): ILockRecord[] {
	if (!parent) {
		return [];
	}
	const field = new RegExp('^ {' + indent + '}(\\S.*):(?:\\s+\\{\\})?\\s*$');
	const found: ILockRecord[] = [];
	for (let i = parent.start + 1; i < parent.end; i++) {
		const match = field.exec(lines[i]);
		if (!match) {
			continue;
		}
		const parsedKey = unquote(match[1]);
		if (exact ? parsedKey !== key : !parsedKey.startsWith(key)) {
			continue;
		}
		const blockIndent = lines[i].match(/^ */)![0].length;
		let end = i + 1;
		while (end < lines.length && (lines[end].trim() === '' || lines[end].startsWith(' '.repeat(blockIndent + 1)))) {
			end++;
		}
		while (end > i + 1 && lines[end - 1].trim() === '') {
			end--;
		}
		found.push({ start: i, end, lines: lines.slice(i, end), key: parsedKey });
		i = end - 1;
	}
	return found;
}

/** 把同步前快照的某个插件的 lock 记录（importer / packages / snapshots）移植回同步后的 lock。 */
function transplantLockRecords(current: string, before: string, name: string): string {
	const source = before.split(/\r?\n/);
	const sourceSections = lockSections(source);
	const sourceGroups = [
		{ parent: sourceSections.dependencies, indent: 6, key: name, exact: true },
		{ parent: sourceSections.packages, indent: 2, key: name + '@', exact: false },
		{ parent: sourceSections.snapshots, indent: 2, key: name + '@', exact: false },
	].map(g => ({ ...g, records: lockRecords(source, g.parent, g.indent, g.key, g.exact) }));
	if (sourceGroups.every(g => !g.records.length)) {
		return current; // 同步前 lock 里没有该插件的记录（如新 profile）：无记录可移植
	}
	const newline = current.includes('\r\n') ? '\r\n' : '\n';
	const lines = current.split(/\r?\n/);
	const target = lockSections(lines);
	const changes: { position: number; count: number; replacement: string[] }[] = [];
	const groups = [
		{ parent: target.dependencies, indent: 6, key: name, exact: true, records: sourceGroups[0].records },
		{ parent: target.packages, indent: 2, key: name + '@', exact: false, records: sourceGroups[1].records },
		{ parent: target.snapshots, indent: 2, key: name + '@', exact: false, records: sourceGroups[2].records },
	];
	for (const g of groups) {
		if (!g.parent || !g.records.length) {
			continue;
		}
		const existing = lockRecords(lines, g.parent, g.indent, g.key, g.exact);
		const replacement = g.records.flatMap(record => record.lines);
		changes.push(existing.length
			? { position: existing[0].start, count: existing[existing.length - 1].end - existing[0].start, replacement }
			: { position: g.parent.end, count: 0, replacement });
	}
	for (const change of changes.sort((a, b) => b.position - a.position)) {
		lines.splice(change.position, change.count, ...change.replacement);
	}
	return lines.join(newline);
}

/** 恢复 profile `package.json` 中受保护插件的 dependency spec（其余随包升级内容原样保留）。 */
async function restoreManifestSpecs(profileDir: string, snapshots: readonly IPluginSnapshot[]): Promise<void> {
	const file = join(profileDir, MANIFEST);
	const json = JSON.parse(await fsp.readFile(file, 'utf8')) as { dependencies?: Record<string, string> };
	const deps = json.dependencies ?? (json.dependencies = {});
	let changed = false;
	for (const snapshot of snapshots) {
		if (snapshot.spec === undefined) {
			if (deps[snapshot.name] !== undefined) {
				delete deps[snapshot.name];
				changed = true;
			}
		} else if (deps[snapshot.name] !== snapshot.spec) {
			deps[snapshot.name] = snapshot.spec;
			changed = true;
		}
	}
	if (!changed) {
		return;
	}
	const tmp = `${file}.preserve-${process.pid}`;
	try {
		await fsp.writeFile(tmp, JSON.stringify(json, undefined, 2) + '\n', 'utf8');
		await fsp.rename(tmp, file);
	} finally {
		await fsp.rm(tmp, { force: true }).catch(() => undefined);
	}
}

/**
 * 整层同步前调用：快照受保护插件状态；返回 `{ names, restore }`，`restore()` 在同步（及
 * bundled-seed 记账）之后调用。ledger 由调用方在同步前读一次传入，保证判定与记账同源。
 */
export async function protectPreservedPluginLayer(
	profileDir: string,
	seedDir: string,
	ledger: IDshPluginSourcesLedger,
	missingOrCorrupt: boolean,
	log: (line: string) => void,
): Promise<IPluginLayerPreservation> {
	const empty: IPluginLayerPreservation = { names: new Set<string>(), restore: async () => undefined };
	let names: Set<string>;
	try {
		names = collectPreservedPluginNames(profileDir, seedDir, ledger, missingOrCorrupt);
	} catch (e) {
		log(`plugin layer preserve: 判定失败（忽略，按原有整层同步继续）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
		return empty;
	}
	if (!names.size) {
		return empty;
	}
	const entries: Record<string, IDshPluginSourceEntry> = {};
	for (const name of names) {
		const entry = ledger.plugins[name];
		if (entry) {
			entries[name] = { ...entry };
		}
	}
	const snapshots: IPluginSnapshot[] = [];
	let backupRoot: string | undefined;
	try {
		backupRoot = await fsp.mkdtemp(join(tmpdir(), 'vssaros-preserve-'));
		const deps = readJson(join(profileDir, MANIFEST))?.dependencies as Record<string, unknown> | undefined;
		for (const name of names) {
			const installedDir = join(profileDir, 'node_modules', ...name.split('/'));
			const spec = typeof deps?.[name] === 'string' ? deps[name] as string : undefined;
			let backupDir: string | undefined;
			if (existsSync(installedDir)) {
				backupDir = join(backupRoot, ...name.split('/'));
				await fsp.mkdir(dirname(backupDir), { recursive: true });
				await fsp.cp(installedDir, backupDir, { recursive: true, dereference: true });
			}
			snapshots.push({ name, installedDir, ...(backupDir ? { backupDir } : {}), ...(spec !== undefined ? { spec } : {}) });
		}
	} catch (e) {
		log(`plugin layer preserve: 快照失败（忽略，按原有整层同步继续，不阻断启动）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
		if (backupRoot) {
			await fsp.rm(backupRoot, { recursive: true, force: true }).catch(() => undefined);
		}
		return empty;
	}
	const beforeLock = await fsp.readFile(join(profileDir, LOCK_FILE), 'utf8').catch(() => undefined);
	const restorationLog = (stage: string, e: unknown): void =>
		log(`plugin layer preserve: ${stage} 恢复失败（忽略，不阻断启动）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
	const restore = async (): Promise<void> => {
		for (const snapshot of snapshots) {
			if (!snapshot.backupDir) {
				continue;
			}
			try {
				await fsp.rm(snapshot.installedDir, { recursive: true, force: true });
				await fsp.mkdir(dirname(snapshot.installedDir), { recursive: true });
				await fsp.cp(snapshot.backupDir, snapshot.installedDir, { recursive: true, dereference: true });
			} catch (e) {
				restorationLog(`${snapshot.name} 已装副本`, e);
			}
		}
		try {
			await restoreManifestSpecs(profileDir, snapshots);
		} catch (e) {
			restorationLog('package.json dependency spec', e);
		}
		if (beforeLock !== undefined) {
			try {
				const lockFile = join(profileDir, LOCK_FILE);
				let text = await fsp.readFile(lockFile, 'utf8');
				for (const snapshot of snapshots) {
					text = transplantLockRecords(text, beforeLock, snapshot.name);
				}
				await fsp.writeFile(lockFile, text, 'utf8');
			} catch (e) {
				restorationLog('pnpm-lock.yaml 记录', e);
			}
		}
		try {
			if (Object.keys(entries).length) {
				recordPluginSources(profileDir, entries);
			}
		} catch (e) {
			restorationLog('plugin-sources.json 账本条目', e);
		}
		if (backupRoot) {
			await fsp.rm(backupRoot, { recursive: true, force: true }).catch(() => undefined);
		}
		log(`plugin layer preserve: 已保留 ${names.size} 个 marketplace / hot-patch 插件（${[...names].join(', ')}）`);
	};
	return { names, restore };
}
