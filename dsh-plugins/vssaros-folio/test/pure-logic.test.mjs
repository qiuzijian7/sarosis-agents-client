import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankDocument, documentName, documentRootOf, documentSize, ENGINE_SCRIPT, ENGINE_WASM, isAllowedPrefix, isAssetPath, isDocumentPath, newDocumentPath, normalizeRoot, safeRelative, wasmDocumentOf, wasmPathOf } from '../lib/folio-files.js';
import { applyLayoutEdits, layoutEdit, mapTree, parseRml, setLayoutProperty } from '../lib/rml-layout.js';
test('路径围栏只接受有界的 POSIX 相对路径', () => {
	assert.equal(safeRelative('UI/screens/a.rml'), 'UI/screens/a.rml');
	for (const bad of ['../a', '/tmp/a', 'C:/a', 'UI\\a', 'UI//a', 'UI/./a', '', 'UI/..\\a']) assert.equal(safeRelative(bad), null);
	assert.equal(isAllowedPrefix('UI/screens/a.rml'), true);
	assert.equal(isAllowedPrefix('Plugins/Folio/Source/foo.cpp'), false);
	assert.equal(isDocumentPath('UI/screens/a.rml'), true);
	assert.equal(isDocumentPath('Plugins/Folio/rcss/recipes/a.rml'), false);
	assert.equal(isAssetPath('UI/a.rml', 100), true);
	assert.equal(isAssetPath('UI/a.exe', 100), false);
	assert.equal(isAssetPath('UI/a.png', 7_000_000), false);
	assert.equal(normalizeRoot('C:/Demo/').endsWith('Demo'), true);
});
test('WASM 路径与文档根按 Folio Studio 口径映射', () => {
	assert.equal(wasmPathOf('UI/screens/a.rml'), '/project/UI/screens/a.rml');
	assert.equal(wasmPathOf('Plugins/Folio/rcss/lib/base.rcss'), '/folio/rcss/lib/base.rcss');
	assert.equal(wasmDocumentOf('UI/screens/a.rml', '/project'), '/project/UI/screens/a.rml');
	assert.equal(documentRootOf('UI/screens/a.rml'), '/project');
	assert.equal(ENGINE_SCRIPT.endsWith('dist/folio_engine.js'), true);
	assert.equal(ENGINE_WASM.endsWith('dist/folio_engine.wasm'), true);
});
test('新文档模板有设计尺寸、组件库与可聚焦元素', () => {
	const text = blankDocument('demo-screen', 960, 640);
	assert.match(text, /<meta name="folio-size" content="960x640"\/>/);
	assert.match(text, /<link type="text\/template" href="\/folio\/lib\/lib.rml"\/>/);
	assert.match(text, /tab-index="auto"/);
	assert.deepEqual(documentSize(text), { width: 960, height: 640 });
	assert.equal(newDocumentPath('demo-screen'), 'UI/screens/demo-screen.rml');
	assert.equal(documentName('../bad'), null);
});
const SAMPLE = [`<rml><head><!-- keep --><title>x</title></head>`,
`<body class="screen">`,
`\t<div id="panel" style="width: 100dp; height: 30dp">`,
`\t\t<div id="title" class="t-title">Hello</div>`,
`\t</div>`,
`</body></rml>`].join('\n');
test('RML 结构 id 映射到源元素，模板生成项不可编辑', () => {
	const doc = parseRml(SAMPLE);
	const tree = { id: '', tag: 'body', children: [{ id: '0', tag: 'div', children: [{ id: '0/0', tag: 'div', children: [] }] }, { id: '1', tag: 'div', children: [] }] };
	const map = mapTree(tree, doc.body);
	assert.equal(map.get('0')?.attributes[0].value, 'panel');
	assert.equal(map.get('0/0')?.attributes[0].value, 'title');
	assert.equal(map.get('1'), undefined);
});
test('布局写回只改选中声明，保留注释、缩进与其它文本', () => {
	const tree = { id: '', tag: 'body', children: [{ id: '0', tag: 'div', children: [{ id: '0/0', tag: 'div', children: [] }] }] };
	const next = layoutEdit(SAMPLE, tree, '0', { width: '160dp', height: '40dp' });
	assert.equal(next.changed, true);
	assert.match(next.text, /style="width: 160dp; height: 40dp"/);
	assert.equal(next.text.replace(/160dp|40dp/g, 'X'), SAMPLE.replace(/100dp|30dp/g, 'X'));
	assert.equal(layoutEdit(SAMPLE, tree, 'missing', { width: '160dp' }).changed, false);
	assert.equal(layoutEdit(SAMPLE, tree, '0', { color: 'red' }).changed, false);
});
test('新布局属性以最小插入写入，不重排标记', () => {
	const doc = parseRml(SAMPLE);
	const panel = mapTree({ id: '', tag: 'body', children: [{ id: '0', tag: 'div', children: [{ id: '0/0', tag: 'div', children: [] }] }] }, doc.body).get('0');
	const edit = setLayoutProperty(SAMPLE, panel, 'left', '24dp');
	assert.ok(edit);
	assert.match(applyLayoutEdits(SAMPLE, [edit]), /left: 24dp;/);
	assert.equal(applyLayoutEdits(SAMPLE, [{ from: -1, to: 0, text: 'x' }]), null);
});
