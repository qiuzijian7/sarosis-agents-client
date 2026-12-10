/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../lib/client.openInAppMenu.js', import.meta.url), 'utf8');
const menuMarkup = '<div role="menu" data-contextual><div role="presentation"><div><button role="menuitem"><span><img src="/open-in-app/icon/explorer"></span><span>Explorer</span></button></div></div></div>';

function fixture({ projects = [], windows = {}, projections = {}, bridge = {} } = {}) {
	const dom = new JSDOM('<!doctype html><body>');
	const { window } = dom;
	const { document } = window;
	document.documentElement.dataset.vssarosWorkspaces = JSON.stringify(windows.records || []);
	const calls = [];
	const notices = [];
	const dispose = [];
	let target = null;
	window.vssarosDsh = {
		openSessionWorkspace: (...args) => { calls.push(args); return Promise.resolve(); },
		focusIde: () => calls.push(['untargeted focus']),
		...bridge,
	};
	const service = { contextMenus: {
		active: { getSnapshot: () => target },
		close: () => { target = null; },
		notify: message => notices.push(message),
	} };
	let definition;
	window.__ModuleLoader__ = { load: value => { definition = value; } };
	new Function('window', 'document', 'MutationObserver', 'KeyboardEvent', 'btoa', source)(
		window, document, window.MutationObserver, window.KeyboardEvent, window.btoa.bind(window),
	);
	const context = {
		...service,
		inject: (_services, apply) => apply(context),
		effect: fn => { dispose.push(fn()); },
		get: name => name === 'sessions' ? { list: { getSnapshot: () => ({
			byId: { a: { cwd: 'F:/project/client' }, b: { cwd: 'G:/standalone' } },
			projectionsBySession: projections,
		}) } } : undefined,
	};
	definition.factory().install(context, {
		state: { sessionId: 'b' }, bridge: window.vssarosDsh,
		projectWorkspaces: { getSnapshot: () => projects, subscribe: () => () => {} },
	});
	return {
		calls, notices,
		async show(sessionId, kind = 'sessionHeader', markup = menuMarkup) {
			target = { kind, value: { sessionId } };
			document.body.innerHTML = markup;
			await Promise.resolve();
			return document.querySelector('[data-vssaros-open-in-app-vs] button');
		},
		close() { for (const fn of dispose) { fn?.(); } window.close(); },
	};
}

const project = { codeWorkspacePath: 'F:/projects/Project.code-workspace', roots: [{ path: 'f:\\PROJECT\\client\\' }, { path: 'F:/project/server' }] };

test('opens the captured header session project, then the next session folder', async () => {
	const f = fixture({ projects: [project], windows: { records: [{ ...project, id: 'imported' }] } });
	try {
		(await f.show('a')).click();
		(await f.show('b')).click();
		assert.deepEqual(f.calls, [[project.codeWorkspacePath, 'workspace'], ['G:/standalone', 'folder']]);
	} finally { f.close(); }
});

test('opens the projected checkout rather than the base project for a worktree', async () => {
	const f = fixture({ projects: [project], projections: { a: { values: { workingDirectory: 'F:/worktrees/feature' } } } });
	try {
		(await f.show('a')).click();
		assert.deepEqual(f.calls, [['F:/worktrees/feature', 'folder']]);
	} finally { f.close(); }
});

test('does not decorate other menus or open an arbitrary IDE for an unknown session', async () => {
	const f = fixture();
	try {
		assert.equal(await f.show('a', 'session'), null);
		assert.equal(await f.show('a', 'sessionHeader', menuMarkup.replace('data-contextual', '')), null);
		(await f.show('unknown')).click();
		assert.deepEqual(f.calls, []);
		assert.match(f.notices[0], /工作区/);
	} finally { f.close(); }
});

test('an older host never falls back to focusing an unrelated IDE', async () => {
	const f = fixture({ bridge: { openSessionWorkspace: undefined } });
	try {
		(await f.show('b')).click();
		assert.deepEqual(f.calls, []);
		assert.match(f.notices[0], /宿主/);
	} finally { f.close(); }
});
