import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import vm from 'node:vm';
import { operationStatus, startOperation } from '../lib/operationJobs.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

test('后台变更只执行一次，真实完成与失败回执可跨 WebServer 重建读取', async () => {
	const root = randomUUID(), requestId = randomUUID();
	let calls = 0, finish;
	const task = startOperation(root, requestId, 'install', { slug: 'demo' }, () => {
		calls++;
		return new Promise(resolve => { finish = resolve; });
	});
	const duplicate = startOperation(root, requestId, 'install', { slug: 'demo' }, () => { throw new Error('duplicate'); });
	assert.equal(calls, 0, 'HTTP acknowledgement must precede execution');
	task.run(); duplicate.run(); await flush();
	assert.deepEqual({ calls, pending: operationStatus(root, task.job.id).pending, otherRoot: operationStatus('another-root', task.job.id).ok }, { calls: 1, pending: true, otherRoot: false });
	finish({ ok: true, application: 'applied' }); await flush();
	const rebuiltScope = await import('../lib/operationJobs.js');
	assert.deepEqual(rebuiltScope.operationStatus(root, task.job.id).result, { ok: true, application: 'applied' });
	assert.throws(() => startOperation(root, requestId, 'uninstall', { slug: 'demo' }, () => {}), /另一操作/);
	const failure = startOperation(root, randomUUID(), 'upgrade', {}, () => { throw new Error('activation failed'); });
	failure.run(); await flush();
	assert.deepEqual(operationStatus(root, failure.job.id).result, { ok: false, error: 'activation failed' });
});

test('客户端重连保留请求编号，轮询中断不会重发安装或谎报成功', async () => {
	const window = {};
	vm.runInNewContext(await readFile(new URL('../lib/client.state.js', import.meta.url), 'utf8'), { window, AbortController, setTimeout, clearTimeout });
	const submissions = [], failure = { ok: false, error: 'activation failed' };
	let reads = 0;
	const result = await window.MarketplaceState.runOperation('install', { slug: 'demo' }, {
		requestId: randomUUID(), wait: async () => {},
		fetchImpl: async (url, init) => {
			if (init.method === 'POST') {
				submissions.push(JSON.parse(init.body));
				if (submissions.length === 1) { throw new Error('ack connection lost'); }
				return { ok: true, json: async () => ({ ok: true, jobId: 'same-job' }) };
			}
			reads++;
			if (reads === 1) { throw new Error('webserver reloading'); }
			return { ok: true, json: async () => reads === 2 ? { ok: true, pending: true } : { ok: true, pending: false, result: failure } };
		}
	});
	assert.deepEqual({ result, sameSubmission: JSON.stringify(submissions[0]) === JSON.stringify(submissions[1]), submissions: submissions.length, reads }, { result: failure, sameSubmission: true, submissions: 2, reads: 3 });
});
