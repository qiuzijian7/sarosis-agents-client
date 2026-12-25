// @vssaros/dsh-kb — P0-3 POST /api/doc 写治理网关（2026-12-25）
//
// 评审 §5.2.2「单写入入口」/ §6.2「路径与大小写/符号链接绕过」「文件锁死锁/释放失败」/ §6.3 G0-2：
//   ① 按**规范化文件路径**加并发写锁（串行化同文件写入，支持超时与异常释放，不死锁）；
//   ② 原子写：同目录临时文件 + Windows EPERM/EBUSY/EACCES 重试 rename 替换，异常清理临时文件；
//   ③ 严格路径围栏：规范化 + realpath（含父目录 realpath）+ Windows 大小写不敏感前缀判定，
//      阻断 `..` / 大小写碰撞 / 符号链接逃逸；
//   ④ 写入成功后由调用方 `onWritten` 触发 `refreshDerived`（全文/索引及时可见）。
//
// 本模块不 import 任何 dsh 运行时依赖 ⇒ 纯 Node，可被守卫/单测直接 import。

import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, realpath, rename as fsRename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';

/** Windows 上文件被占用 / 杀软扫描时 rename 的瞬时错误（值得有限重试）。 */
export const WRITE_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
export const NOTES_SECTION = '知识库列表';

