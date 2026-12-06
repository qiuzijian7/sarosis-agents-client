/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
const React = (await import('react')).default;
const { createRoot } = await import('react-dom/client');
const ReactAct = React.act || (await import('react')).act;

let captured;
window.__ModuleLoader__ = { load: value => { captured = value; } };
new Function('window', 'document', readFileSync(new URL('../lib/client.forgeMarkers.js', import.meta.url), 'utf8'))(window, document);
const mod = captured.factory(name => {
	if (name === 'react') { return React; }
	throw new Error('Unexpected shared module: ' + name);
});
const t = mod.__test;

function fixture(official = false) {
	const regs = [];
	const entries = official ? [
		{ options: { id: 'forge-panel.row', name: t.ROW_SLOT } },
		{ options: { id: 'forge-panel', name: t.HEADER_SLOT } },
	] : [];
	const ctx = {
		get: () => null,
		slots: {
			inject: (_name, fn) => fn(),
			entries: name => entries.filter(e => e.options.name === name),
			register: (opts, comp) => { regs.push({ opts, comp }); return () => {}; },
		},
	};
	const state = {};
	mod.install(ctx, { state });
	return { regs, state };
}
async function render(element, mount = document.getElementById('root')) {
	const root = createRoot(mount);
	await ReactAct(async () => { root.render(element); });
	return async () => { await ReactAct(async () => root.unmount()); };
}
function nodes(element) {
	const out = [];
	const walk = node => { if (!node || typeof node !== 'object') { return; } out.push(node); for (const child of node.children || []) { walk(child); } };
	walk(element);
	return out;
}

test('官方 forge 缺席时补注册行标记与头部图标，官方在场时不重复', () => {
	const off = fixture(true);
	assert.equal(off.state.vssarosForgeMarkers.skipped, 'official-forge-present');
	assert.equal(off.regs.length, 0);
	const f = fixture(false);
	assert.deepEqual(f.regs.map(r => [r.opts.name, r.opts.id, r.opts.order]), [
		[t.ROW_SLOT, t.ROW_ID, 11],
		[t.HEADER_SLOT, t.HEADER_ID, -7],
	]);
	assert.equal(f.state.vssarosForgeMarkers.source, 'official-forge-replica');
	assert.ok(document.querySelector('[data-vssaros-forge-markers-style]'));
});

test('复刻口径与官方 status/session-list 一致：tone、紧急度、dismissed、checks', () => {
	assert.equal(t.toneOf(null), 'unknown');
	assert.equal(t.toneOf({ state: 'closed' }), 'closed');
	assert.equal(t.toneOf({ state: 'open', draft: true }), 'draft');
	assert.equal(t.toneOf({ state: 'open', checksRollup: 'failure' }), 'blocked');
	assert.equal(t.toneOf({ state: 'open', reviewDecision: 'changes-requested' }), 'blocked');
	const states = new Map([
		['u-blocked', { state: 'open', checksRollup: 'failure' }],
		['u-open', { state: 'open', checksRollup: 'success' }],
	]);
	const facts = t.forgeFacts({ forgeWorktree: { branch: 'feature/x', path: '/repo/wt' }, forgeChangeRequests: [
		{ url: 'u-open' }, { url: 'u-blocked' }, { url: 'u-dismissed', dismissed: true },
	] }, states);
	assert.deepEqual(facts.changeRequests.map(e => [e.url, e.tone]), [['u-blocked', 'blocked'], ['u-open', 'open']]);
	assert.equal(facts.worktree.branch, 'feature/x');
	assert.equal(t.rowChecks(facts.changeRequests[0]), 'failure');
	assert.equal(t.rowChecks({ tone: 'merged', state: { checksRollup: 'success' } }), undefined);
	assert.equal(t.stateLine(facts.changeRequests[0]), '需要处理 · 检查失败');
});

