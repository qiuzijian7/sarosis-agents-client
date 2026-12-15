import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { SETTINGS_NATIVE_CARD_IA_PRELUDE, injectSettingsNativeCardStyle } from '../../../dsh-plugins/dsh-vision-router/lib/settings-native-card-layout.js'
const require = createRequire(new URL('../../../package.json', import.meta.url))
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = React
const { JSDOM } = require('jsdom')
globalThis.IS_REACT_ACT_ENVIRONMENT = true

async function mount(options = {}) {
  const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
  const w = dom.window
  for (const [key, value] of Object.entries({ window: w, document: w.document, navigator: w.navigator })) Object.defineProperty(globalThis, key, { value, configurable: true })
  let loader = { load(spec) { return spec } }
  w.__ModuleLoader__ = loader
  w.eval(SETTINGS_NATIVE_CARD_IA_PRELUDE)
  let Component
  const spec = loader.load({ id: 'dsh-vision-router', factory() { return { apply(ctx) { ctx.slots.register({ name: 'settings.section', id: 'vision-router' }, () => null) } } } })
  spec.factory(() => React).apply({ slots: { register(_options, component) { Component = component } }, locale: { register() {} } })
  assert.equal(Component.name, 'VisionRouterSettingsIA')
  const initial = options.saved || { providers: [{ provider: 'p2', model: 'm2', fallbacks: [] }] }
  let snap = { status: 'ready', value: structuredClone(initial), base: {}, user: structuredClone(initial), revision: 1, writable: true }
  let listener = () => {}
  const writes = []
  const scope = {
    subscribe(fn) { listener = fn; return () => {} },
    getSnapshot() { return snap },
    set: async (key, value) => { writes.push([key, value]); snap = { ...snap, value: { ...snap.value, [key]: value }, user: { ...snap.value, [key]: value } }; listener() },
    unset: async key => { snap = { ...snap, user: { ...snap.user } }; listener() },
  }
const catalog = { groups: [{ id: 'p1', name: 'P1', models: [{ id: 'm1', name: 'Model One' }, { id: 'p2', name: 'P2 Model M2' }, { id: 'm2', name: 'Model Two' }] }, { id: 'p2', name: 'P2', models: [{ id: 'm2', name: 'Model Two' }, { id: 'm3', name: 'Model Three' }] }], failures: [] }
  const fetchAPI = async url => ({ ok: true, status: 200, json: async () => String(url).includes('capabilities') ? { capabilities: {}, builtinFallback: [] } : String(url).includes('live-models') ? (options.live ?? { ok: true, providers: [] }) : String(url).includes('/api/models/catalog') ? (options.nativeRpc === false ? { type: 'server-response', rpcId: 'vr-test', result: { ok: false, error: { code: 'unavailable', message: 'catalog unavailable' } } } : { type: 'server-response', rpcId: 'vr-test', result: { ok: true, value: catalog } }) : {} })
  w.fetch = fetchAPI; globalThis.fetch = fetchAPI
  let resolveCatalog
  const legacyCatalog = () => { const result = options.catalog === 'error' ? Promise.resolve({ error: 'catalog unavailable' }) : options.catalog === 'native' || options.catalog === 'empty-native' ? Promise.resolve(options.catalog === 'empty-native' ? { groups: [], failures: [] } : catalog) : new Promise(resolve => { resolveCatalog = resolve }); return result }
  const remote = { $on() { return () => {} } }
  if (options.catalog === 'models-namespace') remote.models = { catalog: () => Promise.resolve({ ok: true, value: catalog }) }
  if (options.catalog === 'result-envelope') remote.models = { catalog: () => Promise.resolve({ result: { ok: true, value: catalog } }) }
  if (options.catalog === 'result-failure') remote.models = { catalog: () => Promise.resolve({ result: { ok: false, error: { code: 'unavailable', message: 'catalog unavailable' } } }) }
  if (options.catalog === 'remote-invoke') { remote.invoke = (name, args) => { if (name !== 'models/catalog') throw new Error('unexpected op ' + name); return Promise.resolve({ ok: true, value: catalog }) } }
  const connection = { api: { llm: ['models-namespace', 'remote-invoke', 'result-envelope', 'result-failure', 'native-rpc'].includes(options.catalog) ? {} : { models: legacyCatalog } } }
  if (options.catalog === 'error' || options.catalog === 'result-failure') options.nativeRpc = false
  let props = { scope, getConnection() { return connection }, remote }
  const root = createRoot(w.document.getElementById('root'))
  const settle = async (ms = 20) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) }) }
  const render = () => act(async () => { root.render(React.createElement(Component, props)) })
  const open = () => act(async () => { w.document.querySelector('.vr-ia-plugin-card-header').click() })
  await render(); await settle()
  await render(); await settle()
  await open(); await settle()
  if (options.catalog === 'native') { for (let i=0; i<4; i++) await settle() }
  if (resolveCatalog) { resolveCatalog(catalog); await settle() }
  return { w, dom, root, settle, scope, catalog, fetchAPI, writes, snapshot: () => snap, change: async (el, value) => { const setter = Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set; await act(async () => { setter.call(el, value); el.dispatchEvent(new w.Event('change', { bubbles: true })) }) } }
}

