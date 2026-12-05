/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true });
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { act, createElement: el } = React;

function load(name) {
	let definition;
	window.__ModuleLoader__ = { load: value => { definition = value; } };
	const source = readFileSync(new URL('../lib/client.' + name + '.js', import.meta.url), 'utf8');
	new Function('window', 'document', 'console', source)(window, document, { info() {}, warn() {} });
	return definition.factory(id => {
		assert.equal(id, 'react');
		return React;
	});
}

const createProject = load('createProject');
const workspace = load('workspace');
const workspaces = load('workspaces');

function observable(value) {
	const listeners = new Set();
	return {
		getSnapshot: () => value,
		subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
		publish: next => { value = next; for (const listener of listeners) { listener(); } },
		count: () => listeners.size,
	};
}
const rootFolder = (path, name, isPrimary = false) => ({ path, name, isPrimary });
const project = (overrides = {}) => ({
	id: 'host-project:' + 'a'.repeat(64), name: 'Managed project', revision: 'b'.repeat(64),
	codeWorkspacePath: 'C:/Projects/managed.code-workspace',
	roots: [rootFolder('C:/src/one', 'One', true), rootFolder('C:/src/two', 'Two')],
	...overrides,
});
const jsonResponse = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });
const stamp = '[data-vssaros-create-project]';
const add = '[data-vssaros-create-project-add]';
const nameField = '[data-vssaros-create-project-name]';
const submit = '[data-vssaros-create-project-submit]';
const chip = '[data-vssaros-context-chip]';

test.after(() => dom.window.close());

async function mount(t, { managed = [], ide = [], items = [], sessions = {}, pinned = [], scope, orderMap, bridge = {}, all = true, hero = false, fetch } = {}) {
	localStorage.clear();
	if (orderMap) { localStorage.setItem('vssaros.chatSurface.sessionOrder.v1', JSON.stringify(orderMap)); }
	document.documentElement.dataset.vssarosWorkspaces = JSON.stringify(ide);
	const restoreFetch = globalThis.fetch;
	const requests = [];
	const navigation = [];
	let refreshes = 0;
	globalThis.fetch = async (url, init) => {
		const body = init?.body ? JSON.parse(init.body) : null;
		requests.push({ url, method: init?.method, body });
		return fetch ? fetch(url, body) : jsonResponse({ ok: true, project: project() });
	};
	const effects = [];
	const components = new Map();
	const shell = { bridge, state: { officialSessionRow: ({ row, decorations }) => el('div', { 'data-test-session': row.id }, decorations) }, projectWorkspaces: observable(managed), projectDialog: {} };
	const hostWorkspaces = { list: observable({ items, pinnedSessionIds: pinned }), refresh: () => { refreshes += 1; } };
	const hostSessions = { list: observable({ byId: sessions }), search: async () => ({ items: [] }) };
	const ctx = {
		get: id => ({ workspaces: hostWorkspaces, sessions: hostSessions }[id]),
		sessions: hostSessions,
		uiWorkspace: {
			openSession: id => { navigation.push(id); },
			openWorkspaceSession: id => { navigation.push(id); },
		},
		effect: fn => { effects.push(fn()); },
		slots: {
			inject: (_, fn) => fn(),
			register: ({ id }, component) => { components.set(id, component); return () => components.delete(id); },
		},
	};
	if (scope) {
		const service = {
			state: scope.state,
			getSnapshot: () => scope, subscribe: () => () => {}, dockedSessionOf: () => null,
			workspaceVisible: () => true, sessionVisible: () => true,
		};
		ctx.inject = (_keys, fn) => fn({ desktopWorkbenches: service, effect: ctx.effect });
	}
	createProject.install(ctx, shell);
	if (all) { workspace.install(ctx, shell); workspaces.install(ctx, shell); }
	const container = document.body.appendChild(document.createElement('main'));
	const main = createRoot(container);
	t.after(async () => {
		await act(() => main.unmount());
		assert.equal(shell.projectWorkspaces.count(), 0, 'both subscriptions are disposed on unmount');
		for (const dispose of effects.reverse()) { dispose?.(); }
		container.remove();
		globalThis.fetch = restoreFetch;
	});
	assert.ok(components.has('vssaros-create-project'), shell.state.createProjectError);
	if (all) {
		assert.ok(components.has('vssaros-context-entry'), shell.state.error);
		assert.ok(components.has('vssaros-workspaces'), shell.state.workspacesError);
	}
	function Hero() {
		const [open, setOpen] = React.useState(false);
		const [selectedId, setSelectedId] = React.useState('old-workspace');
		const anchorRef = React.useRef(null);
		const snapshot = React.useSyncExternalStore(hostWorkspaces.list.subscribe, hostWorkspaces.list.getSnapshot);
		const title = snapshot.items.find(row => row.workspaceId === selectedId)?.title ?? selectedId;
		return el(React.Fragment, null,
			el('button', { ref: anchorRef, 'data-test-hero-chip': '', 'aria-haspopup': 'menu', onClick: () => setOpen(!open) },
				el('svg'), el('span', null, title), el('svg')),
			el('button', { 'data-test-other-workspace': '', onClick: () => setSelectedId('other-workspace') }),
			el(components.get('vssaros-context-entry-hero'), {
				anchorRef, open, selectedId, onClose: () => setOpen(false),
				onPick: id => { navigation.push(id); setSelectedId(id); setOpen(false); },
			}));
	}
	await act(() => main.render(el(React.Fragment, null,
		el(components.get('vssaros-create-project')),
		all ? (hero ? el(Hero) : el(components.get('vssaros-context-entry'), { sessionId: 'current' })) : null,
		all ? el(components.get('vssaros-workspaces')) : null)));
	const find = selector => container.querySelector(selector);
	const click = async selector => {
		const target = find(selector);
		assert.ok(target, 'missing ' + selector);
		await act(async () => {
			if (hero) { target.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); }
			target.click();
		});
	};
	const openCreate = () => act(async () => { window.dispatchEvent(new window.CustomEvent('vssaros:open-create-project')); });
	const fill = async (selector, value) => {
		const target = find(selector);
		await act(async () => {
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(target, value);
			target.dispatchEvent(new window.Event('input', { bubbles: true }));
		});
	};
	const edit = async id => {
		await click('[data-vssaros-ws-row-actions="' + id + '"]');
		await click('[data-act="edit-ws"]');
	};
	return { shell, requests, navigation, find, click, edit, openCreate, fill, container, hostWorkspaces, refreshes: () => refreshes };
}