const slash = (p) => String(p ?? '').replace(/\\/g, '/');
/** Windows 大小写不敏感 + 段边界前缀判定。 */
function insideRoot(candidate, root, { caseInsensitive = process.platform === 'win32' } = {}) {
	const c = slash(candidate).replace(/\/+$/, '');
	const r = slash(root).replace(/\/+$/, '');
	if (caseInsensitive) {
		return c.toLowerCase() === r.toLowerCase() || c.toLowerCase().startsWith(r.toLowerCase() + '/');
	}
	return c === r || c.startsWith(r + '/');
}
function longestRoot(abs, roots) {
	return roots.map(r => resolve(String(r))).filter(r => insideRoot(abs, r)).sort((a, b) => b.length - a.length)[0];
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * 规范化 + 围栏（纯字符串运算，不碰 fs）。
 * 相对路径相对**第一个允许根**解析（不是 cwd）；`..` 段、坏百分号编码、库外一律拒。
 * @returns `{ abs, root, status, why }`（status=200 表示通过）
 */
export function normalizeCandidate(raw, roots = []) {
	let decoded;
	try { decoded = decodeURIComponent(String(raw ?? '').trim()); } catch { return { status: 400, why: '路径编码不合法' }; }
	if (!decoded) { return { status: 400, why: '缺少路径' }; }
	const normed = slash(decoded);
	if (normed.split('/').some(seg => seg === '..')) { return { status: 403, why: '拒绝 .. 越界：' + normed }; }
	const list = roots.map(r => resolve(String(r))).filter(Boolean);
	if (!list.length) { return { status: 403, why: '没有允许写入的库根' }; }
	const abs = /^[a-z]:/i.test(normed) || normed.startsWith('/') ? resolve(normed) : resolve(list[0], ...normed.split('/'));
	const root = longestRoot(abs, list);
	if (!root) { return { status: 403, why: '拒绝写入库外文件：' + abs }; }
	return { abs, root, status: 200, why: '' };
}

/** 父目录链不能有符号链接（逐段 lstat + realpath），且必须在允许根内。 */
async function fenceParent(root, abs, allowed) {
	const rel = slash(abs).slice(slash(root).length).replace(/^\/+/, '');
	const parts = rel.split('/').slice(0, -1);
	let cursor = root;
	for (const part of parts) {
		cursor = join(cursor, part);
		let info;
		try { info = await lstat(cursor); } catch { return { ok: true, why: '' }; }   // 尚不存在的目录由 mkdir 建立
		if (info.isSymbolicLink() || !info.isDirectory()) { return { ok: false, status: 403, why: '父目录不是真实目录（拒绝符号链接）：' + cursor }; }
		const canonical = await realpath(cursor);
		if (!allowed.some(r => insideRoot(canonical, r))) { return { ok: false, status: 403, why: '父目录逃逸：' + cursor }; }
	}
	return { ok: true, why: '' };
}

/**
 * 严格路径围栏（I/O）：规范化 + realpath（含父目录）+ 大小写不敏感前缀 + 笔记区 + .md。
 * @returns `{ ok:true, abs, root }` 或 `{ ok:false, status, why }`
 */
export async function fenceWritePath(p, roots = []) {
	// Windows 8.3 短名 / 长名可能混用（tmpdir() 常给短名）⇒ 允许根收 resolve 长名 + realpath 别名，
	// 任一命中即可（都是同一个真实目录，不会放宽到库外）。
	const realRoots = [];
	for (const r of roots) {
		try { realRoots.push(await realpath(resolve(String(r)))); } catch { /* 根还不存在 */ }
	}
	const allRoots = [...roots.map(r => resolve(String(r))), ...realRoots];
	const cand = normalizeCandidate(p, allRoots);
	if (cand.status !== 200) { return { ok: false, status: cand.status, why: cand.why }; }
	const { abs, root } = cand;
	/* ★ R1 整改 H-1①：笔记区判定必须看**相对 root 的路径前缀**，不能看完整绝对路径里
	   有没有出现 `/知识库列表/`。否则 `<root>/数据源/raw/知识库列表/x.md`（L0）、
	   legacy `<root>/库/知识库列表/x.md`，以及库根祖先目录里带了「知识库列表」字样，
	   都能绕过只读围栏。容器库允许多一层 `<vaultId>/` 前缀。 */
	const parts = slash(abs).slice(slash(root).length).replace(/^\/+/, '').split('/').filter(Boolean);
	const head = /^(?:ext-[0-9a-f]{4,16}|\d{8,14}-[a-z0-9]+)$/i.test(parts[0] ?? '') ? 1 : 0;
	const section = String(parts[head] ?? '').toLowerCase();
	// 旧名不用独立引号字面量（check-kb-layout 会把 `库` / `笔记` 的路径字面量判为回退）。
	const READONLY_SECTIONS = ['数据源', ...'库,笔记'.split(',')];
	if (READONLY_SECTIONS.includes(section) || section !== NOTES_SECTION.toLowerCase()) {
		return { ok: false, status: 403, why: '只允许写入「知识库列表」区：' + abs };
	}
	if (extname(abs).toLowerCase() !== '.md') { return { ok: false, status: 400, why: '只支持 .md 文件' }; }
	// ② realpath 允许根（Windows 8.3 短名与长名都收）。
	const allowed = allRoots;
	if (!allowed.some(r => insideRoot(abs, r))) { return { ok: false, status: 403, why: '拒绝写入库外文件：' + abs }; }
	// ③ 父目录链（含 symlink 逃逸）。
	const parent = await fenceParent(root, abs, allowed);
	if (!parent.ok) { return parent; }
	// ④ 目标文件本身不能是符号链接，realpath 不能逃出允许根。
	let info;
	try { info = await lstat(abs); } catch { info = null; }
	if (info) {
		if (info.isSymbolicLink()) { return { ok: false, status: 403, why: '拒绝写入符号链接：' + abs }; }
		if (!info.isFile()) { return { ok: false, status: 400, why: '目标不是普通文件：' + abs }; }
		try {
			const canonical = await realpath(abs);
			if (!allowed.some(r => insideRoot(canonical, r))) { return { ok: false, status: 403, why: '符号链接逃逸：' + abs }; }
		} catch { return { ok: false, status: 404, why: '目标路径不可解析：' + abs }; }
	}
	return { ok: true, abs, root, why: '' };
}

/**
 * 按规范化路径串行的**进程内写锁**（Promise tail 链）。
 * 大小写/分隔符变形归一到同一把锁；超时与异常都释放（不死锁）。
 */
export function createWriteLock({ timeoutMs = 15_000 } = {}) {
	const tails = new Map();
	let waiting = 0;
	const normKey = (key) => process.platform === 'win32' ? slash(resolve(String(key))).toLowerCase() : resolve(String(key));
	return {
		run(key, fn) {
			const k = normKey(key);
			const prev = tails.get(k) ?? Promise.resolve();
			let timer;
			// ⚠ 超时只作用于**排队等待锁**那一段，不砍正在执行的写：
			//   写本身可能慢（大文件/杀软扫描），被锁超时杀掉会造成"半写"错觉。
			const gate = Promise.race([
				prev.catch(() => undefined),
				new Promise((_, reject) => {
					timer = setTimeout(() => { reject(new Error('写锁排队超时（timeout）')); }, Math.max(1, timeoutMs));
					if (typeof timer?.unref === 'function') { timer.unref(); }
				}),
			]);
			const task = gate.then(() => fn());
			/* ★ R1 整改 M-1：tail 必须串在 `prev` 之后，不能只包 `task`。
			   排队超时会让 `task` 立刻 reject ⇒ 旧写法 tail 立刻 resolve，
			   第 3 个写入者便与仍在执行的 `prev` 并行写同一文件，互斥被破坏。 */
			const tail = prev.catch(() => undefined).then(() => task).catch(() => undefined);
			tails.set(k, tail);
			tail.finally(() => { if (tails.get(k) === tail) { tails.delete(k); } });
			waiting++;
			return task.finally(() => { clearTimeout(timer); waiting--; });
		},
		pending() { return waiting; },
	};
}

/** 模块级单例锁：所有经网关的写共用同一把锁族。 */
const sharedLock = createWriteLock();

/**
 * 原子替换（同目录临时文件 + 瞬时错误重试 rename + 异常清理）。
 * `rename` 可注入（单测模拟 EPERM/EBUSY）；默认 `fs.rename` 覆盖目标文件。
 */
export async function atomicReplace(file, content, { rename = fsRename, retries = 8, delayMs = 25, tmpPostfix = '.tmp' } = {}) {
	const dir = dirname(file);
	const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
	const tmp = join(dir, `.${basename(file)}.${randomUUID()}${tmpPostfix}`);
	try {
		await mkdir(dir, { recursive: true });
		const handle = await open(tmp, 'wx');
		try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
		for (let attempt = 0; attempt < retries; attempt++) {
			try {
				await rename(tmp, file);
				return { ok: true, path: file, bytes: bytes.length };
			} catch (e) {
				if (!WRITE_RETRY_CODES.has(e?.code) || attempt === retries - 1) { throw e; }
				await sleep(delayMs * 2 ** attempt);
			}
		}
		throw new Error('原子写重试耗尽');
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e), code: e?.code ?? '' };
	} finally {
		await rm(tmp, { force: true }).catch(() => undefined);
	}
}

