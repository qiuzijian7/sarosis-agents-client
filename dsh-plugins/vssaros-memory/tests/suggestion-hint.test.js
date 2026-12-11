/* Copyright (c) Sarosis. Licensed under the MIT License. */
/** 采纳面板提示判据与 lib/quality.js 对齐：机械原文/超长文本给可执行指引。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

const ROOT = join(import.meta.dirname, '..')
const BUNDLE = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8')

/** 从已构建 bundle 中抽出展示层常量与判据函数，避免测试引入 React 运行时。 */
function loadHint() {
  const start = BUNDLE.indexOf('var SUGGESTION_MAX_CHARS')
  const end = BUNDLE.indexOf('function MemoryQueueView', start)
  assert.ok(start > 0 && end > start, 'bundle 应含展示层判据')
  const segment = BUNDLE.slice(start, end).replace(/export function /g, 'function ')
  const sandbox = { JSON, navigator: undefined }
  runInNewContext(segment + '\nthis.__hint = qualityHintOf; this.__text = suggestionHint;', sandbox)
  return sandbox
}

test('qualityHintOf：机械来源 / 原文块 / 超长文本分类正确，编辑后解除', () => {
  const { __hint: hintOf } = loadHint()
  assert.equal(hintOf({ target: 'key', content: '构建统一用 pnpm' }), null)
  assert.equal(hintOf({ target: 'key', content: '测试 58 项通过', source: { kind: 'task-completed' } }), 'mechanical')
  assert.equal(hintOf({ target: 'key', content: '{"exit_code":0}' }), 'raw')
  assert.equal(hintOf({ target: 'key', content: 'x'.repeat(1201) }), 'tooLong')
  assert.equal(hintOf({ target: 'todo-work', content: '{"a":1}' }), null, '待办轨不受注入门禁约束')
  assert.equal(hintOf({ target: 'key', content: '{"exit_code":0}' }, '回归测试全部通过'), null, '编辑成结论后不再提示')
})

test('suggestionHint：按原因给改写指引，正常条目保留 reason/editHint', () => {
  const { __text: hint } = loadHint()
  const t = key => `t:${key}`
  assert.equal(hint(t, { target: 'key', content: 'x'.repeat(1201) }), 't:panel.suggestions.qualityHint.tooLong')
  assert.equal(hint(t, { target: 'key', content: '已完成', source: { kind: 'task-completed' } }), 't:panel.suggestions.qualityHint.mechanical')
  assert.equal(hint(t, { target: 'key', content: '构建统一用 pnpm', reason: '反复出现' }), '反复出现')
  assert.equal(hint(t, { target: 'key', content: '构建统一用 pnpm' }), 't:panel.suggestions.editHint')
})
