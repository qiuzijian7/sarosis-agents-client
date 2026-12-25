/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { dirname, join } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { DSH_CHAT_SURFACE_PLUGIN_NAME } from '../common/dshHarness.js';
import { computePluginContentHash } from '../common/dshPluginContentHash.js';
import { DshPluginInstallSource, shouldPreserveNewerInstalled } from '../common/dshPluginSources.js';
import { recordPluginSources, readPluginSourcesLedger } from './dshPluginSourcesStore.js';
import { runPluginPatchTransaction } from './dshPluginPatchTransaction.js';
import { child, lockSections, unquote, type ILockBlock } from './dshProfileLockfile.js';
import { stagePluginDir } from './dshPluginStaging.js';

interface IManifest {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
}

export interface IManagedChatSurface {
	readonly sourceProfile: string;
	readonly relativeArchive: string;
	readonly digest: string;
	readonly integrity: string;
	readonly version: string;
	readonly payload: ReadonlyMap<string, string>;
}

const packageName = DSH_CHAT_SURFACE_PLUGIN_NAME;
const installedPath = join('node_modules', ...packageName.split('/'));
const archivePattern = /^file:(\.vssaros\/plugins\/vssaros-dsh-chat-surface-([0-9][0-9A-Za-z.+-]*)-([a-f0-9]{64})\.tgz)$/;
const legacyArchivePattern = /^file:\.vssaros\/plugins\/vssaros-dsh-chat-surface-[0-9][0-9A-Za-z.+-]*\.tgz$/;

async function readManifest(directory: string): Promise<IManifest> {
	return JSON.parse(await fs.readFile(join(directory, 'package.json'), 'utf8')) as IManifest;
}

/** The seed's dependency spec selects the archive; loose installation files never select it. */
export async function readManagedChatSurface(sourceProfile: string | undefined): Promise<IManagedChatSurface | undefined> {
	if (!sourceProfile) {
		return undefined;
	}
	const spec = (await readManifest(sourceProfile)).dependencies?.[packageName];
	const match = spec && archivePattern.exec(spec);
	if (!match) {
		// A development checkout can still use an older prebuilt seed. The release guard
		// requires a managed archive in new installer artifacts.
		if (spec === undefined || (typeof spec === 'string' && legacyArchivePattern.test(spec))) {
			return undefined;
		}
		throw new Error('Invalid bundled chat-surface archive spec');
	}
	const [, relativeArchive, version, digest] = match;
	const bytes = await fs.readFile(join(sourceProfile, relativeArchive));
	const installed = await readManifest(join(sourceProfile, installedPath));
	if (createHash('sha256').update(bytes).digest('hex') !== digest || installed.name !== packageName || installed.version !== version) {
		throw new Error('Bundled chat-surface archive and seed do not match');
	}
	const payload = await readPayload(join(sourceProfile, installedPath));
	return { sourceProfile, relativeArchive, digest, version, payload, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
}

/** Find every block for one key beneath a parent block (child() only accepts a unique match). */
function children(lines: string[], parent: ILockBlock | undefined, indent: number, key: string): ILockBlock[] {
	if (!parent) {
		return [];
	}
	const field = new RegExp('^ {' + indent + '}(\\S.*):(?:\\s+\\{\\})?\\s*$');
	const found: ILockBlock[] = [];
	for (let i = parent.start + 1; i < parent.end; i++) {
		const match = field.exec(lines[i]);
		if (match && unquote(match[1]) === key) {
			const blockIndent = lines[i].match(/^ */)![0].length;
			let end = i + 1;
			while (end < lines.length && (lines[end].trim() === '' || lines[end].startsWith(' '.repeat(blockIndent + 1)))) {
				end++;
			}
			while (end > i + 1 && lines[end - 1].trim() === '') {
				end--;
			}
			found.push({ start: i, end, lines: lines.slice(i, end) });
			i = end - 1;
		}
	}
	return found;
}

function selectedRecords(lines: string[], spec: string) {
	const { dependencies, packages, snapshots } = lockSections(lines);
	const entry = dependencies && child(lines, dependencies, 6, packageName);
	const declared = entry?.lines.find(line => line.startsWith('        specifier: '))?.slice('        specifier: '.length);
	const version = entry?.lines.find(line => line.startsWith('        version: '))?.slice('        version: '.length);
	const pkg = packages && child(lines, packages, 2, packageName + '@' + spec);
	const snapshot = snapshots && child(lines, snapshots, 2, packageName + '@' + spec);
	return { entry, pkg, snapshot, matches: declared !== undefined && version !== undefined && unquote(declared) === spec && unquote(version) === spec };
}

function lockMatches(text: string, spec: string, integrity: string): boolean {
	const records = selectedRecords(text.split(/\r?\n/), spec);
	const resolution = records.pkg?.lines.find(line => line.startsWith('    resolution:')) ?? '';
	const hash = /\bintegrity:\s*(sha512-[A-Za-z0-9+/=]+)/.exec(resolution);
	const archive = /\btarball:\s*([^,}]+)/.exec(resolution);
	return records.matches && hash?.[1] === integrity && !!archive && unquote(archive[1]) === spec
		&& records.snapshot?.lines.length === 1 && records.snapshot.lines[0].trimEnd().endsWith(': {}');
}

