import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { folioToolDefinition } from '../lib/folio-tools.js';
import { tokenFor, effectDeclarations, EFFECT_RULES, writeMockup, ANIMATION_SHOWCASE } from '../lib/mockup.js';
let root, tool;
before(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), 'vssaros-folio-mockup-test-'));
	const put = async (relative, text) => { const p = path.join(root, ...relative.split('/')); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, text); };
	await fs.mkdir(path.join(root, 'UI', 'screens'), { recursive: true });
	await put('Plugins/Folio/Tools/studio/engine/dist/folio_engine.js', 'var createFolioEngine = async () => ({});');
	await put('Plugins/Folio/Tools/studio/engine/dist/folio_engine.wasm', 'wasm-bytes');
	await put('Plugins/Folio/rcss/folio.rcss', 'body {}');
	await put('Plugins/Folio/rcss/lib/lib.rml', '<rml/>');
	await fs.mkdir(path.join(root, 'Plugins/Folio/fonts'), { recursive: true });
	await put('UI/screens/demo.rml', '<rml><head><style>\n\t.btn { color: #fff; }\n\t</style></head><body><div class="btn">A</div></body></rml>');
	tool = folioToolDefinition({ folioProjectRoot: root });
});
after(async () => { await fs.rm(root, { recursive: true, force: true }); });
const call = async args => await tool.execute(args, { signal: { throwIfAborted() {} } });
const effect = { transition: 'transform 0.12s cubic-out', animation: 'mock 0.3s cubic-in-out' };
test('token 与特效声明纯逻辑', () => {
	assert.match(tokenFor('UI/screens/demo.rml', 'abc', 1), /^folio-mockup-[0-9a-f]{24}$/);
	assert.equal(effectDeclarations({ 'transition': 'x', 'BAD NAME': 'y', n: 1 }).length, 1);
	assert.ok(EFFECT_RULES.some(r => r.includes('布局')));
});
test('mockup 生成 HTML 与 token，不写回 RML', async () => {
	const before = await fs.readFile(path.join(root, 'UI/screens/demo.rml'), 'utf8');
	const out = JSON.parse(await call({ op: 'mockup', path: 'UI/screens/demo.rml', effect, changeNote: '按钮悬停放大' }));
	assert.equal(out.ok, true); assert.equal(out.phase, 'mockup'); assert.match(out.token, /^folio-mockup-/);
	const html = await fs.readFile(out.mockup, 'utf8');
	assert.ok(html.includes(out.token));
	assert.match(html, /Folio 交互特效 Mockup/); assert.match(html, /mock-pulse/); assert.match(html, /按钮悬停放大/);
	assert.match(html, /transition/); assert.ok(out.rules.length >= 4);
	assert.equal(await fs.readFile(path.join(root, 'UI/screens/demo.rml'), 'utf8'), before);
	globalThis.__token = out.token; globalThis.__mockup = out.mockup;
});
test('生成器 HTML 有可播放动画与关键帧', async () => {
	const dir = path.join(os.tmpdir(), 'vssaros-folio-mockup-html-test');
	const made = await writeMockup({ outDir: dir, relative: 'UI/screens/x.rml', text: '<rml><head></head><body><div>A</div></body></rml>', effect: { animation: 'pulse 0.3s cubic-in-out', transition: 'transform 0.12s cubic-out' }, mtimeMs: 1 });
	const html = await fs.readFile(made.file, 'utf8');
	assert.match(html, /@keyframes pulse/);
	assert.match(html, /#preview\.pulse/);
	assert.match(html, /\.off #preview/);
	assert.match(html, /animation: pulse/);
	assert.match(html, /播放特效/);
	assert.match(html, /#preview > \*/);
	assert.equal(ANIMATION_SHOWCASE.length, 10);
	assert.equal((html.match(/class="fx-item"/g) || []).length, 10);
	assert.equal((html.match(/@keyframes fx-/g) || []).length, 10);
	assert.match(html, /依次播放全部/);
	assert.match(html, /fx-play-all/);
	await fs.rm(dir, { recursive: true, force: true });
});
test('apply 无 token / 未同意 / effect 不一致都拒绝', async () => {
	assert.match(await call({ op: 'apply', effect, approved: true }), /失败|token/);
	assert.match(await call({ op: 'apply', token: globalThis.__token, effect }), /失败|同意/);
	assert.match(await call({ op: 'apply', token: globalThis.__token, effect: { transition: 'x' }, approved: true }), /失败|不一致/);
	const before = await fs.readFile(path.join(root, 'UI/screens/demo.rml'), 'utf8');
	assert.ok(!before.includes('folio-studio-effect'));
});
test('apply 带正确 token 且 approved=true 才写回特效规则', async () => {
	const m = JSON.parse(await call({ op: 'mockup', path: 'UI/screens/demo.rml', effect }));
	const out = JSON.parse(await call({ op: 'apply', token: m.token, effect, approved: true }));
	assert.equal(out.ok, true);
	const text = await fs.readFile(path.join(root, 'UI/screens/demo.rml'), 'utf8');
	assert.match(text, /\.folio-studio-effect/); assert.match(text, /transition: transform 0\.12s cubic-out/);
	// token 用后即失效
	assert.match(await call({ op: 'apply', token: m.token, effect, approved: true }), /失败|token/);
});
test('trace op 返回标准步骤、真实轨迹与演示轨迹', async () => {
	const before = JSON.parse(await call({ op: 'trace' }));
	assert.equal(before.steps.length, 5);
	assert.ok(Array.isArray(before.trace));
	assert.ok(before.demo.length >= 5);
	const out = JSON.parse(await call({ op: 'mockup', path: 'UI/screens/demo.rml', effect }));
	assert.equal(out.ok, true);
	const after = JSON.parse(await call({ op: 'trace' }));
	assert.ok(after.trace.length > before.trace.length);
	const last = after.trace[after.trace.length - 1];
	assert.equal(last.op, 'folio_studio.mockup');
	assert.equal(last.phase, 'mockup');
	assert.equal(last.token, out.token);
	assert.match(after.jsonl, /folio_studio\.mockup/);
});
test('mockup 后文件被改则 apply 拒绝', async () => {
	const m = JSON.parse(await call({ op: 'mockup', path: 'UI/screens/demo.rml', effect }));
	await fs.writeFile(path.join(root, 'UI/screens/demo.rml'), '<rml>external</rml>');
	assert.match(await call({ op: 'apply', token: m.token, effect, approved: true }), /失败|修改|mockup/);
});