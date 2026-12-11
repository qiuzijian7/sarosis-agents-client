// @vssaros/dsh-folio — agent 工具：不打开编辑器，直接编辑 UI 并验收。
import fs from 'node:fs/promises';
import path from 'node:path';
import { blankDocument, ASSET_LIMITS, documentName, documentSize, ENGINE_SCRIPT, ENGINE_WASM, isAllowedPrefix, isAssetPath, isDocumentPath, newDocumentPath, safeRelative, wasmPathOf } from './folio-files.js';
import { layoutEdit } from './rml-layout.js';
import { resolveFolioProject } from './index.js';

const TEXT_UTF8 = new Set(['.rml', '.rcss', '.json', '.svg', '.js', '.terms', '.fsm']);
const HEADLESS_NONCE = 'vssaros-folio-headless';
const HEADLESS_EXPRESSION = '(async () => { try { const b = window.__folioBoot; if (typeof createFolioEngine !== "function") return JSON.stringify({ ok: false, stage: "script", error: "createFolioEngine 未定义" }); const canvas = document.createElement("canvas"); canvas.width = 1280; canvas.height = 720; document.body.appendChild(canvas); let m; try { m = await createFolioEngine({ canvas, locateFile: f => f, wasmBinary: Uint8Array.from(atob(b.wasm), c => c.charCodeAt(0)), print: () => {}, printErr: () => {}, preRun: [x => { x.ENV.FOLIO_ROOT = "/folio"; }] }); } catch (error) { return JSON.stringify({ ok: false, stage: "createFolioEngine", error: String(error && error.message || error) }); } const fs = m.FS; for (const a of b.assets) { const p = a.wasm.slice(0, a.wasm.lastIndexOf("/")); try { fs.mkdirTree(p); } catch {} try { fs.writeFile(a.wasm, a.text ? a.body : Uint8Array.from(atob(a.body), c => c.charCodeAt(0))); } catch (error) { return JSON.stringify({ ok: false, stage: "asset:" + a.wasm, error: String(error && error.message || error) }); } } const docPath = b.document.path.startsWith("UI/") ? "/project/" + b.document.path : "/folio/" + b.document.path; try { fs.writeFile(docPath, b.document.text); } catch (error) { return JSON.stringify({ ok: false, stage: "document", error: String(error && error.message || error) }); } let e; try { e = new m.Engine(); } catch (error) { return JSON.stringify({ ok: false, stage: "Engine", error: String(error && error.message || error) }); } e.setTransparent(true); let opened; try { opened = e.open(JSON.stringify({ root: b.document.path.startsWith("UI/") ? "/project" : "/folio", document: docPath, width: 1280, height: 720 })); } catch (error) { return JSON.stringify({ ok: false, stage: "open", error: String(error && error.message || error) }); } if (!opened) { return JSON.stringify({ ok: false, stage: "open", error: "engine.open 失败", diagnostics: JSON.parse(e.diagnostics()) }); } e.frame(0); window.__folioEngine = e; const shot = () => { if (!e.screenshot) return null; const p = "/tmp/folio-headless.png"; if (!e.screenshot(p)) return null; const bytes = fs.readFile(p); let s = ""; for (const byte of bytes) s += String.fromCharCode(byte); return btoa(s); }; const out = { ok: true }; for (const [k, fn] of [["tree", () => JSON.parse(e.tree())], ["diagnostics", () => JSON.parse(e.diagnostics())], ["checks", () => e.checks ? JSON.parse(e.checks()) : []], ["hit", () => e.hitTest(60, 60)], ["screenshot", shot]]) { try { out[k] = fn(); } catch (error) { out[k] = { error: String(error && error.message || error) }; } } return JSON.stringify(out); } catch (error) { return JSON.stringify({ ok: false, stage: "outer", error: String(error && error.message || error), name: error && error.name }); } })()';

