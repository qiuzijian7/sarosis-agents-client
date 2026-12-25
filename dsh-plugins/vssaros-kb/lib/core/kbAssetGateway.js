// @vssaros/dsh-kb — P0-2 同源资产网关（纯逻辑 + 受控 I/O，2026-12-25）
//
// 评审 §5.5.3 / §6.2「本地资产路由泄露私有文件」：
//   · `GET /x/kb/api/asset?vault=…&doc=…&path=…` 只服务 vault 内的图片/媒体；
//   · 严格路径围栏：规范化 + realpath（含父目录）+ Windows 大小写不敏感前缀判定 + 禁止 `..` 越界
//     与符号链接逃逸；扩展名白名单 + 单文件大小上限；svg 返回 sandbox CSP 与 nosniff；
//   · 兼容既有 `/api/asset?uri=<绝对路径>`（外挂库），围栏口径完全相同。
//
// 设计：URL 生成与相对路径解析是**纯函数**（可单测），I/O 全部收在 `readGuardedAsset` 里（fail-closed）。

import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { dirname as dirnameNative, extname, posix as posixPath, resolve } from 'node:path';
import { rootVaultIdOf } from './kbRootConfig.js';

/** 展示型 MIME 白名单（与既有 /api/asset 同值，补齐 avif）。 */
export const ASSET_MIME = {
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
	svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
	pdf: 'application/pdf',
	mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
	mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
};
/** 单文件上限（避免页面误请求一个几百 MB 的视频把内存打满）。 */
export const ASSET_MAX_BYTES = 32 * 1024 * 1024;
/** 需要额外安全头的扩展名（SVG 可含脚本 ⇒ sandbox 关掉一切执行能力）。 */
const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:";
const ASSET_ROUTE = '/x/kb/api/asset';

export function isSafeAssetExt(pathOrName) {
	const ext = extname(String(pathOrName ?? '')).slice(1).toLowerCase();
	return Object.hasOwn(ASSET_MIME, ext);
}

/** URL 中不允许出现的危险形式（javascript: / data:text/html / 协议 / 盘符 / 反斜杠越界）。 */
function dangerousTarget(raw) {
	const s = String(raw ?? '').trim();
	if (!s || s.includes('\0') || /^[a-z][a-z0-9+.-]*:/i.test(s)) { return true; }   // scheme / 盘符一律拒
	if (/^javascript:|^data:text\/html|^vbscript:/i.test(s)) { return true; }
	return false;
}

/**
 * 生成同源资产 URL（纯函数）。`vault` = vaultId，`doc` = 文档相对 vault 的路径，
 * `path` = 文档内原始引用（相对文档目录）。全部经 URLSearchParams 编码。
 */
export function assetUrlOf({ vault = '', doc = '', path = '' } = {}) {
	const params = new URLSearchParams();
	params.set('vault', String(vault));
	params.set('doc', String(doc));
	params.set('path', String(path));
	return `${ASSET_ROUTE}?${params.toString()}`;
}

/**
 * ★ R1 整改 L-1：`URL.searchParams.get()` **已经解码过一次**，这里再解一遍属于二次 decode。
 * 含字面百分号的文件名（`100%.png`）或坏编码会在 `decodeURIComponent` 抛错 ⇒ 原先被误报 403。
 * 现在只在确实是合法 percent 编码时再解一次；解不动就按原样保留，交给后面统一路径围栏判定
 * （`..` / 协议 / 盘符 / 越界一律仍由 `assetPathOf` 拒绝，不因此放宽）。
 */
function decodeSafe(raw) {
	try { return decodeURIComponent(String(raw ?? '')); } catch { return String(raw ?? ''); }
}

/**
 * ★ R1 整改 B-2：把渲染侧 `vault` 参数解析成实际库根 + 其余允许根。
 * 命中口径与 `assetUrlForDoc` 一致：库根自身的 `ext-<hash>`（单根 / 外挂库）
 * 或目录末段名（容器子库）；命中 `roots[1+]` 时 `extraRoots` 必须包含 `roots[0]` 在内。
 */
export function resolveAssetRoots(vaultId, roots = []) {
	const raw = (Array.isArray(roots) ? roots : []).filter(Boolean).map(String);
	const list = raw.map(r => r.replace(/\\/g, '/').replace(/\/+$/, ''));
	const id = String(vaultId ?? '').trim();
	// 盘符/分隔符形态可能不同（Windows 原始反斜杠 vs 渲染侧归一后的正斜杠）⇒ 两种都算一遍。
	let index = -1;
	if (id) {
		index = list.findIndex((r, i) => rootVaultIdOf(r) === id || rootVaultIdOf(raw[i]) === id || r.split('/').pop() === id);
	}
	const vaultDir = index >= 0 ? list[index] : list[0];
	return { vaultDir, extraRoots: list.filter(r => r !== vaultDir), matched: index >= 0 };
}

/**
 * 文档相对目录 + 目标引用 ⇒ **vault 内相对路径**（纯函数）。
 * 拒绝：绝对/盘符/协议路径、越出 vault 根的 `..`、坏百分号编码、NUL。
 * 返回 `null` 表示越界或非法（调用方按 403 处理）。
 */
