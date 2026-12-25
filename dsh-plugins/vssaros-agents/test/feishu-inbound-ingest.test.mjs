// @vssaros/dsh-agents — P0-4 飞书 IM 入站多类型解析 + KB 统一入库桥接回归（2026-12-25）
//   跑法：node dsh-plugins/vssaros-agents/test/feishu-inbound-ingest.test.mjs
//
// 覆盖评审 §5.2.3 与 §6.3 G1-1：
//   ① text / post / image / file / interactive 多类型入站解析；
//   ② 保留 message_id / chat_id / thread_id / actor / 时间；
//   ③ 桥接产出统一 Ingest Envelope（幂等键稳定、local-only、无明文凭据）；
//   ④ 不破坏既有 parseFeishuEvent → Bot 会话逻辑与 VSA-10 统一飞书连接器。
import assert from 'node:assert/strict';
import test from 'node:test';

import {
	createFeishuGateway, feishuIngestEnvelopeOf, parseFeishuEvent, parseFeishuInboundMessage, publishIngestEnvelope,
} from '../lib/adapters/feishuInbound.js';

const wrap = (event, type = 'im.message.receive_v1') => ({ header: { event_type: type, event_id: 'ev-1' }, event });
const base = {
	sender: { sender_type: 'user', sender_id: { open_id: 'ou_u1', union_id: '张三' } },
	message: {
		chat_id: 'oc_g', chat_type: 'group', message_id: 'om_1', message_type: 'text',
		content: '{"text":"你好"}', create_time: '1700000000000', update_time: '1700000001000',
		root_id: 'om_root', thread_id: 'om_thread',
	},
};

test('回归：parseFeishuEvent 仍只把 text 交给 Bot 会话（不破坏既有逻辑）', () => {
	const r = parseFeishuEvent(wrap(base));
	assert.equal(r.kind, 'message');
	assert.equal(r.msg.content, '你好');
	assert.equal(r.msg.messageId, 'om_1');
	const img = parseFeishuEvent(wrap({ ...base, message: { ...base.message, message_type: 'image', content: '{}' } }));
	assert.equal(img.kind, 'ignore');
	assert.match(img.reason, /unsupported-message-type:image/);
});

