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
	assert.doesNotMatch(shadow.querySelector('aside').textContent, /更新已安装|重启生效/);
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
	f.window.dshDesktop = { protocolVersion: 1, updates: { open() { fallback++; } } };
	f.window.vssarosDsh.appUpdateInstall = () => {
		restarts++;
		if (restarts === 1) { return new Promise((_resolve, fail) => { reject = fail; }); }
		return Promise.resolve();
	};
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

function mountCard(f) {
	let shadow;
	const attach = f.window.Element.prototype.attachShadow;
	f.window.Element.prototype.attachShadow = function (options) { shadow = attach.call(this, options); return shadow; };
	f.module.install(f.ctx);
	return {
		push(app) { f.update(app); f.window.document.dispatchEvent(new f.window.Event('vssaros-dsh-upgrade')); },
		get shadow() { return shadow; },
		button(label) { return [...shadow.querySelectorAll('button')].find(button => button.textContent === label); },
	};
}

test('download, verification, background installation and restart progress do not focus or show a restart button', async () => {
	const f = fixture();
	const card = mountCard(f);
	for (const [busy, label] of [[undefined, '正在下载更新'], ['verifying', '正在校验更新'], ['installing', '正在安装更新'], ['restarting', '正在重启应用']]) {
		const input = f.window.document.createElement('input');
		f.window.document.body.appendChild(input);
		input.focus();
		card.push({ phase: busy === 'restarting' ? 'downloaded' : 'downloading', busy, manual: true, presentationId: 1, restartReady: false });
		assert.equal(card.shadow.querySelector('aside').getAttribute('role'), 'status', label);
		assert.equal(f.window.document.activeElement, input, label);
		assert.equal(card.shadow.querySelector('.au-title').textContent, label);
		assert.equal(card.button('重启生效'), undefined);
		assert.equal(card.button('重新启动并安装'), undefined);
		assert.equal((await f.sessions.selectModel({ model: 'hy4std' })).ok, true);
	}
	f.dom.window.close();
});

test('new snapshots send explicit intents: downloaded only continues installation, staged Ready restarts', async () => {
	const f = fixture();
	const calls = [];
	f.window.vssarosDsh.upgradeApp = () => calls.push('update');
	f.window.vssarosDsh.appUpdateInstall = () => calls.push('restart');
	f.window.dshDesktop = { protocolVersion: 1, updates: { open: () => calls.push('ambiguous') } };
	const card = mountCard(f);
	card.push({ phase: 'available', restartReady: false });
	card.button('更新').click();
	await new Promise(resolve => setImmediate(resolve));
	card.push({ phase: 'downloaded', restartReady: false });
	assert.match(card.shadow.querySelector('.au-title').textContent, /已下载/);
	assert.doesNotMatch(card.shadow.querySelector('.au-desc').textContent, /重启后生效/);
	assert.equal(card.button('重新启动并安装'), undefined);
	card.button('继续安装').click();
	await new Promise(resolve => setImmediate(resolve));
	card.push({ phase: 'downloaded', restartReady: true });
	assert.match(card.shadow.querySelector('.au-title').textContent, /已安装/);
	card.button('重启生效').click();
	assert.deepEqual(calls, ['update', 'update', 'restart']);
	f.dom.window.close();
});

test('tasks-changed failure explains the interruption and offers one-click stop + install + restart', async () => {
	const f = fixture();
	const calls = [];
	f.window.vssarosDsh.appUpdateInstall = options => { calls.push(options); return Promise.resolve(); };
	const card = mountCard(f);
	card.push({ phase: 'error', manual: true, presentationId: 3, restartReady: false,
		error: 'tasks-changed: 仍有 1 个任务正在运行，请等待任务完成后再安装更新' });
	assert.match(card.shadow.textContent, /仍有 1 个任务正在运行/);
	assert.doesNotMatch(card.shadow.textContent, /^tasks-changed:/);
	assert.match(card.shadow.textContent, /会中断当前运行中的会话，然后自动完成安装并重启/);
	assert.equal(card.button('重试'), undefined, '任务还在跑时重试必然再失败，不该给这个按钮');
	const stop = card.button('停止会话并安装');
	assert.ok(stop);
	stop.click();
	stop.click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(calls, [{ stopActivity: true }]);
	card.push({ phase: 'error', manual: true, presentationId: 4, restartReady: false, error: 'check-network: 网络不可达' });
	assert.ok(card.button('重试'));
	assert.equal(card.button('停止会话并安装'), undefined);
	assert.doesNotMatch(card.shadow.textContent, /会中断当前运行中的会话/);
	f.dom.window.close();
});

test('a malformed readiness flag does not advertise a restart', () => {
	const f = fixture();
	const card = mountCard(f);
	card.push({ phase: 'downloaded', restartReady: 'true' });
	assert.doesNotMatch(card.shadow.querySelector('.au-title').textContent, /已安装/);
	assert.equal(card.button('重启生效'), undefined);
	assert.equal(card.button('重新启动并安装'), undefined);
	f.dom.window.close();
});

test('dismissing progress does not hide the just-staged restart action', async () => {
	const f = fixture();
	const card = mountCard(f);
	const phases = { manual: true, presentationId: 2 };
	let hostSkips = 0;
	f.window.vssarosDsh.appUpdateSkip = () => { hostSkips++; };
	card.push({ ...phases, phase: 'downloading', restartReady: false });
	card.button('忽略').click();
	const root = f.window.document.getElementById('vssaros-app-update-root');
	assert.equal(root.style.display, 'none');
	card.push({ ...phases, phase: 'downloading', busy: 'installing', restartReady: false });
	assert.equal(root.style.display, 'none');
	card.push({ ...phases, phase: 'downloaded', restartReady: true });
	assert.equal(root.style.display, 'block');
	assert.ok(card.button('重启生效'));
	assert.equal(hostSkips, 0);
	f.dom.window.close();
});
