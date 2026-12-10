import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { buildSync } = require('esbuild');
const { JSDOM } = require('jsdom');
const react = require('react');
const { act, createElement: h } = react;
const { createRoot } = require('react-dom/client');
const endpoint = '/x/kb/api/session-archive-settings';
const targets = [
	{ vaultId: 'a', name: 'Vault A', categories: ['Work/Reports', 'Study/Reports'] },
	{ vaultId: 'b', name: 'Vault B', categories: ['Reference/Docs'] },
];
const initial = { enabled: false, vaultId: null, category: null, revision: 0, changedAt: 0 };
const configured = { enabled: true, vaultId: 'a', category: 'Work/Reports', revision: 4, changedAt: 100 };
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
const loaded = (settings = initial, catalogue = targets) => response({ ok: true, settings, targets: catalogue });

const sideview = new URL('../../../src/vs/sessions/contrib/agentStudio/webview/src/kbSideview/index.tsx', import.meta.url);
const fallback = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
// Render the actual settings entry points, not the generated bundle or a copied state machine.
const tsx = buildSync({ entryPoints: [fileURLToPath(sideview)], bundle: true, write: false, format: 'cjs', jsx: 'automatic', external: ['react', 'react-dom'] }).outputFiles[0].text;
const runSideview = new Function('require', 'module', 'window', 'document', tsx);
const runFallback = new Function('window', fallback.replace('exports.install = install;', 'exports.KbSettingsPage = KbSettingsPage; exports.install = install;'));

