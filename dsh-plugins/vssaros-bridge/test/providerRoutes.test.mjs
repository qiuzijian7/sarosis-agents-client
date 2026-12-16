/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * `providers.sync` 路由所有权规划回归（2026-12-16）：
 * 真机事故「打开 IDE 后，用户在 dsh 设置页自建的 vssaros-swtich 供应商整段消失」。
 * 删除必须来自 IDE 显式下发的 `removedRoutes`，前缀不再是所有权标记。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { planProviderRoutes } from '../lib/providerProfile.js';

const OWNED = new Set(['vssaros-codebuddy']);
const profile = (id) => ({ api: 'openai-completions', baseURL: 'https://example.com/v1', models: [{ id }] });

test('用户自建的同前缀路由不在 removedRoutes ⇒ 原样保留', () => {
	const current = {
		'vssaros-codebuddy': profile('auto'),
		'vssaros-grnexus': profile('MiniMax-H3'),
		'vssaros-swtich': profile('claude-opus-5.5'),
		'my-openai': profile('gpt-5'),
	};
	const plan = planProviderRoutes(current, {}, [], OWNED);
	assert.deepStrictEqual(plan.stale, []);
	assert.deepStrictEqual(plan.preserved, ['vssaros-grnexus', 'vssaros-swtich']);
	// 路径级写：只碰负载里的路由，绝不整批替换 providers 映射。
	assert.deepStrictEqual(plan.ops, []);
});

test('显式 removedRoutes ⇒ 只删清单内且现存的同前缀路由', () => {
	const current = {
		'vssaros-ollama': profile('qwen3'),
		'vssaros-swtich': profile('claude-opus-5.5'),
		'my-openai': profile('gpt-5'),
	};
	const plan = planProviderRoutes(current, {}, ['vssaros-ollama', 'vssaros-swtich', 'my-openai', 'evil'], OWNED);
	assert.deepStrictEqual(plan.stale, ['vssaros-ollama', 'vssaros-swtich']);
	assert.deepStrictEqual(plan.ops.map(o => [o.op, o.path[1]]), [
		['unset', 'vssaros-ollama'], ['unset', 'vssaros-swtich'],
	]);
});

test('Host 自持路由任何情况下都不删不写，凭据也不在 ops 里', () => {
	const current = { 'vssaros-codebuddy': profile('auto') };
	const ours = { 'vssaros-codebuddy': profile('new'), 'vssaros-openrouter': profile('m') };
	const plan = planProviderRoutes(current, ours, ['vssaros-codebuddy', 'vssaros-openrouter'], OWNED);
	assert.deepStrictEqual(plan.stale, []);
	assert.deepStrictEqual(plan.preserved, []);
	assert.deepStrictEqual(plan.ops.map(o => o.path[1]), ['vssaros-openrouter']);
});

test('负载里的路由按路径级 set 写；未变化的画像也不产生整批覆盖', () => {
	const ours = { 'vssaros-openrouter': profile('m') };
	const plan = planProviderRoutes({ 'vssaros-swtich': profile('x') }, ours, [], OWNED);
	assert.deepStrictEqual(plan.ops, [{ op: 'set', path: ['providers', 'vssaros-openrouter'], value: ours['vssaros-openrouter'] }]);
	assert.deepStrictEqual(plan.preserved, ['vssaros-swtich']);
});