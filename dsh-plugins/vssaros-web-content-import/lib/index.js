// @vssaros/dsh-web-content-import — 多平台内容导入：一个 `content_import` 工具，把一个 URL
// （平台文章 / 视频）抓回内容，可选写进知识库（`<vault>/数据源/raw/<slug>.md`）。
// ★ 2026-12-25（P0-1）：落点统一读 `<数据根>/.kb-root.json`，只写 L0 原始证据层
//   `数据源/raw/`；存量 `<vault>/库/raw/` 只读兼容，不再向它写入新文件。
//
// 设计（方案稿 `doc/dsh-content-import-plan.md`，2026-10-15 用户拍板：插件名 web-content-import /
// 默认 read / 登录墙进本期 / 带 ASR）：
//   · 平台路由：`lib/core/routes.js`（JS 派生副本，真源在 IDE 侧 `common/webPlatformRoutes.ts`，守卫对账）；
//   · 抓取通道：静态文章走 HTTP + reader 提取（`lib/core/extract.js`）；视频走 yt-dlp 元信息 + 字幕轨，
//     无字幕轨 ⇒ 本地 whisper ASR（`lib/core/video.js` + `asr.js`，二进制随包自带）；
//   · 登录墙：本插件**不自己驱动浏览器** —— 拿到占位页 ⇒ 返回 `blocked` + 指引，模型用 `browser` 工具
//     抓整页 HTML 后以 `html` 参数喂回本工具（抓取归 browser、提取与写库归本插件 ✓ 职责不混 ✓）；
//   · 落盘契约与 IDE 侧 `kbUrlScraper` / `web-content-import` 技能**逐字对齐**（素材无 frontmatter、
//     图片相对路径、原子写 + 跨进程锁、视频默认不下载本体 ✓）；
//   · 审批闸：**只有 `mode:"write"` 才问用户**（read 是纯读，不拦 ✓）。
//
// 不导出 `inject`：本模块没有**必需**依赖（`ctx.tools` 都可缺）⇒ 任何 profile 都能激活 ✓。

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { bindFoundation } from './foundationRef.js';
import { existsSync } from 'node:fs';

import { tmpdir } from 'node:os';

import { dirname, join } from 'node:path';

import { blockedReasonOf, canonicalizeUrl, routeForUrl } from './core/routes.js';
// ★ 2026-12-25（P1-2，评审 §5.3）：小红书/抖音四级合规策略 L1–L4。
import {
	complianceStats, createSessionRelay, degradeToL4, planManualRaw,
	precheckL1, applyVlmCaptions, findSecretLeaks,
} from './core/compliance.js';
// ★ ffmpeg 关键帧抽取 + ASR 时间戳对齐 + 统一 raw manifest（L3 多模态资产）。
import { alignTimeline, asrSegmentsFromStdout, buildFfmpegKeyframeArgs, buildKeyframeRefs, buildRawManifest, keyframeOptions, parseSceneTimestamps } from './core/keyframes.js';
// ★ 2026-10-20：URL 清单文件 → 链接列表（纯函数，见 core/urlList.js 头部的四种形态说明）
import { extractUrlsFromText } from './core/urlList.js';

import { classifyExtractQuality, extractArticle } from './core/extract.js';

import {

	composeArticleMarkdown, composeVideoMarkdown, findMarkdownImageUrls, parseSubtitlesToText,
	parseYtDlpPrint, planImagePath, rewriteMarkdownImageUrls, slugifyTitle,
} from './core/record.js';
import { ytDlpAudioArgs, ytDlpMetaArgs, ytDlpSubtitleArgs } from './core/video.js';

import { buildFfmpegAudioArgs, buildWhisperArgs, parseWhisperStdout } from './core/asr.js';

import { runCommand } from './core/run.js';

import { toLosslessJsonValue } from './core/lossless.js';

import { acquireFileLock, lockFileFor } from './lock.js';

import { dataRootOf, pickVaultDir, rawDirOf, resolveKbLayout, writeRawMarkdown } from './store.js';
import { ensureWhisperModel, modelCachePath, readWhisperManifest, verifyModelFile } from './whisperModel.js';


export const name = 'vssaros-web-content-import';

const TOOL_NAME = 'content_import';
/** 抓页面正文的大小上限（借 OpenBiliClaw 的预算口径：256KB → 我们给 512KB，文章可能长）。 */
const FETCH_MAX_BYTES = 512 * 1024;
/** 抓页面正文的超时。 */
const FETCH_TIMEOUT_MS = 15000;
/** 返回给模型的正文/字幕上限（更长就只给摘要 + 落盘路径）。 */
const DEFAULT_MAX_CHARS = 20000;
/** 图片本地化上限（防一页几百张图把库里塞爆）。 */
const MAX_LOCAL_IMAGES = 20;
/** 桌面 UA（文本抓取用；不代表我们在反检测 —— 那是 browser 通道的事）。 */
const FETCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 解析随包/环境二进制：`config.binDir` → `VSSAROS_BIN_DIR` → 裸名（PATH 兜底）。 */
function resolveBinary(config, name) {
	const dirs = [config?.binDir, process.env.VSSAROS_BIN_DIR].filter(v => typeof v === 'string' && v.trim());
	for (const dir of dirs) {
		for (const file of [join(dir.trim(), `${name}.exe`), join(dir.trim(), name)]) {
			if (existsSync(file)) { return file; }
		}
	}
	return name;
}

/**
 * 在 PATH 上按裸名找可执行文件（返回**所在目录**）。
 *
 * 为什么需要它（2026-10-15）：Host 启动会把随包 bin 目录前置进 PATH（`dshHostSupervisor`），
 * 而 whisper **模型**不在 PATH 语义里 ⇒ 光靠"exe 能跑"模型照样找不到 ✗。这里顺着 PATH 上
 * 命中的 exe 回到它的目录，再看**同级** `models/ggml-base.bin`（随包布局就是 `saros/bin` +
 * `saros/models` 兄弟目录 ✓）。找不到 ⇒ `undefined`（调用方如实报"拿不到" ✓）。
 * ⚠ Windows 的 PATH 键大小写不固定 ⇒ 按现有键的原样大小写读（与 supervisor 侧同一坑 ✓）。
 */
