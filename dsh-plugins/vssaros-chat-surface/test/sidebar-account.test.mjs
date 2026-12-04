/*---------------------------------------------------------------------------------------------
 * Copyright (c) Saros. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createRoot } from 'react-dom/client';

const read = name => readFileSync(new URL(`../lib/${name}`, import.meta.url), 'utf8');
const chunk = './client.account.js';

test('the account launcher loads before idle work and sidebar statistics no longer ship', () => {
	const entry = read('client.js');
	const deferred = entry.split('const DEFERRED_ALWAYS_SET = new Set([')[1]?.split(']);')[0];
	assert.notEqual(deferred, undefined);
	assert.ok(!deferred.includes(chunk), 'the account is a first-paint sidebar control');
	assert.ok(!entry.includes('client.footer.js'), 'no surface may load the statistics chunk');
	const manifest = JSON.parse(read('../package.json'));
	assert.ok(!manifest.files.includes('lib/client.footer.js'));
});

test('the official launcher seat displays an avatar on the rail and opens the existing account menu', async () => {
	const dom = new JSDOM('<div id="launcher"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
	const { window } = dom;
	const { document } = window;
	const previous = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
	Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
	const root = createRoot(document.getElementById('launcher'));
	try {
		document.documentElement.dataset.vssarosAuth = JSON.stringify({ signedIn: true, loginName: '测试账号', team: '测试团队' });
		let definition;
		window.__ModuleLoader__ = { load: value => { definition = value; } };
		new Function('window', 'document', 'fetch', read('client.account.js'))(window, document, async () => ({ status: 404 }));
		const account = definition.factory(() => React);
		const registrations = [];
		const ctx = { slots: {
			inject: (slot, register) => { assert.equal(slot, 'settings.launcher'); return register(); },
			register: (spec, component) => { registrations.push({ spec, component }); },
		} };
		account.install(ctx, { bridge: { surface: 'chat', chatOnly: true }, state: {} });
		assert.equal(registrations.length, 0, 'bare chat does not own a sidebar');
		const shell = { bridge: { surface: 'chat', chatOnly: false }, state: {} };
		account.install(ctx, shell);
		account.install(ctx, shell);
		assert.equal(registrations.length, 1);
		const [{ spec, component: AccountEntry }] = registrations;
		assert.equal(spec.name, 'settings.launcher');
		const opened = [];
		const render = wide => React.act(async () => root.render(React.createElement(AccountEntry, { wide, openSettings: id => opened.push(id) })));
		await render(false);
		const trigger = document.querySelector('[data-vssaros-account-trigger]');
		assert.equal(trigger.textContent, '👤');
		assert.equal(trigger.getAttribute('aria-label'), '账号菜单');
		assert.equal(trigger.style.minWidth, '32px');
		trigger.click();
		const menu = document.querySelector('[data-vssaros-account-menu]');
		assert.ok(menu);
		assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map(row => row.dataset.vssarosAccountItem), ['settings', 'feedback', 'signout']);
		menu.querySelector('[data-vssaros-account-item="settings"]').click();
		assert.deepEqual(opened, [undefined]);
		assert.equal(document.querySelector('[data-vssaros-account-menu]'), null);
		await render(true);
		assert.equal(document.querySelector('[data-vssaros-account-trigger]'), trigger);
		assert.match(trigger.textContent, /测试账号 · 测试团队/);
	} finally {
		await React.act(async () => root.unmount());
		dom.window.close();
		Object.assign(globalThis, previous);
	}
});
