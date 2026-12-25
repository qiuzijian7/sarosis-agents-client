/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * **随包 tgz 归档对账**（同 dsh runtime 版本的产品更新也能升级内置包）。
 *
 * 背景：`planProfileRuntimeSync` 只在 `markerVersion !== dshVersion` 时整层重建；
 * 同一 runtime 内换了插件归档（如 dsh-deep-ptc-mode 2.3.2 → 2.3.5）时是 `keep`，
 * 而 `_planPluginInstall` / `upgradeBundledPluginFromSeed` 的快路径对带 peer 依赖的
 * vendored 包有一串严格条件 ⇒ 旧包被完整保留（真机：F33「未安装到当前宿主」）。
 *
 * 做法：以种子 `seed.json` 的 `plugins` 清单为准，比对 profile 的三处事实
 * （`package.json` 的依赖 spec、`pnpm-lock.yaml` 的 importer/version、已装目录的 version），
 * 只报告「种子已有、profile 落后」的条目，供启动链走既有安装/重启流程。
 * 不写盘、不解析 pnpm 依赖树、不触碰用户自装条目。
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync, promises as fsp } from 'fs';
import { join } from '../../../../base/common/path.js';
import { isBundledRepoPluginName } from './dshProfileRuntimeSync.js';
import { isVersionNewer } from '../common/dshPluginVersionAudit.js';
import { IDshPluginSourcesLedger, shouldPreserveNewerInstalled } from '../common/dshPluginSources.js';

export interface IBundledArchiveDriftSources {
	/** `plugin-sources.json` 账本（缺省 ⇒ 来源未知，沿用旧口径）。 */
	readonly ledger?: IDshPluginSourcesLedger;
	readonly missingOrCorrupt?: boolean;
	readonly log?: (msg: string) => void;
}

export interface IBundledArchiveDrift {
	readonly name: string;
	readonly seedVersion: string;
	readonly installedVersion?: string;
	readonly seedSpec: string;
	readonly profileSpec?: string;
	readonly reason: 'missing' | 'spec' | 'lock' | 'version';
}

export interface IBundledArchiveReconcile {
	readonly seedProfile: string;
	readonly seedMarkerVersion: string;
	readonly entries: readonly { readonly name: string; readonly version: string; readonly relativeArchive?: string }[];
	readonly drifts: readonly IBundledArchiveDrift[];
	readonly fingerprint: string;
}

/** 归档名允许带 `-<sha256>` 后缀（chat-surface / master 的受管归档形态）。 */
const ARCHIVE_SPEC = /^file:\.vssaros\/plugins\/[A-Za-z0-9@_.+-]+-(\d[\w.+-]*?)(?:-[a-f0-9]{64})?\.tgz$/;
/** dev / 安装版里 profile 直接指向 dsh-plugins 源码目录（不是 tgz），视为已收敛。 */
const SOURCE_DIRECTORY_SPEC = /^file:[A-Za-z]:[\\/]/;

function readJson(file: string): Record<string, unknown> | undefined {
	try {
		const value = JSON.parse(readFileSync(file, 'utf8'));
		return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
	} catch { return undefined; }
}

function dependencySpec(manifest: Record<string, unknown> | undefined, name: string): string | undefined {
	const deps = manifest?.dependencies;
	const value = deps && typeof deps === 'object' ? (deps as Record<string, unknown>)[name] : undefined;
	return typeof value === 'string' ? value : undefined;
}

function installedVersion(profile: string, name: string): string | undefined {
	const pkg = readJson(join(profile, 'node_modules', ...name.split('/'), 'package.json'));
	return typeof pkg?.version === 'string' ? pkg.version : undefined;
}

