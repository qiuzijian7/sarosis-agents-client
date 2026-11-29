// @vssaros/dsh-agents — Bot 会话的**唯一创建入口**（P0 安全增量，2026-11-28）。
//
// 为什么要有它（而不是各调用方直接 `sc.create({ agentPreset })`）：
//   · 今天 preset id 就是 bot 身份（每个 bot 一个 preset）⇒ 各处各写一遍也能对；
//   · P0 合组后（多个 bot 共用一个能力 preset）preset id **不再能推出 botId** ⇒
//     创建链路必须显式带"以哪个 bot 身份创建"，身份记录也只能在创建链路里写。
//   ⇒ 先把入口收成一处：preset 解析、创建、身份绑定、失败归一都在这里；
//     合组时只改这里 + 各调用方传 agent，6+ 个创建点不动。
//
// 口径（与旧实现逐字对齐，避免行为漂移）：
//   · `agent` 可以是完整 `.agent.md` 定义，也可以只是 `{ id }`（群成员影子会话只有 botId）；
//   · `place` 原样透传（`{ workspaceId }` / `{ cwd }`，两者互斥由调用方保证）；
//   · 同一 preset 的创建**串行**：合组后要靠这个顺序把"创建意图"与 `agent/created` 对齐
//     （现在没有意图队列，但顺序已经确定 ⇒ 加队列时不需要再改调用方）；
//   · 身份绑定（`bindIdentity`）是**尽力而为**：不 await（不让建会话等身份写入），
//     失败只告警 —— 身份写不上时 `resolveSessionBot` 仍能退回按 preset 推断。
//
// 失败归一：抛 `BotSessionError`（带 `code` + `httpStatus`），调用方按自己的错误类型包装。

import { presetIdFor } from './core/presetRouting.js';
import { beginBotCreationIntent, rememberSessionBot } from './core/presetRuntime.js';

export class BotSessionError extends Error {
	constructor(code, message, httpStatus) {
		super(message);
		this.name = 'BotSessionError';
		this.code = code;
		this.httpStatus = httpStatus;
		this.status = httpStatus;
	}
}

/** preset id → 该 preset 的在飞创建链（尾部）。模块级：本包同进程只加载一份 ✓。 */
const chains = new Map();

/**
 * 把 `task` 排到 `key` 的串行链上（前一个失败不影响后一个）。
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function serialize(key, task) {
	const prev = chains.get(key) ?? Promise.resolve();
	const run = prev.then(task, task);
	const tail = run.then(() => undefined, () => undefined);
	chains.set(key, tail);
	void tail.then(() => {
		if (chains.get(key) === tail) { chains.delete(key); }
	});
	return run;
}

/**
 * 建一条 Bot 会话。
 * @param deps `{ sc, bindIdentity? }`（`sc` = sessionController；`bindIdentity(sessionId, agent)` 尽力而为）
 * @param options `{ agent, place?, presetId? }`
 * @returns `{ sessionId, requestedPreset, agentPreset, mismatch }`
 */
export async function createBotSession(deps, { agent, place = {}, presetId } = {}) {
	const sc = deps?.sc;
	if (typeof sc?.create !== 'function') {
		throw new BotSessionError('NO_SESSION_CONTROLLER', '这个 dsh 组合里没有 sessionController 服务，开不了会话（dsh 版本不匹配？）。', 503);
	}
	const botId = String(typeof agent === 'string' ? agent : agent?.id ?? '').trim();
	// ★ 期 4：合组后 preset 由 Host 的路由表给（`presetIdFor`）；eager 模式与老版本等价于 `presetIdOf`。
	const want = String(presetId ?? (botId ? presetIdFor(botId) : '')).trim();
	if (!want) {
		throw new BotSessionError('NO_PRESET', '没有可用的 preset id（agent 定义缺 id？），开不了会话。', 500);
	}
	const create = async () => {
		const endIntent = botId ? beginBotCreationIntent(want, botId) : () => {};
		try {
			const res = await sc.create({ ...place, agentPreset: want });
			const sid = String(res?.sessionId ?? '').trim();
			if (sid && botId) { rememberSessionBot(sid, botId); }
			return res;
		} finally {
			endIntent();
		}
	};
	// 有 botId 才排队：没有身份的普通会话（群主会话）不需要与身份顺序对齐。
	const created = await (botId ? serialize(want, create) : create());
	const sessionId = String(created?.sessionId ?? '').trim();
	if (!sessionId) {
		throw new BotSessionError('NO_SESSION_ID', '会话创建成功但没回 sessionId（dsh 版本不匹配？）。', 500);
	}
	const actual = String(created?.agentPreset ?? want).trim() || want;
	if (botId && typeof deps?.bindIdentity === 'function') {
		// 第三个参数 = **实际跑了哪个 preset**（合组后它不再是 `presetIdOf(botId)`，身份记录必须写它）。
		void Promise.resolve()
			.then(() => deps.bindIdentity(sessionId, agent, actual))
			.catch((error) => {
				console.warn(`[vssaros-agents] 会话 ${sessionId} 身份绑定失败：${String(error?.message ?? error)}`);
			});
	}
	return { sessionId, requestedPreset: want, agentPreset: actual, mismatch: actual !== want };
}

/**
 * 取一个 `(agent, options) => Promise<created>` 创建器：
 * Host 装配了单入口就用它（带身份绑定）；测试 / 精简组合退化为只解析 preset（行为与旧实现一致）。
 */
export function botSessionCreator(state) {
	if (typeof state?.createBotSession === 'function') {
		return state.createBotSession;
	}
	return (agent, options = {}) => createBotSession({ sc: state?.sessionController }, { agent, ...options });
}
