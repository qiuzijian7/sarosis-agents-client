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
function load(name, window = {}, { react = React, account, fetch = async () => ({ status: 404, headers: { get: () => 'text/html' } }) } = {}) {
	let definition;
	window.__ModuleLoader__ = { load: value => { definition = value; } };
	new Function('window', 'fetch', read(name))(window, fetch);
	const require = name => { assert.equal(name, 'react'); return react; };
	require.async = async name => { assert.equal(name, './client.account.js'); return account; };
	assert.deepEqual([definition.id, definition.chunk], ['@vssaros/dsh-chat-surface', name]);
	return definition.factory(require);
}
const event = (type, data, seq = 1) => ({ type: 'event', event: { type, data, seq, time: seq * 1000 } });
const selection = provider => event('model/selection', { provider, model: 'hy4std' });
const end = (seq, code = 'AUTH', kind = 'error') => event('turn/end', { reason: { kind, error: { code } } }, seq);
function observable(value) {
	const listeners = new Set();
	return { getSnapshot: () => value, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
		set: next => { value = next; for (const listener of [...listeners]) { listener(); } }, listeners };
}
const json = status => ({ status: 200, headers: { get: () => 'application/json' }, json: async () => ({ ok: true, status }) });

test('AUTH follows the failed request provider, including hy4 vision routing and incomplete history', () => {
	const detect = load('client.modelAccounts.js').__test.codebuddyAuthFailure;
	for (const provider of ['vssaros-codebuddy', 'vssaros-codebuddy-vision']) {
		assert.equal(detect([selection(provider), end(2)]).seq, 2);
		assert.equal(detect([end(2)], { lastUsed: { provider }, next: { provider: 'other' } }).seq, 2);
	}
	assert.equal(detect([selection('other'), end(2)]), null);
	assert.equal(detect([selection('vssaros-codebuddy'), event('request/header', { header: { config: { provider: 'other' } } }), end(2)]), null);
	assert.equal(detect([selection('vssaros-codebuddy'), end(2), event('turn/start', {}, 3)]), null);
	assert.equal(detect([selection('vssaros-codebuddy'), end(2), end(3, 'NETWORK')]), null);
	assert.equal(detect([selection('vssaros-codebuddy'), end(2), end(3, undefined, 'completed')]), null);
	assert.equal(detect([selection('vssaros-codebuddy'), end(2, 'AUTH', 'cancelled')]), null);
	assert.equal(detect([selection('vssaros-codebuddy'), end(2), selection('other')]), null);
	assert.equal(detect([{ ...end(2), type: 'transient' }]), null);
	assert.equal(detect([end(2)], { next: { provider: 'vssaros-codebuddy' } }), null);
});

test('settings navigation uses the official Models section and never falls back to IDE settings for recovery', async () => {
	const fakeReact = { createElement: () => null, useState: init => [typeof init === 'function' ? init() : init, () => {}], useEffect: () => {} };
	const account = load('client.account.js', {}, { react: fakeReact });
	assert.equal(account.openDshSettings('models'), false);
	account.install({ slots: { inject: (_slot, fn) => fn(), register: () => {} } }, { bridge: { surface: 'full' }, state: {} });
	const opened = [];
	account.__test.AccountEntry({ openSettings: id => opened.push(id) });
	const models = load('client.modelAccounts.js', {}, { account });
	assert.equal(await models.__test.openCodeBuddySettings(), true);
	assert.deepEqual(opened, ['models']);
});