test('bridge picker works, but create waits for confirmed Host success even if the old bridge can ACK', async t => {
	const record = project();
	let oldWrites = 0;
	let prove;
	const f = await mount(t, {
		all: false,
		bridge: { pickProjectFolders: () => record.roots.map(r => r.path), createProjectWorkspace: () => { oldWrites += 1; return true; } },
		fetch: () => new Promise(resolve => { prove = resolve; }),
	});
	await f.openCreate();
	await f.fill(nameField, ' ' + record.name + ' ');
	await f.click(add);
	await f.click(submit);
	assert.deepEqual(f.requests, [{ url: '/x/chat-surface/api/projects', method: 'POST', body: { name: record.name, folders: record.roots.map(r => r.path) } }]);
	assert.equal(oldWrites, 0);
	assert.equal(f.find(submit).disabled, true);
	assert.ok(f.find(stamp));
	await act(() => prove(jsonResponse({ ok: true, project: record })));
	assert.equal(f.find(stamp), null);
	assert.deepEqual(f.shell.projectWorkspaces.getSnapshot(), []);
	assert.deepEqual(f.navigation, []);
});

test('old Host ACK and Host failure keep the draft visible for retry', async t => {
	const record = project();
	let next = jsonResponse({ ok: true });
	const f = await mount(t, { all: false, bridge: { pickProjectFolders: () => [record.roots[0].path] }, fetch: () => next });
	await f.openCreate();
	await f.fill(nameField, record.name);
	await f.click(add);
	await f.click(submit);
	assert.ok(f.find(stamp), 'legacy success without project must not close the dialog');
	assert.match(f.find(stamp).textContent, /未确认/);
	next = jsonResponse({ ok: false, error: 'registry unavailable' }, 503);
	await f.click(submit);
	assert.match(f.find(stamp).textContent, /registry unavailable/);
	assert.equal(f.find(nameField).value, record.name);
	assert.equal(f.find(submit).disabled, false);
});

