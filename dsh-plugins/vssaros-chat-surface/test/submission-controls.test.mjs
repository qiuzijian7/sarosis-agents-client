/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import React from 'react';

const source = readFileSync(new URL('../lib/client.submissionControls.js', import.meta.url), 'utf8');
function load() {
	let definition;
	const unexpected = () => { throw new Error('custom submission controls must not run'); };
	const window = { __ModuleLoader__: { load(value) { definition = value; } } };
	new Function('window', 'setTimeout', 'clearTimeout', source)(window, unexpected, unexpected);
	return definition.factory(name => { assert.equal(name, 'react'); return React; });
}

const { bundled } = JSON.parse(readFileSync(new URL('../../dsh-compat.json', import.meta.url), 'utf8'));
const runtimeRoot = process.env.DSH_RUNTIME_ROOT
	? pathToFileURL(path.resolve(process.env.DSH_RUNTIME_ROOT) + path.sep)
	: new URL(`../../../dsh-runtime/${bundled}/`, import.meta.url);
const runtime = new URL("node_modules/@deepseek-ai/", runtimeRoot);
const entries = [
	['ConversationController', 'dsh-client-ui-conversation/src/client/service.ts'],
	['Session', 'dsh-api-session-controller/src/client/sessions/session.ts'],
	['SubmitMachine', 'dsh-client-ui-conversation/src/client/input/machine.ts'],
].map(([name, path]) => `export { ${name} } from ${JSON.stringify(fileURLToPath(new URL(path, runtime)))};`).join('\n');
const storeFixture = {
	name: 'official-client-store-test-fixture',
	setup(build) {
		build.onResolve({ filter: /^@deepseek-ai\/dsh-client-store$/ }, () => ({ path: 'store', namespace: 'fixture' }));
		build.onLoad({ filter: /^store$/, namespace: 'fixture' }, () => ({ contents: `
			export function notifySubscribers(listeners) { for (const listener of [...listeners]) listener(); }
			export function createSnapshotStore(initial) {
				let value = initial; const listeners = new Set();
				return { getSnapshot: () => value,
					subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
					set: next => { value = next; notifySubscribers(listeners); } };
			}
		`, loader: 'js' }));
	},
};
const result = await build({ stdin: { contents: entries, resolveDir: fileURLToPath(runtime), loader: 'ts' },
	bundle: true, platform: 'node', format: 'cjs', target: 'node22', write: false, logLevel: 'error', plugins: [storeFixture] });
const compiled = new Module(fileURLToPath(import.meta.url));
compiled.require = createRequire(import.meta.url);
compiled._compile(result.outputFiles[0].text, fileURLToPath(import.meta.url));
const { ConversationController, Session, SubmitMachine } = compiled.exports;

function fixture(t) {
	const receipt = Promise.withResolvers();
	const entered = Promise.withResolvers();
	const calls = [];
	const session = new Session('session-1', { session: { prompt: (request, signal) => {
		calls.push({ request, signal }); entered.resolve(); return receipt.promise;
	} } });
	const conversation = {
		resolveDraftAttachments: () => [], fileUploads: { getSnapshot: () => ({}) },
		releaseDraftAttachments() {}, settleSubmittedAttachments() {},
	};
	load().install({ get: () => conversation }, {});
	t.after(async () => { receipt.resolve({ ok: true, value: { accepted: true } }); await session.dispose(); });
	const send = (accept, signal) => ConversationController.prototype.sendSession.call(conversation, session, 'draft', [], 'queue', signal, accept);
	return { session, conversation, calls, receipt, entered, send };
}

function startMachine() {
	const machine = new SubmitMachine();
	const [effect] = machine.dispatch({ type: 'enter', draft: 'draft', attachmentIds: [], occurrences: [], quotes: [], mode: 'queue' });
	assert.equal(machine.state.phase, 'sending');
	return { machine, attempt: effect.attempt };
}

test('compatibility install never wraps sendSession or sessionOf and adds no controls, services or timers', () => {
	const conversation = Object.freeze({ sendSession() {} });
	const inputTriggers = Object.freeze({ sessionOf() {} });
	const services = Object.freeze({ conversation, inputTriggers });
	const ctx = { get: name => services[name], effect() { throw new Error('no submission effect expected'); },
		reflect: { provide() { throw new Error('no custom submission service expected'); } } };
	const shell = { state: {} };
	const module = load();
	module.install(ctx, shell);
	module.install(ctx, shell);
	assert.deepEqual(shell.state, {});
	assert.deepEqual(Object.keys(module.__test), ['createStopFeedback']);
});

