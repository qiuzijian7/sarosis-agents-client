/*---------------------------------------------------------------------------------------------
 * Copyright (c) Saros. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../lib/client.appUpdate.js', import.meta.url), 'utf8');

function fixture(viewId = 'dsh-desktop-test') {
	const dom = new JSDOM('<!doctype html><html><body></body></html>');
	const { window } = dom;
	window.vssarosDsh = { viewId };
	let definition;
	window.__ModuleLoader__ = { load: value => { definition = value; } };
	new Function('window', 'document', 'MutationObserver', source)(window, window.document, window.MutationObserver);
	const module = definition.factory(() => { throw new Error('Unexpected dependency'); });
	const requests = [];
	const prototype = { selectModel(request) { requests.push({ request, receiver: this }); return Promise.resolve({ ok: true, value: request }); } };
	const sessions = Object.create(prototype);
	const scope = { get: () => sessions, effect: callback => callback() };
	const ctx = { effect: callback => callback(), inject: (_names, callback) => callback(scope) };
	let seq = 0;
	const update = app => {
		window.document.documentElement.dataset.vssarosUpgrade = JSON.stringify({ seq: ++seq, app: {
			current: '1.0', action: 'upgrade', availableVersion: '2.0', phase: 'downloading', ...app,
		} });
	};
	return { dom, window, module, sessions, ctx, requests, update, original: prototype.selectModel };
}

test('paused Host rejects composer and /model selection before issuing a request, then allows selection after recovery', async () => {
	const f = fixture();
	const revealed = [];
	const dispose = f.module.__test.installModelSelectionGuard(f.ctx, status => revealed.push(status));
	const request = { sessionId: 'session-1', provider: 'vssaros-codebuddy', model: 'hy4std' };
	f.update({ sessionServicePaused: true, busy: 'installing' });
	const installing = await f.sessions.selectModel(request);
	assert.deepEqual({ code: installing.error.code, requests: f.requests.length, message: installing.error.message }, {
		code: 'session/update-paused', requests: 0, message: '会话服务暂时停止，安装完成并重启后可继续聊天或切换模型。',
	});
	f.update({ phase: 'downloaded', sessionServicePaused: true });
	const ready = await f.sessions.selectModel({ ...request, provider: 'vssaros-codebuddy-vision' });
	assert.equal(ready.ok, false);
	assert.match(ready.error.message, /重新启动应用/);
	assert.equal(f.requests.length, 0);
	assert.equal(revealed.length, 2);
	f.update({ phase: 'downloaded', sessionServicePaused: false });
	assert.deepEqual(await f.sessions.selectModel(request), { ok: true, value: request });
	assert.equal(f.requests[0].receiver, f.sessions);
	dispose();
	assert.equal(Object.hasOwn(f.sessions, 'selectModel'), false);
	assert.equal(f.sessions.selectModel, f.original);
	f.dom.window.close();
});

test('download alone and old host snapshots do not pause model selection; stale snapshots do not reopen the transport', async () => {
	const f = fixture();
	const dispose = f.module.__test.installModelSelectionGuard(f.ctx, () => {});
	f.update({});
	assert.equal((await f.sessions.selectModel({ model: 'one' })).ok, true);
	f.update({ sessionServicePaused: true });
	assert.equal((await f.sessions.selectModel({ model: 'two' })).ok, false);
	f.window.document.documentElement.dataset.vssarosUpgrade = JSON.stringify({ seq: 0, app: { current: '1.0' } });
	assert.equal((await f.sessions.selectModel({ model: 'stale' })).ok, false);
	f.update({ phase: 'error', sessionServicePaused: true });
	assert.equal((await f.sessions.selectModel({ model: 'three' })).ok, false);
	dispose();
	f.dom.window.close();
});

test('install hooks the guard in split views too and restores an own method descriptor on disposal', async () => {
	const f = fixture('dsh-desk-split-test');
	const disposals = [];
	f.ctx.effect = callback => { const dispose = callback(); if (dispose) disposals.push(dispose); return dispose; };
	Object.defineProperty(f.sessions, 'selectModel', { value: f.original, writable: true, configurable: true, enumerable: false });
	const before = Object.getOwnPropertyDescriptor(f.sessions, 'selectModel');
	f.module.install(f.ctx);
	f.update({ phase: 'downloaded', sessionServicePaused: true });
	assert.equal((await f.sessions.selectModel({ model: 'hy4std' })).error.code, 'session/update-paused');
	assert.equal(f.requests.length, 0);
	for (const dispose of disposals.reverse()) dispose();
	assert.deepEqual(Object.getOwnPropertyDescriptor(f.sessions, 'selectModel'), before);
	f.dom.window.close();
});

test('paused update card stays visible, explains model unavailability and keeps restart as an explicit action', async () => {
	const f = fixture();
	let shadow;
	let restarts = 0;
	const attach = f.window.Element.prototype.attachShadow;
	f.window.Element.prototype.attachShadow = function (options) { shadow = attach.call(this, options); return shadow; };
	f.window.vssarosDsh.appUpdateInstall = () => { restarts++; };
	f.update({ phase: 'downloaded', sessionServicePaused: true });
	f.module.install(f.ctx);
	const card = f.window.document.getElementById('vssaros-app-update-root');
	assert.equal(card.style.display, 'block');
	assert.match(shadow.textContent, /更新已安装，等待重启/);
	assert.match(shadow.textContent, /重新启动应用后继续聊天或切换模型/);
	assert.equal([...shadow.querySelectorAll('button')].some(button => button.textContent === '忽略'), false);
	assert.equal((await f.sessions.selectModel({ model: 'hy4std' })).ok, false);
	assert.equal(f.requests.length, 0);
	assert.equal(restarts, 0);
	const restart = [...shadow.querySelectorAll('button')].find(button => button.textContent === '重新启动并安装');
	assert.ok(restart);
	restart.click();
	await Promise.resolve();
	assert.equal(restarts, 1);
	f.dom.window.close();
});

test('desktop restart disables duplicate clicks, shows IPC errors and allows retry', async () => {
	const f = fixture();
	let shadow;
	let restarts = 0;
	let fallback = 0;
	let reject;
	const attach = f.window.Element.prototype.attachShadow;
	f.window.Element.prototype.attachShadow = function (options) { shadow = attach.call(this, options); return shadow; };
	f.window.vssarosDsh.appUpdateInstall = () => { fallback++; };
	f.window.dshDesktop = { protocolVersion: 1, updates: { open() {
		restarts++;
		if (restarts === 1) { return new Promise((_resolve, fail) => { reject = fail; }); }
		return Promise.resolve();
	} } };
	f.update({ phase: 'downloaded', sessionServicePaused: true });
	f.module.install(f.ctx);
	const restartButton = () => [...shadow.querySelectorAll('button')].find(button => /重新启动并安装|正在重启/.test(button.textContent));
	assert.equal(restarts, 0);
	const first = restartButton();
	first.click();
	first.click();
	assert.deepEqual({ restarts, fallback, disabled: restartButton().disabled, label: restartButton().textContent },
		{ restarts: 1, fallback: 0, disabled: true, label: '正在重启…' });
	reject(new Error('vssarosDsh: untrusted sender <unsafe>'));
	await new Promise(resolve => setImmediate(resolve));
	assert.match(shadow.querySelector('[role="alert"]').textContent, /更新操作失败：.*untrusted sender <unsafe>/);
	assert.equal(shadow.querySelector('unsafe'), null, '错误文本不能作为HTML');
	assert.equal(restartButton().disabled, false);
	restartButton().click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual({ restarts, fallback, alert: shadow.querySelector('[role="alert"]') }, { restarts: 2, fallback: 0, alert: null });
	f.dom.window.close();
});

test('restart works with the desktop carrier alone and reports a missing fallback explicitly', async () => {
	const f = fixture();
	let shadow;
	let restarts = 0;
	const attach = f.window.Element.prototype.attachShadow;
	f.window.Element.prototype.attachShadow = function (options) { shadow = attach.call(this, options); return shadow; };
	delete f.window.vssarosDsh;
	f.window.dshDesktop = { protocolVersion: 1, updates: { open() { restarts++; } } };
	f.update({ phase: 'downloaded', sessionServicePaused: true });
	f.module.install(f.ctx);
	const restartButton = () => [...shadow.querySelectorAll('button')].find(button => button.textContent === '重新启动并安装');
	restartButton().click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(restarts, 1);
	delete f.window.dshDesktop;
	restartButton().click();
	await new Promise(resolve => setImmediate(resolve));
	assert.match(shadow.querySelector('[role="alert"]').textContent, /更新服务不可用/);
	assert.equal(restartButton().disabled, false);
	f.dom.window.close();
});