test('Hero chip displays the selected project name, tracks changes, and keeps standalone titles', async t => {
	const primary = rootFolder('/repo/utils', 'utils', true);
	const other = rootFolder('/repo/tools', 'tools', true);
	const first = project({ name: 'test3', roots: [primary] });
	const second = project({ id: 'other-project', name: 'test4', codeWorkspacePath: '/projects/other.code-workspace', roots: [other] });
	const f = await mount(t, { hero: true, managed: [first, second], items: [
		{ workspaceId: 'old-workspace', path: primary.path, title: 'utils' },
		{ workspaceId: 'other-workspace', path: other.path, title: 'tools' },
	] });
	const label = () => f.find('[data-test-hero-chip] > span').textContent;
	assert.equal(label(), 'test3');
	await f.click('[data-test-other-workspace]');
	assert.equal(label(), 'test4');
	const rows = f.hostWorkspaces.list.getSnapshot().items;
	await act(() => f.hostWorkspaces.list.publish({ items: [rows[0], { ...rows[1], title: 'official updated directory title' }] }));
	assert.equal(label(), 'test4', 'an official title refresh must not replace the project label');
	await act(() => f.shell.projectWorkspaces.publish([first, { ...second, name: 'test4 renamed' }]));
	assert.equal(label(), 'test4 renamed');
	await act(() => f.shell.projectWorkspaces.publish([first]));
	assert.equal(label(), 'official updated directory title');
	assert.deepEqual(f.navigation, []);
});

test('Hero creation selects the primary directory once its official workspace row arrives', async t => {
	const record = project();
	const old = { workspaceId: 'old-workspace', path: '/old', sessionIds: [] };
	const f = await mount(t, { hero: true, items: [old], bridge: { pickProjectFolders: () => record.roots.map(r => r.path) } });
	await f.click('[data-test-hero-chip]');
	await f.click('[data-vssaros-context-add-top]');
	await f.fill(nameField, record.name);
	await f.click(add);
	await f.click(submit);
	assert.equal(f.find(stamp), null);
	assert.equal(f.find('[data-test-hero-chip]').textContent, old.workspaceId);
	assert.deepEqual(f.navigation, [], 'the dialog receipt is not a directory ID');
	await act(() => f.hostWorkspaces.list.publish({ items: [old, { workspaceId: 'secondary', path: record.roots[1].path }] }));
	assert.deepEqual(f.navigation, [], 'a secondary root cannot claim the selection');
	const primary = { workspaceId: 'new-primary', path: 'c:\\src\\ONE\\' };
	await act(() => f.hostWorkspaces.list.publish({ items: [old, primary] }));
	assert.equal(f.find('[data-test-hero-chip]').textContent, primary.workspaceId);
	await act(() => f.hostWorkspaces.list.publish({ items: [old, primary] }));
	assert.deepEqual(f.navigation, [primary.workspaceId]);
});

test('Hero creation failure keeps the prior selection even if a root was registered', async t => {
	const record = project();
	const f = await mount(t, { hero: true, bridge: { pickProjectFolders: () => record.roots.map(r => r.path) },
		fetch: () => jsonResponse({ ok: false, error: 'failed to register second root' }, 422) });
	await f.click('[data-test-hero-chip]');
	await f.click('[data-vssaros-context-add-top]');
	await f.fill(nameField, record.name);
	await f.click(add);
	await f.click(submit);
	await act(() => f.hostWorkspaces.list.publish({ items: [{ workspaceId: 'partial-root', path: record.roots[0].path }] }));
	assert.match(f.find(stamp).textContent, /failed to register second root/);
	assert.equal(f.find('[data-test-hero-chip]').textContent, 'old-workspace');
	assert.deepEqual(f.navigation, []);
});

test('canceling the native folder picker does not open a fallback picker', async t => {
	let picks = 0;
	const f = await mount(t, { all: false, bridge: { pickProjectFolders: () => { picks += 1; return null; } } });
	await f.openCreate();
	await f.click(add);
	assert.equal(picks, 1);
	assert.deepEqual(f.requests, []);
	assert.equal(f.find('[data-vssaros-create-project-folder]'), null);
});

test('absolute filesystem roots keep their separators and Linux case when creating a project', async t => {
	const record = project();
	const folders = ['C:/', '/', '/src/One', '/src/one'];
	const f = await mount(t, { all: false, bridge: { pickProjectFolders: () => folders } });
	await f.openCreate();
	await f.fill(nameField, record.name);
	await f.click(add);
	await f.click(submit);
	assert.deepEqual(f.requests[0].body.folders, folders);
});

