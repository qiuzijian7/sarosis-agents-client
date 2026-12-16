// @vssaros/dsh-folio — Host 半边：右栏编辑器的有界文件路由。
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { blankDocument, ASSET_LIMITS, documentName, documentSize, ENGINE_SCRIPT, ENGINE_WASM, findEngineRoot, isAssetPath, isAllowedPrefix, isDocumentPath, newDocumentPath, normalizeRoot, safeRelative, wasmPathOf } from './folio-files.js';
import { registerFolioTool } from './folio-tools.js';
export const name = 'vssaros-folio';
export const inject = [];
const ROUTE_PREFIX = '/x/folio';
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const TEXT_UTF8 = new Set(['.rml', '.rcss', '.json', '.svg', '.js', '.terms', '.fsm']);
const WEB_ROUTE_OWNERS_KEY = Symbol.for('vssaros.webRouteOwners');
const FOLIO_PROJECT_PATH = 'F:/AIDemo_qiuzijian/AIDemo';
const STUDIO_INSTALL_HINT = '未找到 Folio Studio.exe；请先运行 Folio 项目的 scripts/install_studio.ps1 安装';
let lastStudioLaunch = 0;

// Folio 项目 scripts/install_studio.ps1 的固定安装落点；不接受请求里的任意路径。
export function studioExecutable() {
	return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Folio Studio', 'Folio Studio.exe');
}

export async function launchStudio(executable = studioExecutable()) {
	if (process.platform !== 'win32') { return { ok: false, error: 'Folio Studio.exe 仅支持 Windows' }; }
	try { const stat = await fs.stat(executable); if (!stat.isFile()) { return { ok: false, error: STUDIO_INSTALL_HINT }; } }
	catch { return { ok: false, error: STUDIO_INSTALL_HINT }; }
	if (Date.now() - lastStudioLaunch < 2000) { return { ok: true, launched: false, reason: 'Folio Studio 刚刚已启动' }; }
	const child = spawn(executable, [], { cwd: path.dirname(executable), detached: true, stdio: 'ignore' });
	child.on('error', () => {});
	child.unref();
	lastStudioLaunch = Date.now();
	return { ok: true, launched: true };
}