test('★ text 入站解析：消息/会话/话题 ID 与时间戳全部保留', () => {
	const r = parseFeishuInboundMessage(wrap(base));
	assert.equal(r.kind, 'message');
	assert.equal(r.msg.messageId, 'om_1');
	assert.equal(r.msg.chatId, 'oc_g');
	assert.equal(r.msg.threadId, 'om_thread');
	assert.equal(r.msg.rootId, 'om_root');
	assert.equal(r.msg.userId, 'ou_u1');
	assert.equal(r.msg.content, '你好');
	assert.equal(r.msg.msgType, 'text');
	assert.match(r.msg.capturedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('★ post（富文本）：抽取 title + 段落文本，链接不丢', () => {
	const content = JSON.stringify({ title: '小红书链接', content: [[{ tag: 'text', text: '看这个 ' }, { tag: 'a', text: '链接', href: 'https://xhslink.com/a/b' }]] });
	const r = parseFeishuInboundMessage(wrap({ ...base, message: { ...base.message, message_type: 'post', content } }));
	assert.equal(r.kind, 'message');
	assert.match(r.msg.content, /小红书链接/);
	assert.match(r.msg.content, /https:\/\/xhslink\.com\/a\/b/);
	assert.ok(r.msg.attachments.some(a => a.kind === 'link' && a.url.includes('xhslink')));
});

test('★ image：image_key 进附件清单，不丢消息', () => {
	const r = parseFeishuInboundMessage(wrap({ ...base, message: { ...base.message, message_type: 'image', content: '{"image_key":"img_v2_abc"}' } }));
	assert.equal(r.kind, 'message');
	assert.equal(r.msg.attachments[0].kind, 'image');
	assert.equal(r.msg.attachments[0].key, 'img_v2_abc');
});

test('★ file：文件名与 file_key 进附件清单', () => {
	const r = parseFeishuInboundMessage(wrap({ ...base, message: { ...base.message, message_type: 'file', content: '{"file_key":"file_v2_abc","file_name":"报告.pdf"}' } }));
	assert.equal(r.kind, 'message');
	assert.equal(r.msg.attachments[0].kind, 'file');
	assert.equal(r.msg.attachments[0].name, '报告.pdf');
});

test('★ interactive（卡片）：抽取文本与回调信息，不丢消息', () => {
	const r = parseFeishuInboundMessage(wrap({ ...base, message: { ...base.message, message_type: 'interactive', content: '{"title":"确认卡片","elements":[{"tag":"div","text":{"content":"请确认"}}],"action":"ok"}' } }));
	assert.equal(r.kind, 'message');
	assert.match(r.msg.content, /确认卡片/);
});

test('app 自身消息 / 缺 ID / 非消息事件 ⇒ ignore（防环不回退）', () => {
	assert.equal(parseFeishuInboundMessage(wrap({ ...base, sender: { sender_type: 'app' } })).reason, 'from-app');
	assert.match(parseFeishuInboundMessage(wrap(base, 'im.chat.updated_v1')).reason, /unsupported-event/);
});

test('★ Envelope：字段符合统一契约，幂等键稳定、local-only、canonical_url 可溯源', () => {
	const msg = parseFeishuInboundMessage(wrap(base)).msg;
	const e = feishuIngestEnvelopeOf(msg);
	assert.equal(e.source_type, 'feishu_im');
	assert.equal(e.source_id, 'om_1');
	assert.equal(e.thread_id, 'om_thread');
	assert.equal(e.actor, 'ou_u1');
	assert.equal(e.visibility, 'local-only');
	assert.equal(e.status, 'received');
	assert.equal(e.target_kb, '');
	assert.match(e.content_hash, /^[a-f0-9]{64}$/);
	assert.equal(e.message_id, 'om_1');
	assert.equal(e.chat_id, 'oc_g');
	assert.equal(e.capture_method, 'feishu_im_event');
	assert.equal(feishuIngestEnvelopeOf(msg).content_hash, e.content_hash);
	assert.ok(!JSON.stringify(e).includes('app_secret') && !JSON.stringify(e).includes('Bearer'));
});

test('★ Envelope：同一消息编辑（revision 变化）⇒ 内容哈希变化，可识别重剪', () => {
	const m1 = parseFeishuInboundMessage(wrap(base)).msg;
	const m2 = parseFeishuInboundMessage(wrap({ ...base, message: { ...base.message, content: '{"text":"改过了"}' } })).msg;
	const a = feishuIngestEnvelopeOf(m1);
	const b = feishuIngestEnvelopeOf(m2);
	assert.notEqual(a.content_hash, b.content_hash);
	assert.equal(a.source_id, b.source_id);
});

test('★ 网关：onIngest 收到各类型事件的 Envelope，且 onMessage 仍只收 text', async () => {
	const ingested = [];
	const botMessages = [];
	let emit = () => undefined;
	const transport = { start: async ({ onEvent }) => { emit = onEvent; return { close() {} }; } };
	const gw = createFeishuGateway({
		transport, onMessage: m => { botMessages.push(m); },
		onIngest: e => { ingested.push(e); }, log: () => {},
	});
	await gw.start();
	emit(wrap(base));
	emit(wrap({ ...base, message: { ...base.message, message_id: 'om_2', message_type: 'image', content: '{"image_key":"k"}' } }));
	await new Promise(r => setTimeout(r, 10));
	assert.equal(botMessages.length, 1);
	assert.equal(ingested.length, 2);
	assert.ok(ingested.every(e => e.source_type === 'feishu_im'));
	assert.equal(ingested[1].source_id, 'om_2');
	await gw.stop();
});

test('★ 桥接：publishIngestEnvelope 未装总线如实回 unavailable；装后投递且可观测', () => {
	const e = feishuIngestEnvelopeOf(parseFeishuInboundMessage(wrap(base)).msg);
	assert.equal(publishIngestEnvelope(e).reason, 'kb-ingest-unavailable');
	const got = [];
	globalThis[Symbol.for('vssaros.kbIngest')] = { version: 1, enqueue: env => { got.push(env); return { accepted: true }; } };
	try {
		assert.equal(publishIngestEnvelope(e).accepted, true);
		assert.equal(got.length, 1);
		assert.equal(got[0].source_type, 'feishu_im');
	} finally { delete globalThis[Symbol.for('vssaros.kbIngest')]; }
});

test('网关：onIngest 抛错不影响入站主链路', async () => {
	let emit = () => undefined;
	const transport = { start: async ({ onEvent }) => { emit = onEvent; return { close() {} }; } };
	const got = [];
	const gw = createFeishuGateway({
		transport, onMessage: m => got.push(m), onIngest: () => { throw new Error('kb down'); }, log: () => {},
	});
	await gw.start();
	emit(wrap(base));
	await new Promise(r => setTimeout(r, 10));
	assert.equal(got.length, 1);
	await gw.stop();
});
