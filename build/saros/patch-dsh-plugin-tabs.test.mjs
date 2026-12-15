/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** 构建期守卫：plugin-manager 补丁的锚点、幂等性与设置入口行为。 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { patchDshPluginManagerClientAt } from './patch-dsh-plugin-tabs.mjs';

const ROOT = process.cwd();
const bundledVersion = JSON.parse(readFileSync(join(ROOT, 'dsh-plugins/dsh-compat.json'), 'utf8')).bundled;
const runtimeDir = join(ROOT, 'dsh-runtime', bundledVersion);
const packageDir = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-client-ui-plugin-manager');
const sourceClient = readFileSync(join(packageDir, 'lib/client.js'), 'utf8');
const seedPackageDir = join(runtimeDir, 'profile-seed/profiles/vssaros/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager');
const seedSourceClient = existsSync(join(seedPackageDir, 'lib/client.js')) ? readFileSync(join(seedPackageDir, 'lib/client.js'), 'utf8') : '';
const LOCALES = [['zh', '插件管理'], ['en', 'Plugins'], ['ja', 'プラグイン管理'], ['es', 'Complementos'], ['fr', 'Plugins'], ['de', 'Plugins'], ['ru', 'Плагины'], ['pt', 'Plug-ins']];

function findLocaleEnd(source, start) {
	let i = start + 1;
	let depth = 0;
	let quote = '';
	const templates = [];
	for (; i < source.length; i++) {
		const ch = source[i];
		if (quote) {
			if (ch === '\\') { i++; continue; }
			if (quote === '`' && ch === '$' && source[i + 1] === '{') { templates.push(depth); depth++; i++; quote = ''; continue; }
			if (ch === quote) { quote = ''; }
			continue;
		}
		if (ch === '`' || ch === "'" || ch === '"') { quote = ch; continue; }
		if (ch === '{') { depth++; }
		else if (ch === '}') {
			depth--;
			if (depth === 0) { return i; }
			if (templates.length && depth === templates[templates.length - 1]) { templates.pop(); quote = '`'; }
		}
	}
	return -1;
}
function readSettingsEntry(out, name) {
	const start = out.indexOf('const ' + name + '={');
	const end = findLocaleEnd(out, start + 'const '.length + name.length);
	return out.slice(start, end).match(/settingsEntry:`([^`]+)`/)?.[1];
}

const AFTER_COND = '(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs';
const BEFORE_COND = 'tabs.length>0?(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs';
const AFTER_TAIL = ']})}),(0,react_jsx_runtime.jsx)(ClientSyncNotice';
const BEFORE_TAIL = ':null]})}),(0,react_jsx_runtime.jsx)(ClientSyncNotice';

function stripSettingsEntry(source) {
	let stripped = source.replace(';yield ctx.slots.inject(`settings.section`,()=>ctx.slots.register({name:`settings.section`,id:PANEL_ID,order:15,label:()=>"插件管理",inject:()=>({openPlugins:openList})},VssarosPluginsSettingsLink));', ';');
	stripped = stripped.replace('function VssarosPluginsSettingsLink({close,openPlugins}){(0,react.useEffect)(()=>{close();openPlugins()},[close,openPlugins]);return null}', '');
	for (const [, value] of LOCALES) {
		stripped = stripped.replace(',settingsEntry:`' + value + '`', '');
	}
	return stripped;
}

test('patch keeps the shipped bundle and profile seed in the restored shape', () => {
	assert.equal(sourceClient.includes('tabs.length>0?(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs'), false, '运行版 bundle 必须是页签常显形态');
	assert.equal(sourceClient.includes('"data-plugin-header-part":`tabs`'), true, '页签栏元素必须仍在');
	for (const needle of ['name:`settings.section`,id:PANEL_ID,order:15', 'label:()=>"插件管理"', 'function VssarosPluginsSettingsLink({close,openPlugins})', 'inject:()=>({openPlugins:openList})']) {
		assert.ok(sourceClient.includes(needle), '随包 bundle 缺设置入口: ' + needle);
	}
	for (const [name, value] of LOCALES) {
		assert.equal(readSettingsEntry(sourceClient, name), value, 'missing settingsEntry for ' + name);
	}
	const seed = join(runtimeDir, 'profile-seed/profiles/vssaros/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js');
	if (existsSync(seed)) {
		const seedText = readFileSync(seed, 'utf8');
		assert.ok(seedText.includes('name:`settings.section`,id:PANEL_ID,order:15'), 'profile-seed bundle 也必须含设置入口');
		assert.equal(seedText.includes('tabs.length>0?(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs'), false, 'profile-seed bundle 的页签常显补丁不能丢');
	}
});

test('patch restores the removed settings entry and locales, is idempotent, and rejects unreviewed versions', () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-plugin-tabs-'));
	try {
		mkdirSync(join(dir, 'lib'), { recursive: true });
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-client-ui-plugin-manager', version: bundledVersion }));
		writeFileSync(join(dir, 'lib/client.js'), stripSettingsEntry(sourceClient));
		assert.equal(patchDshPluginManagerClientAt(dir), true);
		const once = readFileSync(join(dir, 'lib/client.js'), 'utf8');
		assert.ok(once.includes('name:`settings.section`,id:PANEL_ID,order:15'));
		assert.ok(once.includes('function VssarosPluginsSettingsLink({close,openPlugins})'));
		for (const [name, value] of LOCALES) {
			assert.equal(readSettingsEntry(once, name), value, 'missing settingsEntry for ' + name);
		}
		assert.equal(patchDshPluginManagerClientAt(dir), false, 'second run must be a no-op');
		assert.equal(readFileSync(join(dir, 'lib/client.js'), 'utf8'), once);
		// The profile seed still has the old tab condition; the patch must handle both states.
		const seedDir = mkdtempSync(join(tmpdir(), 'vssaros-plugin-tabs-seed-'));
		try {
			mkdirSync(join(seedDir, 'lib'), { recursive: true });
			cpSync(join(packageDir, 'package.json'), join(seedDir, 'package.json'));
			// 构造未打补丁的旧形态（tabs.length>0? + :null 尾部 + 无设置入口），验证新补丁同时处理旧种子。
			const oldShape = sourceClient
				.replace(AFTER_COND, BEFORE_COND)
				.replace(AFTER_TAIL, BEFORE_TAIL);
			writeFileSync(join(seedDir, 'lib/client.js'), stripSettingsEntry(oldShape));
			assert.equal(patchDshPluginManagerClientAt(seedDir), true);
			const seedPatched = readFileSync(join(seedDir, 'lib/client.js'), 'utf8');
			assert.equal(seedPatched.includes('tabs.length>0?(0,react_jsx_runtime.jsx)'), false);
			assert.ok(seedPatched.includes('name:`settings.section`,id:PANEL_ID,order:15'));
			assert.equal(patchDshPluginManagerClientAt(seedDir), false);
		} finally {
			rmSync(seedDir, { recursive: true, force: true });
		}
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-client-ui-plugin-manager', version: '9.9.9' }));
		assert.throws(() => patchDshPluginManagerClientAt(dir), /requires @deepseek-ai\/dsh-client-ui-plugin-manager/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('restored settings section closes Settings and opens the official Plugins panel', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-plugin-tabs-live-'));
	try {
		mkdirSync(join(dir, 'lib'), { recursive: true });
		cpSync(join(packageDir, 'package.json'), join(dir, 'package.json'));
		cpSync(join(packageDir, 'lib/client.js'), join(dir, 'lib/client.js'));
		patchDshPluginManagerClientAt(dir);
		const code = readFileSync(join(dir, 'lib/client.js'), 'utf8');
		let definition;
		runInNewContext(code, {
			window: { __ModuleLoader__: { load: value => { if (value.id === '@deepseek-ai/dsh-client-ui-plugin-manager') { definition = value; } } } },
			console, setTimeout, clearTimeout,
		});
		assert.ok(definition, 'bundle did not register itself');
		const moduleExports = definition.factory((name) => {
			if (name === 'react') { return { useEffect: (fn) => { fn(); return undefined; }, createElement: () => null, useId: () => 'id', useCallback: (fn) => fn, useState: (v) => [v, () => {}], useMemo: (fn) => fn(), useRef: (v) => ({ current: v }), Fragment: 'fragment' }; }
			if (name === 'react/jsx-runtime') { return { jsx: () => null, jsxs: () => null, Fragment: () => null }; }
			if (name === 'react-dom') { return {}; }
			if (name === '@deepseek-ai/dsh-client-store') { return { createSnapshotStore: (initial) => { let state = initial; return { getSnapshot: () => state, subscribe: () => () => {}, update: (fn) => { state = fn(state); }, set: (next) => { state = typeof next === 'function' ? next(state) : next; } }; }, defineStore: (spec) => { const initial = spec.init(); return { getSnapshot: () => initial, subscribe: () => () => {}, actions: spec.actions, create: () => ({ actions: spec.actions }) }; } }; }
			if (name === '@deepseek-ai/dsh-client-ui-slots/client') { return { resolveSlotLabel: (label) => typeof label === 'function' ? label() : label }; }
			return new Proxy({}, { get: () => () => null });
		});
		assert.equal(typeof moduleExports.apply, 'function');
		const registrations = [];
		let selectedPanel = null;
		const slots = {
			inject: (_slot, register) => {
				const result = register();
				if (result && typeof result.next === 'function') {
					let step = result.next();
					while (!step.done) { step = result.next(); }
				}
				return result;
			},
			register: (spec, component) => { registrations.push({ spec, component }); return () => {}; },
			entries: () => [],
			getVersion: () => 0,
			subscribe: () => () => {},
		};
		const ctx = {
			effect: () => () => {},
			inject: () => () => {},
			provide: () => () => {},
			reflect: { provide: () => () => {} },
			locale: { register: () => {}, bind: () => (key) => key === 'settingsEntry' ? '插件管理' : key, resolveText: (v) => v },
			slots,
			layout: { selectPanel(id) { selectedPanel = id; }, panelInfo: { subscribe: () => () => {} } },
			on: () => () => {},
			remote: { $on: () => () => {}, pluginManager: {}, pluginInventory: {}, pluginRegistryProbe: {} },
			remoteAccess: { whenAccess: (_name, gen) => { for (const _ of gen()) { /* run generated effects to completion */ } } },
			configForms: { describe: () => ({}) }, modules: { entries: { state: {}, retry: async () => {} } },
			logger: { error: () => {} },
		};
		moduleExports.apply(ctx);
		const settings = registrations.find(r => r.spec.name === 'settings.section');
		assert.ok(settings, 'settings.section was not registered by the bundle');
		assert.equal(settings.spec.id, 'plugins');
		assert.equal(settings.spec.order, 15);
		assert.equal(settings.spec.label(), '插件管理');
		const injected = settings.spec.inject();
		assert.equal(typeof injected.openPlugins, 'function');
		// Execute the restored component: its effect closes Settings first, then opens the Plugins list.
		let closed = 0;
		const order = [];
		const fakeReact = { useEffect: (cb) => { cb(); } };
		const realOpen = injected.openPlugins;
		const start = code.indexOf('function VssarosPluginsSettingsLink');
		const end = code.indexOf('function tabLedgerSource', start);
		assert.ok(start >= 0 && end > start, 'restored settings link component missing');
		const render = new Function('react', 'close', 'openPlugins', code.slice(start, end) + '; VssarosPluginsSettingsLink({close,openPlugins});');
		render(fakeReact, () => { closed++; order.push('close'); }, () => { order.push('open'); realOpen(); });
		assert.equal(closed, 1);
		assert.equal(selectedPanel, 'plugins');
		assert.deepEqual(order, ['close', 'open']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
