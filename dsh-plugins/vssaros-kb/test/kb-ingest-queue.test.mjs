// @vssaros/dsh-kb — P0-4 统一入库信封 + 有界幂等异步队列回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-ingest-queue.test.mjs
//
// 覆盖评审 §5.2.2 / §5.2.4 与 §6.3 G1-1：
//   ① Envelope 字段与状态机；② 幂等重放不重复 raw；③ 有界队列/背压；
//   ④ 指数退避重试、最大重试与死信可观测；⑤ 落盘 数据源/raw/ 且不记录明文凭据。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	INGEST_RAW_DIR, INGEST_STATUSES, contentKeyOf, createEnvelope, createIngestQueue,
	identityKeyOf, ingestKeyOf, installIngestBus, redactSecrets, storeRawEnvelope, transitionOf,
} from '../lib/core/kbIngestQueue.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-kb-ingest-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));
const vault = join(sandbox, 'vault');
mkdirSync(vault, { recursive: true });

const env = (over = {}) => createEnvelope({
	source_type: 'feishu_im', source_id: 'om_1', revision: 1,
	content_hash: createHash('sha256').update('hello').digest('hex'),
	canonical_url: 'https://example.com/a', captured_at: '2026-12-25T00:00:00.000Z',
	actor: 'ou_u1', thread_id: 'om_root', target_kb: 'ext-abc', visibility: 'local-only',
	...over,
});

test('Envelope：字段齐全、状态机封闭、缺省值可回退', () => {
	const e = env();
	assert.equal(e.source_type, 'feishu_im');
	assert.equal(e.status, 'received');
	assert.equal(e.visibility, 'local-only');
	assert.equal(e.revision, 1);
	assert.deepEqual(INGEST_STATUSES, ['received', 'normalized', 'raw_stored', 'distilled', 'framework_linked', 'study_ready', 'failed']);
	assert.equal(INGEST_RAW_DIR, '数据源/raw');
	assert.ok(INGEST_STATUSES.includes('raw_stored'));
});

test('Envelope：缺 source_type / source_id / content_hash ⇒ 拒绝（不猜）', () => {
	assert.throws(() => createEnvelope({ source_type: 'x' }));
	assert.throws(() => createEnvelope({ source_type: 'x', source_id: 'y' }));
});

test('Envelope：content 可直接算 sha256；状态迁移只允许合法后继', () => {
	const e = createEnvelope({ source_type: 'chat', source_id: 's1', content: '一段正文' });
	assert.equal(e.content_hash, createHash('sha256').update('一段正文').digest('hex'));
	assert.equal(transitionOf(e, 'normalized').status, 'normalized');
	assert.equal(transitionOf(e, 'raw_stored').status, 'raw_stored'); // 允许跳过中间态（捕获完成）
	assert.throws(() => transitionOf(e, 'unknown-status'));
});

test('去重键：(source_type, source_id, revision) + content_hash，稳定且分层', () => {
	const e = env();
	assert.equal(identityKeyOf(e), 'feishu_im|om_1|1');
	assert.equal(contentKeyOf(e), 'sha256:' + e.content_hash);
	assert.equal(ingestKeyOf(e), identityKeyOf(e) + '|' + contentKeyOf(e));
	assert.equal(ingestKeyOf(env()), ingestKeyOf(e));
	assert.notEqual(ingestKeyOf(env({ revision: 2 })), ingestKeyOf(e));
});

test('★ redactSecrets：Cookie/Token/Secret/Authorization/Bearer/JWT 一律不留明文', () => {
	const input = {
		cookie: 'session=abcdef', token: 't-123456', appSecret: 'sec-999',
		authorization: 'Bearer eyJhbGciOi.abc.def', nested: { client_secret: 'cs-1', text: '正常内容' },
		list: ['Bearer xyz.abc.def', 'ok'],
	};
	const out = redactSecrets(input);
	const flat = JSON.stringify(out);
	for (const secret of ['abcdef', 't-123456', 'sec-999', 'eyJhbGciOi.abc.def', 'cs-1', 'xyz.abc.def']) {
		assert.ok(!flat.includes(secret), '泄露：' + secret);
	}
	assert.equal(out.nested.text, '正常内容');
	assert.equal(out.list[1], 'ok');
	assert.ok(/\[REDACTED\]/.test(flat));
});

