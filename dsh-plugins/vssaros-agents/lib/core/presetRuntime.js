// @vssaros/dsh-agents — **共享 preset 的运行期差异**（P0 期 2/3/5，2026-11-28）。
//
// 背景：今天每个 bot 一个 preset，persona / tools / skills 都**静态写在 preset 行里**。
// 合组（`vssaros-shared`）后这些行对所有 bot 是同一份 ⇒ 只能按**会话的 bot 记录**
// （`vssaros-bot` 投影）在运行期取。本模块把这段纯逻辑抽出来，便于单测与守卫。
//
// ★ P0 收口（消除 1s 轮询与 fail-open 竞态）：
//   `createBotSession` 调用 `sc.create({ agentPreset })` 时，dsh 会在 `sc.create` 返回**之前**
//   同步或微任务触发 `agent/created`，而持久化 plugin record（`writeBotIdentity`）必须推迟到
//   `setImmediate`（dsh 禁止 append 重入）。
//   ⇒ 这里维护两张**进程内同步表**（同一 preset 创建已由 `botSession.js` 串行化，单飞无并发）：
//     1. `creatingBotByPreset`（`presetId → botId`）：`sc.create` 在飞期间有效，`agent/created` 0ms 同步命中；
//     2. `sessionBotHints`（`sessionId → botId`）：`sc.create` 返回后或 `agent/created` 命中后立即登记，
//        在 `writeBotIdentity` 落盘完成前的微任务窗口内无缝桥接。
//   持久化投影 `vssaros-bot` 仍是跨重启/恢复会话的唯一权威真源。
//
// 口径：
//   ① 优先级：持久化投影 `vssaros-bot` > 进程内 `sessionBotHints` > 在飞 `creatingBotByPreset`；
//   ② 只读目录：目录里没有这个 bot（花名册删了）⇒ 返回 undefined，不编造；
//   ③ 不抛：投影 / 目录任何一步失败都当"没有"，装配路径不该因为查不到 bot 而中断。

import { botOf } from './botDirectory.js';
import { BOT_PROJECTION_KEY } from './botIdentity.js';
import { mergeCapabilities } from './packs.js';
import { toDshTools } from './agents.js';

/** `presetId → botId`（仅在 `createBotSession` 单飞 `sc.create` 期间非空）。 */
const creatingBotByPreset = new Map();

/** `sessionId → botId`（进程内提示表；容量有界，防长跑内存无限长）。 */
const sessionBotHints = new Map();
const SESSION_HINT_MAX = 2048;

/**
 * 在 `sc.create({ agentPreset })` 前后包一层在飞创建意图（`botSession.js` 单飞锁内调用）。
 * 返回清理函数（幂等）。
 */
export function beginBotCreationIntent(presetId, botId) {
	const p = String(presetId ?? '').trim();
	const b = String(botId ?? '').trim();
	if (!p || !b) { return () => {}; }
	creatingBotByPreset.set(p, b);
	let done = false;
	return () => {
		if (done) { return; }
		done = true;
		if (creatingBotByPreset.get(p) === b) {
			creatingBotByPreset.delete(p);
		}
	};
}

/** 登记 `sessionId → botId` 的进程内同步提示（创建返回 / `agent/created` 命中在飞意图时调）。 */
export function rememberSessionBot(sessionId, botId) {
	const sid = String(sessionId ?? '').trim();
	const bid = String(botId ?? '').trim();
	if (!sid || !bid) { return; }
	if (sessionBotHints.size >= SESSION_HINT_MAX && !sessionBotHints.has(sid)) {
		const oldest = sessionBotHints.keys().next().value;
		if (oldest !== undefined) { sessionBotHints.delete(oldest); }
	}
	sessionBotHints.set(sid, bid);
}

/** 测试 / 卸载清理进程内提示表。 */
export function clearSessionBotHints() {
	creatingBotByPreset.clear();
	sessionBotHints.clear();
}

/** 从 agent 或 session 对象上尽力提取 sessionId。 */
function sessionIdOf(agentOrSession) {
	const session = agentOrSession?.session ?? agentOrSession;
	const id = session?.header?.id ?? session?.id ?? agentOrSession?.id ?? '';
	return typeof id === 'string' ? id.trim() : '';
}