// ⚠ 这两个解析器**导出给自检脚本**（`test/run-content-import-check.mjs` 直接断言解析链 ✓）——
// 插件内照旧私有调用；别处的"同款需求"请复用它们，不要再写一份 ✗。
export function findOnPath(name) {
	const pathKey = Object.keys(process.env).find(k => k.toLowerCase() === 'path');
	const raw = pathKey ? String(process.env[pathKey] ?? '') : '';
	if (!raw) { return undefined; }
	const sep = process.platform === 'win32' ? ';' : ':';
	for (const dir of raw.split(sep)) {
		const d = dir.trim();
		if (!d) { continue; }
		for (const file of [join(d, `${name}.exe`), join(d, name)]) {
			if (existsSync(file)) { return d; }
		}
	}
	return undefined;
}

/**
 * whisper 模型路径：`config.whisperModel` → `WHISPER_MODEL_PATH` → `<binDir>/../models/ggml-base.bin`
 * （binDir 取 `config.binDir` / `VSSAROS_BIN_DIR` / **PATH 上 whisper-cli 的所在目录**，2026-10-15 补）。
 */
export function resolveWhisperModel(config) {
	const direct = [config?.whisperModel, process.env.WHISPER_MODEL_PATH].find(v => typeof v === 'string' && v.trim());
	if (direct) { return direct.trim(); }
	for (const binDir of whisperBinDirectories(config)) {
		const candidate = join(binDir, '..', 'models', 'ggml-base.bin');
		if (existsSync(candidate)) { return candidate; }
	}
	return undefined;
}

function whisperBinDirectories(config) {
	return [...new Set([config?.binDir, process.env.VSSAROS_BIN_DIR, findOnPath('whisper-cli')]
		.filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))];
}

export async function ensureContentImportModel(config, { signal, allowDownload = true, onProgress, install = ensureWhisperModel } = {}) {
	signal?.throwIfAborted();
	const local = resolveWhisperModel(config);
	if (local) { return local; }
	let manifest;
	for (const binDir of whisperBinDirectories(config)) {
		manifest = await readWhisperManifest(join(binDir, '..', 'models'));
		if (manifest) { break; }
	}
	if (!manifest || manifest.mode !== 'standard') { return undefined; }
	const root = dataRootOf(config);
	const cached = modelCachePath(root, manifest.model);
	if (await verifyModelFile(cached, manifest.model, signal)) { return cached; }
	if (!allowDownload || config.autoDownloadWhisperModel === false) { return undefined; }
	return install(root, { spec: manifest.model, signal, onProgress });
}

/** HTTP 抓整页 HTML（桌面 UA + 超时 + 大小上限）。 */
async function fetchHtml(url) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		const res = await fetch(url, {
			headers: { 'user-agent': FETCH_UA, 'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
			signal: controller.signal,
			redirect: 'follow',
		});
		if (!res.ok) { return { ok: false, reason: `HTTP ${res.status}` }; }
		const html = await res.text();
		return { ok: true, html: html.length > FETCH_MAX_BYTES ? html.slice(0, FETCH_MAX_BYTES) : html, finalUrl: res.url || url };
	} catch (e) {
		return { ok: false, reason: String(e?.name === 'AbortError' ? `抓取超时（${FETCH_TIMEOUT_MS}ms）` : (e?.message ?? e)) };
	} finally {
		clearTimeout(timer);
	}
}

/** 登录墙 / 拦截 / 不可用的**指引文案**（按成因给不同下一步 —— 混成一句会让模型在死路上重试 ✗）。 */
function blockedGuidance(quality, route) {
	const base = `这个页面抓到的是「${quality.reason}」，不是正文 —— 不要把它当内容，也不要对同一 URL 重试 HTTP 抓取。`;
	if (quality.kind === 'login-required') {
		return base + ' 这是登录墙：请用户在那个被驱动的浏览器窗口里登录一次（browser 工具的 op:"login" 有完整闭环），'
			+ '然后用 browser 抓整页 HTML，再以 html 参数喂回本工具（content_import({ url, html })）。'
			+ (route.risks.length ? ' 已知坑：' + route.risks.join('；') : '');
	}
	if (quality.kind === 'unavailable') {
		return base + ' 这个页面自己说它不可用（已删除 / 受限）—— 重试无解，换来源或如实告诉用户读不到。';
	}
	return base + ' 这是反爬拦截页：换 browser 通道（真实浏览器）抓 HTML 后喂回本工具，或换来源。'
		+ (route.risks.length ? ' 已知坑：' + route.risks.join('；') : '');
}

/**
 * ★ P1-2 L4：把任意抓取失败统一成**结构化 blocked/degraded**（保留 P0 的 status:'blocked' 语义，
 * 不伪装成功 ✓），附合规级别 L4、降级原因、面向用户的操作引导；仅当用户显式 consent 才附 L3 授权审计。
 * 绝不在这里尝试绕过验证码 / 伪造指纹 / 循环重试。
 */
function l4Result({ route, url, finalUrl = '', kind, detail, notes = [], precheck, authRelay, quality }) {
	const degraded = degradeToL4({
		reason: kind, detail, platform: route.id,
		canonicalUrl: finalUrl || precheck?.canonical || url, notes, precheck,
	});
	const relay = authRelay?.consent === true
		? createSessionRelay({ consent: true, provider: authRelay.provider || 'vssaros-browser' })
		: undefined;
	if (relay?.ok && authRelay?.interrupt === true) { relay.interrupt(); }
	return {
		...degraded,
		platform: route.id, platformName: route.name, kind: route.type, url,
		...(finalUrl ? { finalUrl } : {}),
		blockedReason: { ...blockedReasonOf(quality ?? { kind, reason: detail }, route), complianceLevel: 'L4' },
		guidance: degraded.degraded.guidance,
		...(relay?.ok ? { l3: { level: 'L3', audit: relay.audit, interruptible: true } } : {}),
	};
}

/**
 * ★ P1-2 L3 装配（**可选、默认关闭**）：显式 consent 才接力登录态、挂 VLM 图注钩子、
 * 把 ffmpeg 关键帧时间戳与 ASR 分段对齐，产出 timeline 与统一 raw manifest。
 * 只处理引用/元信息，不落盘明文 Cookie/Token；`findSecretLeaks` 做最后一道红线自证。
 */
