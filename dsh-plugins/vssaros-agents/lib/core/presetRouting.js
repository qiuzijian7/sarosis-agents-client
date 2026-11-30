// @vssaros/dsh-agents — **bot → preset** 的运行期路由（P0 期 4，2026-11-28）。
//
// 为什么需要：`presetIdOf(botId)` 是纯函数（`vssaros-` + slug），全仓 6+ 处直接拿它当"这条 bot 的
// preset"。合组后这不再成立：一部分 bot 共用 `vssaros-shared`，各自仍要能被创建/委派/开会话。
// ⇒ 由 Host 在每次扫描后写一张路由表（扫描结果的一部分），其余调用方统一走 `presetIdFor(botId)`。
//
// 口径：
//   · 路由表**没有条目** ⇒ 退回 `presetIdOf(botId)`（eager 模式 / 老版本 / 测试都走这条）；
//   · 表与扫描同生命周期：`setPresetRouting(undefined)` = 清空（卸载时）；
//   · 只读：这里不做 I/O、不扫盘。

import { presetIdOf } from './agents.js';

/** @type {Map<string, string> | undefined} */
let routing;

/**
 * 安装 / 清空路由表。
 * @param entries `Map<botId, presetId>`，或 `undefined`（= 退回纯函数）
 */
export function setPresetRouting(entries) {
	if (!(entries instanceof Map) || entries.size === 0) {
		routing = undefined;
		return;
	}
	const next = new Map();
	for (const [botId, presetId] of entries) {
		const id = String(botId ?? '').trim();
		const preset = String(presetId ?? '').trim();
		if (id && preset) { next.set(id, preset); }
	}
	routing = next.size ? next : undefined;
}

/** 这个 bot 的实际 preset id；没有路由 / 空 id ⇒ 空串。 */
export function presetIdFor(botId) {
	const id = String(botId ?? '').trim();
	if (!id) { return ''; }
	return routing?.get(id) ?? presetIdOf(id);
}

/** 路由表快照（诊断 / 守卫用；没有路由 ⇒ undefined）。 */
export function presetRoutingSnapshot() {
	return routing ? Object.fromEntries(routing) : undefined;
}
