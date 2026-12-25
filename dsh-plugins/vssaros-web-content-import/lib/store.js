// @vssaros/dsh-web-content-import — store（主机侧 I/O）：数据根解析 + 知识库 vault 解析 + 落盘。
//
// 数据根口径与其它模块**逐字节同形**（`check-host-config` 的 B2 会逐字节比对 `lib/*.js` 里的
// `dataRootOf` —— 不许漂 ✗）。知识库根口径与 `@vssaros/dsh-kb` 一致：`config.kbRoot` →
// `<数据根>/.kb-root.json` → `<数据根>/knowledge-base`（与 `kbRootConfig.js` / IDE 侧
// `knowledgeStorage.ts` 的默认一致 ✓）。
//
// ★ 2026-12-25（P0-1，评审 §5.1.2 不变量 4 / §6.3 G0-1）：
//   · 根解析统一读 `<数据根>/.kb-root.json`，接受「根即唯一库根」、`ext-<hash>` 与
//     传统 `^\d{8,14}-[a-z0-9]+$` 三种 vault 标识（与 `vssaros-kb/lib/core/kb.js` 的 isVaultId 同值）；
//   · **新写入只落 `数据源/raw/`**（L0 原始证据层唯一事实源），彻底消除 `<vault>/库/raw/` 写入漂移；
//   · 存量 `<vault>/库/raw/` 仅提供**只读**扫描/迁移辅助（`listLegacyRawFiles`），不删旧目录、不写新文件。

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { foundation } from './foundationRef.js';

import { isAbsolute, join, resolve } from 'node:path';

import { atomicWriteFile } from './lock.js';


/** 数据根。优先级：`config.dataRoot` → 环境变量 → `~/.vssaros`。 */
export function dataRootOf(config) {
	// 委托到 @vssaros/dsh-foundation（重构 1.3：真源只有一份）；调用签名不变。
	return foundation().dataRootOf(config);
}

