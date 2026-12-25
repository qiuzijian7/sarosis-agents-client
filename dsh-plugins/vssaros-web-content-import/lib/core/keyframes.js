// @vssaros/dsh-web-content-import — DSH 侧 ffmpeg 关键帧抽取 + ASR 时间戳对齐（P1-2 L3，评审 §5.3.3）
//
// 现状缺口：DSH 侧原本只有 16kHz WAV（core/asr.js），零关键帧；本模块补齐：
//   ① 场景变化检测抽帧（或固定间隔），带时间戳、最大帧数/分辨率/最短间隔配额（防磁盘爆炸）；
//   ② 解析 ffmpeg showinfo 输出拿到每帧时间戳；
//   ③ 与 ASR 分段（whisper 时间轴）对齐输出结构化 timeline；
//   ④ 统一 raw manifest（元数据/字幕/ASR/关键帧/VLM 图注/页面快照/来源/授权模式可追溯）。
//
// 纯逻辑、零 I/O：命令拼装与输出解析由本模块负责，真正跑 ffmpeg 由调用方注入 runCommand。

import { parseWhisperStdout } from './asr.js';

/** 关键帧配额（评审 §5.3.3：数量与分辨率可配置，避免存储爆炸）。 */
export const KEYFRAME_QUOTA = Object.freeze({
	maxFrames: 60,
	maxWidth: 1920,
	minWidth: 160,
	minIntervalSec: 1,
	maxIntervalSec: 120,
	sceneThreshold: 0.35,
	jpegQuality: 3,
});

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? Math.floor(n) : lo));

/** 归一化配额（越界一律夹紧，不让调用方把帧数/分辨率调爆）。 */
export function keyframeOptions(options = {}) {
	const o = options && typeof options === 'object' ? options : {};
	return {
		mode: o.mode === 'interval' ? 'interval' : 'scene',
		maxFrames: clamp(o.maxFrames ?? KEYFRAME_QUOTA.maxFrames, 1, 200),
		width: clamp(o.width ?? 640, KEYFRAME_QUOTA.minWidth, KEYFRAME_QUOTA.maxWidth),
		minIntervalSec: Math.max(KEYFRAME_QUOTA.minIntervalSec, Number(o.minIntervalSec) || KEYFRAME_QUOTA.minIntervalSec),
		intervalSec: clamp(o.intervalSec ?? 5, KEYFRAME_QUOTA.minIntervalSec, KEYFRAME_QUOTA.maxIntervalSec),
		sceneThreshold: Math.min(0.95, Math.max(0.05, Number(o.sceneThreshold) || KEYFRAME_QUOTA.sceneThreshold)),
		quality: clamp(o.quality ?? KEYFRAME_QUOTA.jpegQuality, 2, 10),
	};
}

/**
 * ffmpeg 关键帧命令（数组传参，不经 shell；与 core/video.js 同一纪律）。
 * scene 模式：`select='gt(scene,T)'` + 最短间隔节流；interval 模式：`fps=1/N`。
 * 两者都带 scale（宽度配额）+ showinfo（时间戳解析）+ `-frames:v`（最大帧数硬上限）。
 */
export function buildFfmpegKeyframeArgs(videoPath, outTpl, options = {}) {
	const q = keyframeOptions(options);
	const filter = q.mode === 'interval'
		? `fps=1/${q.intervalSec},scale=${q.width}:-2,showinfo`
		: `select='gt(scene,${q.sceneThreshold})*gte(t-prev_selected_t\\,${q.minIntervalSec})',scale=${q.width}:-2,showinfo`;
	return [
		'-hide_banner', '-loglevel', 'info', '-y', '-i', String(videoPath),
		'-vf', filter,
		'-vsync', 'vfr',
		'-frames:v', String(q.maxFrames),
		'-q:v', String(q.quality),
		String(outTpl),
	];
}

/** 从 ffmpeg showinfo 的 stderr 解析帧时间戳：`n:  0 pts:... pts_time:12.345 ...`。 */
export function parseSceneTimestamps(raw) {
	const out = [];
	const re = /n:\s*(\d+)[^\n]*?pts_time:([\d.]+)/g;
	for (const m of String(raw ?? '').matchAll(re)) {
		const t = Number(m[2]);
		if (Number.isFinite(t) && t >= 0) { out.push({ index: Number(m[1]), tSec: Math.round(t * 1000) / 1000 }); }
	}
	return out;
}

/** 时间戳 → `[帧 mm:ss]`（与 asr.js 的 `[mm:ss] 文本` 同款格式，便于学习文档引用）。 */
export function frameLabel(tSec) {
	const sec = Math.max(0, Math.floor(Number(tSec) || 0));
	return `[帧 ${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}]`;
}

/** 关键帧引用清单（配额内的相对路径 + 时间戳；路径由调用方给的前缀决定，不暴露临时绝对路径）。 */
export function buildKeyframeRefs(timestamps, { prefix = '数据源/raw/assets/keyframes', ext = 'jpg' } = {}) {
	const q = keyframeOptions();
	return (Array.isArray(timestamps) ? timestamps : []).slice(0, q.maxFrames).map((frame, i) => {
		const tSec = Number(frame?.tSec ?? frame) || 0;
		const path = String(frame?.ref ?? frame?.path ?? '') || `${prefix}/frame-${String(i + 1).padStart(3, '0')}.${ext}`;
		return { path, ref: path, tSec, label: frame?.label ?? frameLabel(tSec), index: i + 1 };
	});
}

