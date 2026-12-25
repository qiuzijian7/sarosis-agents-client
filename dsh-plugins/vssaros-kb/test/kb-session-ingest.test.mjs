// @vssaros/dsh-kb — P0-4 会话「原始轮次 + 交付物」双轨归档入统一队列回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-session-ingest.test.mjs
//
// 覆盖评审 §5.2.4 与 §6.3 G1-2：
//   ① 普通问答原始轮次可采集（local-only、脱敏、限界）；
//   ② 交付物原件完整备份且登记到 raw manifest；
//   ③ 会话归档宿主接入统一幂等异步队列，落盘 数据源/raw/。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { collectArchiveCandidates, collectSessionTranscript } from '../lib/core/kbSessionArchiveCandidates.js';
import { sessionIngestEnvelopeOf } from '../lib/core/kbSessionArchiveWriter.js';
import { createIngestQueue, identityKeyOf, storeRawEnvelope } from '../lib/core/kbIngestQueue.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-kb-session-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));
const vault = join(sandbox, 'vault');
mkdirSync(vault, { recursive: true });

const events = (finalText = '这是最终答复') => [
	{ type: 'turn/start', data: { turn: 3 } },
	{ type: 'user/message', data: { turn: 3, source: { kind: 'user' }, message: { content: '帮我看下这个链接' } } },
	{ type: 'assistant/message', data: { turn: 3, message: { content: [{ type: 'text', text: finalText }] } } },
	{ type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
];

test('回归：collectArchiveCandidates 仍只收交付物/定稿（既有流程不破）', () => {
	assert.deepEqual(collectArchiveCandidates({ turn: 3, events: events() }), []);
	const withFinal = collectArchiveCandidates({ turn: 3, events: events('【交付定稿】\n定稿正文') });
	assert.equal(withFinal.length, 1);
	assert.equal(withFinal[0].kind, 'text');
});

test('★ collectSessionTranscript：普通问答（无交付物）也能采到完整轮次', () => {
	const t = collectSessionTranscript({ turn: 3, events: events() });
	assert.ok(t);
	assert.match(t.text, /帮我看下这个链接/);
	assert.match(t.text, /这是最终答复/);
	assert.equal(t.turn, 3);
	assert.equal(t.messages.length, 2);
	assert.equal(t.messages[0].role, 'user');
	assert.equal(t.messages[1].role, 'assistant');
});

test('★ collectSessionTranscript：脱敏密钥/令牌，不把明文带进 raw', () => {
	const t = collectSessionTranscript({ turn: 3, events: events('token: sk-LEAKME, cookie: session=LEAKME') });
	assert.ok(t);
	assert.ok(!t.text.includes('LEAKME'), t.text);
	assert.match(t.text, /\[REDACTED\]/);
});

test('★ collectSessionTranscript：未完成 / 错回合 / 超长均限界不炸', () => {
	assert.equal(collectSessionTranscript({ turn: 3, events: events().slice(0, 3) }), null);
	assert.equal(collectSessionTranscript({ turn: 99, events: events() }), null);
	const long = events('x'.repeat(200000));
	const t = collectSessionTranscript({ turn: 3, events: long });
	assert.ok(t.text.length <= 100000);
});

test('★ sessionIngestEnvelopeOf：会话身份/回合/原件/保留期/local-only 齐全', () => {
	const e = sessionIngestEnvelopeOf({
		record: { sessionId: 'sess-1', turn: 3 },
		item: { key: 'a'.repeat(64), title: '报告' },
		result: { note: '知识库列表/会话交付/报告.md', original: '数据源/raw/.session-archive/' + 'a'.repeat(64) + '/original.pdf' },
		transcript: '用户：帮我看下\n助手：好的',
	});
	assert.equal(e.source_type, 'session_chat');
	assert.equal(e.source_id, 'sess-1:3:' + 'a'.repeat(64));
	assert.equal(e.visibility, 'local-only');
	assert.equal(e.policy_tag, 'local-only');
	assert.equal(e.status, 'received');
	assert.equal(e.thread_id, 'sess-1');
	assert.ok(e.retention_days > 0);
	assert.ok(e.raw_artifact_refs.some(r => String(r).includes('original.pdf')));
	assert.match(e.content_hash, /^[a-f0-9]{64}$/);
	assert.ok(!JSON.stringify(e).includes('LEAKME'));
});

test('★ H-2①：同回合多交付物 source_id 拼入 item.key，入队不静默丢弃', async () => {
	const envs = ['k1', 'k2', 'k3'].map(key => sessionIngestEnvelopeOf({
		record: { sessionId: 'sess-multi', turn: 3 }, item: { key },
		result: { note: `知识库列表/会话交付/${key}.md` }, transcript: `正文-${key}`,
	}));
	assert.equal(new Set(envs.map(identityKeyOf)).size, 3, '同回合交付物身份键不得相同');
	assert.ok(envs.every(e => e.source_id.startsWith('sess-multi:3:')));
	const processed = [];
	const q = createIngestQueue({ process: async e => { processed.push(e.source_id); return { ok: true }; }, maxAttempts: 1 });
	for (const e of envs) { assert.equal(q.enqueue(e).accepted, true, '第 2 个起不得被判重复'); }
	await q.whenIdle();
	assert.equal(processed.length, 3, '同回合多个交付物必须全部入库');
	assert.equal(q.status().completed, 3);
});

test('★ 会话原始轮次入 raw：transcript 原件完整备份 + manifest 溯源元数据', async () => {
	const transcript = collectSessionTranscript({ turn: 3, events: events() });
	const env = sessionIngestEnvelopeOf({
		record: { sessionId: 'sess-raw', turn: 3 },
		item: { key: 'b'.repeat(64), title: '问答' },
		result: { note: '知识库列表/会话交付/问答.md' },
		transcript: transcript.text,
	});
	const r = await storeRawEnvelope({
		vaultDir: vault, env,
		artifacts: [{ name: 'transcript.md', bytes: Buffer.from(transcript.text, 'utf8') }],
	});
	assert.equal(r.ok, true);
	assert.ok(r.manifest.startsWith(join(vault, '数据源', 'raw')));
	const manifest = JSON.parse(readFileSync(r.manifest, 'utf8'));
	assert.equal(manifest.envelope.source_type, 'session_chat');
	assert.equal(manifest.envelope.visibility, 'local-only');
	assert.ok(manifest.raw_artifact_refs.some(x => String(x.path ?? x).includes('transcript.md')));
	const stored = readFileSync(join(vault, manifest.raw_artifact_refs[0].path), 'utf8');
	assert.equal(stored, transcript.text);
});

test('★ 静态门禁：会话归档宿主接线统一队列、KB Host 创建队列与落盘回调', () => {
	const host = readFileSync(new URL('../lib/core/kbSessionArchiveHost.js', import.meta.url), 'utf8');
	assert.match(host, /enqueueIngest/);
	assert.match(host, /collectSessionTranscript/);
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.match(index, /createIngestQueue/);
	assert.match(index, /storeRawEnvelope/);
	const candidates = readFileSync(new URL('../lib/core/kbSessionArchiveCandidates.js', import.meta.url), 'utf8');
	assert.match(candidates, /collectSessionTranscript/);
});