test('forgeWorktree 缺席时回退官方 worktree 投影，且离开工作树后不残留', () => {
	const created = [{ worktree: { path: '/repo/wt', branch: 'chat-surface-artifact-upgrade', baseCommit: 'abc', repositoryRoot: '/repo' }, owned: true }];
	const inside = { worktree: created };
	assert.equal(t.worktreeProjectionOf(inside, '/repo/wt').branch, 'chat-surface-artifact-upgrade');
	assert.equal(t.worktreeProjectionOf(inside, '/repo/wt/src').branch, 'chat-surface-artifact-upgrade');
	assert.equal(t.worktreeProjectionOf(inside, '/repo/main'), null);
	assert.equal(t.worktreeProjectionOf({ worktree: [{ worktree: created[0].worktree, owned: false }] }, '/repo/wt'), null);
	assert.equal(t.forgeFacts(inside, new Map(), '/repo/wt').worktree.branch, 'chat-surface-artifact-upgrade');
	assert.equal(t.forgeFacts(inside, new Map(), '/repo/main').worktree, null);
	const official = { forgeWorktree: { branch: 'forge/branch', path: '/repo/forge-wt' }, worktree: created };
	assert.equal(t.forgeFacts(official, new Map(), '/repo/forge-wt').worktree.branch, 'forge/branch');
	assert.equal(t.withinWorktree('G:\\repo\\wt', 'G:\\repo\\wt\\src'), true);
	assert.equal(t.withinWorktree('G:\\repo\\wt', 'G:\\repo\\wt2'), false);
});

test('行标记组件按 forgeFacts 渲染 worktree 分支与最急变更图标', async () => {
	const useSessions = selector => selector({ byId: { 's-1': { projectionValues: {
		forgeWorktree: { branch: 'feature/x', path: '/repo/wt' },
		forgeChangeRequests: [{ url: 'u-1' }],
	} } } });
	const useStates = selector => selector({ state: new Map([['u-1', { state: 'open', checksRollup: 'pending' }]]) });
	const element = React.createElement(t.RowMarkers, { sessionId: 's-1', useSessions, useStates });
	let dispose = await render(element);
	const mounted = document.getElementById('root');
	assert.ok(mounted.querySelector('[data-forge-row-worktree]'));
	assert.ok(mounted.querySelector('[data-forge-row-change="open"]'));
	assert.ok(mounted.querySelector('[data-forge-glyph="open"]'));
	assert.ok(mounted.querySelector('[data-checks="pending"]'));
	await dispose();
	dispose = await render(React.createElement(t.RowMarkers, { sessionId: 's-2', useSessions: () => null, useStates: () => null }));
	assert.equal(document.getElementById('root').innerHTML, '');
	await dispose();
	dispose = await render(React.createElement(t.RowMarkers, { sessionId: 's-3', useSessions: selector => selector({ byId: { 's-3': {
		projections: { values: { worktree: [{ worktree: { path: '/repo/wt', branch: 'chat-surface-artifact-upgrade' }, owned: true }], workingDirectory: '/repo/wt' } },
		cwd: '/repo/main',
	} } }), useStates: () => null }));
	assert.ok(document.getElementById('root').querySelector('[data-forge-row-worktree]'));
	await dispose();
});

test('头部图标只在官方 shown() 条件成立时出现，并处理 attention 点', async () => {
	const shown = { state: { changeRequests: [{ url: 'u-1', snapshot: { state: 'open', checksRollup: 'failure' } }], checkout: { state: 'none' }, repository: null } };
	const usePanel = selector => selector(shown);
	const element = React.createElement(t.HeaderMarker, { usePanel, useVisible: current => current(false), toggle: () => {} });
	const dispose = await render(element);
	const button = document.querySelector('[data-forge-header]');
	assert.ok(button);
	assert.equal(button.getAttribute('aria-label'), '变更请求需要处理');
	assert.ok(document.querySelector('[data-forge-attention]'));
	assert.ok(button.querySelector('[data-forge-glyph="open"]'));
	await dispose();
	const hiddenDispose = await render(React.createElement(t.HeaderMarker, { usePanel: selector => selector({ state: null }), useVisible: current => current(false), toggle: () => {} }));
	assert.equal(document.querySelector('[data-forge-header]'), null);
	await hiddenDispose();
});
