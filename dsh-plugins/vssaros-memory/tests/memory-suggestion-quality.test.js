/* Copyright (c) Sarosis. Licensed under the MIT License. */
/** 2026-12-02 打包版事故回归：机械候选不得污染自动注入的记忆轨。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, SuggestionQueue } from '../lib/store.js'
import { TodoStore } from '../lib/todo.js'
import { enqueueSuggestion, approveSuggestions } from '../lib/review.js'
import {
  qualityVerdictForSuggestion, isMechanicalSuggestion, dedupeSuggestions,
  enqueueVerdictForSuggestion, MAX_APPROVE_BATCH, MAX_SUGGESTION_CHARS,
} from '../lib/quality.js'
import { createCandidateCollector } from '../lib/candidates.js'

const message = text => ({ content: [{ type: 'text', text }] })

test('quality: 机械来源 / JSON 回执 / 代码块 / 系统提示都被识别', () => {
  assert.equal(isMechanicalSuggestion({ source: { kind: 'task-completed' }, content: '已完成' }), true)
  assert.equal(isMechanicalSuggestion({ content: '{"exit_code":0,"output":"ok"}' }), true)
  assert.equal(isMechanicalSuggestion({ content: '```js\nconst a=1\n```' }), true)
  assert.equal(isMechanicalSuggestion({ content: '<system-reminder>上下文</system-reminder>' }), true)
  assert.equal(isMechanicalSuggestion({ content: '## 1. 根因分析' }), true)
  assert.equal(isMechanicalSuggestion({ content: '用户偏好平实文风' }), false)
})

test('quality: [summary:…] / [branch:…] 元数据标签不被误判为工具回执', () => {
  assert.equal(isMechanicalSuggestion({ content: '[summary:构建约定]\n正文内容' }), false)
  assert.equal(isMechanicalSuggestion({ content: '[branch:main] main 分支的构建约定' }), false)
  assert.equal(qualityVerdictForSuggestion({ target: 'key', content: '[summary:构建约定]\n正文内容' }), null)
})

test('quality: 短结论放行；超长 / 未编辑的机械候选被拦', () => {
  assert.equal(qualityVerdictForSuggestion({ target: 'key', content: '构建统一用 pnpm' }), null)
  assert.ok(qualityVerdictForSuggestion({ target: 'key', content: 'x'.repeat(MAX_SUGGESTION_CHARS + 1) }).includes('超过'))
  const mechanical = { target: 'key', content: '{"ok":true}', source: { kind: 'verification-completed' } }
  assert.ok(qualityVerdictForSuggestion(mechanical).includes('提炼'))
  assert.equal(qualityVerdictForSuggestion(mechanical, { content: '测试已通过', edited: true }), null)
  // 编辑过但仍是一大段 JSON，照样拒绝
  assert.ok(qualityVerdictForSuggestion(mechanical, { content: '{"a":1}', edited: true }).includes('原文'))
  // 待办轨不受此门禁约束
  assert.equal(qualityVerdictForSuggestion({ target: 'todo-work', content: '{"a":1}' }), null)
})

test('quality: 批内去重保留首条', () => {
  const rows = [{ target: 'key', cwd: 'p', content: '同一事实' }, { target: 'key', cwd: 'p', content: '同一事实' }]
  const out = dedupeSuggestions(rows)
  assert.equal(out[0].blocked, undefined)
  assert.ok(out[1].blocked)
})

test('enqueue 门禁：机械来源 / 原文块 / 超长文本拒绝入队，短结论放行', () => {
  const mechanical = { target: 'key', content: '测试 58 项通过、0 项失败。', source: { kind: 'task-completed' } }
  assert.ok(enqueueVerdictForSuggestion(mechanical).includes('提炼'))
  assert.ok(enqueueVerdictForSuggestion({ target: 'key', content: '{"exit_code":0}' }).includes('提炼'))
  assert.ok(enqueueVerdictForSuggestion({ target: 'key', content: 'x'.repeat(MAX_SUGGESTION_CHARS + 1) }).includes('超过'))
  assert.equal(enqueueVerdictForSuggestion({ target: 'key', content: '构建统一用 pnpm' }), null)
  assert.equal(enqueueVerdictForSuggestion({ target: 'todo-work', content: '{"a":1}' }), null)
})

test('enqueueSuggestion：机械候选被拒且不落队列，短结论仍正常入队与去重', () => withQueue(({ queue }) => {
  const agent = { id: 'a', session: { header: { cwd: '/proj/p' } } }
  const blocked = enqueueSuggestion(queue, 'key', '{"exit_code":0,"output":"ok"}', null, agent)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.blocked, true)
  assert.equal(queue.read().length, 0, '机械原文不落队列')
  const a = enqueueSuggestion(queue, 'memory', '部署需要 token 名称', '第一次', agent)
  const b = enqueueSuggestion(queue, 'memory', '部署需要 token 名称', '第二次', agent)
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(queue.read().length, 1, '旧去重行为不变')
  assert.equal(queue.read()[0].hits, 2)
}))

/** 模拟旧版本已落盘的历史队列条目（绕过入队门禁，只用于验证采纳端行为）。 */
function seedLegacy(queue, entry) {
  queue.mutate(rows => { rows.push(entry) })
}

