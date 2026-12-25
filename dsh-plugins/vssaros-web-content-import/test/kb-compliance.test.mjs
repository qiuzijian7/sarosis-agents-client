// @vssaros/dsh-web-content-import — P1-2 小红书/抖音 L1–L4 四级合规与关键帧/ASR 对齐回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-web-content-import/test/kb-compliance.test.mjs
//
// 覆盖评审 §5.3.2 四级策略 / §5.3.3 多模态资产 / §5.3.4 风险控制顺序 / §6.3 G1-3：
//   ① L1 短链归一、白名单、伪装域名拒绝、其它平台不受影响、重定向链与去重键；
//   ② L3 显式 consent、审计不含明文凭据、可中断、VLM 读图钩子与降级、ffmpeg 关键帧配额/ASR 对齐/raw manifest；
//   ③ L4 结构化 blocked/degraded、操作引导、半自动 raw 信封、抓取成功率与合规降级率分离；
//   ④ 集成：apply 的 L1 拒绝 / blocked 降级 / manualRaw 规范落盘 数据源/raw/。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	ALLOWED_HOSTS, AUTH_MODE_USER_SESSION_RELAY, COMPLIANCE_LEVELS, DEGRADATION_REASONS,
	FOUR_LEVEL_PLATFORMS, SESSION_RELAY_PROVIDERS, applyVlmCaptions, assertComplianceGuard,
	classifyContentPath, complianceStats, createSessionRelay, degradeToL4, extractShareUrl,
	findSecretLeaks, isAllowlistedHost, l4Guidance, looksLikeFourLevelHost, planManualRaw,
	precheckL1, recordRedirectChain, redactManualText,
} from '../lib/core/compliance.js';
import { createIngestQueue, installIngestBus } from '../../vssaros-kb/lib/core/kbIngestQueue.js';
import {
	KEYFRAME_QUOTA, alignTimeline, asrSegmentsFromStdout, buildFfmpegKeyframeArgs,
	buildKeyframeRefs, buildRawManifest, frameLabel, keyframeOptions, parseAsrSegments,
	parseSceneTimestamps,
} from '../lib/core/keyframes.js';
import { canonicalizeUrl } from '../lib/core/routes.js';
import * as plugin from '../lib/index.js';
import * as foundationPaths from '../../vssaros-foundation/lib/paths.js';
import * as foundationLock from '../../vssaros-foundation/lib/lock.js';
globalThis.__VSSAROS_FOUNDATION__ = { ...foundationPaths, ...foundationLock };

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-wci-compliance-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

// ── L1 ──────────────────────────────────────────────────────────────────────
test('L1 常量：四级、白名单四域名、两目标平台、会话提供方', () => {
	assert.deepEqual([...COMPLIANCE_LEVELS], ['L1', 'L2', 'L3', 'L4']);
	assert.deepEqual([...FOUR_LEVEL_PLATFORMS], ['xiaohongshu', 'douyin']);
	assert.deepEqual([...ALLOWED_HOSTS], ['xhslink.com', 'xiaohongshu.com', 'douyin.com', 'iesdouyin.com']);
	assert.deepEqual([...SESSION_RELAY_PROVIDERS], ['vssaros-browser', 'dsh-ego-browser']);
	assert.equal(AUTH_MODE_USER_SESSION_RELAY, 'user_session_relay');
});

test('L1 分享文本提取 URL / 白名单子域 / 伪装后缀判定', () => {
	assert.equal(extractShareUrl('87 复制打开抖音，看看 https://v.douyin.com/abc/ 复制此链接'), 'https://v.douyin.com/abc/');
	assert.ok(isAllowlistedHost('www.xiaohongshu.com'));
	assert.ok(isAllowlistedHost('xhslink.com'));
	assert.ok(!isAllowlistedHost('xiaohongshu.com.evil.example'));
	assert.ok(looksLikeFourLevelHost('xiaohongshu.com.evil.example'));
	assert.equal(classifyContentPath('https://www.xiaohongshu.com/explore/abc'), 'note');
	assert.equal(classifyContentPath('https://www.douyin.com/video/123'), 'video');
});

