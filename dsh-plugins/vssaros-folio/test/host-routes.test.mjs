import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { apply, candidateRoots, inspectFolioProject, launchStudio, resolveFolioProject, studioExecutable } from '../lib/index.js';
let root, handler, disposeEffect, requests = 0;
before(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), 'vssaros-folio-test-'));
	const put = async (relative, text) => { const p = path.join(root, ...relative.split('/')); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, text); };
	await fs.mkdir(path.join(root, 'UI', 'screens'), { recursive: true });
	await put('Plugins/Folio/Tools/studio/engine/dist/folio_engine.js', 'var createFolioEngine = async () => ({});');
	await put('Plugins/Folio/Tools/studio/engine/dist/folio_engine.wasm', 'wasm-bytes');
	await put('Plugins/Folio/rcss/folio.rcss', 'body {}');
	await put('Plugins/Folio/rcss/lib/lib.rml', '<rml/>');
	await fs.mkdir(path.join(root, 'Plugins/Folio/fonts'), { recursive: true });
	await put('UI/screens/existing.rml', '<rml><head></head><body></body></rml>');
	await put('UI/mock/demo.json', '{"Health":100}');
	const registered = [];
	const registeredTools = [];
	apply({ effect: fn => fn(), inject: (keys, callback) => {
		if (keys.length === 1 && keys[0] === 'tools') { callback({ tools: { register: definition => { registeredTools.push(definition); return () => {}; } }, effect: fn => fn() }); return; }
		assert.deepEqual(keys, ['webServer', 'connection']); callback({ connection: { requestRejection: () => undefined }, webServer: { register: route => { registered.push(route); return () => {}; } }, effect: fn => { disposeEffect = fn(); } });
	} }, { folioProjectRoot: root });
	assert.equal(registeredTools.length, 1); assert.equal(registeredTools[0].name, 'folio_studio');
	assert.equal(registered.length, 1); assert.equal(registered[0].path, '/x/folio'); handler = registered[0].handler;
});
after(async () => { disposeEffect?.(); await fs.rm(root, { recursive: true, force: true }); });
async function call(endpoint, options = {}) {
	const { method = 'GET', body, query = {} } = options;
	const url = new URL('/x/folio' + endpoint, 'http://127.0.0.1'); url.searchParams.set('cwd', root);
	for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
	const req = { method, url: url.pathname + url.search }; req[Symbol.asyncIterator] = body !== undefined ? async function* () { yield Buffer.from(body); } : async function* () {};
	const out = { code: 0, headers: {}, text: '' };
	const res = { writeHead: (code, headers) => { out.code = code; out.headers = headers; }, end: chunk => { out.text = String(chunk ?? ''); } };
	requests++; await handler(req, res, { principal: { kind: 'owner' } }); return { ...out, json: () => JSON.parse(out.text) };
}
test('项目发现要求完整的 Folio 引擎与 UI 目录', async () => {
	assert.equal((await inspectFolioProject(root)).ok, true);
	assert.equal((await inspectFolioProject(path.join(root, 'missing'))).ok, false);
	assert.deepEqual(candidateRoots(root)[0], root);
	assert.ok(candidateRoots(root).some(x => /AIDemo_qiuzijian/i.test(x)));
	assert.equal(candidateRoots(root, root)[0], root);
	assert.equal(candidateRoots(root, path.join(root, 'other'))[0], root);

	assert.equal((await resolveFolioProject(root, root)).root, root);
	const state = (await call('/api/project')).json(); assert.equal(state.ok, true); assert.deepEqual(state.documents, ['UI/screens/existing.rml']);
	assert.ok(Array.isArray(state.recent)); assert.equal(state.recent[0].path, 'UI/screens/existing.rml'); assert.equal(typeof state.recent[0].mtimeMs, 'number');
});