test('one shared project update refreshes sidebar and picker without opening menus or navigating', async t => {
	const record = project();
	const duplicateIde = { id: 'ide-duplicate', name: 'Stale IDE name', roots: [record.roots[0]], codeWorkspacePath: 'c:/projects/MANAGED.code-workspace' };
	const sameNameAndRoot = { id: 'ide-distinct', name: record.name, roots: [record.roots[0]], codeWorkspacePath: 'C:/Projects/other.code-workspace' };
	const f = await mount(t, { ide: [duplicateIde, sameNameAndRoot], items: [{ workspaceId: 'dir', title: 'One (directory)', path: record.roots[0].path, sessionIds: ['current'] }], sessions: { current: { cwd: record.roots[0].path } } });
	assert.equal(f.find(chip).getAttribute('aria-expanded'), 'false');
	assert.equal(f.find('[data-vssaros-context-panel]'), null);
	await act(() => f.shell.projectWorkspaces.publish([record]));
	assert.equal(f.shell.projectWorkspaces.count(), 2, 'both live surfaces subscribe');
	assert.equal(f.find(chip).getAttribute('aria-expanded'), 'false');
	assert.match(f.find(chip).textContent, /Managed project/);
	assert.match(f.find('[data-row-key="workspace:ide-duplicate"]').textContent, /Managed project/);
	assert.ok(f.find('[data-row-key="workspace:ide-distinct"]'), 'different file with same name and roots survives');
	assert.equal(f.find('[data-row-key="workspace:' + record.id + '"]'), null, 'matching code-workspace file has only one row');
	await f.click(chip);
	assert.match(f.find('[data-vssaros-context-item="workspace:dir"]').textContent, /One · Two/);
	assert.ok(f.find('[data-vssaros-context-item="workspace:ide:ide-distinct"]'));
	const fresh = project({ id: 'host-project:' + 'c'.repeat(64), name: 'Standalone new project', codeWorkspacePath: 'C:/Projects/fresh.code-workspace', roots: [rootFolder('C:/src/fresh', 'Fresh', true)] });
	await act(() => f.shell.projectWorkspaces.publish([record, fresh]));
	assert.ok(f.find('[data-row-key="workspace:' + fresh.id + '"]'));
	assert.ok(f.find('[data-vssaros-context-item="workspace:ide:' + fresh.id + '"]'));
	assert.deepEqual(f.navigation, []);
});

test('editing a merged, workbench-filtered row sends stable identity and all owned roots', async t => {
	const record = project();
	const ide = [{ id: 'ide-duplicate', name: record.name, roots: record.roots, codeWorkspacePath: record.codeWorkspacePath }];
	const f = await mount(t, {
		managed: [record], ide, items: [{ workspaceId: 'visible', path: record.roots[0].path, sessionIds: ['visible-session'] }],
		sessions: { 'visible-session': { title: 'Visible session' } },
		scope: { active: 'active', workbenches: [{ id: 'active', title: 'Active' }], state: { hiddenWorkspaces: {}, sessionBindings: { 'visible-session': 'active' } } },
		bridge: { pickProjectFolders: () => ['C:/src/three'], createProjectWorkspace: () => assert.fail('must not update through old bridge') },
		fetch: () => jsonResponse({ ok: false, error: 'revision changed' }, 409),
	});
	assert.equal(f.find('[data-vssaros-ws-roots-chip="ide-duplicate"]'), null, 'workbench display sees only one root');
	await f.edit('ide-duplicate');
	assert.equal(f.container.querySelectorAll('[data-vssaros-create-project-folder]').length, 2);
	await f.click(add);
	await f.click(submit);
	assert.deepEqual(f.requests[0].body, { name: record.name, folders: ['C:/src/one', 'C:/src/two', 'C:/src/three'], projectId: record.id, revision: record.revision });
	assert.match(f.find(stamp).textContent, /revision changed/);
});