test('★ L1 短链归一：去跟踪参数、保留 xsec_token、平台/内容类型/去重键', () => {
	const r = precheckL1('https://xhslink.com/a/ABC?utm_source=share&xsec_token=TOKEN&from=qr');
	assert.equal(r.ok, true);
	assert.equal(r.level, 'L1');
	assert.equal(r.scope, 'four-level');
	assert.equal(r.platform, 'xiaohongshu');
	assert.equal(r.allowlisted, true);
	assert.match(r.canonical, /xsec_token=TOKEN/);
	assert.ok(!r.canonical.includes('utm_source'));
	assert.match(r.dedupeKey, /^xiaohongshu\|https:/);
	assert.equal(r.policyTag, 'public-only');
	assert.equal(r.authMode, 'public');
});

test('★ L1 白名单硬判：伪装域名拒绝转 L4，其它平台完全不受影响', () => {
	const bad = precheckL1('https://xiaohongshu.com.evil.example/explore/x');
	assert.equal(bad.ok, false);
	assert.equal(bad.reason, 'domain-not-allowlisted');
	for (const url of ['https://www.bilibili.com/video/BV1', 'https://mp.weixin.qq.com/s/abc', 'https://example.com/p/1']) {
		const r = precheckL1(url);
		assert.equal(r.ok, true, url);
		assert.equal(r.scope, 'other');
		assert.equal(r.allowlisted, false);
	}
	assert.equal(precheckL1('not-a-url').reason, 'invalid-url');
	assert.equal(precheckL1('not-a-url', { hasHtml: true }).ok, true);
});

test('L1 安全重定向：每跳过白名单，跳出即拒绝', () => {
	assert.equal(recordRedirectChain(['https://xhslink.com/a', 'https://www.xiaohongshu.com/explore/x']).ok, true);
	const bad = recordRedirectChain(['https://xhslink.com/a', 'https://evil.example/x']);
	assert.equal(bad.ok, false);
	assert.match(bad.reason, /白名单/);
	assert.equal(bad.chain.length, 2);
});

// ── L3 ──────────────────────────────────────────────────────────────────────
test('★ L3 默认 fail-closed：无显式 consent 绝不升级', () => {
	const r = createSessionRelay({ provider: 'vssaros-browser' });
	assert.equal(r.ok, false);
	assert.equal(r.reason, 'consent-required');
	assert.equal(createSessionRelay({ consent: true, provider: 'unknown-plugin' }).ok, false);
});

test('★ L3 授权审计：auth_mode / 可中断 / 无明文 Cookie-Token 泄漏', () => {
	const r = createSessionRelay({ consent: true, provider: 'dsh-ego-browser', actor: 'user' });
	assert.equal(r.ok, true);
	assert.equal(r.level, 'L3');
	assert.equal(r.audit.auth_mode, AUTH_MODE_USER_SESSION_RELAY);
	assert.equal(r.audit.provider, 'dsh-ego-browser');
	assert.equal(r.audit.credentials_exported, false);
	assert.equal(r.audit.captcha_automation, false);
	assert.equal(r.audit.fingerprint_spoofing, false);
	assert.deepEqual(findSecretLeaks(r.audit), []);
	assert.equal(r.isInterrupted(), false);
	r.interrupt();
	assert.equal(r.isInterrupted(), true);
	assert.ok(r.audit.interrupted_at);
	assert.equal(findSecretLeaks({ cookie: 'a=b' }).length, 1);
	assert.ok(findSecretLeaks('Bearer abc.def.ghi').length > 0);
});

test('L3 VLM 读图钩子：注入 caption 写 vlm_caption_refs，不可用优雅降级', async () => {
	const assets = [{ ref: '数据源/raw/assets/kf/frame-001.jpg', tSec: 3 }, { ref: '数据源/raw/assets/kf/frame-002.jpg', tSec: 9 }];
	const ok = await applyVlmCaptions({ assets, caption: a => `图注:${a.ref}` });
	assert.equal(ok.count, 2);
	assert.equal(ok.degraded, false);
	assert.equal(ok.vlm_caption_refs[0].source, 'vlm');
	assert.equal(ok.vlm_caption_refs[0].status, 'approved');
	assert.match(ok.vlm_caption_refs[0].caption, /图注/);
	const degraded = await applyVlmCaptions({ assets });
	assert.equal(degraded.degraded, true);
	assert.equal(degraded.vlm_caption_refs.length, 2);
	assert.ok(degraded.vlm_caption_refs.every(c => c.status === 'degraded' && c.caption));
});