test('/api/recent 按最近修改排序，最新修改的下拉据此切换 RML', async () => {
	const put = async (relative, text) => { const p = path.join(root, ...relative.split('/')); await fs.writeFile(p, text); };
	await fs.writeFile(path.join(root, 'UI', 'screens', 'older.rml'), '<rml/>');
	await put('UI/screens/existing.rml', '<rml>newest</rml>');
	await fs.utimes(path.join(root, 'UI', 'screens', 'older.rml'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
	const recent = (await call('/api/recent')).json();
	assert.equal(recent.ok, true);
	assert.deepEqual(recent.documents.map(item => item.path), ['UI/screens/existing.rml', 'UI/screens/older.rml']);
	assert.ok(recent.documents.every(item => typeof item.mtimeMs === 'number' && typeof item.size === 'number'));
	const opened = (await call('/api/document', { query: { path: recent.documents[0].path } })).json();
	assert.equal(opened.text, '<rml>newest</rml>');
});

test('/api/launch-studio 只按安装脚本默认路径有界启动 Folio Studio.exe', async () => {
	assert.ok(studioExecutable().endsWith(path.join('Programs', 'Folio Studio', 'Folio Studio.exe')));
	const missing = await launchStudio(path.join(root, 'missing', 'Folio Studio.exe'));
	assert.equal(missing.ok, false); assert.match(missing.error, /install_studio.ps1/);
	const response = await call('/api/launch-studio', { method: 'POST' });
	assert.ok([200, 412].includes(response.code));
	const executableExists = await fs.stat(studioExecutable()).then(() => true, () => false);
	assert.equal(response.json().ok, process.platform === 'win32' && executableExists);
	assert.equal((await call('/api/launch-studio')).code, 404);
});
test('/api/projects 列出候选项目并支持显式 root', async () => {
	const list = (await call('/api/projects')).json();
	assert.equal(list.ok, true);
	assert.ok(list.projects.some(x => x.root === root && x.ok));
	assert.equal(list.current, root);
	const explicit = (await call('/api/project', { query: { root } })).json();
	assert.equal(explicit.ok, true); assert.equal(explicit.root, root);
	const invalid = (await call('/api/project', { query: { root: path.join(root, 'missing') } })).json();
	assert.equal(invalid.ok, false);
});
test('引擎和资源只从确认的项目根读取', async () => {
	const engine = (await call('/api/engine')).json(); assert.match(engine.script, /createFolioEngine/); assert.ok(engine.wasm.length > 0);
	const assets = (await call('/api/assets')).json(); assert.ok(assets.assets.some(a => a.wasm === '/project/UI/screens/existing.rml'));
	assert.ok(assets.assets.every(a => a.wasm.startsWith('/project/') || a.wasm.startsWith('/folio/')));
	assert.equal((await call('/api/document', { query: { path: '../secret.rml' } })).code, 400);
});
test('新建不覆盖同名，源码保存按 mtime 拒绝外部改动', async () => {
	const created = (await call('/api/document', { method: 'POST', body: JSON.stringify({ name: 'demo' }) })).json();
	assert.equal(created.path, 'UI/screens/demo.rml');
	assert.equal((await call('/api/document', { method: 'POST', body: JSON.stringify({ name: 'demo' }) })).code, 409);
	const opened = (await call('/api/document', { query: { path: created.path } })).json();
	assert.equal(opened.text, created.text);
	assert.equal((await call('/api/document', { method: 'PUT', query: { path: created.path, expectedMtimeMs: opened.mtimeMs - 100 }, body: '<rml>changed</rml>' })).code, 409);
	const saved = (await call('/api/document', { method: 'PUT', query: { path: created.path, expectedMtimeMs: opened.mtimeMs }, body: '<rml>changed</rml>' })).json();
	assert.equal(saved.ok, true);
	assert.equal(await fs.readFile(path.join(root, ...created.path.split('/')), 'utf8'), '<rml>changed</rml>');
	assert.equal((await call('/api/document', { method: 'PUT', query: { path: created.path, expectedMtimeMs: opened.mtimeMs }, body: 'stale' })).code, 409);
	assert.ok(requests > 0);
});

test('插件 Content 目录可作为项目根，引擎与基础样式仍从工程根解析', async () => {
	const project = path.join(root, 'Plugins', 'GenericSkill', 'Content');
	const put2 = async (relative, text) => { const p = path.join(root, ...relative.split('/')); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, text); };
	await put2('Plugins/GenericSkill/Content/UI/screens/geskill_editor.rml', '<rml><head></head><body></body></rml>');
	await put2('Plugins/GenericSkill/Content/UI/screens/geskill_editor.rcss', 'body {}');
	const checked = await inspectFolioProject(project);
	assert.equal(checked.ok, true); assert.equal(checked.root, path.resolve(project)); assert.equal(checked.engineRoot, path.resolve(root));
	const state = (await call('/api/project', { query: { root: project } })).json();
	assert.equal(state.ok, true); assert.equal(state.engineRoot, path.resolve(root));
	assert.ok(state.documents.includes('UI/screens/geskill_editor.rml'));
	const engine = (await call('/api/engine', { query: { root: project } })).json();
	assert.equal(engine.ok, true); assert.match(engine.script, /createFolioEngine/);
	const assets = (await call('/api/assets', { query: { root: project } })).json();
	const wasmPaths = assets.assets.map(a => a.wasm);
	assert.ok(wasmPaths.includes('/project/UI/screens/geskill_editor.rml'));
	assert.ok(wasmPaths.includes('/project/Plugins/GenericSkill/Content/UI/screens/geskill_editor.rcss'));
	assert.ok(wasmPaths.some(p => p === '/folio/rcss/folio.rcss'));
	const doc = (await call('/api/document', { query: { root: project, path: 'UI/screens/geskill_editor.rml' } })).json();
	assert.equal(doc.ok, true); assert.equal(doc.text, '<rml><head></head><body></body></rml>');
	const bad = await inspectFolioProject(path.join(project, 'UI', 'screens'));
	assert.equal(bad.ok, false);
});
