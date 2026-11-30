// @vssaros/dsh-agents — 会话的 Bot 身份（纯逻辑，零 I/O、零 dsh 依赖，可单测）。2026-11-03。
//
// ★ 为什么要有这个模块（"每个 bot 一个 preset"重构第 2 步）：
//   以前"这个会话是哪个 bot"全靠会话的 agentPreset 推断，分散在 ~40 处、5 套写法；"哪些 preset 是模式
//   不是 bot"的排除表有 9 份副本且互不一致（vssaros-full 被胶囊/⚙/欢迎卡当成 bot；记忆把 vssaros-ptc /
//   vssaros-full 当成名叫 ptc / full 的人设分区）。而且第 3 步要把多个 bot 合并进共享的能力 preset ——
//   到那时 presetId 不再能说明"是哪个 bot"。
//
// ★ 身份怎么存：dsh 会话日志的 **plugin record**（`dsh-session` 的 `appendPluginRecord`，事件带 `ignorable: true`）：
//   · 模型看不到（不进 model-visible surface）；不认识它的读取方保留并跳过（不会让会话打不开）；
//   · fork / resume 随日志一起带走；建会话时即可写入（不用等第一轮）。
//   · ⚠ 格式迁移时是 best-effort 保留 ⇒ 记录丢了必须能退回 presetId 推断（`resolveSessionBot` 的兜底）。
//
// ★ 判据（单一真源 = `resolveSessionBot`）：
//   ① presetId 是模式 preset（或不是 vssaros- 前缀）⇒ 不是 bot 会话；
//   ② 有身份记录且记录里的 presetId == 会话当前 preset ⇒ 记录的 botId（权威）；
//      （空会话可以换 preset —— 换过之后旧记录与当前 preset 对不上 ⇒ 不采信，回落 ③）
//   ③ 否则按 presetId 反查花名册（`presetToAgent`），查不到返回 botId=null（调用方自行决定兜底）。
//
// ★ 2026-11-21：模式 id 的**唯一数据真源**是 `dsh-plugins/preset-sync.mjs` 的 MODE_PRESET_IDS，
//   本文件与 8 份客户端副本都从 `./modePresetIds.generated.js`（`--write-registry` 产物）读取。
//   chunk 不能 import 跨包模块（purity gate 只放行 react），所以那 8 份是**生成物**而非手抄；
//   `dsh-plugins/check-bot-identity.mjs` 负责逐字对拍，`preset-sync.mjs` 的 check 负责钉住生成物。
//   ⇒ 加/删一个模式只改 preset-sync.mjs 一处，再跑一次 `--write-registry`。

import { MODE_PRESET_IDS } from './modePresetIds.generated.js';
export { MODE_PRESET_IDS };

/** preset id 前缀（与 core/agents.js 的 PRESET_ID_PREFIX 一致）。 */
export const BOT_PRESET_PREFIX = 'vssaros-';
/** 共享档 preset id（P0 合组：只能凭身份记录归属到具体 bot，不能按后缀当 botId）。 */
export const BOT_SHARED_PRESET_ID = 'vssaros-shared';

/** 是不是模式 preset。 */
export function isModePreset(presetId) {
	return MODE_PRESET_IDS.includes(String(presetId ?? '').trim());
}

/** 是不是"可能属于某个 bot"的 preset（vssaros- 前缀且不是模式）。 */
export function isBotPresetId(presetId) {
	const id = String(presetId ?? '').trim();
	return id.startsWith(BOT_PRESET_PREFIX) && id.length > BOT_PRESET_PREFIX.length && !isModePreset(id);
}

/** 身份记录的事件类型（plugin record 语法：`plugin:` + 小写段）。 */
export const BOT_IDENTITY_RECORD_TYPE = 'plugin:vssaros/bot-identity';

/** 身份投影 key（带 wire ⇒ 页面 `summary.projectionValues["vssaros-bot"]` 可读）。 */
export const BOT_PROJECTION_KEY = 'vssaros-bot';

/** 投影状态版本：字段或折叠语义一变就 +1。v2 = 记录带展示快照（name / role / icon / color）。 */
export const BOT_PROJECTION_STATE_VERSION = 2;

/** 展示快照字段（固定顺序：写入 / 视图 / 比对都按这份走，别各写一套）。 */
export const BOT_DISPLAY_FIELDS = Object.freeze(['name', 'role', 'icon', 'color']);

