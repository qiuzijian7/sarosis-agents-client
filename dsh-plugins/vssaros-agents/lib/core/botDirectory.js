// @vssaros/dsh-agents — Bot 快照的**进程内目录**（身份记录 v2 的展示字段 + 运行期 persona/tools/skills 来源）。
//
// 为什么需要它：写身份记录、以及"共享 preset"里按会话取人设/工具/技能的三处，都不持有花名册——
//   · preset 作用域的 `installSessionBinding` 只有静态 `config.agentId`（共享档里为空）；
//   · Host 的创建入口可能只拿到 id（群成员影子会话、IM 派发）；
//   · allowlist / persona section 在 **agent 作用域**按会话求值，拿不到 Host 的扫描结果。
// 花名册由 Host 每次扫描后刷新一次，这里用模块级单例承接（同进程内本包只加载一份模块 ✓）。
//
// 口径：
//   · 快照是**冻结的浅拷贝**：调用方改它不会污染目录；
//   · 拿不到 / 抛错 ⇒ 返回空对象 / undefined（身份记录退回"只有 botId + presetId"，运行期差异退回静态声明）；
//   · `display` 用 `agentDisplayOf(id)` 派生（同一个 id 永远同色），所以花名册删了也能画出头像底色；
//   · 只读：这里**不**做扫描、不做 I/O。

import { agentDisplayOf } from './agents.js';

/** @type {Map<string, object>} */
let snapshot = new Map();

/** 冻结一份 agent 快照（数组字段浅拷贝 + 冻结；正文原样字符串）。 */
function freezeAgent(agent) {
	const id = String(agent?.id ?? '').trim();
	if (!id) { return undefined; }
	const display = agentDisplayOf(agent);
	const tools = Array.isArray(agent?.tools) ? Object.freeze(agent.tools.filter(t => typeof t === 'string')) : Object.freeze([]);
	const skills = Array.isArray(agent?.skills) ? Object.freeze(agent.skills.filter(s => typeof s === 'string')) : Object.freeze([]);
	// ★ 2026-11-28（P0 期 4）：能力包也要进目录 —— 共享档没有按 bot 的 preset 行，
	//   展开（tools/skills 并集）只能在运行期做（见 core/presetRuntime.js）。
	const capabilities = Array.isArray(agent?.capabilities) ? Object.freeze(agent.capabilities.filter(c => typeof c === 'string')) : Object.freeze([]);
	const persona = typeof agent?.persona === 'string' ? agent.persona : '';
	return Object.freeze({
		id,
		name: display.name,
		role: display.role,
		icon: display.icon,
		color: display.color,
		persona,
		tools,
		skills,
		capabilities,
	});
}

/**
 * 安装 / 刷新目录（传扫描出的 agent 数组；`undefined` / 非数组 = 清空）。
 * Host 每次 `syncPresets` 扫描后调一次（缓存命中路径也要调）。
 */
export function setBotDirectory(agents) {
	const next = new Map();
	for (const agent of Array.isArray(agents) ? agents : []) {
		const frozen = freezeAgent(agent);
		if (frozen) { next.set(frozen.id, frozen); }
	}
	snapshot = next;
}

/** 某个 bot 的展示快照（身份记录 v2 用）；没有就返回空对象（永不抛）。 */
export function botDisplayOf(botId) {
	const hit = snapshot.get(String(botId ?? '').trim());
	if (!hit) { return {}; }
	return {
		...(hit.name ? { name: hit.name } : {}),
		...(hit.role ? { role: hit.role } : {}),
		...(hit.icon ? { icon: hit.icon } : {}),
		...(hit.color ? { color: hit.color } : {}),
	};
}

/** 某个 bot 的完整只读快照（运行期 persona / tools / skills 用）；没有 ⇒ undefined。 */
export function botOf(botId) {
	return snapshot.get(String(botId ?? '').trim());
}

/** 目录里有没有这个 bot（诊断/测试用）。 */
export function hasBot(botId) {
	return snapshot.has(String(botId ?? '').trim());
}
