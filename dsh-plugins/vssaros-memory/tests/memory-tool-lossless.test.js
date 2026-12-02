/* Copyright (c) Sarosis. Licensed under the MIT License. */
/**
 * 回归：memory 工具返回值必须是 lossless JSON（2026-12-02 真机）。
 *
 * 现场：createMemoryRepository 的写操作结果无条件带 `replayed: undefined`，
 * dsh 工具校验器按 Reflect.ownKeys 逐属性检查 ⇒ 整个返回值被判非法
 * （`tool "memory" returned invalid output: value is not lossless JSON`），
 * 而写入其实已经落盘。修法：源头不再摊出 undefined 的 replayed +
 * execute 出口统一过 lib/lossless.js 的 toLosslessJsonValue。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, ArchiveStore, SuggestionQueue } from '../lib/store.js'
import { memoryTool } from '../lib/index.js'
import { toLosslessJsonValue } from '../lib/lossless.js'

/** 与 dsh-tools / PTC 运行时同口径的 lossless 判定（拒绝 undefined 属性等）。 */
function isLossless(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  let ok
  if (Array.isArray(value)) {
    ok = Object.getPrototypeOf(value) === Array.prototype
      && Reflect.ownKeys(value).length === value.length + 1
      && value.every((item, i) => Object.hasOwn(value, i) && isLossless(item, seen))
  } else {
    const proto = Object.getPrototypeOf(value)
    ok = (proto === Object.prototype || proto === null)
      && Reflect.ownKeys(value).every((key) => typeof key === 'string'
        && Object.getOwnPropertyDescriptor(value, key)?.enumerable === true
        && isLossless(value[key], seen))
  }
  seen.delete(value)
  return ok
}

function withTool(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-memory-lossless-'))
  try {
    const store = new MemoryStore(dir)
    const archive = new ArchiveStore(dir)
    const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
    const tool = memoryTool({ get: () => undefined },
      { toolName: 'memory', memoryDir: dir, keyWriteMode: 'direct', keyBranchFilter: false },
      store, queue, () => ({ keyWriteMode: 'direct', reviewMode: 'suggest' }), archive)
    const exec = {
      agent: { id: 'a', session: { id: 's', header: { cwd: dir, origin: 'chat' } } },
      callId: 'c1', signal: new AbortController().signal,
    }
    return fn({ tool, exec, store, dir })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('toLosslessJsonValue：丢掉 undefined 属性，数组补 null，非有限数降级', () => {
  assert.deepEqual(toLosslessJsonValue({ ok: true, replayed: undefined }), { ok: true })
  assert.deepEqual(toLosslessJsonValue({ a: [1, undefined, 3] }), { a: [1, null, 3] })
  assert.deepEqual(toLosslessJsonValue({ n: NaN, m: Infinity, z: -0, b: 2n }), { n: null, m: null, z: null })
  const cyclic = { self: null }; cyclic.self = cyclic
  assert.equal(toLosslessJsonValue(cyclic).self, null)
})

test('memory 工具：所有 add / list 返回路径都是 lossless JSON（replayed 不再泄漏）', async () => withTool(async ({ tool, exec }) => {
  const cases = [
    { action: 'add', target: 'key', content: '复现用项目事实', summary: '复现摘要' },
    { action: 'add', target: 'key', content: '复现用项目事实2' },
    { action: 'add', target: 'daily', content: '复现用日志' },
    { action: 'add', entries: [{ target: 'daily', content: '日志A' }, { target: 'project', content: '项目日志A' }] },
    { action: 'list', target: 'key' },
  ]
  for (const args of cases) {
    const out = await tool.execute(args, exec)
    assert.equal(isLossless(out), true, '非法返回值：' + JSON.stringify(args))
    assert.equal('replayed' in out && out.replayed === undefined, false, '不得出现 replayed: undefined')
  }
}))

test('写入副作用仍真实发生（归一没有吞掉结果）', async () => withTool(async ({ tool, exec }) => {
  const out = await tool.execute({ action: 'add', target: 'key', content: '落盘验证事实', summary: '摘要' }, exec)
  // 事务提交后才会返回 entryId/revision/operationId；归一只是丢掉 undefined 键，
  // 不得把这些已写入的证据字段也抹掉。
  assert.equal(out.ok, true)
  assert.equal(typeof out.entryId, 'string')
  assert.equal(out.revision, 1)
  assert.equal(typeof out.operationId, 'string')
}))