export async function inspectFolioProject(input) {
	const root = normalizeRoot(input); if (!root) { return { ok: false, error: '项目根目录无效' }; }
	try { const stat = await fs.stat(path.join(root, 'UI')); if (!stat.isDirectory()) { return { ok: false, error: 'Folio 项目缺少 UI' }; } } catch { return { ok: false, error: 'Folio 项目缺少 UI' }; }
	const engineRoot = await findEngineRoot(root);
	if (!engineRoot) { return { ok: false, error: '未找到 Folio Studio 渲染器；请确认该目录位于带 Plugins/Folio 的工程内' }; }
	const checks = [[ENGINE_SCRIPT, 'file'], [ENGINE_WASM, 'file'], ['Plugins/Folio/rcss/folio.rcss', 'file'], ['Plugins/Folio/rcss/lib/lib.rml', 'file'], ['Plugins/Folio/fonts', 'dir']];
	for (const [relative, kind] of checks) {
		try { const stat = await fs.stat(path.join(engineRoot, ...relative.split('/'))); if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) { return { ok: false, error: `Folio 项目缺少 ${relative}` }; } } catch { return { ok: false, error: `Folio 项目缺少 ${relative}` }; }
	}
	return { ok: true, root, engineRoot };
}
export function candidateRoots(cwd) {
	const out = []; for (const value of [cwd, FOLIO_PROJECT_PATH]) { const root = normalizeRoot(value); if (root && !out.includes(root)) { out.push(root); } }
	const engineRoot = normalizeRoot(FOLIO_PROJECT_PATH);
	if (engineRoot) { for (const plugin of ['GenericSkill', 'GenericWeapon']) { const dir = path.join(engineRoot, 'Plugins', plugin, 'Content'); if (!out.includes(dir)) { out.push(dir); } } }
	return out;
}
export async function resolveFolioProject(cwd, requested) {
	const candidates = requested ? [requested] : candidateRoots(cwd);
	for (const candidate of candidates) { const checked = await inspectFolioProject(candidate); if (checked.ok) { return checked; } }
	return { ok: false, error: '未找到带 Folio Studio 渲染器的项目；请输入包含 UI/ 的目录（工程根或插件的 Content 目录）' };
}
function absoluteOf(root, relative) {
	const safe = safeRelative(relative); if (!safe || !isAllowedPrefix(safe)) { return null; }
	const absolute = path.resolve(root, ...safe.split('/'));
	return path.relative(root, absolute).split(path.sep).join('/') === safe ? absolute : null;
}
async function readBounded(root, relative, limit) {
	const absolute = absoluteOf(root, relative); if (!absolute) { return { error: '路径不在 Folio 项目资源白名单内', code: 400 }; }
	try { const stat = await fs.stat(absolute); if (!stat.isFile() || stat.size > limit) { return { error: '资源不存在或超出大小上限', code: 400 }; } return { bytes: await fs.readFile(absolute), mtimeMs: stat.mtimeMs, size: stat.size }; } catch { return { error: '资源读取失败', code: 404 }; }
}
function rootFor(project, relative) {
	return (relative === 'UI' || relative.startsWith('UI/')) ? project.root : (project.engineRoot || project.root);
}
function send(res, code, body, headers = JSON_HEADERS) { res.writeHead(code, headers); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); }
async function readBody(req, limit) {
	const chunks = []; let size = 0;
	for await (const chunk of req) { size += chunk.length; if (size > limit) { throw new Error('请求体过大'); } chunks.push(chunk); }
	return Buffer.concat(chunks).toString('utf8');
}
async function listDocuments(root) {
	const directory = path.join(root, 'UI', 'screens'); const out = [];
	try { for (const entry of await fs.readdir(directory, { withFileTypes: true })) { if (entry.isFile() && /\.rml$/i.test(entry.name)) { out.push('UI/screens/' + entry.name); } } } catch { /* 允许新建 */ }
	return out.sort();
}

