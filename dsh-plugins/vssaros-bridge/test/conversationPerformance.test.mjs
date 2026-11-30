/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as timing from '../lib/conversationPerformance.js';

const { createStreamTimingListener } = timing;

test('timing preserves chunks and records only first non-empty reasoning and text', async () => {
	let clock = 0, calls = 0;
	const events = [];
	const listener = createStreamTimingListener({ now: () => clock, report: value => events.push(value) });
	const chunks = [{ type: 'reasoning-delta', text: '' }, { type: 'reasoning-delta', text: 'private reasoning' },
		{ type: 'text-delta', text: 'private text' }, { type: 'text-delta', text: 'more text' }, { type: 'finish', reason: { kind: 'stop' } }];
	const stream = async function* () { calls++; for (const chunk of chunks) { clock += 5; yield chunk; } };
	const seen = [];
	for await (const chunk of listener({ sessionId: 's1', provider: 'vssaros-codebuddy-vision', model: 'hy4std', purpose: 'compaction' }, stream)) { seen.push(chunk); }
	assert.equal(calls, 1);
	assert.deepEqual(seen, chunks);
	assert.deepEqual(events.map(e => [e.phase, e.elapsedMs]), [['request', 0], ['first-reasoning', 10], ['first-text', 15], ['settled', 25]]);
	assert.equal(events.at(-1).outcome, 'finished');
	assert.equal(events.at(-1).purpose, 'compaction');
	assert.equal(JSON.stringify(events).includes('private'), false);
});

test('timing propagates errors and closes the upstream on consumer cancellation', async () => {
	const events = [];
	const listener = createStreamTimingListener({ report: value => events.push(value) });
	let closed = 0;
	const source = async function* () { try { yield { type: 'text-delta', text: 'text' }; yield { type: 'finish' }; } finally { closed++; } };
	for await (const _chunk of listener({}, source)) { break; }
	assert.equal(closed, 1);
	assert.equal(events.at(-1).outcome, 'cancelled');
	const error = new Error('upstream failed');
	await assert.rejects(async () => { for await (const _chunk of listener({}, () => { throw error; })) {} }, value => value === error);
	assert.equal(events.at(-1).outcome, 'error');
	const silent = createStreamTimingListener({ report: () => { throw new Error('diagnostics unavailable'); } });
	for await (const _chunk of silent({}, source)) {}
});

test('bridge performance module is observation-only and cannot rewrite profile defaults', () => {
	assert.deepEqual(Object.keys(timing), ['createStreamTimingListener']);
	const entry = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.match(entry, /ctx\.on\('llm\/stream', createStreamTimingListener\(\)\)/);
	assert.doesNotMatch(entry, /installConversationPerformance|planProfilePerformance/);
});

test('actual bundled compaction defaults remain authoritative for Hy4 ordinary and vision routes', async () => {
	const { bundled } = JSON.parse(readFileSync(new URL('../../dsh-compat.json', import.meta.url), 'utf8'));
	const path = new URL(`../../../dsh-runtime/${bundled}/node_modules/@deepseek-ai/dsh-compaction-basic/src/config.ts`, import.meta.url);
	const result = await build({ entryPoints: [fileURLToPath(path)], bundle: true,
		platform: 'node', format: 'esm', write: false, logLevel: 'error' });
	const { resolveConfig, resolveTargetPolicy, resolveCompactSpec } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
	const config = resolveConfig({});
	assert.deepEqual({ auto: config.auto, thresholdRatio: config.thresholdRatio, retainRatio: config.retainRatio, policies: config.modelPolicies },
		{ auto: true, thresholdRatio: 0.8, retainRatio: 0.16, policies: [] });
	for (const provider of ['vssaros-codebuddy', 'vssaros-codebuddy-vision']) {
		const spec = resolveCompactSpec(resolveTargetPolicy(config, { provider, model: 'hy4std' }), 960000, 64000);
		assert.deepEqual({ threshold: spec.thresholdTokens, retention: spec.retainTokens, summaryMax: spec.maxTokens },
			{ threshold: 768000, retention: 143360, summaryMax: 65536 });
	}
	const base = readFileSync(new URL(`../../../dsh-runtime/${bundled}/node_modules/@deepseek-ai/dsh-base/cordis.patch.yml`, import.meta.url), 'utf8');
	assert.match(base, /- id: spill-policy\s+name: '@deepseek-ai\/dsh-spill-policy'\s+config:\s+maxInlineTokens: 12500/);
});