/** Transplant only the verified self-contained pnpm record. No registry lookup or unrelated resolution. */
function migrateLockfile(text: string, seedLock: string, spec: string, integrity: string): string {
	const newline = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const version = lines.find(line => line.startsWith('lockfileVersion: '));
	if (!version || unquote(version.slice('lockfileVersion: '.length)) !== '9.0' || !lockMatches(seedLock, spec, integrity)) {
		throw new Error('Unsupported profile lockfile or invalid managed chat-surface seed records');
	}
	const source = selectedRecords(seedLock.split(/\r?\n/), spec);
	if (!source.entry || !source.pkg || !source.snapshot) {
		throw new Error('Cannot locate managed chat-surface lockfile records');
	}
	const target = lockSections(lines);
	const key = packageName + '@' + spec;
	// A half-applied migration can leave several packages/snapshots blocks with the same key.
	// child() rejects ambiguous matches, so replace **all** of them with the one verified seed record.
	const groups = [
		{ blocks: target.dependencies ? children(lines, target.dependencies, 6, packageName) : [], parent: target.dependencies, replacement: source.entry.lines },
		{ blocks: target.packages ? children(lines, target.packages, 2, key) : [], parent: target.packages, replacement: source.pkg.lines },
		{ blocks: target.snapshots ? children(lines, target.snapshots, 2, key) : [], parent: target.snapshots, replacement: source.snapshot.lines },
	];
	const changes = groups.map(({ blocks, parent, replacement }) => {
		if (!parent) {
			throw new Error('Cannot locate managed chat-surface lockfile records');
		}
		return blocks.length
			? { position: blocks[0].start, count: blocks[blocks.length - 1].end - blocks[0].start, replacement }
			: { position: parent.end, count: 0, replacement };
	});
	for (const { position, count, replacement } of changes.sort((a, b) => b.position - a.position)) {
		lines.splice(position, count, ...replacement);
	}
	const result = lines.join(newline);
	if (!lockMatches(result, spec, integrity)) {
		throw new Error('Managed chat-surface lockfile records did not converge');
	}
	return result;
}

/** Compare the complete shipped payload, excluding only the package manager's dependencies. */
async function readPayload(directory: string): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	async function visit(relative: string): Promise<void> {
		for (const entry of await fs.readdir(join(directory, relative), { withFileTypes: true })) {
			if (entry.name === 'node_modules') {
				continue;
			}
			const name = join(relative, entry.name);
			if (entry.isDirectory()) {
				await visit(name);
			} else if (entry.isFile()) {
				files.set(name, createHash('sha256').update(await fs.readFile(join(directory, name))).digest('hex'));
			} else {
				throw new Error('Unsupported managed chat-surface payload entry: ' + name);
			}
		}
	}
	await visit('');
	return files;
}

async function payloadMatches(directory: string, expected: ReadonlyMap<string, string>): Promise<boolean> {
	try {
		const actual = await readPayload(directory);
		return actual.size === expected.size && [...expected].every(([file, digest]) => actual.get(file) === digest);
	} catch {
		return false;
	}
}

export async function managedChatSurfaceMatches(profile: string, artifact: IManagedChatSurface): Promise<boolean> {
	try {
		const spec = 'file:' + artifact.relativeArchive;
		const target = join(profile, installedPath);
		if ((await readManifest(profile)).dependencies?.[packageName] !== spec
			|| !lockMatches(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), spec, artifact.integrity)
			|| createHash('sha256').update(await fs.readFile(join(profile, artifact.relativeArchive))).digest('hex') !== artifact.digest) {
			return false;
		}
		return await payloadMatches(target, artifact.payload);
	} catch {
		return false;
	}
}

export interface IManagedChatSurfacePreserveDecision {
	readonly preserve: boolean;
	readonly reason: string;
	readonly installedVersion?: string;
	readonly source?: DshPluginInstallSource;
}

/**
 * N-2：managed chat-surface 的来源账本判定，与启动期 `_planPluginInstall` / 归档对账共用
 * `shouldPreserveNewerInstalled` 口径 —— 已装存在、来源 marketplace / hot-patch 且
 * `installed >= bundled`（这里 bundled = `artifact.version`）时保留已装副本，不被随包归档覆盖；
 * 已装缺失、随包更高或账本缺失/损坏时按随包口径放行（允许自愈 / 升级 / 对账）。
 */
