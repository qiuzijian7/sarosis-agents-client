/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../lib/client.promptTransport.js', import.meta.url), 'utf8');
function load() {
	let definition;
	const unexpected = () => { throw new Error('custom transport must not run'); };
	const window = { vssarosDshPrompt: { call: unexpected, cancel: unexpected },
		__ModuleLoader__: { load(value) { definition = value; } } };
	new Function('window', 'setTimeout', 'clearTimeout', source)(window, unexpected, unexpected);
	return definition.factory(unexpected);
}

test('compatibility chunk never replaces the official carrier or supplies another acceptance cache', () => {
	const rpc = Object.freeze({ call() {} });
	const services = Object.freeze({ connection: Object.freeze({ rpc }) });
	const ctx = { get: name => services[name], effect() { throw new Error('no transport effect expected'); } };
	const module = load();
	const shell = { state: {} };
	module.install(ctx, shell);
	module.install(ctx, shell);
	assert.equal(services.connection.rpc, rpc);
	assert.deepEqual(shell.state, {});
	assert.deepEqual(module.__test, {});
});

test('queue, steer and cancel retain their original payloads, signals, result and receiver', async () => {
	const calls = [];
	const result = { ok: false, error: { code: 'session/not-found', message: 'missing' } };
	const rpc = { call(...args) { assert.equal(this, rpc); calls.push(args); return Promise.resolve(result); } };
	const original = rpc.call;
	load().install({ get: name => name === 'connection' ? { rpc } : undefined }, {});
	const controller = new AbortController();
	for (const [endpoint, mode] of [['session/prompt', 'queue'], ['session/prompt', 'steer'], ['session/cancel', undefined]]) {
		const payload = { args: { request: { requestId: 'request-1', sessionId: 'session-1', mode } } };
		assert.equal(await rpc.call('/api', endpoint, payload, controller.signal), result);
		assert.equal(calls.at(-1)[2], payload);
		assert.equal(calls.at(-1)[3], controller.signal);
	}
	assert.equal(rpc.call, original);
	assert.equal(calls.length, 3);
});

test('official carrier failures are not transformed into synthetic success or retried', async () => {
	const error = new Error('transport failed');
	let calls = 0;
	const rpc = { call: async () => { calls++; throw error; } };
	load().install({ get: () => ({ rpc }) }, {});
	await assert.rejects(rpc.call('/api', 'session/prompt', {}), value => value === error);
	assert.equal(calls, 1);
});

test('the compatibility chunk stays shipped and independently loadable', () => {
	const entry = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
	const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	assert.ok(manifest.files.includes('lib/client.promptTransport.js'));
	assert.match(entry, /const ALWAYS_CHUNKS = \[[^\]]*"\.\/client\.promptTransport\.js"/);
	assert.match(entry, /require\.async\("\.\/client\.promptTransport\.js"\)/);
});