test('★ storeRawEnvelope：落 数据源/raw/、只追加、内容哈希去重、写完整溯源元数据', async () => {
	const e = env();
	const first = await storeRawEnvelope({ vaultDir: vault, env: e, artifacts: [{ name: 'body.md', bytes: Buffer.from('hello') }] });
	assert.equal(first.ok, true);
	assert.ok(first.manifest.startsWith(join(vault, '数据源', 'raw')));
	assert.ok(existsSync(first.manifest));
	const manifest = JSON.parse(readFileSync(first.manifest, 'utf8'));
	assert.equal(manifest.envelope.source_id, 'om_1');
	assert.equal(manifest.envelope.content_hash, e.content_hash);
	assert.equal(manifest.envelope.canonical_url, 'https://example.com/a');
	assert.equal(manifest.envelope.captured_at, e.captured_at);
	assert.equal(manifest.envelope.actor, 'ou_u1');
	assert.equal(manifest.envelope.thread_id, 'om_root');
	assert.equal(manifest.envelope.target_kb, 'ext-abc');
	assert.ok(Array.isArray(manifest.raw_artifact_refs) && manifest.raw_artifact_refs.length === 1);
	// 重放：同 hash 不新增文件
	const before = readdirSync(join(vault, '数据源', 'raw'), { recursive: true }).length;
	const again = await storeRawEnvelope({ vaultDir: vault, env: e, artifacts: [{ name: 'body.md', bytes: Buffer.from('hello') }] });
	assert.equal(again.duplicate, true);
	assert.equal(readdirSync(join(vault, '数据源', 'raw'), { recursive: true }).length, before);
});

test('★ storeRawEnvelope：元数据里绝不出现明文凭据', async () => {
	const e = env();
	const r = await storeRawEnvelope({ vaultDir: vault, env: e, metadata: { cookie: 'session=LEAKME', token: 'tok-LEAKME' } });
	assert.equal(r.ok, true);
	assert.ok(!readFileSync(r.manifest, 'utf8').includes('LEAKME'));
});

test('★ 队列：事件重放只 process 一次（幂等），重复入队返回 duplicate', async () => {
	let processed = 0;
	const q = createIngestQueue({ process: async () => { processed++; return { ok: true }; }, maxAttempts: 1 });
	const e = env({ source_id: 'om-replay' });
	assert.equal(q.enqueue(e).accepted, true);
	assert.equal(q.enqueue(e).duplicate, true);
	assert.equal(q.enqueue(e).duplicate, true);
	await q.whenIdle();
	assert.equal(processed, 1);
	assert.equal(q.status().completed, 1);
});

test('★ 队列：同内容哈希跨 source_id 也去重（内容层幂等）', async () => {
	let processed = 0;
	const q = createIngestQueue({ process: async () => { processed++; return { ok: true }; }, maxAttempts: 1 });
	assert.equal(q.enqueue(env({ source_id: 'om-a' })).accepted, true);
	assert.equal(q.enqueue(env({ source_id: 'om-b' })).duplicate, true);
	await q.whenIdle();
	assert.equal(processed, 1);
});

test('★ 队列：有界 + 背压（满时如实拒绝，不静默丢）', async () => {
	let release;
	const gate = new Promise(r => { release = r; });
	const q = createIngestQueue({ maxPending: 2, maxAttempts: 1, process: async () => { await gate; return { ok: true }; } });
	// 三个不同内容哈希 ⇒ 不被内容层幂等去重，纯粹验证有界背压。
	const bp = (id) => ({ source_id: id, content_hash: createHash('sha256').update(id).digest('hex') });
	assert.equal(q.enqueue(env(bp('p1'))).accepted, true);
	assert.equal(q.enqueue(env(bp('p2'))).accepted, true);
	const back = q.enqueue(env(bp('p3')));
	assert.equal(back.accepted, false);
	assert.equal(back.reason, 'backpressure');
	assert.equal(q.status().backpressure, 1);
	release();
	await q.whenIdle();
});