/** 非空字符串才算有值（空白一律当成没写）。 */
function textOf(value) {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * 身份记录的数据体（写入口统一走它，别各拼各的）。
 *
 * ★ v2（2026-11-28）：除 `botId / presetId` 外再带一份**展示快照**。原因：
 *   花名册（`.agent.md`）被删/改名后，历史会话只剩一个内部 id 可显示；快照让读取方
 *   （页面 / 会话列表）在名册缺失时仍能兜底出名字与头像底色。快照只用于展示，判据仍只看 `botId/presetId`。
 * ⚠ 展示端目前仍优先按名册匹配（记录里的快照是兜底数据，接线见 doc/preset-merge-migration.md 的后续项）。
 * ⚠ 展示字段一个都没有时输出仍是 v1 的形状（`{"v":2,"botId":…,"presetId":…}` 但不带多余键）⇒
 *   老读取方按 v1 解析不受影响。
 */
export function identityRecordData({ botId, presetId, name, role, icon, color }) {
	const out = { v: 2, botId: String(botId ?? ''), presetId: String(presetId ?? '') };
	for (const field of BOT_DISPLAY_FIELDS) {
		const text = textOf({ name, role, icon, color }[field]);
		if (text) { out[field] = text; }
	}
	return out;
}

/** 从一条会话事件里读身份记录；不是就返回 undefined。v1 老记录照收（v=1、无展示字段）。 */
export function botIdentityOfEvent(event) {
	if (!event || event.type !== BOT_IDENTITY_RECORD_TYPE || event.ignorable !== true) {
		return undefined;
	}
	const data = event.data;
	const botId = typeof data?.botId === 'string' ? data.botId.trim() : '';
	const presetId = typeof data?.presetId === 'string' ? data.presetId.trim() : '';
	if (!botId) { return undefined; }
	const out = {
		botId,
		presetId,
		v: Number.isInteger(data?.v) && data.v > 0 ? data.v : 1,
		atSeq: typeof event.seq === 'number' ? event.seq : -1,
	};
	for (const field of BOT_DISPLAY_FIELDS) {
		const text = textOf(data?.[field]);
		if (text) { out[field] = text; }
	}
	return out;
}

/** 记录 / 投影状态的 wire 视图（判据字段 + 展示快照；固定顺序）。 */
export function identityView(state) {
	if (!state) { return null; }
	const out = { botId: state.botId, presetId: state.presetId };
	for (const field of BOT_DISPLAY_FIELDS) {
		const text = textOf(state[field]);
		if (text) { out[field] = text; }
	}
	return out;
}

/** 判据字段（botId + presetId）是否一致；`v / atSeq / 展示字段`都不参与。 */
export function sameBotIdentity(a, b) {
	if (!a || !b) { return false; }
	return String(a.botId ?? '') === String(b.botId ?? '')
		&& String(a.presetId ?? '') === String(b.presetId ?? '');
}

/** 记录里是否已有展示快照（任一字段非空）。 */
export function hasDisplaySnapshot(identity) {
	return BOT_DISPLAY_FIELDS.some(field => textOf(identity?.[field]) !== undefined);
}

/**
 * 两份身份是否**完全同口径**（含展示字段）。
 * 只比判据 + 展示字段；`v / atSeq` 不参与（它们不是身份内容）。
 */
export function sameIdentity(a, b) {
	return sameBotIdentity(a, b)
		&& BOT_DISPLAY_FIELDS.every(field => (textOf(a[field]) ?? '') === (textOf(b[field]) ?? ''));
}

/** 在事件序列里找**最后一条**身份记录（memory 包等拿不到投影时用；`snapshotEvents()` 的结果）。 */
export function lastBotIdentityOf(events) {
	let found;
	for (const event of Array.isArray(events) ? events : []) {
		const hit = botIdentityOfEvent(event);
		if (hit) { found = hit; }
	}
	return found;
}

/**
 * `sessionProjections` 单元：fold 身份记录 → `{ botId, presetId, v, atSeq, name?, role?, icon?, color? }`
 * （没有记录 = null）。
 * 忽略的事件**必须返回同一引用**（dsh 靠 `Object.is` 抑制下游发布）。
 */
export function botIdentityProjection() {
	return {
		key: BOT_PROJECTION_KEY,
		stateSchema: { parse: value => value },
		init: () => null,
		apply(state, event) {
			const hit = botIdentityOfEvent(event);
			return hit ? hit : state;
		},
		stateVersion: BOT_PROJECTION_STATE_VERSION,
		wire: {
			viewSchema: { parse: value => value },
			view: state => identityView(state),
		},
	};
}

/**
 * **唯一判据**：这个会话属于哪个 bot。
 * @param input.agentPreset 会话当前 preset（dsh `agentPreset` 投影）
 * @param input.identity 身份记录（`vssaros-bot` 投影状态 / `lastBotIdentityOf`），可缺
 * @param presetToAgent `(presetId) => agentId | undefined`（花名册反查；缺省不反查）
 * @returns `{ isBot, botId, presetId, source, name?, role?, icon?, color? }`；source ∈ 'record' | 'preset' | 'none'
 */
export function resolveSessionBot({ agentPreset, identity } = {}, presetToAgent) {
	const presetId = String(agentPreset ?? '').trim();
	if (!isBotPresetId(presetId)) {
		return { isBot: false, botId: null, presetId, source: 'none' };
	}
	const recBot = typeof identity?.botId === 'string' ? identity.botId.trim() : '';
	if (recBot && String(identity.presetId ?? '').trim() === presetId) {
		const out = { isBot: true, botId: recBot, presetId, source: 'record' };
		for (const field of BOT_DISPLAY_FIELDS) {
			const text = textOf(identity?.[field]);
			if (text) { out[field] = text; }
		}
		return out;
	}
	// ★ 共享档没有对应的单一 bot：缺身份记录时不能当成名为 "shared" 的 bot。
	if (presetId === BOT_SHARED_PRESET_ID) {
		return { isBot: false, botId: null, presetId, source: 'none' };
	}
	let mapped;
	try { mapped = typeof presetToAgent === 'function' ? presetToAgent(presetId) : undefined; } catch { mapped = undefined; }
	return { isBot: true, botId: typeof mapped === 'string' && mapped ? mapped : null, presetId, source: 'preset' };
}
