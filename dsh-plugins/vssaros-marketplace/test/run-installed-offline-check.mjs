import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { apply } from '../lib/index.js';
import { upsertInstalled } from '../lib/installedLedger.js';
import { createMarketClient, MARKET_JWT_REF } from '../lib/marketClient.js';
import { toInstalledItem } from '../lib/shape.js';

test('本机已安装插件清单不依赖远端升级接口或登录', async () => {
	const root = await mkdtemp(join(tmpdir(), 'marketplace-offline-'));
	const originalFetch = globalThis.fetch;
	const disposers = [];
	let handler;
	let remoteCalls = 0;
	globalThis.fetch = async () => { remoteCalls++; throw new Error('offline'); };
	const services = {
		webServer: { register: route => { handler = route.handler; return () => {}; } },
		connection: { requestRejection: () => null },
	};
	const ctx = {
		on: () => () => {},
		effect: fn => { const dispose = fn(); if (typeof dispose === 'function') { disposers.push(dispose); } return dispose; },
	};
	ctx.inject = (keys, fn) => {
		if (keys.every(key => key in services)) { fn({ ...ctx, ...services }); }
	};
	try {
		await upsertInstalled(root, { kind: 'plugin', storeId: 'opaque-market-slug', packageName: 'billion-context', version: '0.1.217' });
		await apply(ctx, { dataRoot: root });
		async function installed(params) {
			const req = Readable.from([Buffer.from(JSON.stringify({ op: 'installed', params }))]);
			Object.assign(req, { method: 'POST', url: '/x/marketplace/api/action' });
			let body;
			await handler(req, { writeHead: () => {}, end: text => { body = JSON.parse(text); } });
			return body;
		}
		const local = await installed({ kind: 'plugin' });
		assert.deepEqual({ ok: local.ok, total: local.total, name: local.items[0].name, version: local.items[0].installedVersion, updateCheck: local.updateCheck, remoteCalls },
			{ ok: true, total: 1, name: 'billion-context', version: '0.1.217', updateCheck: 'skipped', remoteCalls: 0 });
		const checked = await installed({ kind: 'plugin', checkUpdates: true });
		assert.deepEqual({ ok: checked.ok, total: checked.total, updateCheck: checked.updateCheck }, { ok: true, total: 1, updateCheck: 'failed' });
	} finally {
		for (const dispose of disposers.reverse()) { dispose(); }
		globalThis.fetch = originalFetch;
		await rm(root, { recursive: true, force: true });
	}
});

test('升级检查在网络不返回或凭据不返回时均有截止时间', async () => {
	for (const hangingCredentials of [false, true]) {
		let signal;
		const client = createMarketClient({
			credentials: { resolve: async ref => hangingCredentials ? new Promise(() => {}) : ref === MARKET_JWT_REF ? { value: 'fixture-token' } : undefined },
			config: { marketEndpoint: 'http://localhost' },
			fetchImpl: async (_, opts) => { signal = opts.signal; return new Promise(() => {}); },
		});
		await assert.rejects(client.checkUpgrades([{ kind: 'plugin', storeId: 'demo', version: '1' }], { timeoutMs: 25 }), /升级检查超时/);
		if (!hangingCredentials) { assert.equal(signal.aborted, true); }
	}
});

test('不透明商城标识保留，同时用实际 npm 包名展示并支持搜索', () => {
	const item = toInstalledItem({ kind: 'plugin', storeId: 'opaque-id', packageName: 'billion-context', version: '1' });
	assert.deepEqual({ slug: item.slug, name: item.name, packageName: item.packageName }, { slug: 'opaque-id', name: 'billion-context', packageName: 'billion-context' });
});
