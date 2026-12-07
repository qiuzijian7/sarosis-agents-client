/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
/**
 * 停止反馈（2026-12-01 按当前架构更新）。
 *
 * ★ 旧版这里测的是 preload 的「stop-only fetch 钩子」：从
 *   `contextBridge.executeInMainWorld({ func: () => { ... } })` 切一段源码出来编译执行。
 *   该钩子已在「多文件夹项目创建弹窗」那次改造中退役 —— 现在 preload 只暴露
 *   `vssarosDshPrompt`（`call` / `cancel`），页面侧 `client.submissionControls.js`
 *   监听 `vssaros-stop-transport` 事件渲染反馈 ⇒ 旧测试在 `indexOf` 处直接失败。
 *   ⇒ 本文件改为钉住**仍存在的两层契约**：① preload 暴露面（源码级）
 *     ② 页面侧反馈状态机 + React 渲染（真 DOM）。
 *   ⚠ 不要为了"让守卫变绿"把退役钩子加回 preload：那条链已经没有消费者 ✗。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';

const root = new URL('../../../', import.meta.url);
const preload = readFileSync(new URL('src/vs/sessions/contrib/dshHarness/electron-browser/preload-dshView.ts', root), 'utf8');
const uiSource = readFileSync(new URL('../lib/client.submissionControls.js', import.meta.url), 'utf8');

function loadUi(window) {
	let definition;
	window.__ModuleLoader__ = { load: value => { definition = value; } };
	new Function('window', uiSource)(window);
	return definition.factory(name => { assert.equal(name, 'react'); return React; });
}

test('preload 暴露 vssarosDshPrompt(call/cancel)，退役的 executeInMainWorld 钩子不再存在', () => {
	assert.ok(preload.includes("contextBridge.exposeInMainWorld('vssarosDshPrompt'"),
		'停止/提示 RPC 必须仍由 preload 暴露给页面 ✓');
	assert.ok(preload.includes('call: (id: string, body: string)'), '必须有 call 通道 ✓');
	assert.ok(preload.includes("ipcRenderer.send('vssaros:dsh:prompt-rpc-cancel'"), '必须有 cancel 通道 ✓');
	assert.ok(!preload.includes('contextBridge.executeInMainWorld'),
		'退役的 executeInMainWorld stop-only fetch 钩子不许回来（已无消费者 ✗）');
});

test('页面侧 stop 反馈监听 vssaros-stop-transport 并带可断言锚点', () => {
	assert.ok(uiSource.includes('vssaros-stop-transport'), '事件名必须与宿主侧逐字一致 ✓');
	assert.ok(uiSource.includes('data-vssaros-stop-feedback'), '反馈节点必须有稳定 data 锚点 ✓');
	assert.ok(uiSource.includes('createStopFeedback'), '反馈状态机必须仍导出可单测 ✓');
});

test('read-only feedback ignores stale receipts and never marks a running turn as stopped', () => {
	const feedback = loadUi({}).__test.createStopFeedback();
	feedback.update({ sessionId: 's1', rpcId: 'first', phase: 'requesting' });
	feedback.update({ sessionId: 's1', rpcId: 'second', phase: 'requesting' });
	feedback.update({ sessionId: 's1', rpcId: 'first', phase: 'received' });
	assert.equal(feedback.getSnapshot('s1').phase, 'requesting');
	feedback.update({ sessionId: 's1', rpcId: 'second', phase: 'received' });
	assert.equal(feedback.getSnapshot('s1').phase, 'received');
	assert.equal(feedback.getSnapshot('other'), null);
	feedback.finish('s1');
	assert.equal(feedback.getSnapshot('s1'), null);
	feedback.dispose();
});

test('React feedback renders immediately, waits for official idle and leaves the message queue unchanged', async () => {
	const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
	const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
	Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
	let component, cleanup, running = true, promptAttempted = false, accepted = 0;
	dom.window.vssarosDshStartup = { promptAccepted: () => accepted++ };
	const queue = ['test5'];
	const conversation = Object.freeze({ sendSession() {}, cancel() {} });
	const ctx = { get: () => conversation, effect: fn => { cleanup = fn(); }, slots: {
		inject: (_name, fn) => { fn(); return () => {}; }, register: (_spec, value) => { component = value; },
	} };
	const root = createRoot(dom.window.document.querySelector('#root'));
	const module = loadUi(dom.window);
	const render = () => root.render(React.createElement(component, { sessionId: 's1', useSession: selector => selector({ running, promptError: null, promptAttempted }) }));
	const publish = phase => dom.window.dispatchEvent(new dom.window.CustomEvent('vssaros-stop-transport', { detail: { sessionId: 's1', rpcId: 'request-1', phase } }));
	try {
		module.install(ctx, {});
		await React.act(async () => { render(); publish('requesting'); });
		assert.match(dom.window.document.body.textContent, /正在请求停止/);
		await React.act(async () => { publish('received'); });
		assert.match(dom.window.document.body.textContent, /等待当前操作退出/);
		await React.act(async () => { publish('failed'); });
		assert.match(dom.window.document.body.textContent, /再次点击停止按钮重试/);
		assert.deepEqual(queue, ['test5']);
		assert.equal(accepted, 0, 'stop receipts and running state do not count as prompt acceptance');
		promptAttempted = true;
		await React.act(async () => render());
		assert.equal(accepted, 1, 'official session acceptance is reported once');
		running = false;
		await React.act(async () => { render(); });
		assert.equal(dom.window.document.querySelector('[data-vssaros-stop-feedback]'), null);
		assert.equal(accepted, 1);
	} finally {
		await React.act(async () => root.unmount());
		await cleanup();
		Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act });
		dom.window.close();
	}
});
