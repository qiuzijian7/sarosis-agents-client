/* Copyright (c) Sarosis. Licensed under the MIT License. */
/**
 * vssaros-memory — 记忆建议质量门禁（纯函数，零依赖）。
 *
 * 起因（2026-12-02 打包版 2.2.26332 实机）：后台候选把每个「有 cwd 的
 * tool/result 或 assistant/message」原文（截断 1600 字）提成 target=key 建议，
 * 用户一次 approve-all 就把 271 条工具回执 / 待办清单 / 助手输出灌进 KEY.md，
 * 而 key 是自动注入上下文的轨道 ⇒ 长期记忆被噪声稀释。
 *
 * 这里只做「能不能进注入轨」的判定，不做文本改写（改写需要模型，插件不持有）。
 * 被拦的建议一律保留在待确认队列，由用户编辑成结论或拒绝，绝不静默丢弃。
 * @module vssaros-memory/quality
 */

/** 自动注入到每轮上下文的轨道（每次写错的代价最高）。 */
export const INJECTED_TARGETS = ['memory', 'user', 'key']

/** 后台机械候选携带的来源标记（见 createCandidateCollector）。 */
export const MECHANICAL_KINDS = ['verification-completed', 'failure-recovered', 'task-completed', 'user-correction']

/** 机械候选进入注入轨前的硬上限（字符）。 */
export const MAX_SUGGESTION_CHARS = 1200

/** 单次批准最多写入多少条注入轨记忆，防 approve-all 把队列整体灌入。 */
export const MAX_APPROVE_BATCH = 20

/**
 * 入队前门禁的准入判定（2026-12-11：把质量门禁前移）。
 *
 * 与 qualityVerdictForSuggestion 共用同一套来源标记 / 原文块形态判据，
 * 但入队阶段没有「用户已编辑」这一状态，因此机械候选一律拒绝入队，
 * 而不是等用户点采纳时才报错。被拒的建议不落 SUGGESTIONS.jsonl，
 * 调用方拿到可读理由（工具回执立即回给模型，用户不会再看到 24 条红字）。
 * 待办轨不受注入污染约束，保持原行为。
 *
 * @param {object} entry - { target, content, source? }。
 * @returns {string | null} null 表示允许入队，字符串为拦截理由。
 */
export function enqueueVerdictForSuggestion(entry) {
  const verdict = qualityVerdictForSuggestion(entry)
  if (verdict) return verdict
  if (INJECTED_TARGETS.includes(entry?.target) && isMechanicalSuggestion(entry)) {
    return '机械候选或工具回执原文，未提炼成结论；请编辑成一句事实后再采纳'
  }
  return null
}

/**
 * 原文块特征：工具回执 / 代码块 / 系统提示词 / 程序化输出。
 * 命中即视为「尚未提炼成事实」，不许直接进注入轨。
 */
const RAW_BLOCK_PATTERNS = [
  /^\s*[{[]\s*(?:"|\{|\d|true\b|false\b|null\b)/, // JSON 对象/数组开头（不误伤 [summary:…] 等元数据标签）
  /^```/,                            // Markdown 代码围栏
  /<system-reminder>/i,
  /\bexit[_-]?code\b/i,
  /\bstdout\b|\bstderr\b/i,
  /^#{1,3}\s/m,                      // 标题式报告
  /^\s*[-*]\s/m,                     // 列表式回执
  /\b(?:at|file):\s*\S+\.(?:js|ts|mjs|json|md):\d+/i, // 堆栈/定位行
]

/**
 * 判定一条建议是否「机械原文」。两类证据：
 * ① 来源显式标记（后台候选 consolidate 时写入 source.kind）；
 * ② 内容形态（JSON/代码/堆栈/清单），覆盖没有标记但明显是回执的文本。
 */
export function isMechanicalSuggestion(entry) {
  const kind = entry?.source?.kind ?? entry?.sources?.[0]?.kind
  if (MECHANICAL_KINDS.includes(kind)) return true
  const text = String(entry?.content ?? '')
  if (/^\s*{/.test(text)) {
    try { JSON.parse(text); return true } catch { /* 非完整 JSON，走形态判定 */ }
  }
  return RAW_BLOCK_PATTERNS.some((re) => re.test(text))
}

/** 单条建议的准入判定；返回 null 表示允许，字符串为给用户看的拦截理由。 */
export function qualityVerdictForSuggestion(entry, opts = {}) {
  const target = opts.target ?? entry?.target ?? 'memory'
  if (!INJECTED_TARGETS.includes(target)) return null // 待办轨不受注入污染约束
  const text = String(opts.content ?? entry?.content ?? '')
  if (!text.trim()) return '内容为空'
  if (text.length > MAX_SUGGESTION_CHARS) {
    return '内容 ' + text.length + ' 字，超过 ' + MAX_SUGGESTION_CHARS + ' 字上限；请改写成简短结论'
  }
  if (isMechanicalSuggestion({ ...entry, content: text })) {
    if (opts.edited === true) {
      // 用户确实编辑过：仍不允许明显的原文块（编辑框里粘一大段 JSON 不算提炼）
      if (RAW_BLOCK_PATTERNS.some((re) => re.test(text))) return '含工具回执 / 代码块原文，请改写成一句结论'
      return null
    }
    return '机械候选或工具回执原文，未提炼成结论；请编辑成一句事实后再采纳'
  }
  return null
}

/** 批内去重：同一 (target, cwd, 归一化文本) 只放行第一条。 */
export function dedupeSuggestions(rows) {
  const seen = new Set()
  return rows.map((row) => {
    const key = JSON.stringify([row.target ?? '', row.cwd ?? '', String(row.content ?? '').replace(/\s+/g, ' ').trim()])
    if (seen.has(key)) return { ...row, blocked: row.blocked ?? '与本次批准的其它建议重复' }
    seen.add(key)
    return row
  })
}
