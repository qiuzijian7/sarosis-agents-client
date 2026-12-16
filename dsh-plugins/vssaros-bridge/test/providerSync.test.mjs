/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * providers.sync 真跑 apply() 的端到端回归（2026-12-16）：
 * 打开 IDE 后的首轮同步不得删掉用户在 dsh 设置页自建的 vssaros- 路由。
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { apply } from '../lib/index.js';

async function startBridge(t, services) {
	const endpoint = `vssaros-bridge-${randomUUID()}`;
	const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${endpoint}` : join(tmpdir(), endpoint + '.sock');
	const disposers = [];
	const ctx = {
		webServer: { host: '127.0.0.1', port: 7000, register: () => () => {} },
		connection: { authenticatedUrl: base => `${base}?token=web-token` },
		credentials: { get: async () => undefined, set: async () => {} },
		tools: { register: () => () => {} },
		effect(fn) { disposers.push(fn()); },
		on: () => () => {},
		inject: () => {},
		provide: () => {},
		get: () => undefined,
		emit: () => {},
		...services,
	};
	t.after(() => { for (const dispose of disposers.reverse()) { dispose?.(); } });
	apply(ctx, { pipe, token: 'bridge-token', idleTtlMs: 0 });
	const socket = net.connect(pipe);
	t.after(() => socket.destroy());
	await once(socket, 'connect');
	const replies = createInterface({ input: socket, terminal: false });
	let id = 0;
	const call = async (method, params) => {
		const reply = once(replies, 'line', { signal: AbortSignal.timeout(3000) });
		socket.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
		return JSON.parse((await reply)[0]);
	};
	await call('client.register', { token: 'bridge-token', instanceId: 'test' });
	return { call };
}

test('providers.sync 只删显式 removedRoutes，用户自建的 vssaros-swtich 原样保留', async t => {
	const providers = {
		'vssaros-codebuddy': { api: 'openai-completions', baseURL: 'https://example.com/v1', models: [{ id: 'auto' }] },
		'vssaros-swtich': { api: 'openai-completions', baseURL: 'https://switch.example.com/v1', models: [{ id: 'claude-opus-5.5' }] },
		'vssaros-ollama': { api: 'openai-completions', baseURL: 'http://127.0.0.1:11434', models: [{ id: 'qwen3' }] },
		'my-openai': { api: 'openai-completions', baseURL: 'https://my.example.com/v1', models: [{ id: 'gpt-5' }] },
	};
	const opsHistory = [];
	const settings = {
		describe: () => [{ ns: 'llm-pi-ai', revision: 1, value: { providers } }],
		mutate: async (_ns, ops) => {
			opsHistory.push(ops);
			for (const op of ops) {
				if (op.op === 'unset') { delete providers[op.path[1]]; }
				else { providers[op.path[1]] = op.value; }
			}
		},
	};
	const bridge = await startBridge(t, {
		settings,
		llm: { listProviders: () => Object.keys(providers).map(provider => ({ provider })), listModels: async () => [] },
	});
	const entry = {
		route: 'vssaros-openrouter', displayName: 'OpenRouter', api: 'openai-completions',
		baseURL: 'https://openrouter.ai/api/v1', models: [{ id: 'm' }],
	};
	const reply = await bridge.call('providers.sync', {
		providers: [entry], credentials: [], removedRoutes: ['vssaros-ollama'],
	});
	assert.equal(reply.error, undefined, JSON.stringify(reply));
	assert.ok(reply.result.routes.includes('vssaros-openrouter'));
	assert.ok(providers['vssaros-swtich'], '用户自建路由必须保留');
	// 只取 providers.sync 那次 mutate（含负载路由写入），排除 CodeBuddy 服务自身的异步撤路由。
	const syncOps = opsHistory.find(ops => ops.some(o => o.op === 'set' && o.path[1] === 'vssaros-openrouter')) ?? [];
	assert.ok(!syncOps.some(o => o.op === 'unset' && o.path[1] === 'vssaros-codebuddy'), 'providers.sync 不得删除 Host 自持路由');
	assert.ok(providers['my-openai'], '非 vssaros- 路由必须保留');
	assert.equal(providers['vssaros-ollama'], undefined, '显式删除清单内的路由应被删除');
	assert.ok(providers['vssaros-openrouter'], '负载里的路由应被写入');
	assert.ok(!syncOps.some(o => o.op === 'set' && o.path.length === 1 && o.path[0] === 'providers'), '不得再整批替换 providers');
	assert.ok(!syncOps.some(o => o.op === 'unset' && o.path[1] === 'vssaros-swtich'), '不得删除用户自建路由');
});