async function buildL3Artifacts({ params, precheck, route, body, notes, config }) {
	const authRelay = params?.authRelay;
	if (!authRelay || authRelay.consent !== true) { return undefined; }
	const relay = createSessionRelay({ consent: true, provider: authRelay.provider || 'vssaros-browser' });
	if (!relay.ok) { notes.push(`L3 未启用：${relay.why}`); return undefined; }
	if (authRelay.interrupt === true) { relay.interrupt(); }
	const leaks = findSecretLeaks(relay.audit);
	if (leaks.length) { notes.push('L3 审计含敏感字段 ⇒ 已拒绝装配（合规红线）'); return undefined; }
	const quota = keyframeOptions(params?.keyframeOptions);
	const prefix = `数据源/raw/assets/keyframes/${route.id}`;
	/* ★ R1 整改 M-3：ffmpeg 关键帧配额真正接进 L3 链路。
	   `buildFfmpegKeyframeArgs` 由 `keyframeOptions` 的同一份 quota 生成 args（不另写一份口径）；
	   runner 可用时真的抽帧并解析 showinfo 时间戳 ⇒ keyframe_refs / timeline 可追溯到 ffmpeg 输出；
	   runner 不可用则如实记录并按 `params.keyframes` 引用装配，绝不静默假装抽过帧。
	   只接受库内相对引用（拒绝对路径 / `..` / 协议），不落盘任何凭据。 */
	const videoRef = String(params?.keyframeVideoRef ?? '').replace(/\\/g, '/');
	const safeVideo = videoRef && !/^[a-z][a-z0-9+.-]*:/i.test(videoRef) && !videoRef.startsWith('/')
		&& !/^[a-z]:/i.test(videoRef) && !videoRef.split('/').includes('..') ? videoRef : '';
	const outTpl = `${prefix}/frame-%03d.jpg`;
	const ffmpegArgs = buildFfmpegKeyframeArgs(safeVideo || `${route.id}.mp4`, outTpl, quota);
	const injectedRunner = typeof params?.frameRunner === 'function' ? params.frameRunner : null;
	const runner = injectedRunner ?? (safeVideo
		? (args) => runCommand(resolveBinary(config, 'ffmpeg'), args, { timeoutMs: 60000 })
		: null);
	let frames = [];
	let frameSource = 'params.keyframes';
	if (runner) {
		try {
			const run = await runner(ffmpegArgs);
			const stamps = parseSceneTimestamps(String(run?.stderr ?? run?.stdout ?? ''));
			if (stamps.length) {
				frames = buildKeyframeRefs(stamps, { prefix });
				frameSource = 'ffmpeg';
			} else {
				notes.push(`L3 ffmpeg 未产出可解析的 showinfo 时间戳（${run?.spawnError || run?.timedOut || 'runner 无输出'}）⇒ 回退到 keyframes 引用清单`);
			}
		} catch (e) {
			notes.push(`L3 ffmpeg runner 失败（${String(e?.message ?? e)}）⇒ 回退到 keyframes 引用清单`);
		}
	}
	if (!frames.length) {
		frames = buildKeyframeRefs(
			(Array.isArray(params?.keyframes) ? params.keyframes : []).slice(0, quota.maxFrames),
			{ prefix },
		);
		frameSource = 'params.keyframes';
	}
	const vlm = await applyVlmCaptions({ assets: frames, caption: typeof params?.vlmCaption === 'function' ? params.vlmCaption : undefined, maxCaptions: quota.maxFrames });
	const asrSegments = asrSegmentsFromStdout(String(body ?? ''));
	const timeline = alignTimeline({ keyframes: frames, asrSegments, vlmCaptionRefs: vlm.vlm_caption_refs });
	const rawManifest = buildRawManifest({
		canonicalUrl: precheck.canonical, platform: route.id, complianceLevel: 'L3',
		authMode: 'user_session_relay', audit: relay.audit, subtitles: { chars: String(body ?? '').length },
		asrSegments, keyframes: frames, vlmCaptionRefs: vlm.vlm_caption_refs, timeline,
	});
	return {
		l3: {
			level: 'L3', audit: relay.audit, interruptible: true, vlmDegraded: vlm.degraded,
			ffmpeg: { args: ffmpegArgs, source: frameSource, frames: frames.length, maxFrames: quota.maxFrames },
		},
		vlm_caption_refs: vlm.vlm_caption_refs,
		keyframe_refs: frames,
		timeline,
		rawManifest,
	};
}