async function harness(t, entry, handle) {
	const { window } = new JSDOM('<!doctype html><html lang="zh-CN"><div id="mount"></div></html>', { url: 'http://localhost/' });
	const { document } = window;
	const requests = [];
	const fetch = async (url, init = {}) => {
		if (url !== endpoint) { return response({ ok: false }, 404); }
		const method = init.method || 'GET';
		requests.push({ method, credentials: init.credentials, body: init.body ? JSON.parse(init.body) : undefined });
		return handle(method);
	};
	const saved = [];
	for (const [key, value] of Object.entries({ window, document, navigator: window.navigator, fetch, IS_REACT_ACT_ENVIRONMENT: true })) {
		saved.push([key, Object.getOwnPropertyDescriptor(globalThis, key)]);
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const root = createRoot(document.getElementById('mount'));
	t.after(async () => {
		await act(async () => root.unmount());
		window.close();
		for (const [key, descriptor] of saved) {
			if (descriptor) { Object.defineProperty(globalThis, key, descriptor); } else { delete globalThis[key]; }
		}
	});
	if (entry === 'sideview') {
		const module = { exports: {} };
		runSideview(require, module, window, document);
		const data = { vaultName: 'Fixture', vaults: [], noteCount: 0, tree: [], tags: [] };
		const actions = { loadDoc: async () => null, preferInlineSettings: true };
		await act(async () => root.render(h(module.exports.KbSideview, { data, actions })));
		await act(async () => document.querySelector('[title="知识库设置"]').click());
		assert.ok(document.querySelector('[data-kb-settings]'), 'sideview must open actual settings tab');
	} else {
		let Component;
		window.__ModuleLoader__ = { load: ({ factory }) => { Component = factory(require).KbSettingsPage; } };
		runFallback(window);
		await act(async () => root.render(h(Component, {})));
	}
	const section = document.querySelector('[data-kb-session-archive-settings]');
	assert.ok(section, 'missing session archive section in knowledge-base settings');
	const get = selector => {
		const element = section.querySelector(selector);
		assert.ok(element, `missing ${selector}`);
		return element;
	};
	return {
		section, requests, toggle: get('input[type=checkbox]'), vault: get('[data-kb-archive-vault]'), category: get('[data-kb-archive-category]'),
		save: get('[data-kb-archive-save]'), reload: get('[data-kb-archive-reload]'),
		status: () => get('[data-kb-archive-status]').textContent,
		click: async element => act(async () => element.click()),
		select: async (element, value) => act(async () => {
			element.value = value; element.dispatchEvent(new window.Event('change', { bubbles: true }));
		}),
		online: async value => act(async () => {
			Object.defineProperty(window.navigator, 'onLine', { configurable: true, value });
			window.dispatchEvent(new window.Event(value ? 'online' : 'offline'));
		}),
	};
}

for (const entry of ['sideview', 'fallback']) {
	await test(`${entry}: valid target and one revisioned POST; only the Host confirms`, async t => {
		let confirm;
		const pending = new Promise(resolve => { confirm = resolve; });
		const ui = await harness(t, entry, method => method === 'GET' ? loaded() : pending);
		assert.equal(ui.toggle.checked, false);
		assert.equal(ui.save.disabled, true);
		assert.match(ui.section.textContent, /仅.*本地|只.*本地/);
		assert.match(ui.section.textContent, /不补录|不回填/);
		await ui.click(ui.toggle);
		assert.equal(ui.save.disabled, true);
		await ui.select(ui.vault, 'a');
		assert.deepEqual([...ui.category.options].map(option => option.value).filter(Boolean), ['Work/Reports', 'Study/Reports']);
		await ui.select(ui.category, 'Study/Reports');
		await ui.select(ui.vault, 'b');
		assert.equal(ui.category.value, '', 'changing vault clears the selected category');
		await ui.select(ui.category, 'Reference/Docs');
		assert.deepEqual(ui.requests, [{ method: 'GET', credentials: 'same-origin', body: undefined }]);
		const before = ui.status();
		await act(async () => { ui.save.click(); ui.save.click(); });
		assert.equal(ui.save.disabled, true);
		assert.equal(ui.status(), before, 'draft cannot change confirmed status before Host responds');
		assert.deepEqual(ui.requests.slice(1), [{ method: 'POST', credentials: 'same-origin', body: { enabled: true, vaultId: 'b', category: 'Reference/Docs', expectedRevision: 0 } }]);
		await act(async () => confirm(response({ ok: true, settings: { ...configured, category: 'Study/Reports', revision: 1 } })));
		assert.equal(ui.vault.value, 'a', 'the Host response is the source of truth');
		assert.equal(ui.category.value, 'Study/Reports');
		assert.match(ui.status(), /已启用/);
	});
	await test(`${entry}: failed GET and browser offline prevent POST; reload recovers`, async t => {
		let reads = 0;
		const ui = await harness(t, entry, method => {
			assert.equal(method, 'GET');
			if (reads++ === 0) { throw new TypeError('Failed to fetch'); }
			return loaded(configured);
		});
		assert.equal(ui.save.disabled, true);
		assert.ok(ui.section.querySelector('[role=alert]'));
		await ui.click(ui.save);
		assert.equal(ui.requests.length, 1);
		await ui.click(ui.reload);
		assert.equal(ui.toggle.checked, true);
		await ui.click(ui.toggle);
		assert.equal(ui.save.disabled, false);
		await ui.online(false);
		assert.equal(ui.save.disabled, true);
		await ui.click(ui.save);
		assert.equal(ui.requests.length, 2);
		await ui.online(true);
		assert.equal(ui.save.disabled, false);
	});
	await test(`${entry}: removed destination can be disabled without changing it`, async t => {
		const ui = await harness(t, entry, method => method === 'GET' ? loaded(configured, []) : response({ ok: true, settings: { ...configured, enabled: false, revision: 5 } }));
		assert.equal(ui.toggle.checked, true);
		assert.equal(ui.save.disabled, true);
		assert.match(ui.section.textContent, /不可用/);
		await ui.click(ui.toggle);
		assert.equal(ui.save.disabled, false);
		await ui.click(ui.save);
		assert.deepEqual(ui.requests[1].body, { enabled: false, vaultId: 'a', category: 'Work/Reports', expectedRevision: 4 });
		assert.match(ui.status(), /未启用/);
	});
	await test(`${entry}: conflict and malformed success require reload without claiming success`, async t => {
		let writes = 0;
		const ui = await harness(t, entry, method => {
			if (method === 'GET') { return loaded(configured); }
			if (writes++ === 0) { return response({ ok: false, code: 'stale_revision', settings: { ...configured, revision: 5 } }, 409); }
			return response({ ok: true });
		});
		await ui.click(ui.toggle);
		await ui.click(ui.save);
		assert.equal(ui.toggle.checked, false, 'a failed save retains the draft');
		assert.match(ui.status(), /已启用/);
		assert.match(ui.section.querySelector('[role=alert]').textContent, /重新读取/);
		assert.equal(ui.save.disabled, true);
		await ui.click(ui.save);
		assert.equal(writes, 1);
		await ui.click(ui.reload);
		await ui.click(ui.toggle);
		await ui.click(ui.save);
		assert.equal(writes, 2);
		assert.match(ui.status(), /已启用/);
		assert.equal(ui.save.disabled, true);
	});
}
