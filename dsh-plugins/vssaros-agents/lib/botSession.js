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

import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeBotIdentity } from './botIdentityWriter.js';
import { agentDisplayOf, isShownAgent } from './core/agents.js';
import { isBotPresetId, lastBotIdentityOf, sameBotIdentity } from './core/botIdentity.js';
import { presetIdFor } from './core/presetRouting.js';
import { beginBotCreationIntent, rememberSessionBot } from './core/presetRuntime.js';
import { canonicalPathOf, checkCwdGrant, pathContains } from './grants.js';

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

// Master names a fresh session before its first task. Unlike the ordinary Bot entry above,
// this path never reuses a blank session or relies on transient intent / inferred identity.
function masterBotError(code, message, status = 403) {
	return new BotSessionError(`MASTER_BOT_${code}`, message, status);
}

function masterDirectory(cwd) {
	const canonical = typeof cwd === 'string' && isAbsolute(cwd.trim()) ? canonicalPathOf(cwd) : undefined;
	if (!canonical || !statSync(canonical, { throwIfNoEntry: false })?.isDirectory()) {
		throw masterBotError('CWD_DENIED', '总管 Bot 需要已存在的绝对项目目录。');
	}
	return canonical;
}

function sameDirectory(left, right) {
	return typeof left === 'string' && isAbsolute(left)
		&& pathContains(left, right) && pathContains(right, left);
}

function masterSessionId(sessionId) {
	if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(sessionId)) {
		throw masterBotError('INVALID_SESSION_ID', '总管 Bot 需要预留的安全会话 ID。', 400);
	}
	return sessionId;
}

function checkedGrant(agent, cwd, canonical) {
	const refusal = checkCwdGrant(agent, cwd);
	if (refusal) { throw masterBotError('CWD_DENIED', refusal); }
	// Only a write grant that covers the whole project can be passed to Master. The
	// same declaration must pass both checks; a subtree never promotes the root.
	const writable = (agent.workspaces?.write ?? []).some((path) => typeof path === 'string'
		&& isAbsolute(path.trim()) && !checkCwdGrant({ workspaces: { write: [path] } }, cwd));
	if (!sameDirectory(masterDirectory(cwd), canonical)) {
		throw masterBotError('CWD_DENIED', '项目目录在 Bot 授权校验期间发生变化。');
	}
	return writable;
}

function identityMismatch(sessionId) {
	return masterBotError('IDENTITY_MISMATCH', `会话 ${sessionId} 的 Bot 身份、实际预设或项目目录无法确认。`);
}

// Bundled Hosts resolve @deepseek-ai packages from their entrypoint, not from the Bot bundle's profile.
export async function loadMasterBotModelSelection() {
	for (const anchor of [process.argv[1], import.meta.url]) {
		if (!anchor) { continue; }
		try {
			const file = createRequire(anchor).resolve('@deepseek-ai/dsh-agent');
			const { installModelSelection } = await import(pathToFileURL(file).href);
			if (typeof installModelSelection === 'function') { return installModelSelection; }
		} catch { /* Try the next runtime anchor. */ }
	}
}

async function readStoredIdentity(persistence, sessionId, canonical, ident) {
	const handle = await persistence.open(sessionId, 'read');
	try {
		const { events } = await handle.read();
		const header = handle.header;
		return header?.id === sessionId && sameDirectory(header.cwd, canonical)
			&& sameBotIdentity(lastBotIdentityOf(events), ident);
	} finally {
		await handle.close();
	}
}