/** 视频流程：yt-dlp 元信息 → 字幕轨 → 无字幕轨 ⇒ 本地 ASR（best-effort，任何一步失败都如实记 notes）。 */
async function fetchVideoContent(url, route, config, notes, modelOptions = {}) {
	const signal = modelOptions.signal;
	const run = (file, args, options) => runCommand(file, args, { ...options, signal });
	signal?.throwIfAborted();
	const ytdlp = resolveBinary(config, 'yt-dlp');
	const metaRun = await run(ytdlp, ytDlpMetaArgs(url), { timeoutMs: 45000 });
	if (!metaRun.ok) {
		const reason = metaRun.spawnError ? `yt-dlp 不可用（${metaRun.spawnError}）` : `yt-dlp 元信息失败（${(metaRun.stderr || metaRun.stdout || '').trim().split('\n').pop() ?? '未知'}）`;
		return { ok: false, reason };
	}
	const meta = parseYtDlpPrint(metaRun.stdout.trim().split('\n')[0] ?? '', { platformName: route.name });
	let subtitles;
	const tmp = await mkdtemp(join(tmpdir(), 'vssaros-wci-'));
	try {
		try {
			await run(ytdlp, ytDlpSubtitleArgs(url, join(tmp, 'sub.%(ext)s')), { timeoutMs: 60000 });
			const files = (await readdir(tmp)).filter(n => /\.(srt|vtt)$/i.test(n));
			if (files.length) {
				const picked = files.find(n => !/\.auto\./i.test(n)) ?? files[0];
				const text = parseSubtitlesToText(await readFile(join(tmp, picked), 'utf8'));
				if (text) { subtitles = { kind: /\.auto\./i.test(picked) ? 'auto' : 'manual', text }; }
			}
		} catch (error) {
			signal?.throwIfAborted();
			notes.push(`字幕轨抓取失败：${error.message}`);
		}
		if (!subtitles) {
			const ffmpeg = resolveBinary(config, 'ffmpeg');
			const whisper = resolveBinary(config, 'whisper-cli');
			let model = resolveWhisperModel(config);
			if (!model) {
				try {
					const probe = await run(whisper, ['--help'], { timeoutMs: 5000 });
					if (probe.ok || /whisper/i.test(probe.stdout + probe.stderr)) {
						model = await ensureContentImportModel(config, modelOptions);
					}
				} catch (error) {
					signal?.throwIfAborted();
					notes.push(`Whisper 模型获取失败：${error.message}（可手动配置 WHISPER_MODEL_PATH 后重试）`);
				}
			}
			if (!model) {
				notes.push('该视频没有字幕轨，且本地 ASR 不可用（找不到 whisper 模型：配 WHISPER_MODEL_PATH 或允许标准包首用下载）⇒ 口播内容拿不到');
			} else {
				const dl = await run(ytdlp, ytDlpAudioArgs(url, join(tmp, 'audio.%(ext)s')), { timeoutMs: 300000 });
				const audio = (await readdir(tmp).catch(() => [])).find(n => /^audio\./.test(n) && !/\.(srt|vtt)$/i.test(n));
				if (!dl.ok || !audio) {
					notes.push(`ASR 前置失败（下载音频${dl.timedOut ? '超时' : '失败'}）⇒ 口播内容拿不到`);
				} else {
					const wav = join(tmp, 'audio.wav');
					const ff = await run(ffmpeg, buildFfmpegAudioArgs(join(tmp, audio), wav), { timeoutMs: 120000 });
					if (!ff.ok || !existsSync(wav)) {
						notes.push('ASR 前置失败（ffmpeg 提音轨失败）⇒ 口播内容拿不到');
					} else {
						const asr = await run(whisper, buildWhisperArgs(model, wav), { timeoutMs: 600000 });
						const text = parseWhisperStdout(asr.stdout);
						if (text) {
							subtitles = { kind: 'asr', text };
							notes.push('口播文本来自本地 ASR（whisper，离线；可能有个别错字/简繁混排）');
						} else {
							notes.push(`本地 ASR 没转出文本（${asr.spawnError ? 'whisper-cli 不可用：' + asr.spawnError : '解析不到时间轴'}）⇒ 口播内容拿不到`);
						}
					}
				}
			}
		}
		signal?.throwIfAborted();
		return { ok: true, meta, subtitles };
	} finally {
		await rm(tmp, { recursive: true, force: true }).catch(() => {});
	}
}

