/* Copyright (c) Sarosis. Licensed under the MIT License. */
/**
 * memory 工具返回值 → lossless JSON 归一（2026-12-02）。
 *
 * dsh 工具输出校验器（@deepseek-ai/dsh-tools 的 INVALID_TOOL_OUTPUT）会拒绝
 * 含 undefined 属性 / 稀疏数组 / 非有限数 / bigint / 循环引用的返回值，报
 * `tool "memory" returned invalid output: value is not lossless JSON`。
 * 真机现场：createMemoryRepository 在写操作结果里无条件摊入 `replayed`
 * （正常写入时其值为 undefined）；写入已落盘，但整次工具调用被判失败。
 * 这里作为**唯一归一点**包住 execute：修值的形态，不改 schema（缺的键
 * 本来就可选 ⇒ 丢键合法）。同款实现见 vssaros-web-content-import/core/lossless.js。
 */

/** 内部哨兵：对象里遇到它就丢键；数组里压成 null（数组必须稠密）。 */
const DROP = Symbol('lossless-drop')

function normalize(value, seen) {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
	if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : null
	if (typeof value === 'bigint' || typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') return DROP
	if (Array.isArray(value)) {
		if (seen.has(value)) return null
		seen.add(value)
		const out = value.map((item) => { const v = normalize(item, seen); return v === DROP ? null : v })
		seen.delete(value)
		return out
	}
	if (typeof value === 'object') {
		if (seen.has(value)) return null
		seen.add(value)
		const out = {}
		for (const [key, child] of Object.entries(value)) {
			const nv = normalize(child, seen)
			if (nv !== DROP) out[key] = nv
		}
		seen.delete(value)
		return out
	}
	return DROP
}

/** 把任意返回值压成 lossless JSON（根值不可表示时返回 null）。 */
export function toLosslessJsonValue(value) {
	const out = normalize(value, new Set())
	return out === DROP ? null : out
}