const fields = (w, name) => w.document.querySelector('select[data-vr-model-field="' + name + '"]')
const fieldOptions = el => [...el.options].map(o => [o.value, o.textContent])
const openGeneral = w => w.document.querySelector('.vr-ia-plugin-card-header').click()

test('provider and model remain selectable dropdowns before catalog resolves', async () => {
  const app = await mount({ catalog: 'pending' })
  try {
    for (const name of ['provider', 'model']) {
      const el = fields(app.w, name)
      assert.ok(el, name + ' is rendered as a select before catalog resolves')
      assert.equal(el.tagName, 'SELECT')
      assert.equal(el.disabled, false)
      assert.ok(fieldOptions(el).some(([value]) => value === (name === 'provider' ? 'p2' : 'm2')), name + ' retains saved selection')
    }
    assert.equal(app.w.document.querySelectorAll('input[data-vr-model-field]').length, 0)
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('provider/model catalog selections update and save both values', async () => {
  const app = await mount({ catalog: 'native' })
  try {
            assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['p1', 'P1 (p1)'], ['p2', 'P2 (p2)']])
    assert.equal(fields(app.w, 'provider').value, 'p2')
    assert.equal(fields(app.w, 'model').value, 'm2')
    assert.deepEqual(fieldOptions(fields(app.w, 'model')), [['', '选择模型…'], ['m2', 'Model Two (m2)'], ['m3', 'Model Three (m3)']])
    await app.change(fields(app.w, 'provider'), 'p1')
    assert.equal(fields(app.w, 'provider').value, 'p1')
    assert.equal(fields(app.w, 'model').value, '')
    assert.equal(fields(app.w, 'model').disabled, false)
    assert.deepEqual(fieldOptions(fields(app.w, 'model')), [['', '选择模型…'], ['m1', 'Model One (m1)'], ['p2', 'P2 Model M2 (p2)'], ['m2', 'Model Two (m2)']])
    await app.change(fields(app.w, 'model'), 'm1')
    assert.equal(fields(app.w, 'model').value, 'm1')
    assert.equal(app.writes.length, 0)
    const save = () => [...app.w.document.querySelectorAll('button')].find(b => b.classList.contains('vr-btn-save'))
    assert.equal(save().disabled, false)
    save().click(); await app.settle(); await app.settle()
    assert.deepEqual(app.writes, [['providers', [{ provider: 'p1', model: 'm1', fallbacks: [] }]]])
    assert.deepEqual(app.snapshot().user.providers, [{ provider: 'p1', model: 'm1', fallbacks: [] }])
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('catalog failure preserves saved selection and exposes dropdown fallbacks', async () => {
  const saved = { providers: [{ provider: 'old', model: 'retired-model', fallbacks: [] }] }
  const app = await mount({ catalog: 'error', saved })
  try {
    await app.settle()
    assert.equal(fields(app.w, 'provider').value, 'old')
    assert.equal(fields(app.w, 'model').value, 'retired-model')
    assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['old', 'old （已保存）']])
    assert.deepEqual(fieldOptions(fields(app.w, 'model')), [['', '暂无可用模型'], ['retired-model', 'retired-model （已保存）']])
    assert.equal(fields(app.w, 'model').options[0].disabled, false)
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('new models.catalog namespace populates provider and model choices', async () => {
  const app = await mount({ catalog: 'models-namespace' })
  try {
    await app.settle(); await app.settle()
    assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['p1', 'P1 (p1)'], ['p2', 'P2 (p2)']])
    assert.equal(fields(app.w, 'provider').value, 'p2')
    assert.equal(fields(app.w, 'model').value, 'm2')
    assert.deepEqual(fieldOptions(fields(app.w, 'model')), [['', '选择模型…'], ['m2', 'Model Two (m2)'], ['m3', 'Model Three (m3)']])
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('models/catalog remote invoke populates provider and model choices', async () => {
  const app = await mount({ catalog: 'remote-invoke' })
  try {
    await app.settle(); await app.settle()
    assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['p1', 'P1 (p1)'], ['p2', 'P2 (p2)']])
    assert.equal(fields(app.w, 'model').value, 'm2')
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('native RemoteResult envelope and live model discovery augment choices', async () => {
  const app = await mount({ catalog: 'result-envelope', live: { ok: true, providers: [{ provider: 'p2', models: [{ id: 'live-model', name: 'Live Model' }] }] } })
  try {
    await app.settle(); await app.settle()
    assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['p1', 'P1 (p1)'], ['p2', 'P2 (p2)']])
    assert.equal(fields(app.w, 'model').value, 'm2')
    assert.ok(fieldOptions(fields(app.w, 'model')).some(([value]) => value === 'live-model'))
    await app.change(fields(app.w, 'model'), 'live-model')
    assert.equal(fields(app.w, 'model').value, 'live-model')
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('native RemoteResult failure preserves the saved provider and model', async () => {
  const saved = { providers: [{ provider: 'old', model: 'retired-model', fallbacks: [] }] }
  const app = await mount({ catalog: 'result-failure', saved })
  try {
    await app.settle()
    assert.equal(fields(app.w, 'provider').value, 'old')
    assert.equal(fields(app.w, 'model').value, 'retired-model')
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('native client-request RPC fallback and live models populate the picker', async () => {
  const app = await mount({ catalog: 'native-rpc', live: { ok: true, providers: [{ provider: 'p2', models: [{ id: 'rpc-live-model', name: 'RPC Live Model' }] }] } })
  try {
    await app.settle(); await app.settle()
    assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['p1', 'P1 (p1)'], ['p2', 'P2 (p2)']])
    assert.equal(fields(app.w, 'model').value, 'm2')
    assert.ok(fieldOptions(fields(app.w, 'model')).some(([value]) => value === 'rpc-live-model'))
    await app.change(fields(app.w, 'model'), 'rpc-live-model')
    assert.equal(fields(app.w, 'model').value, 'rpc-live-model')
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('empty legacy catalog falls back to native client-request RPC', async () => {
  const app = await mount({ catalog: 'empty-native' })
  try {
    await app.settle(); await app.settle()
    assert.deepEqual(fieldOptions(fields(app.w, 'provider')), [['', '选择供应商…'], ['p1', 'P1 (p1)'], ['p2', 'P2 (p2)']])
  } finally { await act(async () => { app.root.unmount() }); app.dom.window.close() }
})

test('both rendered model fields are native selects with sized styles', () => {
  const html = injectSettingsNativeCardStyle('<head></head>')
  assert.match(html, /<style data-vision-router-settings-native-cards>/)
  const dom = new JSDOM(html.replace('<head>', '<head><style>select{display:block;width:100%;min-width:0;max-width:180px}</style>'));
  assert.ok(dom.window.document.querySelector('style[data-vision-router-settings-native-cards]'))
  assert.match(SETTINGS_NATIVE_CARD_IA_PRELUDE, /data-vr-model-field.{0,70}provider/)
  assert.match(SETTINGS_NATIVE_CARD_IA_PRELUDE, /data-vr-model-field.{0,70}model/)
})