async function listRecentDocuments(root) {
	const directory = path.join(root, 'UI', 'screens'); const out = [];
	try {
		for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
			if (!entry.isFile() || !/\.rml$/i.test(entry.name)) { continue; }
			try { const stat = await fs.stat(path.join(directory, entry.name)); out.push({ path: 'UI/screens/' + entry.name, mtimeMs: stat.mtimeMs, size: stat.size }); } catch { /* 文件刚被移除 */ }
		}
	} catch { /* 允许空列表 */ }
	return out.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path)).slice(0, 50);
}
async function listAssets(project) {
	const root = project.engineRoot || project.root;
	// RML files use UE-style absolute hrefs (/Plugins/<plugin>/Content/UI/screens/x.rcss).
	// Mirror the chosen UI tree at that engine-relative path so the same RML works offline.
	let mirrorPrefix = null;
	if (project.engineRoot && project.root !== project.engineRoot) {
		const rel = path.relative(project.engineRoot, project.root).split(path.sep).join('/');
		if (rel && !rel.startsWith('..')) { mirrorPrefix = '/project/' + rel + '/UI/'; }
	}
	const bas = ['Plugins/Folio/rcss', 'Plugins/Folio/fonts', 'Plugins/Folio/examples']; const assets = []; let total = 0;
	const walk = async relative => {
		const base = (relative === 'UI' || relative.startsWith('UI/')) ? project.root : root;
		const absolute = path.join(base, ...relative.split('/'));
		for (const entry of await fs.readdir(absolute, { withFileTypes: true })) {
			const next = relative + '/' + entry.name;
			if (entry.isDirectory()) { await walk(next); continue; } if (!entry.isFile()) { continue; }
			const stat = await fs.stat(path.join(base, ...next.split('/'))); if (!isAssetPath(next, stat.size)) { continue; }
			const wasm = wasmPathOf(next); if (!wasm) { continue; }
			if (assets.length >= ASSET_LIMITS.maxFiles || total + stat.size > ASSET_LIMITS.maxTotalBytes) { throw new Error('Folio 资源超出单次预览上限'); }
			assets.push({ path: next, wasm, size: stat.size, text: TEXT_UTF8.has(path.posix.extname(next).toLowerCase()) }); total += stat.size;
			if (mirrorPrefix && (relative === 'UI' || relative.startsWith('UI/'))) {
				const under = next.slice(3);
				assets.push({ path: next, wasm: mirrorPrefix + under, size: stat.size, text: TEXT_UTF8.has(path.posix.extname(next).toLowerCase()) }); total += stat.size;
			}
		}
	};
	for (const base of bas) { try { await walk(base); } catch (error) { if (String(error?.message).includes('上限')) { throw error; } } }
	try { await walk('UI'); } catch (error) { if (String(error?.message).includes('上限')) { throw error; } }
	return { assets, total };
}
function registerPageRouteOnce(page, route) {
	const key = `${route.kind}:${route.path}`; let owners;
	try { owners = globalThis[WEB_ROUTE_OWNERS_KEY] ??= new Set(); } catch { return page.webServer.register(route); }
	if (!(owners instanceof Set) || owners.has(key)) { return undefined; } owners.add(key);
	let dispose; try { dispose = page.webServer.register(route); } catch (error) { owners.delete(key); throw error; }
	return () => { try { dispose?.(); } finally { owners.delete(key); } };
}
export function apply(ctx, config = {}) {
	ctx.inject(['tools'], toolsCtx => toolsCtx.effect(() => registerFolioTool(toolsCtx, config), 'vssaros-folio: folio_studio tool'));
	ctx.inject(['webServer', 'connection'], page => page.effect(() => registerPageRouteOnce(page, {
		kind: 'prefix', path: ROUTE_PREFIX, auth: 'required',
		handler: async (req, res, peer) => {
			const rejected = typeof page.connection.requestRejection === 'function' ? page.connection.requestRejection(req) : peer?.principal?.kind === 'owner' ? undefined : peer ? 403 : 401;
			if (rejected) { return send(res, rejected, String(rejected), { 'content-type': 'text/plain; charset=utf-8' }); }
			const url = new URL(req.url ?? '/', 'http://127.0.0.1'); const endpoint = url.pathname.slice(ROUTE_PREFIX.length);
			try {
				const requestedRoot = url.searchParams.get('root') || config.folioProjectRoot;
			const project = await resolveFolioProject(url.searchParams.get('cwd'), requestedRoot);
				if (endpoint === '/api/projects' && req.method === 'GET') {
					const candidates = candidateRoots(url.searchParams.get('cwd'));
					const inspected = [];
					for (const candidate of candidates) { const checked = await inspectFolioProject(candidate); inspected.push({ root: candidate, ok: checked.ok, error: checked.error }); }
					return send(res, 200, { ok: true, projects: inspected, current: project.ok ? project.root : null });
				}
				if (endpoint === '/api/project' && req.method === 'GET') { return project.ok ? send(res, 200, { ok: true, root: project.root, engineRoot: project.engineRoot, documents: await listDocuments(project.root), recent: await listRecentDocuments(project.root), engine: { script: ENGINE_SCRIPT, wasm: ENGINE_WASM } }) : send(res, 200, project); }
				if (endpoint === '/api/launch-studio' && req.method === 'POST') {
					const result = await launchStudio();
					return send(res, result.ok ? 200 : 412, result);
				}
				if (!project.ok) { return send(res, 412, project); }
				const root = project.root;
				if (endpoint === '/api/recent' && req.method === 'GET') {
					return send(res, 200, { ok: true, documents: await listRecentDocuments(root) });
				}
				if (endpoint === '/api/engine' && req.method === 'GET') {
					const script = await readBounded(project.engineRoot || root, ENGINE_SCRIPT, ASSET_LIMITS.maxDocumentBytes);
					const wasm = await readBounded(project.engineRoot || root, ENGINE_WASM, 6 * 1024 * 1024);
					if (script.error || wasm.error) { return send(res, 412, { ok: false, error: 'Folio Studio 引擎文件不可读' }); }
					return send(res, 200, { ok: true, script: script.bytes.toString('utf8'), wasm: wasm.bytes.toString('base64') });
				}
				if (endpoint === '/api/assets' && req.method === 'GET') {
					const { assets, total } = await listAssets(project); const payload = [];
					for (const asset of assets) {
						const loaded = await readBounded(rootFor(project, asset.path), asset.path, asset.size + 1); if (loaded.error) { continue; }
						payload.push({ wasm: asset.wasm, text: asset.text, body: asset.text ? loaded.bytes.toString('utf8') : loaded.bytes.toString('base64') });
					}
					return send(res, 200, { ok: true, assets: payload, total });
				}
				if (endpoint === '/api/document' && req.method === 'GET') {
					const relative = safeRelative(url.searchParams.get('path')); if (!relative || !isDocumentPath(relative)) { return send(res, 400, { ok: false, error: '文档路径无效' }); }
					const loaded = await readBounded(rootFor(project, relative), relative, ASSET_LIMITS.maxDocumentBytes); if (loaded.error) { return send(res, loaded.code, { ok: false, error: loaded.error }); }
					const text = loaded.bytes.toString('utf8'); return send(res, 200, { ok: true, path: relative, text, mtimeMs: loaded.mtimeMs, size: documentSize(text) });
				}
				if (endpoint === '/api/document' && req.method === 'POST') {
					const body = JSON.parse(await readBody(req, ASSET_LIMITS.maxDocumentBytes + 4096)); const name = documentName(body.name); const relative = name ? newDocumentPath(name) : null;
					if (!relative) { return send(res, 400, { ok: false, error: '界面名称只能包含字母、数字、连字符和下划线' }); }
					const absolute = absoluteOf(root, relative); if (!absolute) { return send(res, 400, { ok: false, error: '文档路径无效' }); }
					const text = blankDocument(name);
					try { await fs.mkdir(path.dirname(absolute), { recursive: true }); await fs.writeFile(absolute, text, { encoding: 'utf8', flag: 'wx' }); }
					catch (error) { if (error?.code === 'EEXIST') { return send(res, 409, { ok: false, error: '同名界面已存在' }); } throw error; }
					const stat = await fs.stat(absolute); return send(res, 200, { ok: true, path: relative, text, mtimeMs: stat.mtimeMs, size: documentSize(text) });
				}
				if (endpoint === '/api/document' && req.method === 'PUT') {
					const relative = safeRelative(url.searchParams.get('path')); if (!relative || !isDocumentPath(relative)) { return send(res, 400, { ok: false, error: '文档路径无效' }); }
					const absolute = absoluteOf(root, relative); if (!absolute) { return send(res, 400, { ok: false, error: '文档路径无效' }); }
					const text = await readBody(req, ASSET_LIMITS.maxDocumentBytes); const expected = Number(url.searchParams.get('expectedMtimeMs'));
					try { const stat = await fs.stat(absolute); if (!stat.isFile() || !Number.isFinite(expected) || Math.abs(stat.mtimeMs - expected) > 1) { return send(res, 409, { ok: false, error: '文件已被外部修改，请重新载入或保留当前草稿', code: 'fs-conflict' }); } } catch { return send(res, 409, { ok: false, error: '文件已不存在，未重新创建', code: 'fs-conflict' }); }
					const tmp = path.join(path.dirname(absolute), `.${path.basename(absolute)}.vssaros-folio-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
					try { await fs.writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' }); await fs.rename(tmp, absolute); } catch (error) { await fs.rm(tmp, { force: true }).catch(() => {}); throw error; }
					const stat = await fs.stat(absolute); return send(res, 200, { ok: true, path: relative, mtimeMs: stat.mtimeMs });
				}
				return send(res, 404, { ok: false, error: '未知 Folio 路由' });
			} catch (error) { return send(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
		},
	})));
}
