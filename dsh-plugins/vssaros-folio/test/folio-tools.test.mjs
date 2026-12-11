import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { folioToolDefinition } from '../lib/folio-tools.js';
let root, tool;
before(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), 'vssaros-folio-tools-test-'));
	const put = async (relative, text) => { const p = path.join(root, ...relative.split('/')); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, text); };
	await fs.mkdir(path.join(root, 'UI', 'screens'), { recursive: true });
	await put('Plugins/Folio/Tools/studio/engine/dist/folio_engine.js', 'var createFolioEngine = async () => ({});');
	await put('Plugins/Folio/Tools/studio/engine/dist/folio_engine.wasm', 'wasm-bytes');
	await put('Plugins/Folio/rcss/folio.rcss', 'body {}');
	await put('Plugins/Folio/rcss/lib/lib.rml', '<rml/>');
	await fs.mkdir(path.join(root, 'Plugins/Folio/fonts'), { recursive: true });
	await put('UI/screens/demo.rml', '<rml><head></head><body><div id="a" class="btn" style="width: 100dp;">A</div></body></rml>');
	tool = folioToolDefinition({ folioProjectRoot: root });
	assert.equal(tool.name, 'folio_studio');
	assert.equal(typeof tool.execute, 'function');
	assert.ok(tool.output && tool.output.schema && tool.output.render);
});
after(async () => { await fs.rm(root, { recursive: true, force: true }); });
async function call(args) { const text = await tool.execute(args, { signal: { throwIfAborted() {} } }); return text; }
const tree = { id: '', tag: 'body', rect: [0, 0, 1280, 720], children: [{ id: '0', tag: 'div', rect: [0, 0, 100, 30], attributes: { id: 'a', class: 'btn', style: 'width: 100dp;' }, children: [] }] };
test('list 返回项目文档', async () => {
	const out = JSON.parse(await call({ op: 'list' }));
	assert.equal(out.ok, true); assert.deepEqual(out.documents, ['UI/screens/demo.rml']);
});
test('read 返回文本与 mtime', async () => {
	const out = JSON.parse(await call({ op: 'read', path: 'UI/screens/demo.rml' }));
	assert.equal(out.ok, true); assert.match(out.text, /width: 100dp/); assert.ok(out.mtimeMs > 0);
});
test('write 按 mtime 拒绝过期写并接受正确 mtime', async () => {
	const read = JSON.parse(await call({ op: 'read', path: 'UI/screens/demo.rml' }));
	const stale = await call({ op: 'write', path: 'UI/screens/demo.rml', text: '<rml>stale</rml>', expectedMtimeMs: read.mtimeMs - 100 });
	assert.match(stale, /失败|重新 read/);
	const ok = JSON.parse(await call({ op: 'write', path: 'UI/screens/demo.rml', text: '<rml>changed</rml>', expectedMtimeMs: read.mtimeMs }));
	assert.equal(ok.ok, true);
	assert.equal(await fs.readFile(path.join(root, 'UI/screens/demo.rml'), 'utf8'), '<rml>changed</rml>');
});
test('layout 用 tree 精确写回 style 属性', async () => {
	await fs.writeFile(path.join(root, 'UI/screens/demo.rml'), '<rml><head></head><body><div id="a" class="btn" style="width: 100dp;">A</div></body></rml>');
	const out = JSON.parse(await call({ op: 'layout', path: 'UI/screens/demo.rml', id: '0', properties: { width: '240dp' }, tree }));
	assert.equal(out.ok, true);
	assert.match(await fs.readFile(path.join(root, 'UI/screens/demo.rml'), 'utf8'), /width: 240dp/);
});
test('create 不覆盖同名', async () => {
	const made = JSON.parse(await call({ op: 'create', name: 'fresh' }));
	assert.equal(made.path, 'UI/screens/fresh.rml');
	assert.match(await call({ op: 'create', name: 'fresh' }), /失败|已存在/);
});
test('无效路径与未知 op 返回可读错误', async () => {
	assert.match(await call({ op: 'read', path: '../secret.rml' }), /失败|无效/);
	assert.match(await call({ op: 'nope' }), /失败|未知/);
});
test('verify 在 CDP 不可用时返回可读错误而非抛栈', async () => {
	const out = await call({ op: 'verify', path: 'UI/screens/demo.rml' });
	assert.match(out, /失败|ok|false/);
});
