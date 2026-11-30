import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { apply } from '../lib/index.js';
import { upsertInstalled, readInstalled } from '../lib/installedLedger.js';
import { MARKET_JWT_REF } from '../lib/marketClient.js';

async function withHost(pluginManager, fn) {
	const root = await mkdtemp(join(tmpdir(), 'marketplace-upgrade-'));
	const originalFetch = globalThis.fetch;
	const disposers = [];
	let handler;
	const detail = {
		kind: 'plugin', slug: 'opaque-market-slug', name: 'Demo plugin', latest_version: '1.1.0',
		versions: ['1.0.0', '1.1.0'].map(version => ({ version, manifest: { distribution: { type: 'npm', name: 'demo-plugin' } } })),
	};
	globalThis.fetch = async () => new Response(JSON.stringify(detail), { headers: { 'content-type': 'application/json' } });
	const services = {
		pluginManager,
		credentials: { resolve: async ref => ref === MARKET_JWT_REF ? { value: 'fixture-token' } : undefined },
		webServer: { register: route => { handler = route.handler; return () => {}; } },
		connection: { requestRejection: () => null },
	};
	const ctx = {
		on: () => () => {},
		effect: fn => { const dispose = fn(); if (typeof dispose === 'function') { disposers.push(dispose); } return dispose; },
	};
	ctx.inject = (keys, fn) => {
		if (keys.every(key => key in services)) { const dispose = fn({ ...ctx, ...services }); if (typeof dispose === 'function') { disposers.push(dispose); } }
	};
	try {
		await upsertInstalled(root, { kind: 'plugin', storeId: detail.slug, packageName: 'demo-plugin', version: '1.0.0' });
		await apply(ctx, { dataRoot: root, marketEndpoint: 'http://localhost' });
		async function action(op, params = {}) {
			const req = Readable.from([Buffer.from(JSON.stringify({ op, params: { kind: 'plugin', slug: detail.slug, ...params } }))]);
			Object.assign(req, { method: 'POST', url: '/x/marketplace/api/action' });
			let body;
			await handler(req, { writeHead: () => {}, end: text => { body = JSON.parse(text); } });
			return body;
		}
		await fn({ action, detail, ledger: () => readInstalled(root) });
	} finally {
		for (const dispose of disposers.reverse()) { dispose(); }
		globalThis.fetch = originalFetch;
		await rm(root, { recursive: true, force: true });
	}
}

test('预览优先选择明确最新版本，同时保留用户指定版本', async () => {
	await withHost({}, async ({ action }) => {
		const latest = await action('previewInstall');
		const selected = await action('previewInstall', { version: '1.0.0' });
		const missing = await action('previewInstall', { version: '9.9.9' });
		assert.deepEqual({ latest: latest.version, selected: selected.version, missing: missing.ok },
			{ latest: '1.1.0', selected: '1.0.0', missing: false });
	});
});

test('升级使用官方 updateBundle 并在确认成功后更新台账', async () => {
	const calls = [];
	const pm = {
		installBundle: async () => { throw new Error('升级不应调用新增安装'); },
		updateBundle: async (...args) => { calls.push(args); return { result: { changed: true, application: 'restart-required' } }; },
	};
	await withHost(pm, async ({ action, ledger }) => {
		const result = await action('upgrade', { version: '1.1.0' });
		assert.deepEqual({ ok: result.ok, restartRequired: result.restartRequired, version: (await ledger())[0].version, calls },
			{ ok: true, restartRequired: true, version: '1.1.0', calls: [['demo-plugin', '1.1.0', undefined]] });
	});
});

test('升级优先使用所选版本 manifest，忽略过时的包级发布源投影', async () => {
	const calls = [];
	const pm = { installBundle: async () => { throw new Error('Unexpected install'); }, updateBundle: async (...args) => { calls.push(args); return { result: { application: 'applied' } }; } };
	await withHost(pm, async ({ action, detail }) => {
		detail.versions[1].distribution = { type: 'npm', name: 'outdated-projection' };
		const result = await action('upgrade', { version: '1.1.0' });
		assert.deepEqual({ ok: result.ok, calls }, { ok: true, calls: [['demo-plugin', '1.1.0', undefined]] });
	});
});

test('官方升级失败保留旧台账并显示诊断；商品不能更换包名', async () => {
	let calls = 0;
	const pm = {
		installBundle: async () => { throw new Error('unexpected install'); },
		updateBundle: async () => { calls++; return { result: { application: 'failed', error: { code: 'operation-error', diagnostic: 'HMR module path missing' } } }; },
	};
	await withHost(pm, async ({ action, detail, ledger }) => {
		const failed = await action('upgrade', { version: '1.1.0' });
		detail.versions[1].manifest.distribution.name = 'another-plugin';
		const renamed = await action('upgrade', { version: '1.1.0' });
		assert.deepEqual({ ok: failed.ok, error: failed.error, renamed: renamed.ok, version: (await ledger())[0].version, calls },
			{ ok: false, error: 'HMR module path missing', renamed: false, version: '1.0.0', calls: 1 });
	});
});

test('升级恢复失败时显示两次失败，不谎报原版本已恢复', async () => {
	const pm = {
		installBundle: async () => { throw new Error('unexpected install'); },
		updateBundle: async () => ({ result: { application: 'failed', error: { diagnostic: 'new module failed' } },
			restore: { application: 'failed', error: { diagnostic: 'old module failed' } } }),
	};
	await withHost(pm, async ({ action, ledger }) => {
		const failed = await action('upgrade', { version: '1.1.0' });
		assert.deepEqual({ ok: failed.ok, restore: failed.restoreApplication, version: (await ledger())[0].version },
			{ ok: false, restore: 'failed', version: '1.0.0' });
		assert.match(failed.error, /new module failed.*恢复原版本也失败：old module failed/);
	});
});
