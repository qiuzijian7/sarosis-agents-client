/*
 * 守卫：会话产物自动入库回执是**聊天卡片**，点击跳知识库工作台，不开独立网页（2026-12-12）。
 * 跑法：node dsh-plugins/vssaros-kb/scripts/check-kb-session-archive-card.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import react from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const { window } = new JSDOM('<!doctype html><html lang="zh-CN"><div id="mount"></div></html>', { url: 'http://localhost/' });
const { document } = window;
const opened = [];
const events = [];
window.__vssarosOpenWorkbench = id => { opened.push(id); return true; };
window.addEventListener('vssaros:kb-session-archive-focus', ev => events.push(ev.detail));
for (const [key, value] of Object.entries({ window, document, navigator: window.navigator, sessionStorage: window.sessionStorage, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
	Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

let Component;
window.__ModuleLoader__ = {
	load: ({ factory }) => {
		const module = factory(name => name === 'react' ? react : (() => { throw new Error('unexpected require: ' + name); }));
		Component = module.__testArchiveTurnResult;
	},
};
new Function('window', source.replace('exports.install = install;', 'exports.__testArchiveTurnResult = ArchiveTurnResult; exports.install = install;'))(window);
assert.equal(typeof Component, 'function', '回执组件必须能从 client.js 导出');

const root = createRoot(document.getElementById('mount'));
const items = [
	{ status: 'archived', vaultId: 'vault-a', note: '知识库列表/会话交付/report--' + 'a'.repeat(64) + '.md' },
	{ status: 'archived', vaultId: 'vault-a', note: '知识库列表/会话交付/second.md', indexPending: true },
	{ status: 'skipped', reason: 'unsupported-format' },
];
await act(async () => root.render(react.createElement(Component, {
	turn: { turn: 7 },
	useProjection: key => key === 'vssaros-session-archive' ? { 7: items } : undefined,
})));

const container = document.querySelector('[data-kb-session-archive-result]');
assert.ok(container, '回执容器应在轮尾渲染');
const cards = [...container.querySelectorAll('[data-kb-session-archive-card]')];
assert.equal(cards.length, 2, '两条已入库各一张卡片');
assert.equal(container.querySelectorAll('a').length, 0, '不许再渲染 <a> 超链接');
assert.equal(container.querySelectorAll('[target=_blank]').length, 0, '不许再开新标签网页');
assert.match(source, /className: 'vssKbArchiveCard'/, '卡片样式类必须接线');
assert.match(source, /__vssarosOpenWorkbench\('vssaros\/kb'\)/, '点击必须走工作台入口');
assert.doesNotMatch(source.match(/function ArchiveTurnResult[\s\S]*?\n}/)?.[0] ?? '', /target: '_blank'/, '回执组件不许残留新窗口属性');
assert.equal(cards[0].tagName, 'BUTTON');
assert.match(cards[0].textContent, /已入库 · report/);
assert.match(cards[0].textContent, /打开/);
assert.match(cards[1].textContent, /索引待更新/);
assert.equal(cards[0].getAttribute('data-kb-session-archive-vault'), 'vault-a');
assert.match(container.textContent, /未归档 · 文件不符合归档范围/, '跳过/失败回执仍保留');

await act(async () => cards[0].click());
assert.deepEqual(opened, ['vssaros/kb'], '点击只打开知识库工作台');
assert.equal(events.length, 1, '已挂载工作台收到一次焦点事件');
assert.equal(events[0].vaultId, 'vault-a');
assert.equal(events[0].note, items[0].note);
const focus = JSON.parse(window.sessionStorage.getItem('vssaros.kb.session-archive.focus'));
assert.equal(focus.note, items[0].note, '未挂载时由一次性焦点键兜底');

await act(async () => root.unmount());

// ── 面板侧：焦点键 / 事件 ⇒ 切目标库 + 写 lastDoc + 挂载带 selectedPath 的视图 ──
assert.match(source, /const safeArchiveFocus =/, '面板必须有同一份路径校验');
assert.match(source, /KB_ARCHIVE_FOCUS_KEY/, '面板必须消费焦点键');
assert.match(source, /addEventListener\(KB_ARCHIVE_FOCUS_EVENT/, '已挂载工作台必须接焦点事件');
assert.match(source, /data\.selectedPath = focus\.note/, '首次挂载必须把目标笔记传给侧栏视图');
assert.match(source, /\/x\/kb\/api\/last-doc/, '必须走既有 lastDoc 通道打开对应笔记');
assert.match(source, /remountRef\.current\?\.\(focus\)/, '事件直达必须交给 remount 消费');
assert.match(source, /reportCurrentVault\(focus\.vaultId\)/, '必须切到目标库');

let Panel;
window.__ModuleLoader__ = {
	load: ({ factory }) => {
		const module = factory(name => name === 'react' ? react : (() => { throw new Error('unexpected require: ' + name); }));
		Panel = module.__testKbWorkbenchPanel;
	},
};
const calls = [];
window.__KB_SIDEVIEW_MOUNT__ = (el, data, actions) => { calls.push({ data, actions }); return () => {}; };
const viewData = { ok: true, data: { vaults: [{ id: 'vault-a', dir: 'E:/vault-a' }], activeVaultId: 'vault-a', tree: [], library: [], noteCount: 0 } };
const fetchStub = async (url, init) => {
	if (url.startsWith('/x/kb/api/view-data')) { return { ok: true, json: async () => viewData }; }
	if (url === '/x/kb/api/last-doc') { calls.push({ lastDoc: JSON.parse(init.body).lastDoc }); return { ok: true, json: async () => ({}) }; }
	if (url === '/x/kb/api/active-dir') { calls.push({ activeVault: JSON.parse(init.body).vaultId }); return { ok: true, json: async () => ({ ok: true, vaultId: 'vault-a' }) }; }
	return { ok: true, json: async () => ({}) };
};
Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: fetchStub });
new Function('window', source.replace('exports.install = install;', 'exports.__testKbWorkbenchPanel = KbWorkbenchPanel; exports.install = install;'))(window);
assert.equal(typeof Panel, 'function', '工作台面板必须能导出');
window.sessionStorage.setItem('vssaros.kb.session-archive.focus', JSON.stringify({ vaultId: 'vault-a', note: '知识库列表/会话交付/report.md' }));
const panelRoot = createRoot(document.createElement('div'));
await act(async () => panelRoot.render(react.createElement(Panel, {})));
await act(async () => { await Promise.resolve(); await Promise.resolve(); });
const mounted = calls.find(c => c.data);
assert.ok(mounted, '面板首次挂载应真调 __KB_SIDEVIEW_MOUNT__');
assert.equal(mounted.data.selectedPath, '知识库列表/会话交付/report.md', '挂载数据带目标笔记');
assert.deepEqual(calls.find(c => c.activeVault), { activeVault: 'vault-a' }, '切到目标库');
assert.deepEqual(calls.find(c => c.lastDoc)?.lastDoc, { path: '知识库列表/会话交付/report.md', title: 'report.md' }, 'lastDoc 指向目标笔记');
assert.equal(window.sessionStorage.getItem('vssaros.kb.session-archive.focus'), null, '焦点键只消费一次');
await act(async () => panelRoot.unmount());
window.close();
console.log('✓ 入库回执：聊天卡片 + 工作台跳转 + 焦点键（5 组断言）');