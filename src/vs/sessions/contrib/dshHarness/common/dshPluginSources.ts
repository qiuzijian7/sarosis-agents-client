/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 插件安装来源账本（P1-1）：记录每个已装插件最后一次由哪条通道安装。
 *
 * 目的：profile 里的插件可能来自 bundled-seed（随包种子）、marketplace（商城）或 hot-patch
 * （插件补丁通道）。启动时的随包对账 / 安装计划过去只看版本号，会把用户从商城装的新版或
 * 补丁通道装的热修版本当成"随包旧版本"覆盖掉 ⇒ 用一份账本把来源说清楚，只有
 * bundled-seed 才按随包口径对账/升级；marketplace / hot-patch 一律保留已装版本。
 *
 * 本模块**纯逻辑、无 I/O**（可在 common / 浏览器侧复用）；读写 `<profile>/.vssaros/plugin-sources.json`
 * 放在 electron-main 的 `dshPluginSourcesStore.ts`。
 */

import { isVersionNewer } from './dshVersion.js';

export type DshPluginInstallSource = 'bundled-seed' | 'marketplace' | 'hot-patch';

export interface IDshPluginSourceEntry {
	readonly source: DshPluginInstallSource;
	readonly version?: string;
	/** 解压后插件**全目录**内容哈希（与 P0-2 `computePluginContentHash` 同口径）。 */
	readonly contentHash?: string;
	/** 热补丁通道下载的 tgz 归档 sha256（与 `contentHash` 区分，避免同名不同义）。 */
	readonly archiveSha256?: string;
	readonly updatedAt: string;
}

export interface IDshPluginSourcesLedger {
	readonly schemaVersion: 1;
	readonly plugins: Readonly<Record<string, IDshPluginSourceEntry>>;
}

export interface IPluginSourcesLedgerParseResult {
	readonly ledger: IDshPluginSourcesLedger;
	readonly missingOrCorrupt: boolean;
}

export interface IShouldPreservePluginResult {
	readonly preserve: boolean;
	readonly source?: DshPluginInstallSource;
	readonly reason: string;
}

const EMPTY_LEDGER: IDshPluginSourcesLedger = { schemaVersion: 1, plugins: {} };

function isInstallSource(value: unknown): value is DshPluginInstallSource {
	return value === 'bundled-seed' || value === 'marketplace' || value === 'hot-patch';
}

function normalizeEntry(value: unknown): IDshPluginSourceEntry | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const raw = value as Record<string, unknown>;
	if (!isInstallSource(raw.source) || typeof raw.updatedAt !== 'string' || !raw.updatedAt) {
		return undefined;
	}
	const version = typeof raw.version === 'string' && raw.version ? raw.version : undefined;
	const contentHash = typeof raw.contentHash === 'string' && raw.contentHash ? raw.contentHash : undefined;
	const archiveSha256 = typeof raw.archiveSha256 === 'string' && raw.archiveSha256 ? raw.archiveSha256 : undefined;
	return {
		source: raw.source,
		...(version ? { version } : {}),
		...(contentHash ? { contentHash } : {}),
		...(archiveSha256 ? { archiveSha256 } : {}),
		updatedAt: raw.updatedAt,
	};
}

/**
 * 解析账本 JSON。
 *
 * 文件缺失（`raw === undefined`）、空串、JSON 解析失败或结构不合法 ⇒ 返回空账本且
 * `missingOrCorrupt: true`（调用方据此按"来源未知 ⇒ 继续随包口径"处理，绝不能因此阻断启动）。
 */
export function parsePluginSourcesLedger(raw: string | undefined): IPluginSourcesLedgerParseResult {
	if (raw === undefined) {
		return { ledger: EMPTY_LEDGER, missingOrCorrupt: true };
	}
	// L-3：兼容带 UTF-8 BOM 的外部/旧版本账本文件。
	const normalized = raw.replace(/^\uFEFF/, '');
	if (!normalized.trim()) {
		return { ledger: EMPTY_LEDGER, missingOrCorrupt: true };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(normalized);
	} catch {
		return { ledger: EMPTY_LEDGER, missingOrCorrupt: true };
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { ledger: EMPTY_LEDGER, missingOrCorrupt: true };
	}
	const root = parsed as Record<string, unknown>;
	if (root.schemaVersion !== 1 || !root.plugins || typeof root.plugins !== 'object' || Array.isArray(root.plugins)) {
		return { ledger: EMPTY_LEDGER, missingOrCorrupt: true };
	}
	const plugins: Record<string, IDshPluginSourceEntry> = {};
	let corrupt = false;
	for (const [name, value] of Object.entries(root.plugins as Record<string, unknown>)) {
		const entry = normalizeEntry(value);
		if (!entry) {
			corrupt = true;
			continue;
		}
		plugins[name] = entry;
	}
	return { ledger: { schemaVersion: 1, plugins }, missingOrCorrupt: corrupt };
}

