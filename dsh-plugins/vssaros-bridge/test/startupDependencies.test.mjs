import assert from 'node:assert/strict';
import test from 'node:test';
import net from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { apply, inject } from '../lib/index.js';

function fixture() {
	const services = new Map();
	const injections = [];
	const handlers = new Map();
	const cleanups = [];
	const effect = fn => { const cleanup = fn(); if (typeof cleanup === 'function') { cleanups.push(cleanup); } return cleanup; };
	const ctx = {
		webServer: { port: 3210, host: '127.0.0.1', register: () => () => {} },
		connection: { requestRejection: () => null, authenticatedUrl: url => url + '?token=test-auth' },
		workspaceRegistry: {}, agents: {}, sessionController: {}, settings: {}, credentials: {}, llm: {},
		get: name => services.get(name), reflect: { get: name => services.get(name) },
		provide: (name, service) => services.set(name, service),
		effect,
		on: (event, fn) => { handlers.set(event, fn); return () => handlers.delete(event); },
		emit() {},
		inject: (names, fn) => { injections.push({ names, fn }); },
	};
	return { ctx, services, handlers, injections, effect, close: async () => { for (const cleanup of cleanups.reverse()) { await cleanup(); } } };
}

async function connect(pipe) {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection(pipe);
		socket.once('error', reject);
		socket.once('connect', () => { socket.removeListener('error', reject); resolve(socket); });
	});
}

async function request(socket, token) {
	return new Promise((resolve, reject) => {
		let text = '';
		const timer = setTimeout(() => { cleanup(); reject(new Error('fixture request timed out')); }, 2000);
		const cleanup = () => { clearTimeout(timer); socket.off('data', read); socket.off('error', failed); };
		const failed = error => { cleanup(); reject(error); };
		const read = chunk => {
			text += chunk;
			const at = text.indexOf('\n');
			if (at < 0) { return; }
			cleanup(); resolve(JSON.parse(text.slice(0, at)));
		};
		socket.on('data', read); socket.once('error', failed);
		socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'client.register', params: { token, instanceId: 'fixture' } }) + '\n');
	});
}

test('real bridge pipe accepts authenticated registration before tools exist; TOF tools remain scoped and approval-gated', async t => {
	assert.ok(!inject.includes('tools'));
	for (const required of ['connection', 'webServer', 'credentials', 'sessionController']) { assert.ok(inject.includes(required)); }
	const f = fixture();
	const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\vssaros-startup-test-${randomUUID()}` : join(tmpdir(), `vssaros-${randomUUID()}.sock`);
	t.after(f.close);
	apply(f.ctx, { pipe, token: 'fixture-token', idleTtlMs: 0 });
	await new Promise(resolve => setImmediate(resolve));
	const socket = await connect(pipe);
	t.after(() => socket.destroy());
	const response = await request(socket, 'fixture-token');
	assert.equal(response.result.host.port, 3210);
	assert.equal(response.result.host.origin, 'http://127.0.0.1:3210');
	const injection = f.injections.find(row => row.names.join(',') === 'tools');
	assert.ok(injection);
	const tools = new Map(), disposers = [];
	injection.fn({ tools: { register(definition) { tools.set(definition.name, definition); return () => tools.delete(definition.name); } },
		effect(fn) { const cleanup = fn(); if (cleanup) { disposers.push(cleanup); } } });
	assert.ok(tools.has('tof_status'));
	assert.ok(tools.has('tof_signin'));
	assert.ok(tools.has('tof_signout'));
	const gate = f.handlers.get('tools/pre-execute');
	assert.equal(gate({ name: 'tof_signin' }, () => 'pass').kind, 'ask');
	assert.equal(gate({ name: 'tof_signout' }, () => 'pass').kind, 'ask');
	assert.equal(gate({ name: 'tof_status' }, () => 'pass'), 'pass');
	for (const cleanup of disposers) { cleanup(); }
	assert.equal(tools.size, 0);
	const denied = await connect(pipe);
	t.after(() => denied.destroy());
	const invalid = await request(denied, 'wrong-token');
	assert.equal(invalid.error.code, -32002);
	assert.equal(invalid.result, undefined);
});