/** Internal VsSaros service for bundled Master. Every use rereads the configured Bot grant. */
export function createMasterBotPort(deps) {
	const EXECUTOR_PRESET_ID = 'vssaros-master-exec';
	const declarationsOf = agent => ({
		skills: Array.isArray(agent.skills) ? agent.skills.filter(s => typeof s === 'string') : [],
		capabilities: Array.isArray(agent.capabilities) ? agent.capabilities.filter(s => typeof s === 'string') : [],
	});
	async function authorize(botId, cwd) {
		const canonical = masterDirectory(cwd);
		const agent = (await deps.scan()).find((entry) => isShownAgent(entry) && entry.id === botId);
		if (!agent) {
			throw masterBotError('NOT_FOUND', `未找到指定的 Bot：${String(botId ?? '')}。`, 404);
		}
		const writable = checkedGrant(agent, cwd, canonical);
		const agentPreset = deps.presetOf(agent);
		if (!isBotPresetId(agentPreset)) {
			throw masterBotError('PRESET_UNAVAILABLE', `Bot ${botId} 没有可用的 Bot 预设。`, 503);
		}
		const declarations = declarationsOf(agent);
		return { agent, canonical, result: { botId, agentPreset, writable, ...declarations,
			executorPreset: EXECUTOR_PRESET_ID,
			persona: typeof agent.persona === 'string' ? agent.persona.trim() : '',
			display: agentDisplayOf(agent) } };
	}

	function runtime() {
		const host = deps.getRuntime();
		if (typeof host?.persistence?.open !== 'function' || typeof host?.query?.observeSession !== 'function') {
			throw masterBotError('HOST_UNAVAILABLE', '当前 Host 无法验证总管 Bot 的持久化会话。', 503);
		}
		return host;
	}

	async function verifyMember(host, sessionId, canonical, { botId, agentPreset }) {
		const ident = { botId, presetId: EXECUTOR_PRESET_ID };
		if (!await readStoredIdentity(host.persistence, sessionId, canonical, ident).catch(() => false)) {
			throw identityMismatch(sessionId);
		}
		const observed = await host.query.observeSession(sessionId);
		try {
			if (observed.header?.id !== sessionId
				|| !sameDirectory(observed.header.cwd, canonical)
				|| !sameDirectory(observed.projections?.values?.workingDirectory, canonical)
				|| observed.projections?.values?.agentPreset !== EXECUTOR_PRESET_ID
				|| !sameBotIdentity(lastBotIdentityOf(observed.events), ident)) {
				throw identityMismatch(sessionId);
			}
		} finally {
			observed[Symbol.dispose]();
		}
	}

	return {
		async listMasterBots({ cwd } = {}) {
			const canonical = masterDirectory(cwd);
			const found = [];
			for (const agent of await deps.scan()) {
				if (!isShownAgent(agent)) { continue; }
				const agentPreset = deps.presetOf(agent);
				if (!isBotPresetId(agentPreset)) { continue; }
				let writable;
				try { writable = checkedGrant(agent, cwd, canonical); }
				catch (error) {
					if (error?.code === 'MASTER_BOT_CWD_DENIED') { continue; }
					throw error;
				}
			found.push({ botId: agent.id, name: agent.name || agent.id, agentPreset, writable, ...declarationsOf(agent),
				executorPreset: EXECUTOR_PRESET_ID });
			}
			return found;
		},

		async authorizeMasterBot({ botId, cwd, sessionId, includeDeclarations } = {}) {
			const { agent, canonical, result } = await authorize(botId, cwd);
			if (sessionId !== undefined) {
				await verifyMember(runtime(), masterSessionId(sessionId), canonical, result);
			}
			return includeDeclarations === true ? { ...result, ...declarationsOf(agent) } : result;
		},

		async createMasterBotSession({ botId, cwd, sessionId } = {}) {
			sessionId = masterSessionId(sessionId);
			const initial = await authorize(botId, cwd);
			const host = runtime();
			if (typeof host.agents?.create !== 'function' || typeof host.sessions?.get !== 'function'
				|| typeof host.sessions?.flush !== 'function' || typeof host.persistence.stat !== 'function'
				|| typeof host.presets?.resolve !== 'function' || typeof host.presets?.mount !== 'function'
				|| typeof host.defaults?.currentSelection !== 'function') {
				throw masterBotError('HOST_UNAVAILABLE', '当前 Host 不支持以预留 ID 安全创建总管 Bot 会话。', 503);
			}
			// Fast refusal only. AgentRegistry.create and the persistence backend enforce
			// the actual exclusive create, including a collision after this observation.
			if (host.sessions.get(sessionId) || await host.persistence.stat(sessionId)) {
				throw masterBotError('SESSION_EXISTS', `会话 ${sessionId} 已存在，不会重绑定 Bot。`, 409);
			}
			const { agentPreset } = initial.result;
			await deps.preparePreset(initial.agent, agentPreset);
			const [resolved, installModelSelection, append] = await Promise.all([
				host.presets.resolve(EXECUTOR_PRESET_ID), deps.loadModelSelection(), deps.loadAppend(),
			]);
			if (resolved?.id !== EXECUTOR_PRESET_ID || typeof installModelSelection !== 'function' || typeof append !== 'function') {
				throw masterBotError('HOST_UNAVAILABLE', 'Bot 预设或持久化身份写入服务不可用。', 503);
			}
			const { canonical, agent, result } = await authorize(botId, cwd);
			if (!sameDirectory(canonical, initial.canonical) || result.agentPreset !== agentPreset) {
				throw identityMismatch(sessionId);
			}
			const ident = { botId, presetId: EXECUTOR_PRESET_ID, ...agentDisplayOf(agent) };
			// Native setup runs after Session storage entry, but before agent/created. The
			// shared Bot preset can therefore read the identity during its first assembly.
			const handle = await host.agents.create({
				sessionId,
				meta: { cwd: canonical, agentPreset: EXECUTOR_PRESET_ID },
				agentOptions: {
					get provider() { return host.defaults.currentSelection().provider; },
					get model() { return host.defaults.currentSelection().model; },
					get reasoningEffort() { return host.defaults.currentSelection().reasoningEffort; },
				},
				setup: async (agentCtx, live) => {
					if (live.session.header?.id !== sessionId || live.session.header?.agentPreset !== EXECUTOR_PRESET_ID
						|| !sameDirectory(live.session.header.cwd, canonical)) {
						throw identityMismatch(sessionId);
					}
					const written = await writeBotIdentity({ append }, live, ident);
					if (!written.ok) {
						throw masterBotError('IDENTITY_WRITE_FAILED', `Bot 身份记录写入失败：${written.reason}。`, 503);
					}
					if (await host.sessions.flush(live.session) !== true
						|| !await readStoredIdentity(host.persistence, sessionId, canonical, ident)) {
						throw identityMismatch(sessionId);
					}
					installModelSelection(agentCtx);
					await host.presets.mount(agentCtx, EXECUTOR_PRESET_ID);
				},
			});
			try {
				if (handle.agent?.id !== sessionId) { throw identityMismatch(sessionId); }
				const checked = await authorize(botId, cwd);
				if (!sameDirectory(checked.canonical, canonical) || checked.result.agentPreset !== agentPreset) {
					throw identityMismatch(sessionId);
				}
				await verifyMember(host, sessionId, canonical, checked.result);
				// Do not create or widen a workspace. Attach only to an existing exact match,
				// after storage has the immutable cwd the registry verifies independently.
				const workspace = host.workspaces?.list?.().find(entry => sameDirectory(entry.path, canonical));
				if (workspace) { await workspace.attachSession(sessionId); }
				return { ...checked.result, sessionId };
			} catch (error) {
				await handle.dispose().catch(() => undefined);
				throw error;
			}
		},
	};
}