test('IDE-only row and untrusted edit event cannot submit an unmanaged edit by name', async t => {
	const record = project();
	const f = await mount(t, { ide: [{ id: 'ide-only', name: record.name, roots: record.roots, codeWorkspacePath: 'C:/Projects/different.code-workspace' }] });
	await f.edit('ide-only');
	assert.equal(f.find(stamp), null);
	assert.match(f.container.textContent, /请在 VsSaros IDE 中编辑/);
	await act(() => window.dispatchEvent(new window.CustomEvent('vssaros:open-edit-workspace', { detail: { name: record.name, folders: record.roots.map(r => r.path) } })));
	if (f.find(stamp)) { await f.click(submit); }
	assert.deepEqual(f.requests, []);
});

test('obsolete diagnostic creation event does not call a client refresh', async t => {
	const f = await mount(t);
	await act(() => window.dispatchEvent(new window.CustomEvent('vssaros:create-project-created')));
	assert.equal(f.refreshes(), 0);
});

test('pinned zone stays above the sidebar tabs and survives switching to Bots', async t => {
	const record = project();
	const f = await mount(t, {
		ide: [{ id: 'saved-group', name: 'Old label', roots: record.roots, codeWorkspacePath: record.codeWorkspacePath }],
		items: [{ workspaceId: 'one', path: record.roots[0].path, sessionIds: ['pinned', 'recent'] }],
		sessions: { pinned: { title: 'A pinned session', updatedAt: 2 }, recent: { title: 'B most recent session', updatedAt: 3 } },
		pinned: ['pinned'],
	});
	const zone = f.find('[data-vssaros-pinned-zone]');
	const tabs = f.find('[data-vssaros-sidebar-tabs]');
	assert.ok(zone && tabs, '置顶区与会话/Bots 页签条都要渲染');
	assert.ok(zone.compareDocumentPosition(tabs) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, '置顶区必须在页签条上方');
	assert.equal(zone.closest('[data-vssaros-session-list]'), null, '置顶区不许再嵌在会话列表的滚动容器里');
	assert.equal(zone.querySelectorAll('[data-test-session="pinned"]').length, 1, '置顶会话只出现一次');
	await f.click('[data-vssaros-sidebar-tab="bots"]');
	assert.equal(f.find('[data-vssaros-sidebar-tab="bots"]').getAttribute('aria-selected'), 'true');
	assert.equal(f.find('[data-vssaros-pinned-zone] [data-test-session="pinned"]').textContent.includes('A pinned session') || f.find('[data-vssaros-pinned-zone]').textContent.includes('📌'), true, '切到 Bots 后固定置顶区仍显示');
	await f.click('[data-vssaros-sidebar-tab="sessions"]');
	assert.ok(f.find('[data-vssaros-pinned-zone]'), '切回会话页签后置顶区仍显示');
});

test('live managed metadata keeps session pins, manual order, and search joined to the original group', async t => {
	const record = project();
	const f = await mount(t, {
		ide: [{ id: 'saved-group', name: 'Old label', roots: record.roots, codeWorkspacePath: record.codeWorkspacePath }],
		items: [{ workspaceId: 'one', path: record.roots[0].path, sessionIds: ['pinned', 'recent', 'manual-first'] }],
		sessions: { pinned: { title: 'A pinned session', updatedAt: 2 }, recent: { title: 'B most recent session', updatedAt: 3 }, 'manual-first': { title: 'C manually first', updatedAt: 1 } },
		pinned: ['pinned'], orderMap: { 'rec:saved-group': ['manual-first', 'recent'] },
	});
	const order = () => [...f.container.querySelectorAll('[data-test-session]')].map(node => node.dataset.testSession);
	assert.deepEqual(order(), ['pinned', 'manual-first', 'recent']);
	await act(() => f.shell.projectWorkspaces.publish([record]));
	assert.deepEqual(order(), ['pinned', 'manual-first', 'recent']);
	assert.equal(f.find('[data-vssaros-pinned-zone] [data-test-session="pinned"] [title="Managed project"]').textContent, record.name);
	await f.click('[data-vssaros-view-button]');
	await f.click('[data-vssaros-view-choice="updated"]');
	assert.deepEqual(order(), ['pinned', 'recent', 'manual-first']);
	await f.click('button[aria-label="搜索工作区 / 会话"]');
	await f.fill('input[aria-label="搜索工作区 / 会话"]', record.name);
	assert.equal(f.find('[data-vssaros-pinned-zone]'), null);
	assert.deepEqual(order(), ['recent', 'pinned', 'manual-first']);
	assert.deepEqual(f.navigation, []);
});