// ── 知识库根 / vault 标识（与 dsh-kb 同口径；插件间不能 import ⇒ 抄一份 ✓） ──────────
/** 根配置文件名：落在数据根下，换根时配置不会跟着丢。 */
export const KB_ROOT_CONFIG_FILE = '.kb-root.json';
export const DEFAULT_ROOT_SUBDIR = 'knowledge-base';
export const LIBRARY_SUBDIR = '数据源';
export const NOTES_SUBDIR = '知识库列表';
export const RAW_SUBDIR = 'raw';
/** L0 原始证据层相对 vault 根的路径（**唯一新写入落点**）。 */
export const RAW_DIR = `${LIBRARY_SUBDIR}/${RAW_SUBDIR}`;
/** 存量只读目录（只识别、只扫描，绝不新写入）。 */
export const LEGACY_RAW_DIR = `库/${RAW_SUBDIR}`;
/** 传统时间戳形态 + 外部载入形态（`vssaros-kb/lib/core/kb.js` 的 isVaultId 同值）。 */
const VAULT_ID_RE = /^(?:ext-[0-9a-f]{4,16}|\d{8,14}-[a-z0-9]+)$/i;
const ROOT_PATH_ILLEGAL = /[?*"<>|]/;

/** 与 `kbRootConfig.normalizeRootPath` 同款校验（绝对路径 / 非法字符 / 盘符根）。 */
function normalizeRootPath(raw) {
	const input = typeof raw === 'string' ? raw.trim() : '';
	if (!input) { return { ok: false, path: '', error: '请填写绝对路径' }; }
	let decoded = input;
	try { decoded = decodeURIComponent(input); } catch { /* 不是百分号编码就按原样 */ }
	if (!isAbsolute(decoded)) { return { ok: false, path: '', error: '必须绝对路径' }; }
	const p = resolve(decoded);
	if (ROOT_PATH_ILLEGAL.test(p.slice(2))) { return { ok: false, path: '', error: '路径含非法字符' }; }
	if (p.split(/[\\/]+/).filter(Boolean).length < 2) { return { ok: false, path: '', error: '不能把盘符根当库根' }; }
	return { ok: true, path: p, error: '' };
}

/** 与 `kbRootConfig.parseRootConfig` 同款：坏 JSON / 坏形状一律 null（不抛、不猜路径）。 */
export function parseKbRootConfig(text) {
	try {
		const obj = JSON.parse(String(text || ''));
		if (!obj || typeof obj !== 'object' || typeof obj.path !== 'string') { return null; }
		const checked = normalizeRootPath(obj.path);
		return checked.ok ? { path: checked.path } : null;
	} catch { return null; }
}

/** 与 `kbRootConfig.rootVaultIdOf` 同款：同一目录永远得到同一个 `ext-<hash>` id。 */
export function rootVaultIdOf(dir) {
	let h = 0;
	const s = String(dir || '').toLowerCase();
	for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
	return 'ext-' + h.toString(16).padStart(8, '0');
}

export function rawDirOf(vaultDir) { return join(String(vaultDir || ''), LIBRARY_SUBDIR, RAW_SUBDIR); }
export function legacyRawDirOf(vaultDir) { return join(String(vaultDir || ''), '库', RAW_SUBDIR); }
export function isLegacyRawPath(rel) {
	return String(rel ?? '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase().startsWith(LEGACY_RAW_DIR + '/');
}

/**
 * 统一根解析（纯逻辑 + 一次同步读盘；`readConfig` 可注入 ⇒ 单测不必起 Host）。
 * 优先级：`config.kbRoot` → `<数据根>/.kb-root.json` → `<数据根>/knowledge-base`。
 * `.kb-root.json` 存在 ⇒ 「根即唯一库根」（单根模式，不再套一层 `<vaultId>/`）。
 */
export function resolveKbLayout(config = {}, options = {}) {
	let dataRoot = typeof options.dataRoot === 'string' && options.dataRoot.trim() ? options.dataRoot.trim() : '';
	if (!dataRoot) { dataRoot = typeof config?.dataRoot === 'string' ? config.dataRoot.trim() : ''; }
	if (!dataRoot) {
		try { dataRoot = dataRootOf(config); } catch { dataRoot = ''; }
	}
	const configFile = join(dataRoot, KB_ROOT_CONFIG_FILE);
	const readConfig = typeof options.readConfig === 'function' ? options.readConfig : p => readFileSync(p, 'utf8');
	let parsed = null;
	try { parsed = parseKbRootConfig(readConfig(configFile)); } catch { parsed = null; }
	const explicit = typeof config?.kbRoot === 'string' ? config.kbRoot.trim() : '';
	const root = explicit || parsed?.path || join(dataRoot, DEFAULT_ROOT_SUBDIR);
	const mode = parsed ? 'single-root' : 'container';
	const vaultId = mode === 'single-root' ? rootVaultIdOf(root) : '';
	const vaultDir = mode === 'single-root' ? root : '';
	return {
		dataRoot, configFile, root, mode, vaultId, vaultDir,
		rawDir: vaultDir ? rawDirOf(vaultDir) : '',
		legacyRawDir: vaultDir ? legacyRawDirOf(vaultDir) : '',
	};
}

/** 知识库根：`config.kbRoot` → `<数据根>/.kb-root.json` → `<数据根>/knowledge-base`。 */
export function kbRootOf(config) {
	const explicit = typeof config?.kbRoot === 'string' ? config.kbRoot.trim() : '';
	if (explicit) { return explicit; }
	let dataRoot = '';
	try { dataRoot = dataRootOf(config); } catch { return join('', DEFAULT_ROOT_SUBDIR); }
	try {
		const parsed = parseKbRootConfig(readFileSync(join(dataRoot, KB_ROOT_CONFIG_FILE), 'utf8'));
		if (parsed) { return parsed.path; }
	} catch { /* 没有配置文件 / 坏配置 ⇒ 走缺省 */ }
	return join(dataRoot, DEFAULT_ROOT_SUBDIR);
}

const hasSections = (dir) => {
	try {
		return readdirSync(dir, { withFileTypes: true }).some(n => n.isDirectory() && (n.name === LIBRARY_SUBDIR || n.name === NOTES_SUBDIR));
	} catch { return false; }
};

/**
 * 选定 vault：显式 `vault` 优先；否则第一个 vault 目录（按名称序）。
 * 三种标识都认：单根（`数据源/` 或 `知识库列表/` 直接在 root 下）、`ext-<hash>`、
 * 传统 `^\d{8,14}-[a-z0-9]+$`。一个都没有 ⇒ `{ error }`（如实说，不猜目录名）。
 * 返回附带 `rawDir`（新写入落点）与 `legacyRawDir`（只读）。
 */
export async function pickVaultDir(root, vault, options = {}) {
	const want = typeof vault === 'string' ? vault.trim() : '';
	const finish = (id, dir, layout) => ({
		id, dir, layout, rawDir: rawDirOf(dir), legacyRawDir: legacyRawDirOf(dir),
	});
	// 「根即唯一库根」：root 自己就带两个顶层区 ⇒ 不进去找子目录。
	if (options.singleRoot !== false && (options.singleRoot === true || hasSections(root)) && (!want || want === rootVaultIdOf(root))) {
		return finish(want || rootVaultIdOf(root), root, 'single-root');
	}
	if (want) {
		if (!VAULT_ID_RE.test(want)) {
			return { error: `vault 名不合法：${want}（形态是 ext-<hash> 或 yyyyMMddHHmmss-随机）` };
		}
		const dir = join(root, want);
		const info = await stat(dir).catch(() => undefined);
		return info?.isDirectory() ? finish(want, dir, 'container') : { error: `没有这个库：${want}（${dir} 不存在）` };
	}
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch (e) {
		return { error: `知识库根目录读取失败（${root}）：${e?.message ?? e}` };
	}
	const first = entries.filter(e => e.isDirectory() && VAULT_ID_RE.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))[0];
	return first
		? finish(first.name, join(root, first.name), 'container')
		: { error: `知识库根目录（${root}）下还没有任何库（vault 目录形如 ext-<hash> 或 yyyyMMddHHmmss-随机）` };
}

/**
 * 存量 `<vault>/库/raw/` **只读**扫描 / 迁移辅助。
 * 返回 `{ path, rel, size, sha256, suggested }` 清单（`suggested` = 应迁入的 `数据源/raw/` 相对路径）；
 * 不删除旧目录、不向 `库/raw/` 写入任何新文件。调用方可据此按内容哈希在 `数据源/raw` 建副本/清单。
 */
export async function listLegacyRawFiles(vaultDir, { limit = 2000 } = {}) {
	const legacy = legacyRawDirOf(vaultDir);
	const out = [];
	const walk = async (dir, rel) => {
		if (out.length >= limit) { return; }
		let entries;
		try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			if (out.length >= limit) { return; }
			const file = join(dir, entry.name);
			const childRel = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) { await walk(file, childRel); continue; }
			if (!entry.isFile()) { continue; }
			try {
				const bytes = await readFile(file);
				out.push({
					path: file,
					rel: `${LEGACY_RAW_DIR}/${childRel}`,
					size: bytes.length,
					sha256: createHash('sha256').update(bytes).digest('hex'),
					suggested: `${RAW_DIR}/${childRel}`,
				});
			} catch { /* 单个文件读失败不影响扫描 */ }
		}
	};
	await walk(legacy, '');
	return out;
}

/**
 * 写素材（**原子写**）。⚠ 调用方必须已持有锁（`acquireFileLock`）—— 本函数只管"不半截"，
 * 不管"不丢更新"（那是锁的事 ✓，与 `vssaros-kanban` 的口径同 ✓）。
 * ★ P0-1：落点统一 `<vault>/数据源/raw/<slug>.md`；图片目录 `<vault>/数据源/raw/assets/<slug>/`。
 *   不再向 `<vault>/库/raw/` 写入新文件（存量由 `listLegacyRawFiles` 只读兼容）。
 */
export async function writeRawMarkdown(vaultDir, slug, markdown, { writeAtomic = atomicWriteFile } = {}) {
	const dir = rawDirOf(vaultDir);
	await mkdir(join(dir, 'assets', slug), { recursive: true });
	const file = join(dir, `${slug}.md`);
	await writeAtomic(file, markdown);
	return file;
}
