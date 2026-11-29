/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build, transformSync } from 'esbuild';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';

const root = new URL('../../../', import.meta.url);
const preload = readFileSync(new URL('src/vs/sessions/contrib/dshHarness/electron-browser/preload-dshView.ts', root), 'utf8');
const start = preload.indexOf('contextBridge.executeInMainWorld({ func: () => {');
const end = preload.indexOf('\n\t\t} });', start);
assert.ok(start >= 0 && end > start);
const hookSource = transformSync(preload.slice(start, end + '\n\t\t} });'.length), { loader: 'ts', format: 'cjs' }).code;
const { bundled } = JSON.parse(readFileSync(new URL('dsh-plugins/dsh-compat.json', root), 'utf8'));
const rpcSource = new URL(`dsh-runtime/${bundled}/node_modules/@deepseek-ai/dsh-client-connection/src/client/rpc.ts`, root);
const rpcBundle = await build({ entryPoints: [fileURLToPath(rpcSource)], bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'error' });
const rpcModule = new Module(fileURLToPath(import.meta.url));
rpcModule.require = createRequire(import.meta.url);
rpcModule._compile(rpcBundle.outputFiles[0].text, fileURLToPath(import.meta.url));
const { createWebConnectionRpc } = rpcModule.exports;
const uiSource = readFileSync(new URL('../lib/client.submissionControls.js', import.meta.url), 'utf8');
function loadUi(window) {
	let definition;
	window.__ModuleLoader__ = { load: value => { definition = value; } };
	new Function('window', uiSource)(window);
	return definition.factory(name => { assert.equal(name, 'react'); return React; });
}
function fixture(bridge, previous) {
	const events = [], fallbackCalls = [];
	const window = { vssarosDshPrompt: bridge, __DSH_TRANSPORT__: previous,
		fetch: (...args) => { fallbackCalls.push(args); return Promise.resolve(new Response('{}')); },
		dispatchEvent: event => { events.push(event.detail); } };
	class CustomEvent { constructor(type, init) { this.type = type; this.detail = init.detail; } }
	new Function('contextBridge', 'window', 'document', 'location', 'CustomEvent', hookSource)(
		{ executeInMainWorld: spec => spec.func() }, window, { baseURI: 'http://127.0.0.1:3080/' }, { origin: 'http://127.0.0.1:3080' }, CustomEvent);
	return { window, events, fallbackCalls, fetch: window.__DSH_TRANSPORT__?.fetch };
}
const payload = { args: { request: { sessionId: 'session-1' } } };
const response = (id, result = { ok: true, value: { accepted: true } }) => JSON.stringify({ type: 'server-response', rpcId: id, result });

test('official RPC uses the public stop-only fetch hook and still owns the envelope and result validation', async () => {
	const calls = [];
	const f = fixture({ version: 2, call: async (id, body) => { calls.push(JSON.parse(body)); return response(id); }, cancel() {} });
	const rpc = createWebConnectionRpc(f.fetch);
	const original = rpc.call;
	assert.deepEqual(await rpc.call('/api', 'session/cancel', payload), { ok: true, value: { accepted: true } });
	assert.equal(rpc.call, original);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'session/cancel');
	assert.deepEqual(calls[0].payload, payload);
	assert.deepEqual(f.events.map(e => e.phase), ['requesting', 'received']);
	assert.equal(f.fallbackCalls.length, 0);
});

test('prompt and other requests retain their existing carrier, credentials and body', async () => {
	const previousCalls = [];
	const previous = { streamBaseUrl: 'ws://127.0.0.1:3080', fetch: (...args) => { previousCalls.push(args); return Promise.resolve(new Response('{}')); } };
	const f = fixture({ version: 2, call() { throw Error('not a stop'); }, cancel() {} }, previous);
	for (const path of ['api/session/prompt', 'api/session/list', 'https://example.invalid/api/session/cancel', 'api/session/cancel?extra=1']) {
		const init = { method: 'POST', body: 'original', credentials: 'same-origin' };
		await f.fetch(path, init);
		assert.equal(previousCalls.at(-1)[1], init);
	}
	assert.equal(f.window.__DSH_TRANSPORT__.streamBaseUrl, previous.streamBaseUrl);
	assert.equal(f.events.length, 0);
});

test('logical RPC owners and browser-only pages are not replaced', () => {
	const owner = { rpc: { call() {} } };
	assert.equal(fixture({ version: 2 }, owner).window.__DSH_TRANSPORT__, owner);
	assert.equal(fixture(undefined).window.__DSH_TRANSPORT__, undefined);
});

test('official parser rejects mismatched receipts and preserves business refusals without success fabrication', async () => {
	const refusal = { ok: false, error: { code: 'session/not-found', message: 'missing', details: {} } };
	const f = fixture({ version: 2, call: async id => response(id, refusal), cancel() {} });
	assert.deepEqual(await createWebConnectionRpc(f.fetch).call('/api', 'session/cancel', payload), refusal);
	const bad = fixture({ version: 2, call: async () => response('wrong-id'), cancel() {} });
	await assert.rejects(createWebConnectionRpc(bad.fetch).call('/api', 'session/cancel', payload), /rpcId mismatch/);
});

test('cancel signal stops the native request and ignores a late response without retries', async () => {
	let resolve, calls = 0, cancelled = 0;
	const f = fixture({ version: 2, call: id => { calls++; return new Promise(done => { resolve = () => done(response(id)); }); }, cancel() { cancelled++; } });
	const controller = new AbortController();
	const pending = createWebConnectionRpc(f.fetch).call('/api', 'session/cancel', payload, controller.signal);
	const error = new Error('caller released');
	controller.abort(error);
	await assert.rejects(pending, value => value === error);
	resolve();
	await Promise.resolve();
	assert.deepEqual({ calls, cancelled, phases: f.events.map(e => e.phase) }, { calls: 1, cancelled: 1, phases: ['requesting', 'failed'] });
});

test('native stop failures are reported and remain retryable through the official call', async () => {
	let calls = 0;
	const error = new Error('stop timed out');
	const f = fixture({ version: 2, call: async () => { calls++; throw error; }, cancel() {} });
	const rpc = createWebConnectionRpc(f.fetch);
	await assert.rejects(rpc.call('/api', 'session/cancel', payload), value => value === error);
	await assert.rejects(rpc.call('/api', 'session/cancel', payload), value => value === error);
	assert.equal(calls, 2);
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
	let component, cleanup, running = true;
	const queue = ['test5'];
	const conversation = Object.freeze({ sendSession() {}, cancel() {} });
	const ctx = { get: () => conversation, effect: fn => { cleanup = fn(); }, slots: {
		inject: (_name, fn) => { fn(); return () => {}; }, register: (_spec, value) => { component = value; },
	} };
	const root = createRoot(dom.window.document.querySelector('#root'));
	const module = loadUi(dom.window);
	const render = () => root.render(React.createElement(component, { sessionId: 's1', useSession: selector => selector({ running, promptError: null }) }));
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
		running = false;
		await React.act(async () => { render(); });
		assert.equal(dom.window.document.querySelector('[data-vssaros-stop-feedback]'), null);
	} finally {
		await React.act(async () => root.unmount());
		await cleanup();
		Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act });
		dom.window.close();
	}
});