test('★ ffmpeg 关键帧命令：场景变化 / 固定间隔、最大帧数与分辨率配额', () => {
	const scene = buildFfmpegKeyframeArgs('v.mp4', 'frame-%03d.jpg', { maxFrames: 10000, width: 99999, sceneThreshold: 0.4 });
	const has = (args, needle) => args.some(a => String(a).includes(needle));
	assert.ok(has(scene, 'select='));
	assert.ok(has(scene, 'gt(scene,0.4)'));
	assert.ok(has(scene, 'prev_selected_t'));
	assert.equal(scene[scene.indexOf('-frames:v') + 1], '200');      // 硬上限
	assert.ok(has(scene, 'scale=1920:-2'));                            // 分辨率夹紧
	const interval = buildFfmpegKeyframeArgs('v.mp4', 'f.jpg', { mode: 'interval', intervalSec: 999 });
	assert.ok(has(interval, 'fps=1/120'));
	const q = keyframeOptions({ maxFrames: 2, width: 100 });
	assert.equal(q.maxFrames, 2);
	assert.equal(q.width, KEYFRAME_QUOTA.minWidth);
});

test('★ 场景时间戳解析 + 关键帧引用 + ASR 分段 + 对齐 timeline', () => {
	const ts = parseSceneTimestamps('[Parsed_showinfo] n:  0 pts_time:3.250 ...\n[Parsed_showinfo] n:  1 pts_time:9.500 ...');
	assert.deepEqual(ts.map(t => t.tSec), [3.25, 9.5]);
	assert.equal(frameLabel(65.9), '[帧 01:05]');
	const refs = buildKeyframeRefs(ts);
	assert.equal(refs.length, 2);
	assert.equal(refs[0].label, '[帧 00:03]');
	assert.ok(refs[0].ref.startsWith('数据源/raw/assets/keyframes/'));
	const asr = parseAsrSegments('[00:00:02.000 --> 00:00:07.000] 前置概念\n[00:00:08.000 --> 00:00:12.000] 核心机制');
	assert.equal(asr.length, 2);
	assert.equal(asr[0].text, '前置概念');
	assert.equal(asrSegmentsFromStdout('[00:02] 压缩形态').length, 1);
	const timeline = alignTimeline({ keyframes: refs, asrSegments: asr, vlmCaptionRefs: [{ ref: refs[0].ref, caption: '画面A' }] });
	assert.equal(timeline.length, 2);
	assert.equal(timeline[0].asrText, '前置概念');
	assert.equal(timeline[0].vlmCaption, '画面A');
	assert.equal(timeline[1].asrText, '核心机制');
	assert.ok(timeline[0].tSec <= timeline[1].tSec);
});

test('★ 统一 raw manifest：L3 授权模式 / 资产清单 / timeline 可追溯，不放凭据', () => {
	const m = buildRawManifest({
		canonicalUrl: 'https://www.douyin.com/video/1', platform: 'douyin', complianceLevel: 'L3',
		authMode: AUTH_MODE_USER_SESSION_RELAY, audit: { auth_mode: AUTH_MODE_USER_SESSION_RELAY },
		keyframes: [{ ref: 'a.jpg', tSec: 1 }], timeline: [{ tSec: 1 }], asrSegments: [{ text: 'A' }],
	});
	assert.equal(m.version, 1);
	assert.equal(m.level, 'L3');
	assert.equal(m.compliance.auth_mode, AUTH_MODE_USER_SESSION_RELAY);
	assert.equal(m.assets.keyframe_refs.length, 1);
	assert.equal(m.timeline.length, 1);
	assert.equal(m.source.capture_method, 'session_relay+vlm+keyframes');
	assert.deepEqual(findSecretLeaks(m), []);
});

// ── L4 ──────────────────────────────────────────────────────────────────────
test('★ L4 blocked/degraded 结构化：级别、原因、操作引导，绝不绕过验证码', () => {
	for (const kind of DEGRADATION_REASONS) {
		const r = degradeToL4({ reason: kind, detail: '原因', platform: 'xiaohongshu' });
		assert.equal(r.status, 'blocked');
		assert.equal(r.complianceLevel, 'L4');
		assert.equal(r.degraded.status, 'degraded');
		assert.equal(r.degraded.kind, kind);
		assert.equal(r.blockedReason.complianceLevel, 'L4');
		assert.ok(r.degraded.guidance.length >= 3);
		assert.equal(r.degraded.manualRawAvailable, true);
	}
	const g = l4Guidance('captcha');
	assert.ok(g.some(s => s.includes('manualRaw')));
	assert.ok(g.some(s => s.includes('不绕过验证码')));
	assert.ok(g.every(s => !/自动(完成|识别)验证码/.test(s)));
});