/** 解析 ASR 分段：吃 whisper-cli 原始 stdout（`[start --> end] 文本`）或压缩后的 `[mm:ss] 文本`。 */
export function parseAsrSegments(raw) {
	const src = String(raw ?? '').replace(/\r/g, '');
	const full = /^\s*\[(\d+):(\d{2}):(\d{2})\.(\d+)\s*-->\s*(\d+):(\d{2}):(\d{2})\.(\d+)\s*\]\s*(.*)$/;
	const short = /^\s*\[(\d+):(\d{2})\]\s*(.*)$/;
	const out = [];
	for (const line of src.split('\n')) {
		const a = full.exec(line);
		if (a) {
			const startSec = Number(a[1]) * 3600 + Number(a[2]) * 60 + Number(a[3]) + Number('0.' + a[4]);
			const endSec = Number(a[5]) * 3600 + Number(a[6]) * 60 + Number(a[7]) + Number('0.' + a[8]);
			const text = a[9].trim();
			if (text) { out.push({ startSec, endSec, text }); }
			continue;
		}
		const b = short.exec(line);
		if (b) {
			const startSec = Number(b[1]) * 60 + Number(b[2]);
			const text = b[3].trim();
			if (text) { out.push({ startSec, endSec: undefined, text }); }
		}
	}
	// 压缩形态没有结束时间 ⇒ 用下一段起点补齐（末段 +5s），保证能按区间对齐关键帧。
	for (let i = 0; i < out.length; i++) {
		if (out[i].endSec === undefined) { out[i].endSec = (out[i + 1]?.startSec ?? out[i].startSec + 5); }
	}
	return out;
}

/** 把压缩文本（parseWhisperStdout 的产物）喂进同一套解析器（保留原有 ASR 链路）。 */
export function asrSegmentsFromStdout(raw) {
	return parseAsrSegments(raw).length ? parseAsrSegments(raw) : parseAsrSegments(parseWhisperStdout(raw) ?? '');
}

/**
 * 时间戳对齐：每个关键帧挂上覆盖其 tSec 的 ASR 片段（没有则取最近的前一段）与对应 VLM 图注。
 * 输出**按时间升序**的确定性 timeline，供学习文档「核心概念与原理拆解」引用关键帧时间戳。
 */
export function alignTimeline({ keyframes = [], asrSegments = [], vlmCaptionRefs = [] } = {}) {
	const frames = (Array.isArray(keyframes) ? keyframes : []).slice();
	const segments = (Array.isArray(asrSegments) ? asrSegments : []).slice();
	const captions = (Array.isArray(vlmCaptionRefs) ? vlmCaptionRefs : []).slice();
	const captionOf = (frame, i) => captions[i] ?? captions.find(c => c?.ref && c.ref === frame?.ref) ?? null;
	const items = frames.map((frame, i) => {
		const tSec = Number(frame?.tSec ?? frame) || 0;
		let seg = segments.find(s => s.startSec <= tSec && tSec < (s.endSec ?? s.startSec + 5));
		if (!seg) { seg = [...segments].reverse().find(s => s.startSec <= tSec); }
		const caption = captionOf(frame, i);
		return {
			tSec,
			label: frame?.label ?? frameLabel(tSec),
			ref: frame?.ref ?? frame?.path ?? '',
			asrText: seg?.text ?? '',
			asrStartSec: seg?.startSec ?? null,
			vlmCaption: caption?.caption ?? '',
			vlmRef: caption?.ref ?? '',
		};
	});
	items.sort((a, b) => a.tSec - b.tSec || String(a.ref).localeCompare(String(b.ref)));
	return items;
}

/**
 * 统一 raw manifest（评审 §5.3.3「统一资产清单」）：一次链接解析的全部产物挂同一份清单。
 * ⚠ 只放引用/元信息，绝不放明文 Cookie/Token；授权以 `auth_mode` 字符串标注。
 */
export function buildRawManifest({ canonicalUrl = '', platform = 'generic', complianceLevel = 'L2', authMode = 'public', audit = null, meta = {}, subtitles = null, asrSegments = [], keyframes = [], vlmCaptionRefs = [], timeline = [], pageSnapshot = '', domText = '', capturedAt = '' } = {}) {
	return {
		version: 1,
		level: complianceLevel,
		compliance: {
			level: complianceLevel,
			auth_mode: authMode === 'user_session_relay' ? 'user_session_relay' : 'public',
			...(audit ? { audit } : {}),
		},
		source: {
			canonical_url: String(canonicalUrl),
			platform,
			captured_at: String(capturedAt) || new Date().toISOString(),
			capture_method: complianceLevel === 'L3' ? 'session_relay+vlm+keyframes' : 'public-fetch',
		},
		assets: {
			meta: meta && typeof meta === 'object' ? { ...meta } : {},
			subtitles: subtitles && typeof subtitles === 'object' ? { ...subtitles } : null,
			asr_segments: (Array.isArray(asrSegments) ? asrSegments : []).slice(),
			keyframe_refs: (Array.isArray(keyframes) ? keyframes : []).slice(),
			vlm_caption_refs: (Array.isArray(vlmCaptionRefs) ? vlmCaptionRefs : []).slice(),
			page_snapshot: String(pageSnapshot),
			dom_text: String(domText),
		},
		timeline: (Array.isArray(timeline) ? timeline : []).slice(),
	};
}