test('enqueueSuggestion：近似但不同的事实不再被子串去重合并', () => withQueue(({ queue }) => {
  enqueueSuggestion(queue, 'memory', '全局事实 1', null, { id: 's' })
  enqueueSuggestion(queue, 'memory', '全局事实 10', null, { id: 's' })
  assert.equal(queue.read().length, 2)
}))

function withQueue(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-memory-quality-'))
  try {
    const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
    return fn({ dir, queue, store: new MemoryStore(dir), todoStore: new TodoStore(dir) })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('approve: 机械候选原文被拦且留在队列，编辑成结论后可写入', () => withQueue(({ queue, store, todoStore }) => {
  const agent = { id: 'a', session: { header: { cwd: '/proj/p' } } }
  // 历史队列（旧插件已落盘）：入队门禁不适用于旧数据，采纳端门禁仍须拦住。
  seedLegacy(queue, { target: 'key', content: '{"exit_code":0,"output":"tests passed"}', time: new Date().toISOString(), cwd: '/proj/p', source: { kind: 'verification-completed' }, hits: 1 })
  const blocked = approveSuggestions(store, todoStore, queue, [1], agent)
  assert.equal(blocked.remaining, 1, '被拦建议必须保留')
  assert.equal(store.entriesOf('key', agent).length, 0, '原文不得落盘')
  assert.ok(blocked.lines[0].includes('提炼'))
  const approved = approveSuggestions(store, todoStore, queue, [1], agent, new Map([[1, '回归测试全部通过，无失败用例']]), undefined)
  assert.equal(approved.remaining, 0)
  assert.equal(store.entriesOf('key', agent).length, 1)
  assert.ok(store.entriesOf('key', agent)[0].includes('回归测试全部通过'))
})),

test('approve: 超长文本 / 代码块原文即使编辑过也不进 key', () => withQueue(({ queue, store, todoStore }) => {
  const agent = { id: 'a', session: { header: { cwd: '/proj/p' } } }
  seedLegacy(queue, { target: 'key', content: 'x'.repeat(MAX_SUGGESTION_CHARS + 50), time: new Date().toISOString(), cwd: '/proj/p', hits: 1 })
  seedLegacy(queue, { target: 'user', content: '{"plan":{"head":["# 标题"]}}', time: new Date().toISOString(), cwd: '/proj/p', hits: 1 })
  const report = approveSuggestions(store, todoStore, queue, [1, 2], agent)
  assert.equal(report.remaining, 2)
  assert.equal(store.entriesOf('key', agent).length, 0)
  assert.equal(store.entriesOf('user').length, 0)
})),

test('approve: 单批上限 MAX_APPROVE_BATCH，超出部分留在队列', () => withQueue(({ queue, store, todoStore }) => {
  for (let i = 0; i < MAX_APPROVE_BATCH + 3; i += 1) {
    enqueueSuggestion(queue, 'memory', '全局事实编号 ' + i + ' 已确认。', null, { id: 's' })
  }
  const all = Array.from({ length: MAX_APPROVE_BATCH + 3 }, (_, i) => i + 1)
  const report = approveSuggestions(store, todoStore, queue, all, undefined)
  assert.equal(store.entriesOf('memory').length, MAX_APPROVE_BATCH)
  assert.equal(report.remaining, 3, '超出上限的留在队列，不丢数据')
})),

test('approve: 批内重复建议只写一条，其余保留', () => withQueue(({ queue, store, todoStore }) => {
  enqueueSuggestion(queue, 'memory', '同一个事实', null, { id: 's' })
  enqueueSuggestion(queue, 'memory', '另一个事实', null, { id: 's' })
  const report = approveSuggestions(store, todoStore, queue, [1, 2], undefined)
  assert.equal(store.entriesOf('memory').length, 2)
  assert.equal(report.remaining, 0)
})),

test('candidates: 默认只记录观察，不把工具回执提成确认建议', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-memory-cand-'))
  try {
    const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
    const events = [
      { type: 'turn/start' },
      { type: 'tool/result', data: { message: message('{"exit_code":0,"output":"tests passed; 0 fail"}') } },
      { type: 'assistant/message', data: { message: message('已完成') } },
    ]
    const agent = { session: { id: 's', header: { cwd: dir }, events } }
    createCandidateCollector({ memoryDir: dir, queue }).collect(agent)
    assert.deepEqual(queue.read(), [], '默认不进确认队列')
    const pending = new SuggestionQueue(join(dir, 'CANDIDATES.jsonl')).read()
    assert.ok(pending.length > 0, '观察仍留在 CANDIDATES.jsonl 供人工查阅')
    assert.ok(pending.every(row => row.target === 'observation'))
    // 显式开启旧行为时，也只进全局轨，绝不直接进 key
    createCandidateCollector({ memoryDir: dir, queue, promoteToSuggestions: true }).collect(agent)
    assert.ok(queue.read().every(row => row.target === 'memory'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