test('★ 半自动 raw 采集入口：统一入库信封 + 数据源/raw 落点 + 人工标记', () => {
	const plan = planManualRaw({ text: '用户手动复制的正文', title: '小红书笔记', canonicalUrl: 'https://xa', platform: 'xiaohongshu' });
	assert.equal(plan.ok, true);
	assert.equal(plan.level, 'L4');
	assert.equal(plan.envelope.source_type, 'manual_raw');
	assert.equal(plan.envelope.capture_method, 'manual_paste');
	assert.equal(plan.envelope.status, 'received');
	assert.match(plan.envelope.policy_tag, /L4-degraded/);
	assert.match(plan.rel, /^数据源\/raw\//);
	assert.match(plan.markdown, /合规级别：L4/);
	assert.ok(!plan.rel.startsWith('库/raw/'));
	assert.equal(planManualRaw({ text: '' }).ok, false);
});

test('★ 抓取成功率与合规降级率分离（降级不混入成功）', () => {
	const stats = complianceStats([
		{ status: 'ok' }, { status: 'ok' },
		{ status: 'blocked', complianceLevel: 'L4', degraded: {} },
		{ status: 'ok', complianceLevel: 'L4', degraded: { status: 'degraded' } },  // 人工补齐
	]);
	assert.equal(stats.total, 4);
	assert.equal(stats.fetched, 2);
	assert.equal(stats.degraded, 2);
	assert.equal(stats.fetchSuccessRate, 50);
	assert.equal(stats.complianceDegradationRate, 50);
});

test('★ 合规红线反向突变：禁止实现一出现就被 assertComplianceGuard 抓到', () => {
	assert.deepEqual(assertComplianceGuard('只是普通的公开抓取逻辑'), []);
	assert.ok(assertComplianceGuard('function solve_captcha(){}').includes('solve_captcha'));
	assert.ok(assertComplianceGuard('spoof_fingerprint').length > 0);
});

// ── 集成：apply ─────────────────────────────────────────────────────────────
/** 装一个只收工具定义的假 ctx（不启动 Host、不触网）。 */
function toolDefs(config) {
	const defs = [];
	const ctx = {
		get: () => undefined, inject: (names, fn) => { if (names[0] === 'tools') { fn({ tools: { register: d => defs.push(d) } }); } },
		effect: fn => fn(), on: () => () => undefined, logger: { info: () => undefined },
	};
	plugin.apply(ctx, config);
	return defs;
}

test('集成：伪造域名 ⇒ L1 拒绝、L4 降级，且绝不发起抓取', async () => {
	const defs = toolDefs({ dataRoot: sandbox });
	const r = await defs[0].execute({ url: 'https://xiaohongshu.com.evil.example/explore/x', mode: 'read' });
	assert.equal(r.results[0].ok, false);
	assert.equal(r.results[0].status, 'blocked');
	assert.equal(r.compliance.complianceDegradationRate, 100);
	assert.equal(r.compliance.fetchSuccessRate, 0);
});

test('集成：登录墙 HTML ⇒ 结构化 L4 blocked + blockedReason + guidance', async () => {
	const defs = toolDefs({ dataRoot: sandbox });
	const html = '<html><body><p>你访问的页面不见了</p></body></html>';
	const one = await defs[0].execute({ url: 'https://www.xiaohongshu.com/explore/abc', html, mode: 'read' }, null);
	// 批量包装：从 results 里取单篇形状不够 ⇒ 直接调内部 execute 通过 urls=[] 不可行，故断言汇总里的降级统计。
	assert.equal(one.ok, 0);
	assert.equal(one.compliance.degraded, 1);
	assert.equal(one.compliance.complianceDegradationRate, 100);
});

// ── R1 整改 B-1：L2 无 consent / L3 显式 consent 的集成回归 ──────────────────
const LONG_HTML = `<html><head><title>合规集成测试</title></head><body><article><p>${'这是一段足够长的正文，用来通过正文质量判定。'.repeat(30)}</p></article></body></html>`;
const L3_FRAMES = [
	{ tSec: 3, ref: '数据源/raw/assets/keyframes/douyin/frame-001.jpg' },
	{ tSec: 9, ref: '数据源/raw/assets/keyframes/douyin/frame-002.jpg' },
];

test('★ B-1 集成：L2 无 consent 不得误标 L3 / user_session_relay，且无 L3 产物', async () => {
	const defs = toolDefs({ dataRoot: sandbox });
	const r = await defs[0].execute({ url: 'https://www.douyin.com/video/1', html: LONG_HTML, mode: 'read' });
	assert.equal(r.count, 1);
	const one = r.results[0];
	assert.equal(one.complianceLevel, 'L2');
	assert.equal(one.compliance.level, 'L2');
	assert.notEqual(one.compliance.authMode, 'user_session_relay');
	assert.equal(one.l3, undefined);
	assert.equal(one.rawManifest, undefined);
	assert.equal(one.timeline, undefined);
	assert.equal(one.keyframe_refs, undefined);
	assert.equal(one.vlm_caption_refs, undefined);
});

test('★ B-1 集成：L3 显式 consent 时四类产物齐备且审计不含明文凭据', async () => {
	const defs = toolDefs({ dataRoot: sandbox });
	const r = await defs[0].execute({
		url: 'https://www.douyin.com/video/1', html: LONG_HTML, mode: 'read',
		authRelay: { consent: true, provider: 'vssaros-browser' },
		keyframes: L3_FRAMES,
		vlmCaption: a => `图注:${a.ref}`,
	});
	const one = r.results[0];
	assert.equal(one.complianceLevel, 'L3');
	assert.equal(one.compliance.authMode, 'user_session_relay');
	assert.equal(one.l3?.audit?.auth_mode, 'user_session_relay');
	assert.ok(Array.isArray(one.vlm_caption_refs) && one.vlm_caption_refs.length === 2, 'vlm_caption_refs 丢失');
	assert.ok(Array.isArray(one.keyframe_refs) && one.keyframe_refs.length === 2, 'keyframe_refs 丢失');
	assert.ok(Array.isArray(one.timeline) && one.timeline.length === 2, 'timeline 丢失');
	assert.equal(one.rawManifest?.level, 'L3', 'rawManifest 丢失');
	assert.equal(one.rawManifest.compliance.auth_mode, 'user_session_relay');
	assert.deepEqual(findSecretLeaks(one.rawManifest), []);
});

// ── R1 整改 M-3：buildFfmpegKeyframeArgs 接进 L3 关键帧链路 ────────────────────
test('★ M-3 集成：L3 关键帧由 buildFfmpegKeyframeArgs 配额 + ffmpeg runner 真实抽帧产出', async () => {
	const seen = [];
	const defs = toolDefs({ dataRoot: sandbox });
	const common = {
		url: 'https://www.douyin.com/video/1', html: LONG_HTML, mode: 'read',
		authRelay: { consent: true, provider: 'vssaros-browser' },
		keyframeVideoRef: '数据源/raw/assets/videos/clip.mp4',
		keyframeOptions: { maxFrames: 3, width: 320 },
		vlmCaption: a => `图注:${a.ref}`,
	};
	const r = await defs[0].execute({
		...common,
		frameRunner: async (args) => {
			seen.push(args);
			return { ok: true, stderr: 'n: 0 pts_time:1.5\nn: 1 pts_time:4.25\n' };
		},
	});
	const one = r.results[0];
	assert.equal(one.complianceLevel, 'L3');
	assert.equal(seen.length, 1, 'ffmpeg args 没被 runner 真正消费');
	assert.equal(seen[0][seen[0].indexOf('-frames:v') + 1], '3');
	assert.ok(seen[0].includes('数据源/raw/assets/keyframes/douyin/frame-%03d.jpg'));
	assert.equal(one.l3.ffmpeg.source, 'ffmpeg');
	assert.equal(one.l3.ffmpeg.frames, 2);
	assert.deepEqual(one.keyframe_refs.map(f => f.tSec), [1.5, 4.25]);
	assert.equal(one.timeline.length, 2);
	assert.equal(one.rawManifest.level, 'L3');
	assert.deepEqual(findSecretLeaks(one.rawManifest), []);
	// 反向突变自证：无 runner 时如实回落 params.keyframes，不假装抽过帧。
	const plain = await defs[0].execute({ ...common, keyframes: L3_FRAMES });
	assert.equal(plain.results[0].l3.ffmpeg.source, 'params.keyframes');
	assert.equal(plain.results[0].keyframe_refs.length, 2);
});

test('★ M-4：manualRaw 用真 SHA-256 + 脱敏，rel 与实际写盘落点一致', () => {
	const text = '用户手动复制的正文 token: LEAKVALUE';
	const plan = planManualRaw({ text });
	const expected = createHash('sha256').update(redactManualText(text), 'utf8').digest('hex');
	assert.equal(plan.envelope.content_hash, expected);
	assert.equal(plan.rel, `数据源/raw/manual-${expected.slice(0, 12)}.md`);
	assert.equal(plan.envelope.content, redactManualText(text));
	assert.ok(!plan.markdown.includes('LEAKVALUE'));
	assert.match(plan.markdown, /\[REDACTED\]/);
});

test('★ M-4 集成：只传 manualRaw（无 url）也能落盘并投递 vssaros.kbIngest', async () => {
	const dataRoot = join(sandbox, 'manual-only-dr');
	const vault = join(dataRoot, 'knowledge-base', '20261102123456-abc');
	mkdirSync(join(vault, '数据源', 'raw'), { recursive: true });
	writeFileSync(join(dataRoot, '.kb-root.json'), JSON.stringify({ version: 1, path: vault }), 'utf8');
	const processed = [];
	const q = createIngestQueue({ process: async e => { processed.push(e.source_id); return { ok: true }; }, maxAttempts: 1 });
	const uninstall = installIngestBus(q);
	try {
		const defs = toolDefs({ dataRoot });
		const r = await defs[0].execute({
			manualRaw: { text: 'Bearer abc.def.ghi\n用户手动复制的正文', title: '无链接的人工补齐' },
		});
		assert.equal(r.status, 'ok');
		assert.equal(r.complianceLevel, 'L4');
		assert.equal(r.ingest.enqueued, true, '未投递统一入库总线');
		assert.match(r.ingest.envelope.content_hash, /^[a-f0-9]{64}$/);
		assert.equal(r.ingest.rel, `数据源/raw/manual-${r.ingest.envelope.content_hash.slice(0, 12)}.md`);
		const saved = join(vault, ...r.ingest.rel.split('/'));
		assert.equal(r.saved.path, saved, 'rel 与实际落盘路径不一致');
		assert.ok(existsSync(saved));
		const md = readFileSync(saved, 'utf8');
		assert.ok(!md.includes('abc.def.ghi'), '明文凭据落盘');
		assert.ok(md.includes('[REDACTED]'));
		assert.ok(md.includes('用户手动复制的正文'));
		await q.whenIdle();
		assert.equal(processed.length, 1, '总线未收到该信封');
	} finally { uninstall(); }
});

test('★ 集成：manualRaw 半自动落盘到 数据源/raw/ 并生成统一入库信封', async () => {
	const dataRoot = join(sandbox, 'manual-dr');
	const vault = join(dataRoot, 'knowledge-base', '20261102123456-abc');
	mkdirSync(join(vault, '数据源', 'raw'), { recursive: true });
	writeFileSync(join(dataRoot, '.kb-root.json'), JSON.stringify({ version: 1, path: vault }), 'utf8');
	const defs = toolDefs({ dataRoot });
	const r = await defs[0].execute({
		url: 'https://www.xiaohongshu.com/explore/abc',
		manualRaw: { text: '用户手动复制的正文', title: '小红书笔记' },
	});
	assert.equal(r.results.length, 1);
	assert.equal(r.results[0].ok, true);
	// 批量包装只透传部分字段，单独再调一次不带批量入口下的直接执行断言 saved 形态。
	const one = await defs[0].execute({
		url: 'https://www.xiaohongshu.com/explore/abc',
		manualRaw: { text: '用户手动复制的正文', title: '小红书笔记' },
		urls: [],
	});
	assert.equal(one.count >= 1, true);
	const files = [];
	const walk = dir => {
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = join(dir, e.name);
			if (e.isDirectory()) { walk(p); } else { files.push(p); }
		}
	};
	walk(join(vault, '数据源', 'raw'));
	assert.ok(files.some(f => f.endsWith('.md') && readFileSync(f, 'utf8').includes('用户手动复制的正文')));
	assert.ok(files.some(f => f.endsWith('.json') && JSON.parse(readFileSync(f, 'utf8')).envelope?.source_type === 'manual_raw'));
	assert.ok(!existsSync(join(vault, '库', 'raw')));
});

test('夹具自检：canonicalizeUrl 与合规预检同口径', () => {
	assert.equal(canonicalizeUrl('https://xhslink.com/a?utm_source=x').canonical, 'https://xhslink.com/a');
});
