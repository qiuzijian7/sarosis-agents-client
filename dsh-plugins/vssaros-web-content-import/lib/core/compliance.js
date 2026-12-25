// @vssaros/dsh-web-content-import — 小红书 / 抖音四级合规策略（P1-2，评审 §5.3 / §6.3 G1-3）
//
// 合规底线（评审 §5.3 开头原话）：不以绕过验证码、破解登录、伪造指纹或规避平台风控为目标；
// 目标是「公开内容轻量抓取 + 用户显式授权的登录态复用 + 被阻断时合规降级」。
// 所有层级都记录来源、授权方式与处理边界，平台条款/权限不允许时停止自动抓取并转人工兜底。
//
//   L1 公开结构化元数据 / 短链归一：分享文本取 URL、白名单域名、跟踪参数归一、平台/内容类型判定；
//   L2 公开音视频 / ASR：保留既有 HTTP 抓取 + yt-dlp + ffmpeg 16k WAV + whisper 链路（不在本模块内改）；
//   L3 显式授权登录态 + VLM 读图 + ffmpeg 关键帧与 ASR 时间戳对齐：只产出**审计元信息**与适配钩子，
//      绝不内置账号密码、绝不导出/落盘明文 Cookie/Token、绝不自动完成验证码，用户随时可中断；
//   L4 显式合规降级与半自动 raw 落盘：blocked/degraded 结构化状态 + 用户操作引导 + 人工复制正文入口。
//
// 纯逻辑、零 I/O（I/O 由 lib/index.js 与 core/keyframes.js 的调用方承担）⇒ 守卫/单测可直接 import。

import { createHash } from 'node:crypto';
import { canonicalizeUrl } from './routes.js';

/** 四级合规级别（封闭集合；顺序即升级顺序）。 */
export const COMPLIANCE_LEVELS = Object.freeze(['L1', 'L2', 'L3', 'L4']);
/** L1 白名单域名（评审 §5.3.2 L1：只放行这四个；子域也认，但拒绝伪装后缀）。 */
export const PLATFORM_ALLOWLIST = Object.freeze({
	xiaohongshu: ['xhslink.com', 'xiaohongshu.com'],
	douyin: ['douyin.com', 'iesdouyin.com'],
});
export const ALLOWED_HOSTS = Object.freeze(Object.values(PLATFORM_ALLOWLIST).flat());
/** 四级策略只针对这两个平台（其它平台仍走既有通用导入，不受白名单影响）。 */
export const FOUR_LEVEL_PLATFORMS = Object.freeze(['xiaohongshu', 'douyin']);
/** L3 授权模式的唯一合法值；审计只记这个字符串，不记任何凭据。 */
export const AUTH_MODE_USER_SESSION_RELAY = 'user_session_relay';
/** L3 可接力的登录态会话提供方（复用既有插件，不在本模块驱动浏览器）。 */
export const SESSION_RELAY_PROVIDERS = Object.freeze(['vssaros-browser', 'dsh-ego-browser']);

/** 明令禁止的实现（守卫会扫源码；出现即为违反合规底线）。 */
export const COMPLIANCE_FORBIDDEN = Object.freeze([
	'bypass_captcha', 'solve_captcha', 'captcha_solver', 'fingerprint_spoof', 'spoof_fingerprint',
	'fake_user_agent_pool', 'rotate_proxy_to_evade', 'stealth_plugin',
]);

/**
 * 合规红线自证：扫一段源码/文本，命中任一禁止实现就报出来（正常代码恒为空数组）。
 * 反向突变：往文本里塞 `solve_captcha` ⇒ 必须命中。
 */
export function assertComplianceGuard(text) {
	const src = String(text ?? '');
	return COMPLIANCE_FORBIDDEN.filter(word => src.includes(word));
}

const str = (v) => typeof v === 'string' ? v : (v === undefined || v === null ? '' : String(v));
const slash = (p) => str(p).replace(/\\/g, '/');

