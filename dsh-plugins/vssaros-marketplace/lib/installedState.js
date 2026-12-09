// @vssaros/dsh-marketplace — 「这台机器上到底装了什么」的唯一判据（★ 2026-10-29）
//
// 为什么要单独一层：台账 `installed-packages.json` 是**历史记录**，只增不减 ——
//   用户在资源管理器里删掉 `skills/xxx`、或从旧机器同步来一份台账，条目仍然留着。
//   真机实测（2026-10-29）：台账里 135 条 skill，磁盘上只剩 21 个目录
//   ⇒ 若直接拿台账给商品打「已安装」，会有 **100+ 个商品谎报已安装**
//     （比不显示更糟：用户点进去发现并没有装，还找不到卸载入口）✗
// ⇒ skill / agent / knowledge 有落地物可查 ⇒ 一律以磁盘为准；mcp 按产品口径以
//   `mcp.json` 的 servers 注册为准（配置弹层与已安装列表同一份真源）；
//   没有落地物可查的 kind（plugin / workbench）只能信台账
//   （它们装在 dsh profile 的 node_modules 里，本插件既不负责也无从点名）。
//
// 判据分两问，**先问"在不在"再问"什么版本"**：
//   ① 落地物在不在 —— 决定"算不算已安装"（唯一判据）
//   ② 版本号取哪份 —— 磁盘读得出就用磁盘（升级判断要准），读不出才回退台账
//      （老技能手写的 SKILL.md 经常没有 `version:` 字段，不能因此判成"没装" ✗）
//
// 输出就是页面上的「已安装 vX.Y.Z」：
//   `list` / `detail` / `installed` **共用这一份** ⇒ 三个表面不可能各说一套 ✓

import { access, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readInstalled } from './installedLedger.js';
import { installedVersionOf, targetRootOf } from './installers.js';
import { mcpDirOf, readMcpPackageConfig, readMcpJson } from './mcpInstall.js';

/** 台账 key：`kind:storeId`（与列表商品的 `kind:slug` 同形）。 */
export function installedKey(kind, storeId) {
	return `${String(kind ?? '')}:${String(storeId ?? '')}`;
}

/** 这个 kind 有没有"可以核对"的落地物（没有 ⇒ 只能信台账）。 */
export function hasDiskPresence(kind) {
	return kind === 'skill' || kind === 'agent' || kind === 'mcp' || kind === 'knowledge';
}

/** 路径是否存在（`stat` 成功即算）。 */
async function exists(p) {
	try {
		await stat(p);
		return true;
	} catch {
		return false;
	}
}

/** 技能停用标记：重命名 SKILL.md ⇒ 技能扫描不再认这个目录，且技能正文可原样恢复。 */
export const DISABLED_SKILL_FILE = 'SKILL.md.disabled';

export function disabledSkillFileOf(dataRoot, storeId) {
	return join(targetRootOf(dataRoot, 'skill'), storeId, DISABLED_SKILL_FILE);
}

export async function isSkillDisabled(dataRoot, storeId) {
	return exists(disabledSkillFileOf(dataRoot, storeId));
}

/**
 * 写技能启停：只把 SKILL.md 改名为 SKILL.md.disabled（或反过来）。
 * 不删除、不改正文，也不碰台账 ⇒ 卸载/升级/发布仍按原来口径工作。
 */
export async function setSkillEnabled(dataRoot, storeId, enabled) {
	const dir = join(targetRootOf(dataRoot, 'skill'), storeId);
	const active = join(dir, 'SKILL.md');
	const disabled = join(dir, DISABLED_SKILL_FILE);
	const wantDisabled = enabled === false;
	const activeExists = await exists(active);
	const disabledExists = await exists(disabled);
	if (activeExists && disabledExists) {
		throw new Error('技能目录里 SKILL.md 与停用标记同时存在，请先手工清理');
	}
	if (!activeExists && !disabledExists) {
		throw new Error('技能目录里没有「' + storeId + '」的 SKILL.md（可能已被删除）');
	}
	if (disabledExists === wantDisabled) { return { changed: false, disabled: wantDisabled }; }
	try {
		await rename(wantDisabled ? active : disabled, wantDisabled ? disabled : active);
	} catch (error) {
		throw new Error('技能启停失败：' + String(error?.message ?? error));
	}
	try {
		await access(wantDisabled ? disabled : active);
	} catch {
		throw new Error('技能启停后入口文件未就位，请刷新清单核验');
	}
	return { changed: true, disabled: wantDisabled };
}

/**
 * MCP 已注册项的版本：包内 config.json → mcp.json entry 的 version → 台账 → `'?'`（未知）。
 * ★ 2026-12-09 产品口径：注册即算已安装，config.json 只是**版本来源**而不是存在判据。
 */