/** 从投影或 session header 提取当前 presetId。 */
function presetIdOfSession(projections, session) {
	if (!session) { return ''; }
	try {
		const fromProj = projections?.stateOf?.(session, 'agentPreset');
		if (typeof fromProj === 'string' && fromProj.trim()) { return fromProj.trim(); }
	} catch { /* ignore */ }
	const fromHeader = session?.header?.agentPreset ?? session?.meta?.agentPreset ?? '';
	return typeof fromHeader === 'string' ? fromHeader.trim() : '';
}

/** 目录快照 → 展开后的能力（能力包只加不减，与 `toPresetDefinition` 同一函数）。 */
function effectiveOf(bot) {
	return mergeCapabilities(bot?.tools ?? [], bot?.skills ?? [], bot?.capabilities ?? []);
}

/**
 * 会话的 botId（持久化身份投影 > 进程内 sessionId 提示 > 单飞创建意图）；拿不到 ⇒ `''`。
 * @param projections `sessionProjections` 服务（可空）
 * @param agent 活 agent 或 session（两者都接受：`agent.session ?? agent`）
 */
export function botIdOfAgent(projections, agent) {
	const session = agent?.session ?? agent;
	if (!session) { return ''; }
	try {
		const state = projections?.stateOf?.(session, BOT_PROJECTION_KEY);
		const botId = typeof state?.botId === 'string' ? state.botId.trim() : '';
		if (botId) { return botId; }
	} catch {
		// 投影抛错不阻断进程内提示查询
	}
	const sid = sessionIdOf(agent);
	if (sid) {
		const hinted = sessionBotHints.get(sid);
		if (hinted) { return hinted; }
	}
	const presetId = presetIdOfSession(projections, session);
	if (presetId) {
		const inFlight = creatingBotByPreset.get(presetId);
		if (inFlight) {
			if (sid) { rememberSessionBot(sid, inFlight); }
			return inFlight;
		}
	}
	return '';
}

/**
 * 等身份记录出现（正常走 `createBotSession` 时 `botIdOfAgent` 0ms 同步命中，不进循环；
 * 仅对外部异步补写记录的场景保留短轮询兜底）；超时返回 `''`。
 */
export async function waitForBotId(projections, agent, options = {}) {
	const immediate = botIdOfAgent(projections, agent);
	if (immediate) { return immediate; }
	const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 1000;
	const stepMs = Number.isFinite(options.stepMs) && options.stepMs > 0 ? options.stepMs : 25;
	const deadline = Date.now() + Math.max(0, timeoutMs);
	let botId = '';
	while (!botId && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, stepMs));
		botId = botIdOfAgent(projections, agent);
	}
	return botId;
}

/** 会话所属 bot 的人设正文；没有记录 / 没有这个 bot / 正文为空 ⇒ undefined。 */
export function runtimePersonaOf(projections, context) {
	const botId = botIdOfAgent(projections, context?.agent);
	if (!botId) { return undefined; }
	const text = botOf(botId)?.persona;
	const trimmed = typeof text === 'string' ? text.trim() : '';
	return trimmed || undefined;
}

/**
 * 会话所属 bot 的**工具 allowlist**（能力包展开 + VS Code 名 → dsh 名）；没有记录 / 没有这个 bot ⇒ undefined。
 * 与 eager 模式 preset 行里那份 `toDshTools(mergeCapabilities(...).tools)` 同口径。
 */
export function runtimeToolsOf(projections, agent) {
	const botId = botIdOfAgent(projections, agent);
	if (!botId) { return undefined; }
	const bot = botOf(botId);
	return bot ? toDshTools(effectiveOf(bot).tools) : undefined;
}

/** 会话所属 bot 的技能名单（能力包展开后，拷贝）；没有记录 / 没有这个 bot ⇒ undefined。 */
export function runtimeSkillsOf(projections, agent) {
	const botId = botIdOfAgent(projections, agent);
	if (!botId) { return undefined; }
	const bot = botOf(botId);
	return bot ? [...effectiveOf(bot).skills] : undefined;
}
