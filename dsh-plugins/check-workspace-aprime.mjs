// 工作区下拉「纯净列表」的**真 DOM 行为守卫**（2026-12-01，按 mockup 落地）
// 跑法：node dsh-plugins/check-workspace-aprime.mjs
// 用 jsdom + 真 React 装载 client.workspace.js，覆盖：
//   ① 顶部工具行（搜索 + ＋添加工作区）  ② 工作区行 = 一行一组、点整行直接切换
//   ③ 多文件夹只读徽标 + 文件夹名摘要    ④ 旧 A′ 的切根 tip / cwd / 主根 / 切换按钮全不出现
//   ⑤ 点当前行不白跑 session.start（skip-current）
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>',
	{ url: 'http://localhost/', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Event = dom.window.Event;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const React = (await import('react')).default;
const { createRoot } = await import('react-dom/client');
const act = React.act;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const src = readFileSync(new URL('./vssaros-chat-surface/lib/client.workspace.js', import.meta.url), 'utf8');
let captured = null;
dom.window.__ModuleLoader__ = { load: (m) => { captured = m; } };
const requireFn = (s) => { if (s === 'react') { return React; } throw new Error('unexpected require ' + s); };
const module_ = { exports: {} };
new Function('window', 'document', 'require', 'module', 'exports', src + '\nreturn module.exports;')(
	dom.window, dom.window.document, requireFn, module_, module_.exports);
const mod = captured.factory(requireFn);

const results = [];
const ck = (name, cond, extra) => { results.push({ name, ok: !!cond, extra: cond ? '' : (extra || '') }); };
const q = (s) => document.querySelector(s);
const qa = (s) => [...document.querySelectorAll(s)];

document.documentElement.dataset.vssarosWorktrees = JSON.stringify([]);
document.documentElement.dataset.vssarosWorkspaces = JSON.stringify([
	{ id: 'ide-1', name: 'proj', roots: [
		{ path: '/repo/main', name: 'main', isPrimary: true },
		{ path: '/repo/pkg-b', name: 'pkg-b', isPrimary: false },
		{ path: '/repo/pkg-c', name: 'pkg-c', isPrimary: false },
	] },
	{ id: 'ide-2', name: 'other', roots: [{ path: '/repo/other', name: 'other', isPrimary: true }] },
]);

const snapshot = { items: [
	{ workspaceId: 'w1', path: '/repo/main', title: 'main', sessionIds: ['s-a'] },
	{ workspaceId: 'w2', path: '/repo/pkg-b', title: 'pkg-b', sessionIds: [] },
	{ workspaceId: 'w3', path: '/repo/pkg-c', title: 'pkg-c', sessionIds: [] },
	{ workspaceId: 'w4', path: '/repo/other', title: 'other', sessionIds: [] },
] };
const switches = [];
const regs = [];
// 会话 cwd 命中 ide-1 的主根 ⇒ 面板里恰好一行标「当前」。
const currentCwd = '/repo/main';
const ctx = {
	get: (name) => {
		if (name === 'workspaces') {
			return { list: { getSnapshot: () => snapshot, subscribe: () => () => {} },
				create: () => Promise.resolve(), delete: () => Promise.resolve() };
		}
		if (name === 'sessions') {
			return { list: { getSnapshot: () => ({ byId: { 's-a': { cwd: currentCwd } } }), subscribe: () => () => {} } };
		}
		return undefined;
	},
	uiWorkspace: { openWorkspace: () => Promise.resolve(), pickDirectory: () => Promise.resolve(null) },
	slots: { inject: (_slot, fn) => fn(), register: (spec, comp) => { regs.push({ spec, comp }); return () => {}; } },
};
const shell = {
	state: { sessionId: 's-a' },
	bridge: { switchWorktree: (p) => { switches.push(p); return Promise.resolve(); }, notify: () => {} },
	menus: { closeOthers: () => {}, register: () => () => {} },
	fitMenu: () => ({}),
	heroWorktreeChip: null,
};
mod.install(ctx, shell);
const entry = regs.find((r) => r.spec && r.spec.id === 'vssaros-context-entry');
ck('注册了 header 工作区入口', !!entry && typeof entry.comp === 'function');

const host = document.getElementById('root');
const root = createRoot(host);
await act(async () => { root.render(React.createElement(entry.comp, { sessionId: 's-a' })); await tick(20); });
const chip = q('[data-vssaros-context-chip]');
ck('chip 渲染出来', !!chip);
if (chip) {
	await act(async () => { chip.click(); await tick(30); });
}

// ① 顶部工具行 + 纯净列表结构
const panel = q('[data-vssaros-context-panel]');
ck('面板渲染出来', !!panel);
const top = q('[data-vssaros-context-top]');
ck('顶部工具行存在', !!top);
ck('＋ 添加工作区 置顶', !!top && !!top.querySelector('[data-vssaros-context-add-top]'));
const search = q('[data-vssaros-context-search]');
ck('搜索框措辞随新框架改为「文件夹」', !!search && search.getAttribute('placeholder') === '搜索工作区或文件夹',
	search ? String(search.getAttribute('placeholder')) : 'no search');
ck('顶部不再有常驻「当前会话」栏', !!panel && !/当前会话/.test(panel.textContent || ''));

// ② 一行 = 一个工作区；根行、tip、切根 UI 全不出现
const rows = qa('[data-vssaros-context-item]');
const wsRows = rows.filter((r) => String(r.getAttribute('data-vssaros-context-item')).indexOf('workspace:') === 0);
const rootRows = rows.filter((r) => String(r.getAttribute('data-vssaros-context-item')).indexOf('root:') === 0);
ck('工作区行 = 2 行（3 根合成一组 + 单根一组）', wsRows.length === 2, 'rows=' + wsRows.length);
ck('下拉框不再平铺根行', rootRows.length === 0, 'rootRows=' + rootRows.length);
ck('tip 已整块删除', qa('[data-vssaros-wt-tip]').length === 0);
ck('根级「切换」按钮已删除', qa('[data-vssaros-wt-tip-switch]').length === 0);
ck('主命令「在此根新建会话」已删除', !q('[data-vssaros-context-detail-action]'));
const text = panel ? panel.textContent || '' : '';
for (const banned of ['当前根', 'cwd =', '主根', '关联根', '单根 · 无需切换', '在此根新建会话', '＋ 文件夹', '＋ 添加文件夹', '切换当前根']) {
	ck('面板不含「' + banned + '」', text.indexOf(banned) < 0, text.slice(0, 160));
}
ck('底部键位提示改为「↵ 打开工作区」', /↵ 打开工作区/.test(text));
ck('多文件夹工作区展示只读「N 个文件夹」徽标', /3 个文件夹/.test(text), text.slice(0, 160));
ck('多文件夹行给出平级的源文件夹名摘要', /main · pkg-b · pkg-c/.test(text), text.slice(0, 220));
const currentRow = wsRows.find((r) => /当前/.test(r.textContent || ''));
ck('恰好一行标「当前」', !!currentRow && wsRows.filter((r) => /当前/.test(r.textContent || '')).length === 1,
	'cur=' + (currentRow ? currentRow.getAttribute('data-vssaros-context-item') : 'none'));

// ③ 点非当前工作区行 ⇒ 直接经宿主切换（不再需要展开 tip / 点主命令）
const otherRow = wsRows.find((r) => r !== currentRow);
ck('存在可切换的其它工作区行', !!otherRow);
if (otherRow) {
	await act(async () => { otherRow.click(); await tick(30); });
}
ck('点整行直接调 bridge.switchWorktree(该组主根)', switches.length === 1 && switches[0] === '/repo/other',
	'switches=' + switches.join('|'));

// ④ 重新打开面板，点当前行 ⇒ 不白跑 session.start
if (!q('[data-vssaros-context-panel]')) {
	const chip2 = q('[data-vssaros-context-chip]');
	if (chip2) { await act(async () => { chip2.click(); await tick(30); }); }
}
const cur2 = qa('[data-vssaros-context-item^="workspace:"]').find((r) => /当前/.test(r.textContent || ''));
ck('重开面板后当前行仍在', !!cur2);
if (cur2) { await act(async () => { cur2.click(); await tick(30); }); }
ck('点当前行不产生新的切换请求', switches.length === 1, 'switches=' + switches.join('|'));

// ⑤ 陈旧工作台归属：sessionBindings 仍绑着 owner，但工作台没打开（active=null / available=false）
//    ⇒ 不许把整行点击带进必然抛「请先打开可用的工作台」的 switchWorkspaceForAssistant。
const switches2 = [];
const assistantCalls = [];
const staleService = {
	active: null,
	state: { sessionBindings: { 's-a': 'vssaros/stale' } },
	subscribe: () => () => {},
	docksConversation: () => true,
	dockedSessionOf: () => 's-a',
	available: () => false,
	workspaceVisible: () => true,
	switchWorkspaceForAssistant: (o, w) => {
		assistantCalls.push([o, w]);
		return Promise.reject(new Error('请先打开可用的工作台。'));
	},
};
const ctx2 = {
	...ctx,
	inject: (_names, fn) => fn({ desktopWorkbenches: staleService, effect: (effect) => effect() }),
};
const shell2 = {
	...shell,
	state: { sessionId: 's-a' },
	bridge: { ...shell.bridge, switchWorktree: (p) => { switches2.push(p); return Promise.resolve(); } },
};
const regCount = regs.length;
mod.install(ctx2, shell2);
const entry2 = regs.slice(regCount).find((r) => r.spec && r.spec.id === 'vssaros-context-entry');
ck('陈旧工作台归属场景也能注册入口', !!entry2 && typeof entry2.comp === 'function');
const host2 = document.createElement('div');
document.body.appendChild(host2);
const root2 = createRoot(host2);
let stalePanelText = '';
if (entry2) {
	await act(async () => { root2.render(React.createElement(entry2.comp, { sessionId: 's-a' })); await tick(20); });
	const chip2b = host2.querySelector('[data-vssaros-context-chip]');
	if (chip2b) { await act(async () => { chip2b.click(); await tick(30); }); }
	stalePanelText = host2.textContent || '';
	const rows2 = [...host2.querySelectorAll('[data-vssaros-context-item^="workspace:"]')];
	const other2 = rows2.find((r) => !/当前/.test(r.textContent || ''));
	ck('陈旧工作台归属场景仍渲染出可切换的其它工作区行', !!other2);
	if (other2) { await act(async () => { other2.click(); await tick(40); }); }
}
ck('陈旧 owner 仍保留多根归组（N 个文件夹徽标 + 文件夹名摘要）',
	/3 个文件夹/.test(stalePanelText) && /main · pkg-b · pkg-c/.test(stalePanelText),
	stalePanelText.slice(0, 220));
ck('陈旧 owner 不进 switchWorkspaceForAssistant', assistantCalls.length === 0, 'calls=' + assistantCalls.length);
ck('陈旧 owner 回落普通会话切换', switches2.length === 1 && switches2[0] === '/repo/other',
	'switches2=' + switches2.join('|'));
ck('没有「请先打开可用的工作台」失败提示', !/请先打开可用的工作台|助手工作区切换失败/.test(host2.textContent || ''),
	(host2.textContent || '').slice(-160));
await act(async () => { root2.unmount(); await tick(10); });
await act(async () => { root.unmount(); await tick(10); });
const failed = results.filter((r) => !r.ok);
for (const r of results) { console.log((r.ok ? '  OK  ' : '  FAIL') + '  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
console.log(failed.length ? `\n${failed.length} 项失败` : `\n全部 ${results.length} 项通过`);
process.exit(failed.length ? 1 : 0);