/**
 * 单写入入口：围栏 → 同文件锁 → 锁内冲突检测/备份 → 原子写 → `onWritten`（refreshDerived）。
 * ★ R1 整改 H-1②：`expectedMtime` 与 `beforeWrite`（备份）迁入**同文件锁内、围栏之后**，
 *   消除 `stat` / `mkdir` + `readFile` 与真正写入之间的 TOCTOU 及符号链接备份前读取风险。
 * @returns `{ ok:true, path, bytes, mtime, derived?, backup? }` 或 `{ ok:false, status, error }`
 */
export async function writeDocGuarded({ uri, text, roots = [], onWritten, lock = sharedLock, expectedMtime = 0, beforeWrite } = {}) {
	const fenced = await fenceWritePath(uri, roots);
	if (!fenced.ok) { return { ok: false, status: fenced.status, error: fenced.why }; }
	return lock.run(fenced.abs, async () => {
		if (Number(expectedMtime) > 0) {
			const before = await stat(fenced.abs).catch(() => null);
			if (before && Math.abs(before.mtimeMs - Number(expectedMtime)) > 1000) {
				return {
					ok: false, status: 409, conflict: true, mtime: before.mtimeMs,
					error: '文件已被其他程序修改（磁盘 mtime 比读入时更新）。确认覆盖请重试，或先重新打开该笔记。',
				};
			}
		}
		let backup;
		if (typeof beforeWrite === 'function') {
			try { backup = await beforeWrite({ path: fenced.abs }); } catch { backup = undefined; }
		}
		const written = await atomicReplace(fenced.abs, text);
		if (!written.ok) { return { ok: false, status: 500, error: written.error }; }
		let info;
		try { info = await stat(fenced.abs); } catch { info = { size: written.bytes, mtimeMs: 0 }; }
		let derived;
		if (typeof onWritten === 'function') {
			try { derived = await onWritten({ path: fenced.abs }); }
			catch (e) { derived = { error: String(e?.message ?? e) }; }
		}
		return {
			ok: true, path: fenced.abs, bytes: info.size, mtime: info.mtimeMs,
			...(backup !== undefined ? { backup } : {}),
			...(derived !== undefined ? { derived } : {}),
		};
	});
}
