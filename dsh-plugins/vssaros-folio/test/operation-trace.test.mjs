import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTraceStore, describeTraceSteps, playbackDemoSteps } from '../lib/operation-trace.js';

test('createTraceStore 的 record/list/clear/toJSONL 形成读写闭环', () => {
	const store = createTraceStore();
	const first = store.record({ op: 'folio_studio.read', path: 'UI/screens/a.rml', phase: 'read', ok: true, summary: '读取 RML', durationMs: 12 });
	assert.equal(typeof first.at, 'string');
	assert.equal(Number.isFinite(Date.parse(first.at)), true);
	assert.equal(store.list().length, 1);
	assert.equal(store.list()[0].op, 'folio_studio.read');
	store.record({ op: 'folio_studio.apply', path: 'UI/screens/a.rml', phase: 'apply', ok: false, summary: '写回失败', token: 't-1' });
	const lines = store.toJSONL().split('\n');
	assert.equal(lines.length, 2);
	assert.deepEqual(JSON.parse(lines[0]), store.list()[0]);
	assert.equal(JSON.parse(lines[1]).token, 't-1');
	const snapshot = store.list();
	snapshot.pop();
	assert.equal(store.list().length, 2, 'list 返回副本，外部改动不得污染仓库');
	store.clear();
	assert.deepEqual(store.list(), []);
	assert.equal(store.toJSONL(), '');
});

test('record 自动补 seq 并单调递增（clear 后仍连续）', () => {
	const store = createTraceStore();
	for (let i = 0; i < 3; i++) {
		store.record({ op: 'tick', path: 'UI/screens/a.rml', phase: 'read', ok: true, summary: 'step ' + i, seq: 999 });
	}
	assert.deepEqual(store.list().map(step => step.seq), [1, 2, 3]);
	store.clear();
	assert.equal(store.record({ op: 'tick', phase: 'read', ok: true, summary: 'again' }).seq, 4);
});

test('轨迹上限 200 条，超出时丢弃最旧', () => {
	const store = createTraceStore();
	for (let i = 0; i < 205; i++) {
		store.record({ op: 'tick', path: 'UI/screens/a.rml', phase: 'read', ok: true, summary: 'step ' + i });
	}
	const list = store.list();
	assert.equal(list.length, 200);
	assert.equal(list[0].seq, 6);
	assert.equal(list[199].seq, 205);
	assert.equal(store.toJSONL().split('\n').length, 200);
});

test('describeTraceSteps 描述 5 个标准步骤', () => {
	const steps = describeTraceSteps();
	assert.equal(steps.length, 5);
	assert.deepEqual(steps.map(step => step.key), ['read', 'mockup', 'approval', 'apply', 'verify']);
	for (const step of steps) {
		assert.equal(step.phase, step.key);
		assert.ok(step.label.length > 0);
	}
	steps[0].label = 'changed';
	assert.equal(describeTraceSteps()[0].label, '读取 RML', '每次返回新数组');
});

test('playbackDemoSteps 非空且覆盖 5 个阶段', () => {
	const demo = playbackDemoSteps();
	assert.ok(Array.isArray(demo) && demo.length >= 5 && demo.length <= 7);
	for (const step of demo) {
		for (const field of ['op', 'path', 'phase', 'summary']) { assert.equal(typeof step[field], 'string'); }
		assert.equal(typeof step.ok, 'boolean');
	}
	assert.equal(new Set(demo.map(step => step.phase)).size, 5);
});