export async function shouldPreserveManagedChatSurface(profile: string, artifact: IManagedChatSurface): Promise<IManagedChatSurfacePreserveDecision> {
	let installed: string | undefined;
	try {
		installed = (await readManifest(join(profile, installedPath))).version || undefined;
	} catch {
		installed = undefined;
	}
	const state = readPluginSourcesLedger(profile);
	const decision = shouldPreserveNewerInstalled(packageName, state.ledger, state.missingOrCorrupt, installed, artifact.version);
	return {
		preserve: decision.preserve,
		reason: decision.reason,
		...(installed ? { installedVersion: installed } : {}),
		...(decision.source ? { source: decision.source } : {}),
	};
}

/** 随包覆盖成功后回写 `source: bundled-seed`（版本 + 全目录 contentHash）；失败只记日志，不覆盖结果。 */
function recordBundledSeedChatSurface(profile: string, version: string, log: (line: string) => void): void {
	try {
		let contentHash: string | undefined;
		try {
			contentHash = computePluginContentHash(join(profile, installedPath));
		} catch {
			contentHash = undefined;
		}
		recordPluginSources(profile, {
			[packageName]: {
				source: 'bundled-seed',
				version,
				...(contentHash ? { contentHash } : {}),
				updatedAt: new Date().toISOString(),
			},
		});
	} catch (e) {
		log(`managed chat-surface: bundled-seed 来源账本回写失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
	}
}

/** Call only with exclusive ownership of a writable profile. The package manager owns its lockfile. */
export async function reconcileManagedChatSurface(profile: string, artifact: IManagedChatSurface, log: (line: string) => void = () => undefined): Promise<boolean> {
	// N-2：账本判定先于载荷对账 —— 应保留的 marketplace / hot-patch 副本绝不因载荷不同被随包覆盖。
	const preserve = await shouldPreserveManagedChatSurface(profile, artifact);
	if (preserve.preserve) {
		log(`managed chat-surface: 保留已装 ${packageName}@${preserve.installedVersion ?? '?'}（source=${preserve.source}）⇒ 跳过随包对账 — ${preserve.reason}`);
		return false;
	}
	if (await managedChatSurfaceMatches(profile, artifact)) {
		return false;
	}
	const bytes = await fs.readFile(join(artifact.sourceProfile, artifact.relativeArchive));
	if (createHash('sha256').update(bytes).digest('hex') !== artifact.digest) {
		throw new Error('Bundled chat-surface archive changed before migration');
	}
	await runPluginPatchTransaction(profile, async () => {
		const archive = join(profile, artifact.relativeArchive);
		await fs.mkdir(dirname(archive), { recursive: true });
		const archiveTemp = join(dirname(archive), '.' + generateUuid() + '.tgz');
		const manifestFile = join(profile, 'package.json');
		const manifestTemp = join(profile, '.' + generateUuid() + '.json');
		const lockFile = join(profile, 'pnpm-lock.yaml');
		const lockTemp = join(profile, '.' + generateUuid() + '.yaml');
		try {
			await fs.writeFile(archiveTemp, bytes, { flag: 'wx' });
			await fs.rename(archiveTemp, archive);
			const manifest = await readManifest(profile);
			manifest.dependencies = { ...manifest.dependencies, [packageName]: 'file:' + artifact.relativeArchive };
			await fs.writeFile(manifestTemp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
			await fs.rename(manifestTemp, manifestFile);
			const spec = 'file:' + artifact.relativeArchive;
			const lock = await fs.readFile(lockFile, 'utf8');
			const seedLock = await fs.readFile(join(artifact.sourceProfile, 'pnpm-lock.yaml'), 'utf8');
			await fs.writeFile(lockTemp, migrateLockfile(lock, seedLock, spec, artifact.integrity), { flag: 'wx' });
			await fs.rename(lockTemp, lockFile);
			if ((await readManifest(profile)).dependencies?.[packageName] !== spec
				|| !lockMatches(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), spec, artifact.integrity)) {
				throw new Error('Managed chat-surface lockfile did not resolve the bundled archive');
			}
			// The seed copy was materialized from this archive at build time and verified
			// against its payload by the release gate. Never rematerialize the whole profile.
			const source = join(artifact.sourceProfile, installedPath);
			await stagePluginDir({ sourceDir: source, destDir: join(profile, installedPath), verify: directory => payloadMatches(directory, artifact.payload) });
		} finally {
			await fs.rm(archiveTemp, { force: true });
			await fs.rm(manifestTemp, { force: true });
			await fs.rm(lockTemp, { force: true });
		}
	}, async () => { /* Only metadata was written before staging; staging rolls back its own directory. */ });
	// N-2：随包覆盖确实执行且成功后，把来源账本改回 bundled-seed（含版本与全目录 contentHash）。
	recordBundledSeedChatSurface(profile, artifact.version, log);
	return true;
}