test('★ 队列：指数退避重试 → 最终成功，延迟递增', async () => {
	const delays = [];
	let attempts = 0;
	const q = createIngestQueue({
		baseDelayMs: 2, maxDelayMs: 64, maxAttempts: 4,
		sleep: ms => { delays.push(ms); return Promise.resolve(); },
		process: async (_e, { attempt }) => { attempts++; if (attempt < 3) { throw new Error('transient'); } return { ok: true }; },
	});
	q.enqueue(env({ source_id: 'om-retry' }));
	await q.whenIdle();
	assert.equal(attempts, 3);
	assert.deepEqual(delays, [2, 4]);
	assert.equal(q.status().completed, 1);
	assert.equal(q.status().deadLetters, 0);
});

test('★ 队列：超过最大重试进死信，可查询、可观测原因，不无限重试', async () => {
	const q = createIngestQueue({
		baseDelayMs: 1, maxDelayMs: 2, maxAttempts: 3, sleep: () => Promise.resolve(),
		process: async () => { throw new Error('always-fail'); },
	});
	const { jobId } = q.enqueue(env({ source_id: 'om-dead' }));
	await q.whenIdle();
	assert.equal(q.status().deadLetters, 1);
	const dead = q.listDeadLetters();
	assert.equal(dead.length, 1);
	assert.match(dead[0].error, /always-fail/);
	assert.equal(dead[0].attempts, 3);
	assert.equal(q.getJob(jobId).status, 'failed');
	assert.equal(q.getJob(jobId).envelope.content_hash, env({ source_id: 'om-dead' }).content_hash);
});

test('★ 队列：job 状态接口与 status() 汇总可查询', async () => {
	const q = createIngestQueue({ process: async () => ({ ok: true }), maxAttempts: 1 });
	const { jobId, accepted } = q.enqueue(env({ source_id: 'om-query' }));
	assert.equal(accepted, true);
	assert.ok(q.getJob(jobId));
	const s = q.status();
	for (const key of ['pending', 'running', 'completed', 'deadLetters', 'backpressure', 'maxPending', 'maxAttempts']) {
		assert.ok(Object.hasOwn(s, key), 'status 缺 ' + key);
	}
	await q.whenIdle();
	// ★ R1 整改 H-2②：只完成 L0 落盘 ⇒ `raw_stored`，绝不提前报 `study_ready`。
	assert.equal(q.getJob(jobId).status, 'raw_stored');
	assert.notEqual(q.getJob(jobId).status, 'study_ready');
});

test('★ H-2②：状态机不把已收到误报为已入库/已蒸馏，处理器可显式回状态', async () => {
	const q1 = createIngestQueue({ process: async () => ({ ok: true }), maxAttempts: 1 });
	const { jobId } = q1.enqueue(env({ source_id: 'om-raw-stored' }));
	await q1.whenIdle();
	assert.equal(q1.getJob(jobId).status, 'raw_stored');
	const q2 = createIngestQueue({ process: async () => ({ ok: true, status: 'distilled' }), maxAttempts: 1 });
	const explicit = q2.enqueue(env({ source_id: 'om-explicit' }));
	await q2.whenIdle();
	assert.equal(q2.getJob(explicit.jobId).status, 'distilled');
});