/** 从「分享文本」里取第一个 http(s) URL（L1 第①步；没有就返回空串）。 */
export function extractShareUrl(text) {
	const m = String(text ?? '').match(/https?:\/\/[^\s<>"'）】\]]+/i);
	return m ? m[0].replace(/[.,;，。；]+$/, '') : '';
}

/** 白名单域名校验：精确或合法子域命中，拒绝 `xiaohongshu.com.evil.com` 这类伪装后缀。 */
export function isAllowlistedHost(host) {
	const h = str(host).trim().toLowerCase().replace(/\.$/, '');
	return ALLOWED_HOSTS.includes(h) || ALLOWED_HOSTS.some(allowed => h.endsWith('.' + allowed));
}

/** 看起来像白名单平台（用于把伪装域名判成 targeted ⇒ 拒绝，而不是当普通网页放行）。 */
export function looksLikeFourLevelHost(host) {
	const h = str(host).trim().toLowerCase();
	return ALLOWED_HOSTS.some(allowed => h.includes(allowed));
}

/** 按路径判定内容类型（笔记 / 视频 / 用户页 / 其它）。 */
export function classifyContentPath(canonical) {
	let path = '';
	try { path = new URL(str(canonical)).pathname.toLowerCase(); } catch { return 'unknown'; }
	if (/\/explore\/|\/discovery\/item\/|\/note\//.test(path)) { return 'note'; }
	if (/\/video\/|\/v\/|\/share\/video\//.test(path)) { return 'video'; }
	if (/\/user\/profile\/|\/user\//.test(path)) { return 'user'; }
	return 'unknown';
}

/** 安全跟随重定向的记录（**不携带 Cookie 做探测**；每跳都要过白名单）。 */
export function recordRedirectChain(urls) {
	const chain = [];
	for (const u of Array.isArray(urls) ? urls : []) {
		const canon = canonicalizeUrl(u);
		const allowed = isAllowlistedHost(canon.host);
		chain.push({ url: canon.canonical || str(u), host: canon.host, allowed });
		if (!allowed) { return { ok: false, chain, reason: '重定向跳出白名单域名' }; }
	}
	return { ok: true, chain, reason: '' };
}

/**
 * L1 预检（纯函数）：短链/分享文本归一 → 白名单 → 平台/内容类型 → 去重键 → 条款/授权标记。
 * ⚠ 只对 `xiaohongshu` / `douyin`（及伪装后缀）执行白名单硬判；其它平台返回 `scope:'other'` 且
 *   `ok:true`（既有 B站/知乎/公众号/通用网页导入完全不受影响 ✓）。
 * @returns 结构化 L1 结果；`ok:false` 时调用方必须转 L4，不得继续抓取。
 */
export function precheckL1(input, { consent = false, hasHtml = false } = {}) {
	const share = extractShareUrl(input);
	const raw = share || str(input).trim();
	const canon = canonicalizeUrl(raw);
	const host = canon.host;
	const platform = canon.platform;
	const targeted = FOUR_LEVEL_PLATFORMS.includes(platform) || looksLikeFourLevelHost(host);
	const allowed = isAllowlistedHost(host);
	const base = {
		level: 'L1', scope: targeted ? 'four-level' : 'other',
		canonical: canon.canonical || raw, host, platform,
		contentType: classifyContentPath(canon.canonical || raw),
		authMode: 'public',
		consent: consent === true,
		redirectChain: [{ url: canon.canonical || raw, host, allowed: targeted ? allowed : true }],
	};
	if (targeted && !allowed) {
		return { ...base, ok: false, reason: 'domain-not-allowlisted', why: `域名不在白名单：${host || raw}` };
	}
	if (!canon.ok) {
		// html 输入（登录墙回路）里 url 只用于平台识别/来源记录 ⇒ 畸形 URL 不阻断既有行为。
		if (hasHtml) { return { ...base, ok: true, reason: 'invalid-url-with-html', why: canon.reason || '不是合法 URL' }; }
		return { ...base, ok: false, reason: 'invalid-url', why: canon.reason || '不是合法 URL' };
	}
	return {
		...base, ok: true, reason: '',
		allowlisted: targeted ? allowed : false,
		dedupeKey: `${platform}|${canon.canonical || raw}`,
		policyTag: targeted ? (consent === true ? 'l3-consent' : 'public-only') : 'public-only',
	};
}

/**
 * L3 会话接力（**显式授权**）：不内置账号密码、不导出/落盘凭据，只产出审计元信息。
 * `consent !== true` 或 provider 不在名单 ⇒ `{ ok:false }`（fail-closed，默认绝不升级 L3）。
 * 返回的 `interrupt()` 支持用户随时中断；`audit` 里没有任何 cookie/token 值。
 */
export function createSessionRelay({ consent = false, provider = 'vssaros-browser', actor = '', now = () => new Date().toISOString(), onInterrupt } = {}) {
	if (consent !== true) {
		return { ok: false, level: 'L3', reason: 'consent-required', why: 'L3 需要用户显式授权复用已登录浏览器会话' };
	}
	if (!SESSION_RELAY_PROVIDERS.includes(provider)) {
		return { ok: false, level: 'L3', reason: 'unknown-provider', why: `未知的会话提供方：${provider}` };
	}
	let interrupted = false;
	const audit = {
		auth_mode: AUTH_MODE_USER_SESSION_RELAY,
		provider,
		consent_at: now(),
		actor: str(actor),
		session_ref: `${provider}:user-session`,   // 不透明引用，绝不是 Cookie/Token 值
		cancellable: true,
		credentials_exported: false,
		captcha_automation: false,
		fingerprint_spoofing: false,
	};
	const interrupt = () => {
		interrupted = true;
		audit.interrupted_at = now();
		if (typeof onInterrupt === 'function') { onInterrupt(audit); }
		return { interrupted: true, audit };
	};
	return { ok: true, level: 'L3', audit, interrupt, isInterrupted: () => interrupted };
}

/** 敏感键（锚定词边界；排除 `credentials_exported` 这类"声明没有导出"的审计布尔位）。 */
const SECRET_KEY_STRICT = /(?:^|[-_.])(?:cookie|token|secret|app_?secret|client_?secret|password|passwd|api_?key|private_?key|access_?key|authorization|credential|app_?id)s?(?:$|[-_.])/i;
/** 审计元信息红线自检：命中敏感键/值即返回违规键（正常 audit 恒为空）。 */
export function findSecretLeaks(value, prefix = '') {
	if (Array.isArray(value)) { return value.flatMap((v, i) => findSecretLeaks(v, `${prefix}[${i}]`)); }
	if (value && typeof value === 'object') {
		return Object.entries(value).flatMap(([k, v]) => {
			const path = prefix ? `${prefix}.${k}` : k;
			const flag = /(?:_exported|_automation|_spoofing)$/i.test(k);
			return SECRET_KEY_STRICT.test(k) && !flag
				? [path, ...findSecretLeaks(v, path)]
				: findSecretLeaks(v, path);
		});
	}
	const s = str(value);
	return /(?:Bearer\s+\S+|^Cookie\s*:|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.)/i.test(s) ? [prefix || 'value'] : [];
}

/**
 * VLM 读图适配钩子（可注入/调用已有视觉能力）。
 * `caption` 形如 `(asset) => string | Promise<string>`；不可用时**优雅降级**为占位图注，
 * 并把图注写进 `vlm_caption_refs`（不把任意文件路径直接交给构建子 Agent）。
 */
export async function applyVlmCaptions({ assets = [], caption, maxCaptions = 40, placeholder = '（待补图注：视觉能力不可用）' } = {}) {
	const list = (Array.isArray(assets) ? assets : []).slice(0, Math.max(1, maxCaptions));
	const refs = [];
	let degraded = false;
	for (const asset of list) {
		const ref = str(asset?.ref ?? asset?.path ?? asset);
		if (!ref) { continue; }
		let text = '';
		if (typeof caption === 'function') {
			try { text = str(await caption(asset)); } catch { degraded = true; }
		} else { degraded = true; }
		if (!text) { text = placeholder; degraded = true; }
		refs.push({ ref, caption: text, source: 'vlm', status: degraded ? 'degraded' : 'approved' });
	}
	return { vlm_caption_refs: refs, degraded, count: refs.length };
}

/** L4 降级原因（封闭集合，便于按 kind 分流人工路径）。 */
export const DEGRADATION_REASONS = Object.freeze([
	'login-wall', 'captcha', 'anti-bot', 'terms', 'permission', 'technical', 'domain-not-allowlisted',
]);

/** 面向用户的操作引导步骤（L4 第③步；绝不出现「自动完成验证码」这类动作）。 */
export function l4Guidance(kind) {
	const steps = [
		'不要重试同一 URL：本工具不绕过验证码、不伪造指纹、不规避平台风控。',
		'在被驱动的可见浏览器窗口里由用户本人完成登录 / 验证码（L3 仅在用户显式授权后接力登录态，且随时可中断）。',
	];
	if (kind === 'captcha' || kind === 'anti-bot' || kind === 'login-wall') {
		steps.push('若仍被阻断：手动复制正文、或截图/录屏导出，再用 content_import 的 manualRaw 半自动入口规范落盘到 数据源/raw/。');
	}
	if (kind === 'terms' || kind === 'permission') {
		steps.push('平台条款 / 权限不允许自动采集：停止抓取，仅保留最小必要元数据，按保留期支持删除与过期清理。');
	}
	steps.push('失败不污染知识库：受限内容不进入公共索引，人工补齐的 raw 才进入统一入库信封。');
	return steps;
}

/**
 * L4 显式合规降级：结构化 `blocked/degraded` 状态（含合规级别 L4、降级原因、操作引导）。
 * 保持 P0 的 `status:'blocked'` 语义（不伪装成功 ✓），新增字段全部可选、不破坏既有形状。
 */
export function degradeToL4({ reason = 'technical', detail = '', platform = 'generic', canonicalUrl = '', notes = [], precheck } = {}) {
	const kind = DEGRADATION_REASONS.includes(reason) ? reason : 'technical';
	const guidance = l4Guidance(kind);
	return {
		status: 'blocked',
		complianceLevel: 'L4',
		platform,
		canonicalUrl: str(canonicalUrl),
		blockedReason: { kind, reason: str(detail), platform, complianceLevel: 'L4' },
		degraded: {
			level: 'L4',
			status: 'degraded',
			kind,
			reason: str(detail),
			guidance,
			manualRawAvailable: true,
			authMode: 'public',
			...(precheck ? { precheck } : {}),
		},
		notes: [...(Array.isArray(notes) ? notes : []), ...guidance],
	};
}

/**
 * ★ R1 整改 M-4：人工复制正文脱敏（与 `kbIngestQueue.redactSecrets` 同口径）。
 * 统一入库队列还会再脱敏一次，但本模块会**直接把 markdown 落盘到 数据源/raw/**，
 * 必须在写盘前就把 Cookie / Token / Bearer / JWT 换掉，绝不落明文凭据。
 */
const SECRET_VALUE = [
	/\bBearer\s+[A-Za-z0-9._\-+/=]+/gi,
	/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
	/(?:cookie|token|secret|password|passwd|api[_-]?key|session|authorization)\s*[:=]\s*[^\s,;"'}]+/gi,
];
export function redactManualText(text) {
	let out = str(text);
	for (const rx of SECRET_VALUE) { out = out.replace(rx, '[REDACTED]'); }
	return out;
}

/**
 * 半自动 raw 采集入口（L4 人工兜底）：用户手动复制正文/截图后规范落盘到 `数据源/raw/`
 * 并进入统一入库信封。返回的 envelope 形态与 `kbIngestQueue.createEnvelope` 同字段口径。
 * ★ R1 整改 M-4：`content_hash` 是真 SHA-256（不是 simpleHash 重复拼接）、正文先脱敏、
 *   `rel` 与实际 `writeRawMarkdown` 落点一致，且 envelope 带 content 供 `vssaros.kbIngest` 总线投递。
 */
export function planManualRaw({ text = '', title = '', canonicalUrl = '', sourceId = '', platform = 'generic', reason = 'technical', capturedAt, actor = '', visibility = 'local-only' } = {}) {
	const raw = str(text);
	if (!raw.trim()) { return { ok: false, reason: 'empty-content', why: '人工复制的正文为空' }; }
	const content = redactManualText(raw);
	const hash = createHash('sha256').update(content, 'utf8').digest('hex');
	const env = {
		source_type: 'manual_raw',
		source_id: str(sourceId) || str(canonicalUrl) || 'manual-paste',
		revision: 1,
		content_hash: hash,
		canonical_url: str(canonicalUrl),
		captured_at: str(capturedAt) || new Date().toISOString(),
		actor: str(actor),
		visibility,
		capture_method: 'manual_paste',
		policy_tag: `L4-degraded:${reason}`,
		status: 'received',
		content,
	};
	const stem = hash.slice(0, 12);
	// ⚠ 与 `store.writeRawMarkdown(vaultDir, 'manual-<stem>', markdown)` 的落点逐字一致。
	const rel = `数据源/raw/manual-${stem}.md`;
	return {
		ok: true,
		level: 'L4',
		levelStatus: 'degraded',
		envelope: env,
		rel,
		manifestRel: `数据源/raw/.ingest/manual_raw/${stem}.json`,
		markdown: [
			`# ${str(title) || '人工补齐的原文'}`,
			'',
			`- 来源链接：${str(canonicalUrl) || '（用户提供）'}`,
			`- 平台：${platform}`,
			`- 合规级别：L4（${reason}）`,
			`- 采集方式：manual_paste（用户手动复制，非自动抓取）`,
			`- 采集时间：${env.captured_at}`,
			'',
			content,
			'',
		].join('\n'),
	};
}

/**
 * 区分「抓取成功率」与「合规降级率」（评审 §5.3.4 第 3 条：不用规避风控换成功率）。
 * `records` 为 content_import 逐篇结果（批量或单篇）；L4 只按 `complianceLevel==='L4'` 或
 * `status==='blocked' && degraded` 计，绝不把降级混入成功。
 */
export function complianceStats(records = []) {
	const list = Array.isArray(records) ? records : [records];
	let fetched = 0, degraded = 0, blocked = 0;
	for (const r of list) {
		if (!r || typeof r !== 'object') { continue; }
		const lvl = str(r.complianceLevel ?? r.degraded?.level);
		const isDegraded = lvl === 'L4' || !!r.degraded || !!r.compliance?.degraded;
		if (isDegraded) { degraded++; }
		if (r.status === 'blocked') { blocked++; }
		// 合规降级（含人工补齐）不算「抓取成功」——两条指标必须分开统计。
		if (!isDegraded && (r.status === 'ok' || r.ok === true)) { fetched++; }
	}
	const total = list.filter(r => r && typeof r === 'object').length;
	const rate = (n) => total ? Math.round((n / total) * 10000) / 100 : 0;
	return {
		total, fetched, degraded, blocked,
		fetchSuccessRate: rate(fetched),
		complianceDegradationRate: rate(degraded),
	};
}