export function assetPathOf({ doc = '', path = '', vaultDir = '' } = {}) {
	const docRel = decodeSafe(doc);
	const target = decodeSafe(path);
	if (docRel === null || target === null || dangerousTarget(target)) { return null; }
	const norm = (s) => String(s).replace(/\\/g, '/');
	const d = norm(docRel).replace(/^\.\//, '');
	const t = norm(target);
	if (!d || !t || posixPath.isAbsolute(t) || /^[a-z]:/i.test(t) || t.includes('\0')) { return null; }
	// ⚠ 必须用 `path.posix`：Windows 上 `path.join` 会产出 `\`，与 vault 相对路径口径分叉。
	let base = posixPath.dirname(d);
	if (base === '.' || base === '/') { base = ''; }
	const joined = posixPath.join(base, t);
	// joinPosix 已消掉 `./` 与 `../`；残留 `..` 段即越出 vault 根。
	const parts = joined.split('/').filter(Boolean);
	if (parts.some(p => p === '..' || p === '.')) { return null; }
	const rel = parts.join('/');
	if (!rel || rel.startsWith('/') || /^[a-z]:/i.test(rel)) { return null; }
	if (vaultDir && rel.toLowerCase().startsWith('..')) { return null; }
	return rel;
}

const slash = (p) => String(p ?? '').replace(/\\/g, '/');
/** Windows 大小写不敏感 + 段边界前缀判定（与 store.readDoc 同口径，不放宽）。 */
function insideRoot(candidate, root, { caseInsensitive = process.platform === 'win32' } = {}) {
	const c = slash(candidate).replace(/\/+$/, '');
	const r = slash(root).replace(/\/+$/, '');
	if (caseInsensitive) {
		return c.toLowerCase() === r.toLowerCase() || c.toLowerCase().startsWith(r.toLowerCase() + '/');
	}
	return c === r || c.startsWith(r + '/');
}

function fail(status, error) { return { status, error }; }

/**
 * 受控读取一个资产。**fail-closed**：任何异常都返回 `{ error, status }`，绝不回退到"读同名文件"。
 * @returns `{ bytes, mime, ext, size, headers }` 或 `{ error, status }`（400 非法 / 403 越界 / 404 不存在 / 413 超大）
 */
export async function readGuardedAsset({ vaultDir, doc = '', path = '', uri = '', extraRoots = [], maxBytes = ASSET_MAX_BYTES } = {}) {
	const roots = [vaultDir, ...(Array.isArray(extraRoots) ? extraRoots : [])].filter(Boolean).map(r => resolve(String(r)));
	if (!roots.length) { return fail(400, '缺少库根'); }
	let abs;
	let rel = '';
	if (uri) {
		const decoded = decodeSafe(uri);
		if (decoded === null) { return fail(400, 'uri 编码不合法'); }
		abs = resolve(decoded);
		const hit = roots.find(r => insideRoot(abs, r));
		if (!hit) { return fail(403, '拒绝读取库外文件：' + abs); }
		rel = slash(abs).slice(slash(hit).length).replace(/^\/+/, '');
	} else {
		if (!doc) { return fail(400, '缺少 doc'); }
		rel = assetPathOf({ doc, path, vaultDir });
		if (!rel) { return fail(403, '路径越出 vault 围栏或非法：' + String(path)); }
		abs = resolve(String(roots[0]), ...rel.split('/'));
	}
	if (rel.split('/').some(p => p === '..' || p === '.')) { return fail(403, '拒绝 .. 越界：' + rel); }
	// realpath 围栏：库根、目标文件、父目录三者都必须是真实目录/文件，且不能逃出允许根。
	// ⚠ Windows 的 realpath 可能给出 8.3 短名（QIUZIJ~1）⇒ 允许根取「resolve 长名 + realpath 短名」
	//   两份，任一命中即可；短名仍是同一个真实目录，不会放宽到库外（symlink 逃逸由 canonical 判定）。
	const realRoots = [];
	for (const r of roots) {
		try { realRoots.push(await realpath(r)); } catch { /* 不存在的允许根跳过 */ }
	}
	const allowed = [...roots, ...realRoots];
	if (!allowed.some(r => insideRoot(abs, r))) { return fail(403, '拒绝读取库外文件：' + abs); }
	let info;
	try { info = await lstat(abs); } catch { return fail(404, '资产不存在：' + rel); }
	if (info.isSymbolicLink()) { return fail(403, '资产不是普通文件（拒绝符号链接）：' + rel); }
	if (!info.isFile()) { return fail(404, '资产不是文件：' + rel); }
	try {
		const canonical = await realpath(abs);
		if (!allowed.some(r => insideRoot(canonical, r))) { return fail(403, '符号链接逃逸：' + rel); }
		const parent = await realpath(dirnameNative(abs));
		if (!allowed.some(r => insideRoot(parent, r))) { return fail(403, '父目录逃逸：' + rel); }
	} catch { return fail(404, '资产路径不可解析：' + rel); }
	const ext = extname(abs).slice(1).toLowerCase();
	const mime = ASSET_MIME[ext];
	if (!mime) { return fail(400, '不支持的资产类型：.' + ext); }
	const sized = await stat(abs).catch(() => null);
	if (!sized || !sized.isFile()) { return fail(404, '资产不存在：' + rel); }
	// ★ R1 整改 L-1：超过大小上限是「请求实体过大」，应与不存在区分开 ⇒ HTTP 413。
	if (sized.size > maxBytes) { return fail(413, '文件过大：' + rel); }
	let bytes;
	try { bytes = await readFile(abs); } catch { return fail(404, '读取失败：' + rel); }
	const headers = {
		'x-content-type-options': 'nosniff',
		'cache-control': 'private, max-age=30',
		...(ext === 'svg' ? { 'content-security-policy': SVG_CSP } : {}),
	};
	return { bytes, mime, ext, size: bytes.length, headers, rel };
}