test('★ L-2：jobs / seen / dead 三张内存表有界（FIFO/LRU 淘汰，不长驻无界增长）', async () => {
	const distinct = id => ({ source_id: id, content_hash: createHash('sha256').update(id).digest('hex') });
	const q = createIngestQueue({ maxHistory: 3, maxAttempts: 1, process: async () => ({ ok: true }) });
	const ids = [];
	for (let i = 0; i < 8; i++) {
		const r = q.enqueue(env(distinct('om-bounded-' + i)));
		assert.equal(r.accepted, true);
		ids.push(r.jobId);
	}
	await q.whenIdle();
	assert.equal(q.status().jobs, 3);
	assert.ok(q.status().seen <= 3, 'seen 表必须有界');
	assert.equal(q.getJob(ids[0]), undefined, '最早的 job 应被淘汰');
	assert.ok(q.getJob(ids.at(-1)), '最新的 job 应保留');
	// 被淘汰的身份键重放会重新入队（有界幂等的既定语义，不静默丢）
	assert.equal(q.enqueue(env(distinct('om-bounded-0'))).accepted, true);
	q.stop();
});

test('★ L-2：dead 表有界（死信不无限堆积）', async () => {
	const q = createIngestQueue({ maxHistory: 2, maxAttempts: 1, sleep: () => Promise.resolve(), process: async () => ({ ok: false, error: 'x' }) });
	for (let i = 0; i < 5; i++) { q.enqueue(env({ source_id: 'om-dead-' + i, content_hash: createHash('sha256').update('d' + i).digest('hex') })); }
	await q.whenIdle();
	assert.equal(q.status().deadLetters, 2);
	assert.equal(q.listDeadLetters().length, 2);
});

test('★ L-2：stop() 唤醒 idleWaiters 并清掉在途退避定时器', async () => {
	const q = createIngestQueue({
		maxAttempts: 3, baseDelayMs: 60000, maxDelayMs: 60000,
		process: async () => ({ ok: false, error: 'transient' }),
	});
	q.enqueue(env({ source_id: 'om-stop-clean' }));
	// 等第一次 process 失败、进入退避后再 stop
	await new Promise(r => setTimeout(r, 20));
	const idle = q.whenIdle();
	q.stop();
	const outcome = await Promise.race([
		idle.then(() => 'idle'),
		new Promise(r => setTimeout(() => r('timeout'), 300)),
	]);
	assert.equal(outcome, 'idle', 'stop() 必须唤醒 idleWaiters');
	assert.equal(await q.whenIdle().then(() => 'idle'), 'idle');
});

test('★ 进程内总线：飞书/会话来源共用队列，经 process 规范落盘 数据源/raw 且可观测', async () => {
	const processed = [];
	const q = createIngestQueue({
		process: async (e) => { processed.push(e.source_id); return storeRawEnvelope({ vaultDir: vault, env: e }); },
		maxAttempts: 1,
	});
	const uninstall = installIngestBus(q);
	try {
		const bus = globalThis[Symbol.for('vssaros.kbIngest')];
		assert.equal(bus.version, 1);
		const e = env({ source_id: 'om-bus' });
		assert.equal(bus.enqueue(e).accepted, true);
		assert.equal(bus.enqueue(e).duplicate, true);   // 事件重放 ⇒ 不重复 raw
		await bus.whenIdle();
		assert.deepEqual(processed, ['om-bus']);
		assert.equal(bus.status().completed, 1);
		assert.deepEqual(bus.deadLetters(), []);
	} finally { uninstall(); }
	assert.equal(globalThis[Symbol.for('vssaros.kbIngest')], undefined);
});

test('★ 静态门禁：飞书入站 / 会话归档 / KB Host 已接入统一入库队列', () => {
	const inbound = readFileSync(new URL('../../vssaros-agents/lib/adapters/feishuInbound.js', import.meta.url), 'utf8');
	assert.match(inbound, /feishuIngestEnvelopeOf/);
	assert.match(inbound, /parseFeishuInboundMessage/);
	const host = readFileSync(new URL('../lib/core/kbSessionArchiveHost.js', import.meta.url), 'utf8');
	assert.match(host, /enqueueIngest/);
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.match(index, /createIngestQueue/);
});
