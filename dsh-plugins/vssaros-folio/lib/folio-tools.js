// @vssaros/dsh-folio — agent 工具：不打开编辑器，直接编辑 UI 并验收。
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { blankDocument, ASSET_LIMITS, documentName, documentSize, ENGINE_SCRIPT, ENGINE_WASM, isAllowedPrefix, isAssetPath, isDocumentPath, newDocumentPath, safeRelative, wasmPathOf } from './folio-files.js';
import { layoutEdit } from './rml-layout.js';
import { writeMockup, effectDeclarations, EFFECT_RULES } from './mockup.js';
import { resolveFolioProject } from './index.js';
import { createTraceStore, describeTraceSteps, playbackDemoSteps } from './operation-trace.js';

const TEXT_UTF8 = new Set(['.rml', '.rcss', '.json', '.svg', '.js', '.terms', '.fsm']);
const HEADLESS_NONCE = 'vssaros-folio-headless';
const PENDING_MOCKUPS = new Map();
const TRACE = createTraceStore();
const MOCKUP_OUT = path.join(process.env.TEMP || process.env.TMP || os.tmpdir(), 'vssaros-folio-mockups');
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
async function listAssets(project) {
	const root = typeof project === 'string' ? project : (project.engineRoot || project.root);
	const uiRoot = typeof project === 'string' ? project : project.root;
	const bases = ['UI', 'Plugins/Folio/rcss', 'Plugins/Folio/fonts', 'Plugins/Folio/examples']; const assets = []; let total = 0;
	const walk = async relative => {
		const base = (relative === 'UI' || relative.startsWith('UI/')) ? uiRoot : root;
		const absolute = path.join(base, ...relative.split('/'));
		for (const entry of await fs.readdir(absolute, { withFileTypes: true })) {
			const next = relative + '/' + entry.name;
			if (entry.isDirectory()) { await walk(next); continue; } if (!entry.isFile()) { continue; }
			const stat = await fs.stat(path.join(base, ...next.split('/'))); if (!isAssetPath(next, stat.size)) { continue; }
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
	return resolved;
}
function rootFor(project, relative) {
	return (relative === 'UI' || relative.startsWith('UI/')) ? project.root : (project.engineRoot || project.root);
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
async function headlessRender(project, relative) {
	const root = project.engineRoot || project.root;
	const targets = await cdpTargets(); const page = targets.find(x => x.url === 'http://127.0.0.1:3206/') ?? targets.find(x => x.type === 'page');
	if (!page) { return { ok: false, error: '未找到可承载无头渲染的 Dev 页面（CDP 不可用）' }; }
	const engineScript = (await readBounded(root, ENGINE_SCRIPT, ASSET_LIMITS.maxDocumentBytes)).bytes.toString('utf8');
	const engineWasm = (await readBounded(root, ENGINE_WASM, 6 * 1024 * 1024)).bytes.toString('base64');
	const documentText = (await readBounded(rootFor(project, relative), relative, ASSET_LIMITS.maxDocumentBytes)).bytes.toString('utf8');
	const { assets } = await listAssets(project); const payload = [];
	for (const asset of assets) {
		try { const loaded = await readBounded(rootFor(project, asset.path), asset.path, asset.size + 1); payload.push({ wasm: asset.wasm, text: asset.text, body: asset.text ? loaded.bytes.toString('utf8') : loaded.bytes.toString('base64') }); } catch { /* 跳过丢失资源 */ }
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
		description: 'Interaction effects: call mockup FIRST (interactive HTML mockup + token, does NOT write the RML), show it to the user, and only after approval call apply with that token. Operate the Folio UI workbench headlessly (no editor window needed). Ops: list (RML documents), read (RML text), write (replace RML text), create (new RML), layout (edit layout properties of an element by tree id), verify (render the RML with the bundled Folio engine in a hidden iframe and report tree/diagnostics/checks/screenshot for style and function acceptance). Style acceptance with vision_pixel_diff is available after vision_activate.',
		parameters: {
			type: 'object',
			properties: {
				op: { type: 'string', enum: ['list', 'read', 'write', 'create', 'layout', 'verify', 'mockup', 'apply', 'trace'], description: '操作类型；设计交互特效必须先 mockup 再 apply；trace 返回 agent 操作轨迹' },
				cwd: { type: 'string', description: '会话工作目录（用于定位 Folio 项目；缺省回退 AIDemo）' },
				projectRoot: { type: 'string', description: '显式指定 Folio 项目根' },
				path: { type: 'string', description: 'RML 相对路径，如 UI/screens/demo.rml' },
				name: { type: 'string', description: 'create 用：界面名称' },
				text: { type: 'string', description: 'write 用：完整 RML 文本' },
				expectedMtimeMs: { type: 'number', description: 'write 用：期望的文件 mtime（并发保护，来自 read）' },
				id: { type: 'string', description: 'layout 用：引擎 tree 节点 id，如 0/1' },
				properties: { type: 'object', description: 'layout 用：left/top/width/height 到带单位值的映射', additionalProperties: { type: 'string' } },
				tree: { type: 'object', description: 'layout 用：引擎 tree() 的 JSON（缺省用 verify 现取）', additionalProperties: true },
				effect: { type: 'object', description: 'mockup/apply 用：交互特效的 RCSS 声明', additionalProperties: { type: 'string' } },
				changeNote: { type: 'string', description: 'mockup 用：改动说明' },
				token: { type: 'string', description: 'apply 用：mockup 返回的确认凭证' },
				approved: { type: 'boolean', description: 'apply 用：用户已同意 mockup 效果后置 true' },
			},
			required: ['op'],
			additionalProperties: false,
		},
		output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
		isConcurrencySafe: args => ['list', 'read', 'verify'].includes(args?.op),
		execute: async (args, exec) => {
			exec?.signal?.throwIfAborted?.();
		const started = Date.now();
		try { const value = await runOp(args, config); recordStep(args, value, Date.now() - started); return stringify(value); }
		catch (error) { recordStep(args, { ok: false, error: String(error) }, Date.now() - started); return 'folio_studio ' + (args?.op ?? '?') + ' 失败：' + (error instanceof Error ? error.message : String(error)); }
		},
	};
}
function effectText(text, effect) {
	const declarations = effectDeclarations(effect).map(({ name, value }) => `\t\t${name}: ${value};`).join('\n');
	if (!declarations) { return text; }
	const rule = `\t.folio-studio-effect {\n${declarations}\n\t}`;
	const open = /(<style[^>]*>)([\s\S]*?)(<\/style>)/i.exec(text);
	if (open) { return text.slice(0, open.index + open[1].length) + open[2] + '\n' + rule + '\n' + text.slice(open.index + open[1].length + open[2].length); }
	return text.replace(/<\/head>/i, '\t<style>\n' + rule + '\n\t</style>\n</head>');
}

async function runOp(args, config) {
	const op = args.op; const project = await projectOf(args, config); const root = project.root;
	if (op === 'trace') { return { ok: true, steps: describeTraceSteps(), trace: TRACE.list(), jsonl: TRACE.toJSONL(), demo: playbackDemoSteps() }; }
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
	if (op === 'mockup') {
		const relative = safeRelative(args.path); if (!relative || !isDocumentPath(relative)) { throw new Error('文档路径无效'); }
		const loaded = await readBounded(root, relative, ASSET_LIMITS.maxDocumentBytes); const text = loaded.bytes.toString('utf8');
		const effect = args.effect ?? {}; if (!effectDeclarations(effect).length) { throw new Error('请提供 effect 声明（至少一条 RCSS 特效声明）'); }
		const made = await writeMockup({ outDir: MOCKUP_OUT, relative, text, effect, mtimeMs: loaded.mtimeMs, changeNote: args.changeNote });
		PENDING_MOCKUPS.set(made.token, { root: project.root, engineRoot: project.engineRoot, path: relative, text, mtimeMs: loaded.mtimeMs, effect, file: made.file });
		return { ok: true, phase: 'mockup', path: relative, token: made.token, mockup: made.file, bytes: made.bytes, rules: EFFECT_RULES, message: '已生成可交互 HTML mockup，请向用户展示并等待同意；同意后用 apply op 携带此 token 与 approved=true 执行写回。' };
	}
	if (op === 'apply') {
		const pending = PENDING_MOCKUPS.get(args.token);
		if (!pending) { throw new Error('无效或已过期的 mockup token，请先调用 mockup'); }
		if (args.approved !== true) { throw new Error('用户尚未同意：请展示 mockup 并确认后再以 approved=true 调用 apply'); }
		if (JSON.stringify(pending.effect) !== JSON.stringify(args.effect ?? {})) { throw new Error('apply 的 effect 与 mockup 阶段不一致，请重新 mockup'); }
		const loaded = await readBounded(rootFor(pending, pending.path), pending.path, ASSET_LIMITS.maxDocumentBytes);
		if (loaded.bytes.toString('utf8') !== pending.text || Math.abs(loaded.mtimeMs - pending.mtimeMs) > 1) { PENDING_MOCKUPS.delete(args.token); throw new Error('文件在 mockup 之后被修改，请重新 mockup'); }
		const text = effectText(pending.text, pending.effect);
		PENDING_MOCKUPS.delete(args.token);
		return await runOp({ ...args, op: 'write', path: pending.path, text, expectedMtimeMs: pending.mtimeMs }, config);
	}
	if (op === 'verify') {
		const relative = safeRelative(args.path); if (!relative || !isDocumentPath(relative)) { throw new Error('文档路径无效'); }
		const result = await headlessRender(project, relative);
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
		if (!tree) { const rendered = await headlessRender(project, relative); if (!rendered?.ok) { throw new Error('无法取得引擎 tree：' + (rendered?.error ?? '渲染失败')); } tree = rendered.tree; }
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
function recordStep(args, result, durationMs) {
	if (args?.op === 'trace') { return; }
	TRACE.record({ op: 'folio_studio.' + (args?.op ?? '?'), path: args?.path ?? '', phase: tracePhaseOf(args?.op), ok: result?.ok !== false, summary: String(result?.message ?? result?.phase ?? args?.op ?? ''), durationMs, token: result?.token });
}
function tracePhaseOf(op) {
	if (op === 'mockup') { return 'mockup'; }
	if (op === 'apply') { return 'apply'; }
	if (op === 'verify') { return 'verify'; }
	return 'read';
}