export function apply(ctx, config = {}) {
	// 重构 1.3：绑定 foundation 共享服务（dataRoot/dshHome/pageShell/lock 的真源）。
	{
		// 同步直读在前：有插件在 apply 的**同步段**就建 store（inject 回调是异步的，会来不及 ✗）。
		let ready = null;
		try { ready = ctx.get?.('vssarosFoundation') ?? ctx.vssarosFoundation ?? null; } catch { /* 探针的 Proxy 假 ctx 对未知属性抛错 ⇒ 当不存在 */ }
		if (ready) { bindFoundation(ready); }
		ctx.inject(['vssarosFoundation'], child => {
		let svc = null;
		try { svc = child.vssarosFoundation ?? null; } catch { /* 探针的假 ctx（Proxy）对未知属性抛错 ⇒ 当不存在 */ }
		if (svc) { bindFoundation(svc); }
	});
	}
	// ★ 审批闸：只有 mode=write 才问（read 是纯读 ✓）。写库 = 跨会话持久 ⇒ 与 skill_manage / kb_organize 同一把闸。
	// ★ P1-2：L4 半自动 raw 落盘（manualRaw）也是**写**，与 mode=write 同一把闸（不许绕过审批）。
	ctx.effect(() => ctx.on('tools/pre-execute', (exec, next) => {
		if (exec && exec.name === TOOL_NAME && (exec.arguments?.mode === 'write' || exec.arguments?.manualRaw)) {
			return {
				kind: 'ask',
				reason: `content_import 会把 ${String(exec.arguments?.url ?? '(html 输入)')} 的内容写进知识库（数据源/raw/）`,
				displayReason: { en: 'Allow content_import to write this page into your knowledge base?', zh: '允许 content_import 把这篇内容写进知识库？' },
			};
		}
		return next();
	}));

	ctx.inject(['tools'], tools => {
		const definition = {
			name: TOOL_NAME,
			description: [
				'按 URL 读取平台文章 / 视频内容（小红书 / 抖音 / B站 / 知乎 / 公众号 / 掘金 / CSDN / YouTube / 微博 / 飞书 / 任意网页），可选写入知识库。',
				'静态文章走 HTTP + 正文提取；视频走 yt-dlp 元信息 + 字幕轨（无字幕轨自动本地 ASR 转写口播）；',
				'登录墙页面（小红书、知乎问答等）会如实返回 blocked：届时用 browser 工具抓到整页 HTML 后以 html 参数喂回本工具（不要再对同一 URL 重试）。',
				'默认 mode=read（只把内容读回来给你看）；mode=write 才会写进 <vault>/数据源/raw/<slug>.md（需要用户确认，本地图片预览走同源 /x/kb/api/asset 路由）。',
				'小红书/抖音走 L1–L4 四级合规策略：短链归一与白名单预检（L1）→ 公开内容/ASR（L2）→ 用户显式授权的登录态接力+VLM 图注+关键帧时间戳对齐（L3）→ 登录墙/验证码/条款阻断时合规降级与人工补齐（L4）；绝不绕过验证码、绝不伪造指纹。',
			].join(' '),
			parameters: {
				type: 'object',
				properties: {
					url: { type: 'string', description: '目标链接（文章 / 视频；短链会自动展开）' },
					html: { type: 'string', description: '已抓到的整页 HTML（登录墙路径：先用 browser 抓，再把 HTML 喂进来；此时 url 仍必填 —— 用来做平台识别与来源记录）' },
					mode: { type: 'string', enum: ['read', 'write'], description: 'read=只读回内容（默认）；write=同时写进知识库' },
					downloadModel: { type: 'boolean', description: '标准包在无字幕视频首次 ASR 时下载约 141 MiB Whisper 模型并校验缓存（默认 true）；false 禁止下载，离线包不触网获取模型' },
					vault: { type: 'string', description: 'write 时的目标库 id（缺省取第一个库）' },
					slug: { type: 'string', description: 'write 时的文件名（缺省从标题派生，重名自动追加 -2/-3）' },
					images: { type: 'boolean', description: 'write 时是否把正文图片下载进 assets/（默认 true；下载失败会保留远程 URL 并说明）' },
					maxChars: { type: 'integer', description: `返回正文 / 字幕的字符上限（默认 ${DEFAULT_MAX_CHARS}；超出截断并标注）` },
					// ★ 2026-12-25（P1-2）：L3 必须用户**显式** consent；不导出/落盘任何 Cookie/Token，只记授权审计元信息。
					authRelay: {
						type: 'object',
						description: 'L3 显式授权登录态会话接力：{ consent: true, provider: "vssaros-browser"|"dsh-ego-browser" }。缺省/无 consent ⇒ 绝不升级 L3；用户可随时中断。',
						properties: {
							consent: { type: 'boolean' }, provider: { type: 'string' }, interrupt: { type: 'boolean' },
						},
					},
					// ★ L3 多模态资产（只接受**引用/时间戳**，不接受任意本地绝对路径）。
					keyframes: { type: 'array', items: { type: 'object' }, description: 'L3 关键帧时间戳清单（[{tSec,ref}]），与 ASR 分段对齐输出 timeline 与 raw manifest' },
					// ★ L4 半自动 raw 采集入口：用户手动复制正文/截图后规范落盘到 数据源/raw/ 并进入统一入库信封。
					manualRaw: {
						type: 'object',
						description: 'L4 人工兜底：{ text, title?, canonicalUrl? } —— 用户手动复制的正文；不自动抓取、不绕过验证码。',
						properties: {
							text: { type: 'string' }, title: { type: 'string' }, canonicalUrl: { type: 'string' },
						},
					},
				// ★ 2026-10-20：**批量导入**。爬虫/搜索得到一个 URL 清单后，不必逐个调 N 次 ——
				//   一次传进来，逐篇跑（串行、单篇失败不影响其它），最后汇总。
				//   ⚠ 与 `url` 互斥：同时给以 `urls` 为准（并把 url 也纳入队列）。
				//   ⚠ 上限 20：再多会顶到工具调用超时；分批调更稳。
				urls: {
					type: 'array',
					items: { type: 'string' },
					description: '批量模式：一次传多个 URL（每个按单篇流程处理，单篇失败不影响其它）。'
						+ '最多 20 个；与 url 同时给时以本参数为准（url 也会并入队列）。',
				},
				// ★ 2026-10-20：**直接从清单文件读**（爬虫 / 平台搜索 / 手工导出的产物）。
				//   支持 .txt（每行一个）/ .jsonl / .json / .csv 四种形态，见 core/urlList.js。
				//   典型用法：MediaCrawler 跑完 → 把它的 jsonl/csv 路径传进来，一次导入。
				urlFile: {
					type: 'string',
					description: '从文件读 URL 清单（.txt 每行一个 / .jsonl / .json / .csv 均可）。'
						+ '与 url / urls 合并去重；仍受 20 条上限。'
						// ★ 2026-10-20：**时效约束**必须写在这里 —— 模型/用户都是"拿到清单马上导入"，
						//   这一句就是在那个瞬间被读到的 ✓
						+ '⚠ 小红书（xhs）的链接带时效 token（xsec_token）：**搜完要立刻导入**，'
						+ '放置数小时以上 token 会失效、抓取会被拒；失效时重新用爬虫搜一次取新 token，'
						+ '不要反复重试同一个旧链接。',
				},
				},
				required: [],
			},
			output: {
				schema: {
					type: 'object',
					properties: {
						status: { type: 'string' }, platform: { type: 'string' }, kind: { type: 'string' },
						canonicalUrl: { type: 'string' }, blockedReason: { type: 'object' },
						complianceLevel: { type: 'string' }, degraded: { type: 'object' }, guidance: { type: 'array', items: { type: 'string' } },
						compliance: { type: 'object' }, l3: { type: 'object' }, ingest: { type: 'object' },
						timeline: { type: 'array', items: { type: 'object' } }, rawManifest: { type: 'object' },
						title: { type: 'string' }, author: { type: 'string' }, date: { type: 'string' },
						bodyExcerpt: { type: 'string' }, bodyChars: { type: 'integer' }, truncated: { type: 'boolean' },
						notes: { type: 'array', items: { type: 'string' } },
						saved: { type: 'object' },
						// ★ 2026-10-20：批量模式（urls）才有这三个字段；单篇模式不出现（可选 ⇒ 不破坏旧形态）
						count: { type: 'integer', description: '批量模式下总共尝试了几篇' },
						ok: { type: 'integer', description: '批量模式下成功了几篇' },
						results: {
							type: 'array',
							description: '批量模式下逐篇结果（url / ok / status / title / saved / error）',
							items: {
								type: 'object',
								properties: {
									url: { type: 'string' }, ok: { type: 'boolean' }, status: { type: 'string' },
									title: { type: 'string' }, error: { type: 'string' }, saved: { type: 'object' },
									canonicalUrl: { type: 'string' }, blockedReason: { type: 'object' },
									complianceLevel: { type: 'string' }, degraded: { type: 'object' }, compliance: { type: 'object' },
								},
							},
						},
					},
					required: ['status'],
				},
				render: (_args, value) => {
					if (value.status === 'blocked') {
						return [{ type: 'text', text: `读不到内容（${value.notes?.[0] ?? 'blocked'}）` }];
					}
					const lines = [`${value.title ?? '(无标题)'}（${value.platformName ?? value.platform} · ${value.kind}）`];
					if (value.subtitles?.kind) { lines.push(`口播/字幕来源：${value.subtitles.kind}`); }
					if (value.saved?.path) { lines.push(`已写入知识库：${value.saved.path}`); }
					if (value.truncated) { lines.push(`正文共 ${value.bodyChars} 字符，已按上限截断（全文在库里）`); }
					if (value.notes?.length) { lines.push(`注意：${value.notes.join('；')}`); }
					return [{ type: 'text', text: lines.join('\n') }];
				},
			},
			isConcurrencySafe: () => true,
			execute: async (params, exec) => {
				exec?.signal?.throwIfAborted();
				const url = typeof params?.url === 'string' ? params.url.trim() : '';
				const htmlInput = typeof params?.html === 'string' && params.html.trim() ? params.html : undefined;
				const mode = params?.mode === 'write' ? 'write' : 'read';
				const maxChars = Number.isInteger(params?.maxChars) && params.maxChars > 0 ? Math.min(params.maxChars, 200000) : DEFAULT_MAX_CHARS;
				const manualRaw = params?.manualRaw && typeof params.manualRaw === 'object' ? params.manualRaw : undefined;
				// ★ R1 整改 M-4：只传 manualRaw 也能人工补齐（不强制 url、不走 L1 预检与抓取）。
				if (!url && !manualRaw) {
					throw new Error('url 不能为空（给整页 HTML 时也要带上原 URL —— 平台识别与来源记录都靠它；仅 manualRaw 人工补齐时可不传）');
				}
				const canonicalInput = String(manualRaw?.canonicalUrl ?? '').trim() || url;
				const route = routeForUrl(canonicalInput);
				const notes = [];

				// ── P1-2 L4：半自动 raw 采集入口（用户手动复制正文 ⇒ 规范落盘 + 统一入库总线）──
				if (manualRaw) {
					const canonicalUrl = canonicalizeUrl(canonicalInput).canonical || canonicalInput;
					const plan = planManualRaw({
						text: manualRaw.text, title: manualRaw.title,
						canonicalUrl: manualRaw.canonicalUrl || canonicalUrl,
						sourceId: url || canonicalUrl || 'manual-paste', platform: route.id, reason: 'technical',
					});
					if (!plan.ok) { throw new Error(plan.why); }
					const layout = resolveKbLayout(config);
					const picked = await pickVaultDir(layout.root, params?.vault, { singleRoot: layout.mode === 'single-root' });
					if (picked.error) { throw new Error(picked.error); }
					const rawDir = picked.rawDir || rawDirOf(picked.dir);
					await mkdir(rawDir, { recursive: true });
					const release = await acquireFileLock(lockFileFor(join(rawDir, '.content-import')), { label: '知识库素材' });
					try {
						const slug = `manual-${plan.envelope.content_hash.slice(0, 12)}`;
						const file = await writeRawMarkdown(picked.dir, slug, plan.markdown);
						const manifest = join(picked.dir, ...(plan.manifestRel || plan.rel).split('/'));
						await mkdir(dirname(manifest), { recursive: true });
						await writeFile(manifest, JSON.stringify({ version: 1, envelope: plan.envelope, saved: file, rel: plan.rel, level: 'L4' }, null, 2), 'utf8');
						// ★ R1 整改 M-4：投递统一入库总线 `vssaros.kbIngest`（不再只生成信封不入库）。
						const bus = globalThis[Symbol.for('vssaros.kbIngest')];
						let enqueued;
						try { enqueued = typeof bus?.enqueue === 'function' ? bus.enqueue(plan.envelope) : undefined; }
						catch (e) { notes.push(`统一入库总线不可用：${e?.message ?? e}`); }
						return {
							status: 'ok', platform: route.id, platformName: route.name, kind: route.type, url,
							canonicalUrl: plan.envelope.canonical_url, complianceLevel: 'L4',
							degraded: { level: 'L4', status: 'degraded', kind: 'manual', manualRawAvailable: true },
							ingest: {
								envelope: plan.envelope, rel: plan.rel, saved: file,
								enqueued: !!enqueued?.accepted, ...(enqueued?.duplicate ? { duplicate: true } : {}),
							},
							saved: { path: file, rawDir, vault: picked.id, slug, imageCount: 0 },
							notes: [...notes, '人工补齐：用户手动复制的正文已规范落盘到 数据源/raw/，并生成统一入库信封（未自动抓取、未绕过验证码）'],
						};
					} finally {
						await release();
					}
				}

				// ── P1-2 L1：短链归一 / 白名单预检（不访问非白名单域、不自动登录）──────────
				const precheck = precheckL1(url, { consent: params?.authRelay?.consent === true, hasHtml: !!htmlInput });
				if (!precheck.ok) {
					return { ...degradeToL4({
						reason: precheck.reason === 'invalid-url' ? 'technical' : precheck.reason,
						detail: precheck.why, platform: route.id, canonicalUrl: precheck.canonical, notes, precheck,
					}), platform: route.id, platformName: route.name, kind: route.type, url };
				}

				// ── 抓取：html 输入优先（登录墙回路）；否则按路由分派 ────────────────────────
				let meta = {};
				let body = '';
				let images = [];
				let subtitles;
				let finalUrl = url;
			if (htmlInput) {
				const extracted = extractArticle(htmlInput, url);
				meta = extracted.meta;
				body = extracted.body;
				images = extracted.images;
				// ★ P1-2：喂回的 HTML 也可能是登录墙/拦截页（browser 接力抓到占位页）⇒ 与 HTTP 抓取
				//   同一条质量判定，不容许把登录墙 HTML 当正文写进知识库。thin 只提示、不拦（旧行为不变）。
				if (extracted.quality?.verdict === 'blocked') {
					return l4Result({
						route, url, kind: extracted.quality.kind === 'login-required' ? 'login-wall' : (extracted.quality.kind === 'interstitial' ? 'anti-bot' : 'permission'),
						detail: extracted.quality.reason, notes, precheck, authRelay: params?.authRelay, quality: extracted.quality,
					});
				}
			} else if (route.type === 'video') {
					let lastProgress = '';
					const video = await fetchVideoContent(url, route, config, notes, {
						signal: exec?.signal, allowDownload: params.downloadModel !== false,
						onProgress: event => {
							const progress = `${event.stage}:${Math.floor(event.received / event.total * 10) * 10}`;
							if (progress === lastProgress) { return; }
							lastProgress = progress;
							ctx.logger?.info(`Whisper 模型 ${event.stage}: ${Math.round(event.received / 1048576)}/${Math.round(event.total / 1048576)} MiB`);
							if (event.stage === 'ready') { notes.push('Whisper 模型已校验并缓存，后续 ASR 无需重复下载'); }
						},
					});
					if (!video.ok) { return l4Result({ route, url, kind: 'technical', detail: video.reason, notes: [...notes, video.reason], precheck, authRelay: params?.authRelay, quality: { kind: 'video-analyze', reason: video.reason } }); }
					meta = video.meta;
					subtitles = video.subtitles;
					body = subtitles?.text ?? '';
					if (!subtitles) { notes.push('该视频没有字幕轨，且本地 ASR 没转出文本 ⇒ 只有元信息（标题/简介），口播内容拿不到'); }
				} else {
					const fetched = await fetchHtml(url);
					if (!fetched.ok) { return l4Result({ route, url, kind: 'technical', detail: `页面抓取失败：${fetched.reason}`, notes, precheck, authRelay: params?.authRelay, quality: { kind: 'fetch-failed', reason: fetched.reason } }); }
					finalUrl = fetched.finalUrl;
					const extracted = extractArticle(fetched.html, finalUrl);
					meta = extracted.meta;
					body = extracted.body;
					images = extracted.images;
					const quality = extracted.quality;
					if (quality.verdict === 'blocked') {
						const kind = quality.kind === 'login-required' ? 'login-wall'
							: (quality.kind === 'interstitial' ? 'anti-bot' : (quality.kind === 'unavailable' ? 'permission' : 'technical'));
						return l4Result({
							route, url, finalUrl, kind, detail: quality.reason,
							notes: [...notes, blockedGuidance(quality, route)], precheck, authRelay: params?.authRelay, quality,
						});
					}
					if (quality.verdict === 'thin') { notes.push(`正文偏短（${quality.length} 字符），可能不完整`); }
				}

				// ── 组装 ContentRecord ───────────────────────────────────────────────────
				const bodyChars = body.length;
				// ★ P1-2 L3：只在用户**显式** consent 时才装配登录态审计 / VLM 图注 / 关键帧与 ASR 对齐。
				//   缺省（无 consent）⇒ 整段不出现，L2 结果形态与 P0 完全一致（可回退 ✓）。
				// ★ R1 整改 B-1：`buildL3Artifacts` 是 async —— 漏 await 会让 Promise 恒 truthy，
			//   把正常 L2 抓取误标成 L3/user_session_relay，且展开 Promise 时四类 L3 产物全丢。
			const l3 = await buildL3Artifacts({ params, precheck, route, body, notes, config });
				const record = {
					complianceLevel: l3 ? 'L3' : 'L2',
					compliance: { level: l3 ? 'L3' : 'L2', precheck, ...(l3 ? { authMode: 'user_session_relay' } : {}) },
					...(l3 ?? {}),
					status: 'ok',
					platform: route.id,
					platformName: route.name,
					kind: route.type,
					url,
					finalUrl,
					// ★ P0：规范化 URL（去跟踪参数、保留 xsec_token 等时效凭证）⇒ 统一入库信封溯源用。
					canonicalUrl: canonicalizeUrl(finalUrl).canonical || finalUrl,
					title: meta.title,
					author: meta.author,
					siteName: meta.siteName,
					date: meta.date,
					description: meta.description,
					cover: meta.cover,
					tags: meta.tags,
					durationSec: meta.durationSec,
					videoUrl: meta.videoUrl,
					bodyExcerpt: body.length > maxChars ? body.slice(0, maxChars) : body,
					bodyChars,
					truncated: body.length > maxChars,
					images: images.slice(0, MAX_LOCAL_IMAGES),
					subtitles: subtitles ? { kind: subtitles.kind, chars: subtitles.text.length } : undefined,
					notes,
				};

				// ── 落盘（mode=write）─────────────────────────────────────────────────────
				exec?.signal?.throwIfAborted();
				if (mode === 'write') {
					// ★ P0-1：统一根解析（.kb-root.json 单根 / ext-<hash> / 传统标识），
					//   raw 与新图片一律落 picked.rawDir = `<vault>/数据源/raw/`。
					const layout = resolveKbLayout(config);
					const picked = await pickVaultDir(layout.root, params?.vault, { singleRoot: layout.mode === 'single-root' });
					if (picked.error) { throw new Error(picked.error); }
					const rawDir = picked.rawDir || rawDirOf(picked.dir);
					const slug = slugifyTitle(params?.slug || meta.title, url);
					// 图片本地化（默认开；失败保留远程 URL 并说明 ✓）
					let coverLocalPath;
					const imageMap = new Map();
					if (params?.images !== false) {
						const saveImage = async (imgUrl, index) => {
							const res = await fetch(imgUrl, { headers: { 'user-agent': FETCH_UA, 'referer': finalUrl }, signal: AbortSignal.timeout(15000) });
							if (!res.ok) { throw new Error(`HTTP ${res.status}`); }
							const buf = Buffer.from(await res.arrayBuffer());
							const { rel } = planImagePath(slug, index, imgUrl, res.headers.get('content-type') ?? undefined);
							const dest = join(rawDir, rel);
							await mkdir(dirname(dest), { recursive: true });
							await writeFile(dest, buf);
							return rel;
						};
						const targets = findMarkdownImageUrls(body).slice(0, MAX_LOCAL_IMAGES);
						for (let i = 0; i < targets.length; i++) {
							try {
								imageMap.set(targets[i], await saveImage(targets[i], i + 1));
							} catch (e) {
								notes.push(`图片下载失败（保留远程 URL）：${targets[i]} —— ${e?.message ?? e}`);
							}
						}
						if (meta.cover && imageMap.size < MAX_LOCAL_IMAGES) {
							try {
								coverLocalPath = await saveImage(meta.cover, 0);
							} catch (e) {
								notes.push(`封面下载失败（保留远程 URL）：${meta.cover} —— ${e?.message ?? e}`);
							}
						}
					}
					const markdown = route.type === 'video'
						? composeVideoMarkdown({ url: finalUrl, platformName: route.name, meta: { ...meta, siteName: meta.siteName ?? route.name }, downloaded: false })
						: composeArticleMarkdown({ url: finalUrl, platformName: route.name, meta, body: rewriteMarkdownImageUrls(body, imageMap), coverLocalPath });
					// ⚠ 锁文件的父目录可能还不存在（库里**第一次**导入时 `数据源/raw/` 还没建）⇒ 先建目录再抢锁 ✗
					//   （否则 `open(lock,'wx')` 报 ENOENT —— p3-93 抓到的真缺陷 ✓）。
					await mkdir(rawDir, { recursive: true });
					const release = await acquireFileLock(lockFileFor(join(rawDir, '.content-import')), { label: '知识库素材' });
					try {
						const file = await writeRawMarkdown(picked.dir, slug, markdown);
						record.saved = { path: file, rawDir, vault: picked.id, slug, imageCount: imageMap.size + (coverLocalPath ? 1 : 0) };
					} finally {
						await release();
					}
				}

				return record;
			},
		};
		// ★ 输出归一（2026-10-15）：dsh 校验器拒绝含 `undefined` / 非有限数的返回值
		//   （`tool "content_import" returned invalid output: value is not lossless JSON` —— 真机现场）。
		//   record 里 `meta.*` 与 `subtitles` 都可能是 `undefined` ⇒ 所有返回路径（ok / blocked / write）
		//   统一过这一道。**修值的形态，不改 schema**（缺的键本来就可选 ⇒ 丢键合法 ✓）。纯函数见 `core/lossless.js`。
		const rawExecute = definition.execute;
		definition.execute = async (params, exec) => toLosslessJsonValue(await rawExecute(params, exec));

		// ★★ 2026-10-20：**批量导入**（`urls[]`）—— 非侵入式包装，单篇逻辑一行未动。
		//
		// 为什么需要：爬虫 / 平台搜索 / 导出的 URL 清单动辄十几条，逐个调 N 次工具既慢又刷屏；
		//   而"发现 URL"和"读懂内容"是两件事 —— 这个插件只做后者，批量入口让它能直接吃清单 ✓。
		//
		// 口径：
		//   · **串行**（不是并发）：这些站点有速率限制，并发容易一起被限流；串行也便于逐篇报进度；
		//   · **单篇失败不影响其它**（逐篇 try/catch，失败原因原样记进 `results[i].error`）；
		//   · **与 `url` 合并去重**（用户可能既给 url 又给 urls，都收）；
		//   · 上限 20 条：再多会顶到工具调用超时，分批调用更稳（description 里写明了 ✓）。
		const batchExecute = definition.execute;
		definition.execute = async (params, exec) => {
			exec?.signal?.throwIfAborted();
			// ★ `urlFile`：从清单文件里抽链接（爬虫产物直接喂进来 ✓）。
			//   读文件失败 ⇒ **不静默**：把原因拼进错误信息（用户要能区分"文件没写对"与"链接抓不到"）。
			let fromFile = [];
			const urlFile = typeof params?.urlFile === 'string' ? params.urlFile.trim() : '';
			if (urlFile) {
				try {
					fromFile = extractUrlsFromText(await readFile(urlFile, 'utf8'), urlFile);
					if (fromFile.length === 0) {
						throw new Error(`清单文件里没有找到 http(s) 链接：${urlFile}（支持 .txt/.jsonl/.json/.csv，见工具描述）`);
					}
				} catch (e) {
					if (e && /清单文件里没有找到/.test(String(e.message))) { throw e; }
					throw new Error(`读 URL 清单失败（${urlFile}）：${String(e?.message ?? e)}`);
				}
			}
			const list = [
				...(typeof params?.url === 'string' && params.url.trim() ? [params.url.trim()] : []),
				...(Array.isArray(params?.urls) ? params.urls.map(u => String(u ?? '').trim()).filter(Boolean) : []),
				...fromFile,
			];
			const urls = [...new Set(list)].slice(0, 20);
			if (urls.length === 0) {
				return batchExecute(params, exec);   // 没给批量 ⇒ 原样走单篇（含它自己的"url 不能为空"报错 ✓）
			}
			const results = [];
			for (const url of urls) {
				exec?.signal?.throwIfAborted();
				try {
					const one = await batchExecute({ ...params, url, urls: undefined }, exec);
					results.push({
						url,
						ok: one?.status !== 'blocked',
						...(one?.status ? { status: String(one.status) } : {}),
						...(one?.title ? { title: String(one.title) } : {}),
						...(one?.canonicalUrl ? { canonicalUrl: String(one.canonicalUrl) } : {}),
						...(one?.blockedReason ? { blockedReason: one.blockedReason } : {}),
						// ★ P1-2：合规字段逐篇透传 ⇒ 批量汇总才能区分抓取成功率与合规降级率。
						...(one?.complianceLevel ? { complianceLevel: String(one.complianceLevel) } : {}),
						...(one?.degraded ? { degraded: one.degraded } : {}),
					...(one?.compliance ? { compliance: one.compliance } : {}),
					...(one?.saved ? { saved: one.saved } : {}),
					// ★ R1 整改 B-1：L3 产物不得在批量汇总里丢失（与漏 await 同类缺陷）。
					...(one?.l3 ? { l3: one.l3 } : {}),
					...(one?.vlm_caption_refs ? { vlm_caption_refs: one.vlm_caption_refs } : {}),
					...(one?.keyframe_refs ? { keyframe_refs: one.keyframe_refs } : {}),
					...(one?.timeline ? { timeline: one.timeline } : {}),
					...(one?.rawManifest ? { rawManifest: one.rawManifest } : {}),
						// 失败原因：优先 `status: blocked` 的 notes，其次"没有正文"
						...((one?.status === 'blocked' || !one?.bodyChars)
							? { error: (Array.isArray(one?.notes) ? one.notes.join('; ') : '') || '没有取到内容' }
							: {}),
					});
				} catch (e) {
					exec?.signal?.throwIfAborted();
					results.push({ url, ok: false, error: String(e?.message ?? e) });
				}
			}
		return toLosslessJsonValue({
			count: results.length,
			ok: results.filter(r => r.ok).length,
			results,
			// ★ P1-2：区分「抓取成功率」与「合规降级率」（评审 §5.3.4 第 3 条），
			//   降级绝不混入成功，不用规避风控换成功率。
			compliance: complianceStats(results),
		});
		};
		tools.tools.register(definition);
	});
}