test('actual official receipt accepts the prompt and the official machine commits the draft', async t => {
	const f = fixture(t);
	const { machine, attempt } = startMachine();
	let accepted = 0;
	const sending = f.send(() => accepted++);
	await f.entered.promise;
	assert.equal(accepted, 0);
	assert.equal(machine.state.phase, 'sending');
	f.receipt.resolve({ ok: true, value: { accepted: true } });
	assert.deepEqual(await sending, { kind: 'success' });
	assert.equal(accepted, 1);
	assert.deepEqual(machine.dispatch({ type: 'sink-settled', attempt, ok: true }), [{ type: 'commit-draft', retainSuffixOf: null }]);
	assert.equal(machine.state.phase, 'plain');
});

test('actual official Inbox proof accepts before the RPC receipt without waiting for model output', async t => {
	const f = fixture(t);
	let accepted = 0;
	const sending = f.send(() => accepted++);
	await f.entered.promise;
	const message = { id: 'message-1', role: 'user', content: [{ type: 'text', text: 'draft' }],
		source: { kind: 'user', rpcId: f.calls[0].request.requestId } };
	f.session.projections.apply('inbox', { 'next-turn': [message], 'next-step': [] }, 1);
	assert.deepEqual(await sending, { kind: 'success' });
	assert.equal(accepted, 1);
	f.receipt.resolve({ ok: true, value: { accepted: true } });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(accepted, 1);
	assert.equal(f.calls.length, 1);
});

test('a different request identity cannot acknowledge an official pending submission', async t => {
	const f = fixture(t);
	let accepted = 0;
	const sending = f.send(() => accepted++);
	await f.entered.promise;
	f.session.projections.apply('inbox', { 'next-turn': [{ id: 'unrelated', role: 'user', content: [],
		source: { kind: 'user', rpcId: 'different-request' } }], 'next-step': [] }, 1);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(accepted, 0);
	f.receipt.resolve({ ok: true, value: { accepted: true } });
	await sending;
	assert.equal(accepted, 1);
});

test('official refusal retains the draft and remains a failure rather than synthesized success', async t => {
	const f = fixture(t);
	const { machine, attempt } = startMachine();
	let accepted = 0;
	const sending = f.send(() => accepted++);
	await f.entered.promise;
	f.receipt.resolve({ ok: false, error: { code: 'session/not-found', message: 'missing' } });
	assert.deepEqual(await sending, { kind: 'error' });
	assert.equal(accepted, 0);
	assert.deepEqual(machine.dispatch({ type: 'sink-settled', attempt, ok: false }), []);
	assert.equal(machine.state.phase, 'plain');
	assert.equal(f.session.getSnapshot().promptError.error.code, 'session/not-found');
});

test('official request receives the original AbortSignal and no wrapper retries after cancellation', async t => {
	const f = fixture(t);
	const controller = new AbortController();
	const sending = f.send(undefined, controller.signal);
	await f.entered.promise;
	assert.equal(f.calls[0].signal, controller.signal);
	const error = new Error('caller cancelled');
	controller.abort(error);
	f.receipt.reject(error);
	await assert.rejects(sending, value => value === error);
	assert.equal(f.calls.length, 1);
});

test('official machine rejects late settlement of a released attempt without clearing the replacement draft', () => {
	const { machine, attempt } = startMachine();
	machine.dispatch({ type: 'release' });
	const [replacement] = machine.dispatch({ type: 'enter', draft: 'edited draft', attachmentIds: [], occurrences: [], quotes: [], mode: 'queue' });
	assert.deepEqual(machine.dispatch({ type: 'sink-settled', attempt, ok: true }), []);
	assert.equal(machine.state.phase, 'sending');
	assert.deepEqual(machine.dispatch({ type: 'sink-settled', attempt: replacement.attempt, ok: false }), []);
	assert.equal(machine.state.phase, 'plain');
});

test('compatibility chunk remains included in the real module loading path', () => {
	const entry = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
	const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	assert.ok(manifest.files.includes('lib/client.submissionControls.js'));
	assert.match(entry, /const ALWAYS_CHUNKS = \[[^\]]*"\.\/client\.submissionControls\.js"/);
	assert.match(entry, /require\.async\("\.\/client\.submissionControls\.js"\)/);
});
