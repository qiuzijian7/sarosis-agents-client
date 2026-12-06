/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { apply } from '../lib/index.js';

const origin = 'http://127.0.0.1:7000';
const authUrl = `${origin}/?token=web-token`;

async function startBridge(t, services) {
	const endpoint = `vssaros-bridge-${randomUUID()}`;
	const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${endpoint}` : join(tmpdir(), endpoint + '.sock');
	const disposers = [];
	const ctx = {
		webServer: { host: '127.0.0.1', port: 7000, register: () => () => {} },
		credentials: { get: async () => undefined },
		tools: { register: () => () => {} },
		effect(fn) { disposers.push(fn()); },
		on: () => () => {},
		inject: () => {},
		provide: () => {},
		get: () => undefined,
		emit: () => {},
		...services,
	};
	t.after(() => {
		for (const dispose of disposers.reverse()) {
			dispose?.();
		}
	});
	apply(ctx, { pipe, token: 'bridge-token', idleTtlMs: 0 });
	const socket = net.connect(pipe);
	t.after(() => socket.destroy());
	await once(socket, 'connect');
	const replies = createInterface({ input: socket, terminal: false });
	const call = async (method, params) => {
		const reply = once(replies, 'line', { signal: AbortSignal.timeout(2000) });
		socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
		return JSON.parse((await reply)[0]);
	};
	return { call, register: () => call('client.register', { token: 'bridge-token', instanceId: 'test' }) };
}

test('bridge handshake uses the legacy dsh signer when present', async t => {
	const bridge = await startBridge(t, {
		connection: { authenticatedUrl: base => `${base}?token=web-token` },
	});
	assert.equal((await bridge.register()).result.host.authUrl, authUrl);
});

test('bridge handshake waits for the dsh entry URL provider and can retry without crashing the host', async t => {
	let loaderWaits = 0;
	let publishToken = false;
	const bridge = await startBridge(t, {
		connection: {},
		get: service => service === 'loader' ? { await: async () => { publishToken = ++loaderWaits === 2; } } : undefined,
		emit(webServer, event, base, entries) {
			if (event === 'webserver/entry-url') {
				assert.equal(webServer, this.webServer);
				assert.equal(base, origin + '/');
				entries.push({ url: 'http://127.0.0.1:7001/?token=other-host' }, { url: base });
				if (publishToken) {
					entries.push({ url: authUrl });
				}
			}
		},
	});
	assert.equal((await bridge.register()).error.code, -32000);
	assert.equal(loaderWaits, 1);
	assert.equal((await bridge.call('host.ping')).error.code, -32001);
	assert.equal((await bridge.register()).result.host.authUrl, authUrl);
	assert.equal(loaderWaits, 2);
	assert.deepEqual((await bridge.call('host.ping')).result, { ok: true, clients: 1, instances: ['test'] });
});