async function mcpRegisteredVersion(dataRoot, storeId, mcpJson, ledgerVersion) {
	const entry = mcpJson?.servers?.[storeId];
	if (!entry || typeof entry !== 'object') { return ''; }
	try {
		const pkg = await readMcpPackageConfig(dataRoot, storeId);
		if (pkg.version) { return pkg.version; }
	} catch { /* 注册项没有包内目录 ⇒ 版本走下面几层兜底 */ }
	const regVersion = typeof entry.version === 'string' ? entry.version : '';
	return regVersion || ledgerVersion || '?';
}

/**
 * 某个 kind+id 的**落地物文件**（`null` = 这个 kind 没有可查的落地物 ⇒ 信台账）。
 */
async function landingFileOf(dataRoot, kind, storeId) {
	if (kind === 'skill') {
		const dir = join(targetRootOf(dataRoot, 'skill'), storeId);
		// 停用只是把入口改名，仍算「装了」⇒ 开关关掉后这一行不能从清单里消失。
		return await exists(join(dir, DISABLED_SKILL_FILE)) ? join(dir, DISABLED_SKILL_FILE) : join(dir, 'SKILL.md');
	}
	if (kind === 'agent') { return join(targetRootOf(dataRoot, 'agent'), storeId, '.agent.md'); }
	// mcp 不走落地物判据：注册即算已安装（见 resolveEntryVersion 的 mcp 分支）
	// ★ 2026-11-10 P1：知识库以**目录本身**为落地物（包内标记是 best-effort 生成的，不能当判据）
	if (kind === 'knowledge') { return join(targetRootOf(dataRoot, 'knowledge'), storeId); }
	return null;
}

/**
 * 单条台账条目的**真实**已装版本；没装（落地物已经没了）⇒ `''`。
 *
 * ★ 2026-12-09 产品口径：mcp 只要 `mcp.json.servers[id]` 注册就算已安装；
 *   包内 `mcp/<id>/config.json` 只用于取版本，缺它不再把这个 item 从清单里剔除。
 *   反过来，只有目录、没有注册 ⇒ 仍不算已安装（避免幽灵条目）。
 *
 * @param {string} dataRoot
 * @param {{ kind?: string, storeId?: string, version?: string }} entry
 * @param {{ mcpJson?: { servers?: Record<string, unknown> } | null }} [opts]
 * @returns {Promise<string>} 版本号；`''` = 没装
 */
export async function resolveEntryVersion(dataRoot, entry, opts = {}) {
	const kind = String(entry?.kind ?? '');
	const storeId = String(entry?.storeId ?? '');
	if (!dataRoot || !kind || !storeId) { return ''; }
	const ledgerVersion = typeof entry.version === 'string' ? entry.version : '';
	if (entry.format && entry.packageName) {
		if (Array.isArray(opts.bundles)) {
			const bundle = opts.bundles.find(row => row.name === entry.packageName && row.installed === true);
			return bundle ? String(bundle.version || ledgerVersion) : '';
		}
		return ledgerVersion;
	}
	if (kind === 'mcp') {
		const mcp = opts.mcpJson ?? await readMcpJson(dataRoot);
		return await mcpRegisteredVersion(dataRoot, storeId, mcp, ledgerVersion);
	}
	const landing = await landingFileOf(dataRoot, kind, storeId);
	// 没有可查的落地物（plugin / workbench …）⇒ 只能信台账
	if (!landing) { return ledgerVersion; }
	try {
		if (!await exists(landing)) { return ''; }
		// 磁盘读得出版本就以磁盘为准（升级判断要跟真正装上的那份对得上）
		const diskVersion = await installedVersionOf({ dataRoot, kind, storeId });
		return diskVersion || ledgerVersion;
	} catch {
		// id 非法 / 文件坏 / 权限 ⇒ 当作"没装"（宁可少标一个"已安装"，也不要谎报）
		return '';
	}
}

/**
 * 全量映射：`kind:storeId` → 真实已装版本（**没装的不进 Map**）。
 *
 * @param {string} dataRoot
 * @returns {Promise<Map<string, string>>}
 */
export async function resolveInstalledVersions(dataRoot, opts = {}) {
	const out = new Map();
	if (!dataRoot) { return out; }
	const entries = await readInstalled(dataRoot);
	if (entries.length === 0) { return out; }
	// mcp.json 只读一次（否则每个 mcp 条目都重读一遍文件）
	const mcpJson = await readMcpJson(dataRoot).catch(() => null);
	const resolved = await Promise.all(entries.map(async entry =>
		[installedKey(entry.kind, entry.storeId), await resolveEntryVersion(dataRoot, entry, { ...opts, mcpJson })]));
	for (const [key, version] of resolved) {
		if (version) { out.set(key, version); }
	}
	// ★ 2026-12-09 产品口径：mcp.json 里注册了、但台账没记过的服务器也算已安装。
	//   与配置弹层、已安装列表共用同一份注册清单，不再要求包内目录存在。
	for (const storeId of Object.keys(mcpJson?.servers || {})) {
		const key = installedKey('mcp', storeId);
		if (out.has(key)) { continue; }
		const version = await mcpRegisteredVersion(dataRoot, storeId, mcpJson, '');
		if (version) { out.set(key, version); }
	}
	return out;
}
