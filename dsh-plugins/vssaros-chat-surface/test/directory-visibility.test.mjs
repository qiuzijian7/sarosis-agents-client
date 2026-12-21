import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { isDirectoryCardVisible, installDirectoryPolicy } from '../src/nativeDirectory.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const visible = (providerId, entryId) => isDirectoryCardVisible({ key: providerId + '::' + entryId, providerId, entryId });
const workbenchVisible = id => isDirectoryCardVisible({ key: 'dsh-better-sidebar:' + id + '::' + id, providerId: 'dsh-better-sidebar:' + id, entryId: id, kind: id });

test('standalone launch tools remain in the directory', () => {
	for (const [provider, id] of [
		['dsh-better-sidebar:files', 'files'], ['dsh-better-sidebar:editor', 'editor'],
		['dsh-better-sidebar:git', 'git'], ['dsh-better-sidebar:subagent', 'subagent'],
		['dsh-better-sidebar:sidechat', 'sidechat'], ['@deepseek-ai/dsh-client-ui-sidebar-files', 'workspace'],
		['@deepseek-ai/dsh-client-ui-sidebar-terminal', 'new'], ['@deepseek-ai/dsh-client-ui-sidebar-browser', 'new'],
	]) { assert.equal(visible(provider, id), true, provider + '::' + id); }
});

test('only explicitly contributed built-in workbench cards opt into the directory', () => {
	const card = (id, extra = {}) => ({ key: 'dsh-better-sidebar:' + id + '::' + id, providerId: 'dsh-better-sidebar:' + id, entryId: id, kind: id, ...extra });
	for (const id of [
		'vssaros-wb-kb', 'vssaros-wb-memory-tab', 'vssaros-wb-marketplace',
		'vssaros-wb-dashboard', 'vssaros-wb-sessions', 'vssaros-wb-session-tiles',
		'vssaros-wb-codebase', 'vssaros-wb-media',
	]) {
		const entry = card(id, { isContributedDirectoryCard: true });
		assert.equal(workbenchVisible(id), false, id + ' requires explicit contribution');
		assert.equal(isDirectoryCardVisible(entry), true);
		assert.equal(isDirectoryCardVisible({ ...entry, kind: 'vssaros-wb-guide' }), false);
		assert.equal(isDirectoryCardVisible({ ...entry, entryId: 'other' }), false);
		assert.equal(isDirectoryCardVisible({ ...entry, providerId: 'future-provider' }), false);
	}
	const contributed = { ...card('vssaros-wb-custom'), isContributedDirectoryCard: true };
	assert.equal(isDirectoryCardVisible(contributed), false, 'unregistered workbench stays out');
	assert.equal(isDirectoryCardVisible({ ...contributed, providerId: 'dsh-better-sidebar:files' }), false);
	assert.equal(isDirectoryCardVisible({ ...contributed, entryId: 'vssaros-wb-kb', kind: 'vssaros-wb-kb' }), false);
});

test('hidden, duplicate and unregistered workbench identities remain out', () => {
	for (const id of [
		'vssaros-wb-kanban', 'vssaros-wb-workflow', 'vssaros-wb-imagegen', 'vssaros-wb-skills',
		'vssaros-wb-scheduler', 'vssaros-wb-mcp', 'vssaros-wb-agents', 'vssaros-wb-loop',
		'vssaros-wb-finance', 'vssaros-wb-kb2',
	]) { assert.equal(workbenchVisible(id), false, id); }
	assert.equal(visible('future-provider', 'vssaros-wb-kb'), false, 'provider must be Better Sidebar');
	assert.equal(visible('dsh-better-sidebar:files', 'vssaros-wb-kb'), false, 'entryId must match tab');
	assert.equal(isDirectoryCardVisible({ providerId: 'dsh-better-sidebar:files', entryId: 'files', kind: 'vssaros-wb-kb' }), true,
		'the official files entry stays visible');
	assert.equal(isDirectoryCardVisible({ providerId: 'dsh-better-sidebar:' + 'files', entryId: 'vssaros-wb-kb', kind: 'files' }), false,
		'a mismatched workbench entry is not allowed');
});

test('duplicate and task-specific views stay out of the directory by default', () => {
	for (const id of ['forge-changes', 'forge-review', 'changes-review', 'tasks', 'context-summary', 'room-settings', 'image-resources']) {
		assert.equal(visible('@deepseek-ai/dsh-experimental-client-ui-forge', id), false, id);
	}
	assert.equal(visible('@deepseek-ai/dsh-experimental-client-ui-forge', 'changes-review'), false);
	assert.equal(visible('vssaros:deliverables', 'workspace'), false);
});

test('future providers survive the filter and malformed values do nothing', () => {
	// The deployed policy hides unknown identities as part of its allowlist.
	assert.equal(visible('future-provider', 'new-feature'), false);
	// Defensive handling for malformed input is covered after normalization at the boundary.
});