/** 序列化账本（稳定键序、2 空格缩进、LF 结尾；不写 BOM）。 */
export function serializePluginSourcesLedger(ledger: IDshPluginSourcesLedger): string {
	const plugins: Record<string, IDshPluginSourceEntry> = {};
	for (const name of Object.keys(ledger?.plugins ?? {}).sort()) {
		const entry = ledger.plugins[name];
		plugins[name] = {
			source: entry.source,
			...(entry.version ? { version: entry.version } : {}),
			...(entry.contentHash ? { contentHash: entry.contentHash } : {}),
			...(entry.archiveSha256 ? { archiveSha256: entry.archiveSha256 } : {}),
			updatedAt: entry.updatedAt,
		};
	}
	return JSON.stringify({ schemaVersion: 1, plugins }, undefined, 2) + '\n';
}

/** 返回写入/更新单个插件来源后的新账本（不修改入参）。 */
export function withPluginSource(
	ledger: IDshPluginSourcesLedger,
	name: string,
	entry: IDshPluginSourceEntry,
): IDshPluginSourcesLedger {
	return {
		schemaVersion: 1,
		plugins: {
			...ledger.plugins,
			[name]: entry,
		},
	};
}

/**
 * 已装副本是否应被保留（不被随包种子对账/安装计划覆盖）。
 *
 * 口径（B-1）：
 *  - 已装缺失（`!installedVersion`）⇒ 不保留，允许随包自愈重装；
 *  - 来源必须是 `marketplace` / `hot-patch`（`bundled-seed` / 账本缺失损坏 / 未知来源均不保留）；
 *  - 仅在 `installedVersion >= bundledVersion`（同版本热修或已装更新）时保留；
 *    `bundledVersion` 更高时返回 `preserve: false`，允许应用整包升级，升级完成后再把账本写回
 *    `bundled-seed`。
 */
export function shouldPreserveNewerInstalled(
	name: string,
	ledger: IDshPluginSourcesLedger | undefined,
	missingOrCorrupt: boolean,
	installedVersion: string | undefined,
	bundledVersion: string | undefined,
): IShouldPreservePluginResult {
	const entry = ledger?.plugins?.[name];
	if (!installedVersion) {
		return {
			preserve: false,
			...(entry ? { source: entry.source } : {}),
			reason: '已装副本缺失或版本不可读 ⇒ 允许随包自愈重装',
		};
	}
	if (entry?.source === 'marketplace' || entry?.source === 'hot-patch') {
		if (!bundledVersion) {
			return {
				preserve: false,
				source: entry.source,
				reason: `来源为 ${entry.source}，但随包版本未知，无法确认是否更新 ⇒ 按随包口径处理`,
			};
		}
		const installedIsAtLeastBundled = installedVersion === bundledVersion || isVersionNewer(installedVersion, bundledVersion);
		if (!installedIsAtLeastBundled) {
			return {
				preserve: false,
				source: entry.source,
				reason: `随包版本 ${bundledVersion} 高于已装 ${installedVersion} ⇒ 允许应用升级（升级后账本回写 bundled-seed）`,
			};
		}
		return {
			preserve: true,
			source: entry.source,
			reason: `已装来源为 ${entry.source} 且 ${installedVersion} >= 随包 ${bundledVersion}，保留已装版本、不被随包种子覆盖`,
		};
	}
	if (entry?.source === 'bundled-seed') {
		return {
			preserve: false,
			source: 'bundled-seed',
			reason: '来源为 bundled-seed，按随包版本口径对账/升级',
		};
	}
	return {
		preserve: false,
		reason: missingOrCorrupt
			? '来源账本缺失或损坏，无法确认已装来源，按随包口径处理'
			: '来源账本无该插件记录，按随包口径处理',
	};
}