/** 从 lock 的 importers 段读某个包的 `version:` 行；只做轻量判定，不重写 lock。 */
function lockVersion(lock: string, name: string): string | undefined {
	const lines = lock.split(/\r?\n/);
	let section = '';
	let current = false;
	for (const line of lines) {
		const top = /^([a-zA-Z]+):\s*$/.exec(line);
		if (top) { section = top[1]; current = false; continue; }
		if (section !== 'importers') { continue; }
		if (/^ {6}'[^']+':\s*$/.test(line)) {
			current = line.slice(7, -2).replace(/''/g, "'") === name;
			continue;
		}
		if (current && /^ {8}version: /.test(line)) {
			return line.slice('        version: '.length).replace(/^['"]|['"]$/g, '').split('(')[0];
		}
	}
	return undefined;
}

/** 种子的归档清单：`seed.json` 的 dsh 必须匹配，且每个条目的 tgz 与 package.json 都在。 */
export async function readBundledArchiveReconcile(seedProfile: string | undefined, dshVersion: string): Promise<IBundledArchiveReconcile | undefined> {
	if (!seedProfile) { return undefined; }
	const seedRoot = join(seedProfile, '..', '..');
	const marker = readJson(join(seedRoot, 'seed.json'));
	if (!marker || marker.dsh !== dshVersion || !marker.plugins || typeof marker.plugins !== 'object') { return undefined; }
	const seedManifest = readJson(join(seedProfile, 'package.json'));
	if (!seedManifest) { return undefined; }
	const entries: { name: string; version: string; relativeArchive?: string }[] = [];
	for (const [name, version] of Object.entries(marker.plugins as Record<string, unknown>)) {
		if (typeof version !== 'string' || !isBundledRepoPluginName(name)) { continue; }
		const spec = dependencySpec(seedManifest, name);
		const match = spec && ARCHIVE_SPEC.exec(spec);
		if (!match || match[1] !== version) { continue; }
		const relativeArchive = spec!.slice('file:'.length);
		if (!existsSync(join(seedProfile, relativeArchive))) { continue; }
		entries.push({ name, version, relativeArchive });
	}
	if (!entries.length) { return undefined; }
	const fingerprint = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
	return { seedProfile, seedMarkerVersion: dshVersion, entries, drifts: [], fingerprint };
}

/** 对账 profile：返回种子已有但 profile 没跟上的随包条目（状态收敛判据）。 */
export async function detectBundledArchiveDrift(profile: string, reconcile: IBundledArchiveReconcile, sources?: IBundledArchiveDriftSources): Promise<IBundledArchiveDrift[]> {
	const manifest = readJson(join(profile, 'package.json'));
	const lock = await fsp.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8').catch(() => '');
	const drifts: IBundledArchiveDrift[] = [];
	for (const entry of reconcile.entries) {
		const seedSpec = 'file:' + entry.relativeArchive!;
		const profileSpec = dependencySpec(manifest, entry.name);
		const installed = installedVersion(profile, entry.name);
		const lockVer = lockVersion(lock, entry.name);
		// P1-1 / B-1：来源账本 + 版本比较 —— 仅当已装存在且 installed >= bundled 且来源为
		// marketplace / hot-patch 时才保留；已装缺失或随包更高都放行，允许自愈 / 应用升级。
		const preserve = shouldPreserveNewerInstalled(entry.name, sources?.ledger, sources?.missingOrCorrupt ?? false, installed, entry.version);
		if (preserve.preserve) {
			sources?.log?.(`plugin sources: 保留已装 ${entry.name}@${installed ?? '?'}（source=${preserve.source}）⇒ 跳过随包归档对账 — ${preserve.reason}`);
			continue;
		}
		// 已装比种子新 ⇒ 沿用「不降级」口径，不报漂移。
		if (installed && isVersionNewer(installed, entry.version)) { continue; }
		// dev / 安装版把依赖指向源码目录，且已装版本等于种子版本 ⇒ 已收敛（不要求 tgz spec）。
		if (installed === entry.version && profileSpec && SOURCE_DIRECTORY_SPEC.test(profileSpec) && !profileSpec.endsWith('.tgz')) { continue; }
		let reason: IBundledArchiveDrift['reason'] | undefined;
		if (!installed) { reason = 'missing'; }
		else if (profileSpec !== seedSpec) { reason = 'spec'; }
		else if (lockVer && lockVer !== seedSpec) { reason = 'lock'; }
		else if (installed !== entry.version) { reason = 'version'; }
		if (reason) { drifts.push({ name: entry.name, seedVersion: entry.version, installedVersion: installed, seedSpec, profileSpec, reason }); }
	}
	return drifts;
}

/** 是否已收敛：没有漂移项。供 `_ensureProfile` 决定要不要同步插件层。 */
export async function bundledArchiveConverged(profile: string, reconcile: IBundledArchiveReconcile, sources?: IBundledArchiveDriftSources): Promise<{ converged: boolean; drifts: readonly IBundledArchiveDrift[] }> {
	const drifts = await detectBundledArchiveDrift(profile, reconcile, sources);
	return { converged: drifts.length === 0, drifts };
}

/** 整批收敛判据：profile 的 spec / lock / 已装版本都指向种子归档。 */
export function bundledArchiveDriftText(drifts: readonly IBundledArchiveDrift[]): string {
	if (!drifts.length) { return ''; }
	return '⚠ 随包归档与 profile 不一致（' + drifts.length + ' 项）：' + drifts.map(d => `  · ${d.name}: 种子 ${d.seedVersion} / 已装 ${d.installedVersion ?? '（未装）'}（${d.reason}）`).join('');
}