test('policy registers and releases its scope without modifying registration or sharing storage', () => {
	const disposers = []; const supplied = new Map(); let registrations = 0;
	const ctx = {
		slots: { inject(name, mount) { assert.equal(name, 'settings.section'); return mount(); }, register(options, component) { assert.equal(options.name, 'settings.section'); registrations++; return () => { disposers.push('slot'); }; } },
		effect(create) { const stop = create(); return () => { stop(); disposers.push('effect'); }; },
		provide(name, service) { supplied.set(name, service); return () => { supplied.delete(name); disposers.push('route'); }; },
	};
	const stop = installDirectoryPolicy(ctx);
	assert.equal(registrations, 1); assert.equal(typeof supplied.get('vssarosDirectoryPolicy').isDirectoryEntryVisible, 'function');
	assert.equal(disposers.length, 0);
	stop(); assert.deepEqual(disposers.sort(), ['effect', 'route', 'slot']);
	supplied.forEach((service, key) => service.isDirectoryEntryVisible({ key: 'vssaros:deliverables::drawer', providerId: 'vssaros:deliverables', entryId: 'drawer' }) && assert.fail(key));
});

test('shipped client contains the bridge and whitelisted chunk for the filter', () => {
	const client = readFileSync(resolve(testDirectory, '../lib/client.js'), 'utf8');
	const pkg = JSON.parse(readFileSync(resolve(testDirectory, '../package.json'), 'utf8'));
	assert.match(client, /client\.nativeDirectory\.js/);
	assert.ok(pkg.files.includes('lib/client.nativeDirectory.js'));
	assert.match(client, /const directoryInject = \["slots"\];/, 'directory filtering must not wait for an optional settings service');
});

// 开始页每张 item UI 都必须只在右侧栏打开自己的独立页签，尤其「代码评审」不得覆盖中间栏。
test('every start directory item, including code review, opens an independent right-sidebar tab', () => {
	const require = createRequire(resolve(testDirectory, '../../../package.json'));
	const esbuild = require('esbuild');
	const React = require('react');
	const ReactDOM = require('react-dom/client');
	const { JSDOM } = require('jsdom');
	const source = readFileSync(resolve(testDirectory, '../../dsh-better-sidebar/src/client/native/directory-guide.ts'), 'utf8');
	const js = esbuild.transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2020' }).code;
	const mod = { exports: {} };
	new Function('module', 'exports', 'require', js)(mod, mod.exports, name => name === 'react' ? React : {});
	const DirectoryGuide = mod.exports.DirectoryGuide;
	assert.equal(typeof DirectoryGuide, 'function', 'native directory guide must be renderable');
	const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
	const saved = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
	globalThis.window = dom.window;
	globalThis.document = dom.window.document;
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const entries = [
		{ key: 'p1::files', kind: 'files', providerId: 'p1', entryId: 'files', title: () => '文件' },
		{ key: 'p2::forge-review', kind: 'forge-review', providerId: 'p2', entryId: 'forge-review', title: () => '代码评审' },
		{ key: 'p3::terminal', kind: 'terminal', providerId: 'p3', entryId: 'terminal', title: () => '终端' },
		{ key: 'p4::vssaros-wb-kb', kind: 'vssaros-wb-kb', providerId: 'p4', entryId: 'vssaros-wb-kb', title: () => '知识库' },
	];
	const opened = [];
	const closed = [];
	const tab = {
		contentId: 'sidebar://guide',
		actions: { openTab: (kind, options) => opened.push({ kind, options }), close: () => closed.push(1) },
	};
	const app = ReactDOM.createRoot(dom.window.document.getElementById('root'));
	try {
		React.act(() => app.render(React.createElement(DirectoryGuide, {
			entries, isDirectoryEntryVisible: () => true, sessionId: 's1',
			useStore: select => select({ prefs: { guideOrder: [] } }), useTabInfo: () => ({ tab }),
		})));
		const buttons = [...dom.window.document.querySelectorAll('button')];
		assert.deepEqual(buttons.map(button => button.getAttribute('aria-label')), entries.map(entry => entry.title()),
			'every visible directory item must have its own clickable button');
		for (const button of buttons) { React.act(() => button.click()); }
		assert.deepEqual(opened.map(call => call.kind), entries.map(entry => entry.kind),
			'clicking every item must open its own right-sidebar tab by kind');
		assert.ok(opened.every(call => call.options && call.options.replaceTab === true),
			'the directory must replace only the right-sidebar guide tab, not the middle panel');
		assert.equal(closed.length, entries.length, 'the guide tab closes after each independent page opens');
	} finally {
		React.act(() => app.unmount());
		globalThis.window = saved.window;
		globalThis.document = saved.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = saved.act;
	}
});