function absoluteOf(root, relative) {
	const safe = safeRelative(relative); if (!safe || !isAllowedPrefix(safe)) { return null; }
	const absolute = path.resolve(root, ...safe.split('/'));
	return path.relative(root, absolute).split(path.sep).join('/') === safe ? absolute : null;
}
async function readBounded(root, relative, limit) {
	const absolute = absoluteOf(root, relative); if (!absolute) { throw new Error('路径不在 Folio 项目资源白名单内'); }
	const stat = await fs.stat(absolute); if (!stat.isFile() || stat.size > limit) { throw new Error('资源不存在或超出大小上限'); }
	return { bytes: await fs.readFile(absolute), mtimeMs: stat.mtimeMs, size: stat.size };
}
async function listDocuments(root) {
	const directory = path.join(root, 'UI', 'screens'); const out = [];
	try { for (const entry of await fs.readdir(directory, { withFileTypes: true })) { if (entry.isFile() && /\.rml$/i.test(entry.name)) { out.push('UI/screens/' + entry.name); } } } catch { /* 允许新建 */ }
	return out.sort();
}
async function listAssets(root) {
	const bases = ['UI', 'Plugins/Folio/rcss', 'Plugins/Folio/fonts', 'Plugins/Folio/examples']; const assets = []; let total = 0;
	const walk = async relative => {
		const absolute = path.join(root, ...relative.split('/'));
		for (const entry of await fs.readdir(absolute, { withFileTypes: true })) {
			const next = relative + '/' + entry.name;
			if (entry.isDirectory()) { await walk(next); continue; } if (!entry.isFile()) { continue; }
			const stat = await fs.stat(path.join(root, ...next.split('/'))); if (!isAssetPath(next, stat.size)) { continue; }
			const wasm = wasmPathOf(next); if (!wasm) { continue; }
			if (assets.length >= ASSET_LIMITS.maxFiles || total + stat.size > ASSET_LIMITS.maxTotalBytes) { throw new Error('Folio 资源超出单次预览上限'); }
			assets.push({ path: next, wasm, size: stat.size, text: TEXT_UTF8.has(path.posix.extname(next).toLowerCase()) }); total += stat.size;
		}
	};
	for (const base of bases) { try { await walk(base); } catch (error) { if (String(error?.message).includes('上限')) { throw error; } } }
	return { assets, total };
}
async function projectOf(args, config) {
	const resolved = await resolveFolioProject(args.cwd, args.projectRoot ?? config.folioProjectRoot);
	if (!resolved.ok) { throw new Error(resolved.error); }
	return resolved.root;
}
function stringify(value) { return typeof value === 'string' ? value : JSON.stringify(value, null, 2); }
async function cdpTargets() { const res = await fetch('http://127.0.0.1:9444/json/list'); return await res.json(); }
async function cdpConnect(wsUrl) { const ws = new WebSocket(wsUrl); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; }); return ws; }
function cdpSend(ws, method, params) {
	return new Promise((resolve, reject) => {
		const id = ++cdpSend.seq;
		const onMessage = event => { const data = JSON.parse(String(event.data)); if (data.id !== id) { return; } ws.removeEventListener('message', onMessage); data.error ? reject(new Error(data.error.message)) : resolve(data.result); };
		ws.addEventListener('message', onMessage);
		ws.send(JSON.stringify({ id, method, params }));
	});
}
cdpSend.seq = 0;
async function cdpEvaluate(ws, expression) {
	const result = await cdpSend(ws, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
	return result?.result?.value;
}
async function headlessRender(root, relative) {
	const targets = await cdpTargets(); const page = targets.find(x => x.url === 'http://127.0.0.1:3206/') ?? targets.find(x => x.type === 'page');
	if (!page) { return { ok: false, error: '未找到可承载无头渲染的 Dev 页面（CDP 不可用）' }; }
	const engineScript = (await readBounded(root, ENGINE_SCRIPT, ASSET_LIMITS.maxDocumentBytes)).bytes.toString('utf8');
	const engineWasm = (await readBounded(root, ENGINE_WASM, 6 * 1024 * 1024)).bytes.toString('base64');
	const documentText = (await readBounded(root, relative, ASSET_LIMITS.maxDocumentBytes)).bytes.toString('utf8');
	const { assets } = await listAssets(root); const payload = [];
	for (const asset of assets) {
		try { const loaded = await readBounded(root, asset.path, asset.size + 1); payload.push({ wasm: asset.wasm, text: asset.text, body: asset.text ? loaded.bytes.toString('utf8') : loaded.bytes.toString('base64') }); } catch { /* 跳过丢失资源 */ }
	}
	const boot = { script: engineScript, wasm: engineWasm, assets: payload, document: { path: relative, text: documentText, size: documentSize(documentText) } };
	const ws = await cdpConnect(page.webSocketDebuggerUrl);
	try {
		await cdpEvaluate(ws, '(() => { const n = ' + JSON.stringify(HEADLESS_NONCE) + '; let f = document.getElementById(n); if (!f) { f = document.createElement("iframe"); f.id = n; f.style.cssText = "position:fixed;left:-99999px;top:0;width:1280px;height:720px;opacity:0;pointer-events:none"; document.body.appendChild(f); } f.srcdoc = "<!doctype html><html><body></body></html>"; return f.id; })()');
		let frameTarget = null;
		for (let attempt = 0; attempt < 20; attempt++) {
			const list = await cdpTargets(); frameTarget = list.find(x => x.url === 'about:srcdoc');
			if (frameTarget) { break; } await new Promise(r => setTimeout(r, 150));
		}
		if (!frameTarget) { return { ok: false, error: '无头 iframe 的 CDP 目标未出现' }; }
		const fw = await cdpConnect(frameTarget.webSocketDebuggerUrl);
		try {
			await cdpEvaluate(fw, '(() => { window.__folioBoot = ' + JSON.stringify(boot) + '; const s = document.createElement("script"); s.textContent = window.__folioBoot.script; document.head.appendChild(s); return "ok"; })()');
			const done = await cdpEvaluate(fw, HEADLESS_EXPRESSION);
			return typeof done === 'string' ? JSON.parse(done) : done;
		} finally { fw.close(); }
	} finally { ws.close(); }
}
export function folioToolDefinition(config = {}) {
	return {
		name: 'folio_studio',
		description: 'Operate the Folio UI workbench headlessly (no editor window needed). Ops: list (RML documents), read (RML text), write (replace RML text), create (new RML), layout (edit layout properties of an element by tree id), verify (render the RML with the bundled Folio engine in a hidden iframe and report tree/diagnostics/checks/screenshot for style and function acceptance). Style acceptance with vision_pixel_diff is available after vision_activate.',
		parameters: {
			type: 'object',
			properties: {
				op: { type: 'string', enum: ['list', 'read', 'write', 'create', 'layout', 'verify'], description: '操作类型' },
				cwd: { type: 'string', description: '会话工作目录（用于定位 Folio 项目；缺省回退 AIDemo）' },
				projectRoot: { type: 'string', description: '显式指定 Folio 项目根' },
				path: { type: 'string', description: 'RML 相对路径，如 UI/screens/demo.rml' },
				name: { type: 'string', description: 'create 用：界面名称' },
				text: { type: 'string', description: 'write 用：完整 RML 文本' },
				expectedMtimeMs: { type: 'number', description: 'write 用：期望的文件 mtime（并发保护，来自 read）' },
				id: { type: 'string', description: 'layout 用：引擎 tree 节点 id，如 0/1' },
				properties: { type: 'object', description: 'layout 用：left/top/width/height 到带单位值的映射', additionalProperties: { type: 'string' } },
				tree: { type: 'object', description: 'layout 用：引擎 tree() 的 JSON（缺省用 verify 现取）', additionalProperties: true },
			},
			required: ['op'],
			additionalProperties: false,
		},
		output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
		isConcurrencySafe: args => ['list', 'read', 'verify'].includes(args?.op),
		execute: async (args, exec) => {
			exec?.signal?.throwIfAborted?.();
			try { return stringify(await runOp(args, config)); }
			catch (error) { return 'folio_studio ' + (args?.op ?? '?') + ' 失败：' + (error instanceof Error ? error.message : String(error)); }
		},
	};
}
async function runOp(args, config) {
	const op = args.op; const root = await projectOf(args, config);
	if (op === 'list') { return { ok: true, root, documents: await listDocuments(root) }; }
	if (op === 'create') {
		const name = documentName(args.name); const relative = name ? newDocumentPath(name) : null;
		if (!relative) { throw new Error('界面名称只能包含字母、数字、连字符和下划线'); }
		const absolute = absoluteOf(root, relative); if (!absolute) { throw new Error('文档路径无效'); }
		const text = blankDocument(name);
		await fs.mkdir(path.dirname(absolute), { recursive: true });
		try { await fs.writeFile(absolute, text, { encoding: 'utf8', flag: 'wx' }); } catch (error) { if (error?.code === 'EEXIST') { throw new Error('同名界面已存在'); } throw error; }
		const stat = await fs.stat(absolute); return { ok: true, path: relative, text, mtimeMs: stat.mtimeMs };
	}
	if (op === 'verify') {
		const relative = safeRelative(args.path); if (!relative || !isDocumentPath(relative)) { throw new Error('文档路径无效'); }
		const result = await headlessRender(root, relative);
		if (!result?.ok) { return { ok: false, path: relative, ...result }; }
		return { ok: true, path: relative, engine: { tree: result.tree, diagnostics: result.diagnostics, checks: result.checks, screenshot: result.screenshot, hit: result.hit } };
	}
	const relative = safeRelative(args.path); if (!relative || !isDocumentPath(relative)) { throw new Error('文档路径无效'); }
	const loaded = await readBounded(root, relative, ASSET_LIMITS.maxDocumentBytes); const text = loaded.bytes.toString('utf8');
	if (op === 'read') { return { ok: true, path: relative, text, mtimeMs: loaded.mtimeMs, size: documentSize(text) }; }
	if (op === 'write') {
		const absolute = absoluteOf(root, relative); if (!absolute) { throw new Error('文档路径无效'); }
		const expected = Number(args.expectedMtimeMs);
		try { const stat = await fs.stat(absolute); if (!stat.isFile() || !Number.isFinite(expected) || Math.abs(stat.mtimeMs - expected) > 1) { throw new Error('文件已被外部修改，请重新 read 再写'); } } catch (error) { if (error instanceof Error && error.message.includes('重新 read')) { throw error; } throw new Error('文件已不存在'); }
		const tmp = path.join(path.dirname(absolute), `.${path.basename(absolute)}.folio-studio-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
		try { await fs.writeFile(tmp, args.text, { encoding: 'utf8', flag: 'wx' }); await fs.rename(tmp, absolute); } catch (error) { await fs.rm(tmp, { force: true }).catch(() => {}); throw error; }
		const stat = await fs.stat(absolute); return { ok: true, path: relative, mtimeMs: stat.mtimeMs };
	}
	if (op === 'layout') {
		let tree = args.tree;
		if (!tree) { const rendered = await headlessRender(root, relative); if (!rendered?.ok) { throw new Error('无法取得引擎 tree：' + (rendered?.error ?? '渲染失败')); } tree = rendered.tree; }
		const result = layoutEdit(text, tree, args.id ?? '', args.properties ?? {});
		if (!result.changed) { throw new Error('布局属性未写入：' + (result.reason || '未映射')); }
		return await runOp({ ...args, op: 'write', text: result.text, expectedMtimeMs: loaded.mtimeMs }, config);
	}
	throw new Error('未知 op：' + op);
}
export function registerFolioTool(ctx, config = {}) {
	if (!ctx?.tools || typeof ctx.tools.register !== 'function') { return () => {}; }
	return ctx.tools.register(folioToolDefinition(config));
}