/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const require = createRequire(new URL('../../../package.json', import.meta.url))
const ts = require('typescript')
const source = readFileSync(new URL('../src/client/MemoryQueueView.tsx', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText

/** Execute the component's handlers with isolated hooks and an in-memory API. */
async function panel(entries, feature = 'suggestions') {
  const state = []
  const calls = []
  let cursor = 0
  let effect
  let mounted = false
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in state)) state[index] = initial
      return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value }]
    },
    useEffect(callback) { if (!mounted) effect = callback },
  }
  const jsx = (type, props) => ({ type, props })
  const module = { exports: {} }
  runInNewContext(compiled, {
    module, exports: module.exports,
    require(id) {
      if (id === 'react') return react
      if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' }
      if (id === './todo-tab-lifecycle.js') return { RUNTIME_CONFIG_CHANGED: 'runtime-changed' }
      throw new Error(`Unexpected component dependency: ${id}`)
    },
    navigator: { language: 'en' },
    fetch: async (url, init) => {
      if (init.method === 'POST') {
        calls.push({ url, body: JSON.parse(init.body) })
        return { ok: true, json: async () => ({ lines: [], remaining: 0 }) }
      }
      const response = url.endsWith('/suggestions') ? { entries }
        : url.endsWith('/pending-skills') ? { entries: [] } : { config: {} }
      return { ok: true, json: async () => response }
    },
  }, { filename: fileURLToPath(new URL('../src/client/MemoryQueueView.tsx', import.meta.url)) })
  const render = () => {
    cursor = 0
    return module.exports.MemoryQueueView({ feature, t: key => key, onChanged() {} })
  }
  render()
  mounted = true
  effect()
  await new Promise(resolve => setImmediate(resolve))
  return { render, calls }
}

function nodes(tree, type) {
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, type))
  if (!tree || typeof tree !== 'object') return []
  return [...(tree.type === type ? [tree] : []), ...nodes(tree.props?.children, type)]
}

function button(tree, label) {
  const found = nodes(tree, 'button').find(node => node.props.children === label)
  assert.ok(found, `Missing button: ${label}`)
  return found
}

test('sorted suggestions submit original queue indices with aligned edits and target overrides', async () => {
  const view = await panel([
    { queueIndex: 3, time: 'a', target: 'memory', content: 'Fact A', hits: 1 },
    { queueIndex: 7, time: 'b', target: 'user', content: 'Fact B', hits: 5 },
    { queueIndex: 9, time: 'c', target: 'key', content: 'Raw event', candidateId: 'host-event' },
    { queueIndex: 11, time: 'd', target: 'todo-work', content: 'Task' },
  ])
  let tree = view.render()
  assert.deepEqual(nodes(tree, 'textarea').map(node => node.props.value), ['Fact B', 'Fact A'])
  nodes(tree, 'textarea')[0].props.onChange({ target: { value: 'Edited B' } })
  nodes(tree, 'select')[0].props.onChange({ target: { value: 'memory' } })
  tree = view.render()
  button(tree, 'panel.suggestions.approveAll').props.onClick()
  const body = JSON.parse(JSON.stringify(view.calls[0].body))
  assert.deepEqual(body, { indices: [7, 3], contents: ['Edited B', ''], targets: { '7': 'memory' } })
})

test('legacy server fallback numbers entries before hiding candidates', async () => {
  const view = await panel([
    { time: 'a', target: 'key', content: 'Raw event', candidateId: 'host-event' },
    { time: 'b', target: 'memory', content: 'Fact', reason: null },
  ])
  const tree = view.render()
  assert.deepEqual(nodes(tree, 'textarea').map(node => node.props.value), ['Fact'])
  assert.ok(nodes(tree, 'p').some(node => node.props.children === 'panel.suggestions.editHint'))
  button(tree, 'panel.suggestions.approve').props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls[0].body)), { indices: [2] })
})

test('todo panel bulk rejection submits only its original queue indices', async () => {
  const view = await panel([
    { queueIndex: 2, time: 'a', target: 'memory', content: 'Fact' },
    { queueIndex: 4, time: 'b', target: 'todo-work', content: 'Task' },
    { queueIndex: 6, time: 'c', target: 'todo-work', content: 'Raw event', candidateId: 'host-event' },
  ], 'todo-suggestions')
  button(view.render(), 'panel.suggestions.rejectAll').props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls[0].body)), { indices: [4] })
})

test('packaged client contains the same original-index mapping and evidence filter', () => {
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.ok(bundle.includes('entry.queueIndex ?? index + 1'))
  assert.match(bundle, /filter\([^\n]*!entry.candidateId/)
})