test('mounted recovery opens once for live failures, leaves history actionable, and clears after browser re-login', async () => {
	const dom = new JSDOM('<div id="dock"></div><div id="models"></div>', { pretendToBeVisual: true });
	const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
	Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
	const opened = [], requests = [], disposers = [], registered = new Map();
	let canOpen = true;
	let status = { signedIn: true, routeWritten: true, signedInAt: 1, models: 1, modelIds: ['hy4std'] };
	const source = observable({ entries: [selection('vssaros-codebuddy-vision'), end(2)] });
	const projection = observable({ lastUsed: { provider: 'vssaros-codebuddy-vision' } });
	const sessions = { binding: () => ({ eventSource: source, session: { projections: { faceOf: key => { assert.equal(key, 'modelSelection'); return projection; } } } }) };
	const module = load('client.modelAccounts.js', dom.window, {
		account: { openDshSettings: id => { opened.push(id); return canOpen; } },
		fetch: async (url, init) => {
			requests.push({ url, method: init.method, body: init.body });
			if (url.endsWith('/reauth')) { status = { ...status, signingIn: true }; }
			return json(status);
		},
	});
	const ctx = { get: name => name === 'sessions' ? sessions : undefined, effect: fn => disposers.push(fn()),
		slots: { inject: (_name, fn) => fn(), register: (spec, component) => registered.set(spec.name, { spec, component }) } };
	// cordis 4.2：未 inject 的服务连读 `ctx.locale` 都抛（可选链挡不住）⇒ 本块必须走 `ctx.get("locale")`。
	Object.defineProperty(ctx, 'locale', { get() { throw new Error('cannot get property "locale" without inject'); } });
	module.install(ctx, { state: {} }); module.install(ctx, { state: {} });
	assert.equal(disposers.length, 1);
	// 对照：locale 可用时按名取到 ⇒ 注册翻译（多一个 effect）且不抛。
	// ⚠ 用**独立的模块实例**：`t` 是模块级变量，换了翻译函数会影响下面正在渲染的那份。
	const localeDisposers = [];
	const locale = { register: () => () => {}, bind: () => key => key };
	const withLocale = load('client.modelAccounts.js', dom.window, { account: { openDshSettings: async () => true }, fetch: async () => json(status) });
	withLocale.install({ get: name => name === 'sessions' ? sessions : name === 'locale' ? locale : undefined, effect: fn => localeDisposers.push(fn()),
		// 自己的槽表：不覆盖下面要渲染的那份（同名槽会被这份 identity 翻译的组件顶掉）。
		slots: { inject: (_name, fn) => fn(), register: () => {} } }, { state: {} });
	assert.equal(localeDisposers.length, 2, 'locale 到位时要注册 CodeBuddy 恢复翻译');
	const Recovery = registered.get('conversation.input.dock').component;
	const root = createRoot(dom.window.document.querySelector('#dock'));
	const card = createRoot(dom.window.document.querySelector('#models'));
	const renderRecovery = () => root.render(React.createElement(Recovery, { sessionId: 'hy4-session' }));
	const click = el => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
	const publish = entries => source.set({ entries: [...source.getSnapshot().entries, ...entries], change: { kind: 'append', entries } });
	try {
		await React.act(async () => renderRecovery());
		assert.match(dom.window.document.querySelector('#dock').textContent, /CodeBuddy.*重新登录/);
		assert.equal(opened.length, 0);
		await React.act(async () => publish([event('turn/start', {}, 3)]));
		assert.equal(dom.window.document.querySelector('[data-vssaros-codebuddy-auth]'), null);
		await React.act(async () => publish([end(4)]));
		assert.deepEqual(opened, ['models']);
		await React.act(async () => projection.set(projection.getSnapshot()));
		await React.act(async () => source.set(source.getSnapshot()));
		await React.act(async () => { root.render(null); });
		await React.act(async () => renderRecovery());
		assert.deepEqual(opened, ['models']);

		// Mount the actual signed-in account card; it must expose re-login even when metadata says signedIn.
		await React.act(async () => card.render(React.createElement(module.__test.CodeBuddyAccountStrip)));
		assert.equal(dom.window.document.activeElement.dataset.vssarosCbAccount, '1');
		assert.match(dom.window.document.querySelector('#models').textContent, /需要重新登录/);
		const relogin = [...dom.window.document.querySelectorAll('#models button')].find(el => el.textContent === '重新登录');
		await React.act(async () => click(relogin));
		assert.deepEqual(requests.find(r => r.url.endsWith('/reauth')), { url: '/x/vssaros-bridge/api/codebuddy/reauth', method: 'POST', body: '{}' });
		assert.match(dom.window.document.querySelector('#models').textContent, /等待浏览器登录/);
		assert.ok(dom.window.document.querySelector('[data-vssaros-codebuddy-auth]'));
		status = { ...status, signedInAt: 5000, signingIn: false };
		await React.act(async () => module.__test.cbStore.fetchStatus());
		assert.equal(dom.window.document.querySelector('[data-vssaros-codebuddy-auth]'), null);
		assert.equal(module.__test.cbStore.state.authFailure, null);

		// History replacement/reconnect must not open settings, even for a different old failure.
		await React.act(async () => source.set({ entries: [selection('vssaros-codebuddy'), end(7)], change: { kind: 'replace', entries: [end(7)] } }));
		assert.equal(opened.length, 1);
		canOpen = false;
		await React.act(async () => click(dom.window.document.querySelector('#dock button')));
		assert.match(dom.window.document.querySelector('#dock').textContent, /窗口左下角/);
		await React.act(async () => publish([event('turn/start', {}, 8), end(9, undefined, 'completed')]));
		assert.equal(module.__test.cbStore.state.authFailure, null);
		await React.act(async () => publish([selection('other'), end(10)]));
		assert.equal(dom.window.document.querySelector('[data-vssaros-codebuddy-auth]'), null);
	} finally {
		await React.act(async () => { root.unmount(); card.unmount(); });
		for (const dispose of disposers) { dispose?.(); }
		assert.equal(source.listeners.size + projection.listeners.size + module.__test.cbStore.state.listeners.size, 0);
		assert.equal(module.__test.cbStore.state.timer, 0);
		globalThis.window = previous.window; globalThis.document = previous.document; globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
		dom.window.close();
	}
});
