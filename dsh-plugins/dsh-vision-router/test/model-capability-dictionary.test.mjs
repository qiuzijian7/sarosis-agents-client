import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  MODEL_CAPABILITY_ALIASES, MODEL_CAPABILITY_KEYS, MODEL_CAPABILITY_LIMITS,
  MODEL_INPUT_MODALITIES, MODEL_REASONING_LEVELS,
  mapCapabilityAliases, projectModelListing, readModelCapabilities, readModelCapabilityValue,
} from '../lib/model-capability-dictionary.js'

const plain = (value) => JSON.parse(JSON.stringify(value))
const row = {
  id: 'candidate-a',
  name: 'Candidate A',
  input: ['text', 'image'],
  reasoning_efforts: { low: 'low', medium: 'medium', high: 'high' },
  context_window: 65536,
  max_output_tokens: 8192,
  supports_images: true,
  supports_vision: true,
  supports_reasoning: true,
  supports_tools: true,
  supports_tool_call: true,
  supported_endpoint_types: ['openai'],
  vendor_extension: { flags: ['beta'], retries: 0, ratio: 0.5, experimental: null },
}

test('standard wire fields map to the native five metadata fields with all raw keys retained', () => {
  const pristine = structuredClone(row)
  const projected = projectModelListing(row)
  assert.deepEqual(JSON.parse(JSON.stringify(projected.publicModel)), {
    id: row.id, name: row.name, contextWindow: 65536, maxTokens: 8192,
    inputModalities: ['text', 'image'], reasoningEfforts: row.reasoning_efforts,
  })
  assert.deepEqual(plain(projected.rawExtensions), Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'id')))
  assert.deepEqual(JSON.parse(JSON.stringify(mapCapabilityAliases(row))), {
    inputModalities: ['text', 'image'], reasoningEfforts: row.reasoning_efforts,
    contextWindow: 65536, maxTokens: 8192, rawExtensions: plain(projected.rawExtensions),
  })
  assert.deepEqual(row, pristine)
  assert.notEqual(projected.publicModel.inputModalities, row.input)
  assert.equal(Object.getPrototypeOf(projected.rawExtensions), null)
  assert.equal(Object.getPrototypeOf(projected.rawExtensions.vendor_extension), null)
  assert.deepEqual(JSON.parse(JSON.stringify(projected.rawExtensions.vendor_extension.flags)), ["beta"])
  assert.ok(Object.isFrozen(MODEL_CAPABILITY_KEYS) && Object.isFrozen(MODEL_CAPABILITY_ALIASES))
  assert.ok(Object.isFrozen(MODEL_CAPABILITY_LIMITS))
})

test('a clean 43-row listing preserves every advertised modality, reasoning level, and extension', () => {
  const listing = { object: 'list', success: true, data: Array.from({ length: 43 }, (_, i) => ({ ...structuredClone(row), id: `m-${i}` })) }
  const seen = new Set()
  for (const source of listing.data) {
    const entry = projectModelListing(source)
    assert.deepEqual(entry.warnings, [])
    assert.deepEqual(entry.publicModel.reasoningEfforts, { low: 'low', medium: 'medium', high: 'high' })
    assert.deepEqual(entry.publicModel.inputModalities, ['text', 'image'])
    assert.deepEqual(entry.rawExtensions.supported_endpoint_types, ['openai'])
    assert.equal(entry.rawExtensions.vendor_extension.retries, 0)
    assert.equal(entry.rawExtensions.supports_tools, true)
    seen.add(entry.publicModel.id)
  }
  assert.equal(seen.size, 43)
  assert.deepEqual(listing.data, JSON.parse(JSON.stringify(listing.data)))
})

test('missing optional fields stay absent and existing display/capacity aliases remain usable', () => {
  for (const input of [null, undefined, {}, { id: 'unknown', name: '' }]) {
    const output = projectModelListing(input)
    if (input?.id) {
      assert.deepEqual(plain(output.publicModel), { id: input.id })
      assert.equal('inputModalities' in output.publicModel, false)
      assert.equal('reasoningEfforts' in output.publicModel, false)
    } else {
      assert.equal(output.publicModel, undefined)
      assert.equal(output.warnings[0].code, 'MODEL_INVALID')
    }
    assert.deepEqual(plain(output.rawExtensions), input?.name === '' ? { name: '' } : {})
  }
  const legacy = { id: 'legacy', displayName: 'Legacy', contextWindow: 4096, maxTokens: 512, inputModalities: ['image'], reasoningEfforts: { high: 'ultra' } }
  assert.deepEqual(plain(projectModelListing(legacy).publicModel), { id: 'legacy', name: 'Legacy', contextWindow: 4096, maxTokens: 512, inputModalities: ['image'], reasoningEfforts: { high: 'ultra' } })
  assert.equal(plain(mapCapabilityAliases({ id: 'legacy', displayName: 'Legacy' })).contextWindow, undefined)
  assert.equal(plain(mapCapabilityAliases({ id: 'legacy', displayName: 'Legacy' })).inputModalities, undefined)
})

test('image and reasoning booleans are hints, not invented wire levels or image-only claims', () => {
  const hints = readModelCapabilities({ ...row, input: undefined, reasoning_efforts: undefined })
  assert.deepEqual(plain(hints.inputModalities), ['text', 'image'])
  assert.equal(hints.reasoningEfforts, undefined)
  assert.equal(hints.rawExtensions.reasoning, undefined)
  assert.equal(hints.rawExtensions.supports_reasoning, true)
  const negativeFlags = readModelCapabilities({ supports_images: false, supports_vision: false, supports_reasoning: false, reasoning: null, vendor_flag: false })
  assert.equal('inputModalities' in negativeFlags, false)
  assert.equal('reasoningEfforts' in negativeFlags, false)
  assert.strictEqual(negativeFlags.rawExtensions.supports_reasoning, false)
  assert.strictEqual(negativeFlags.rawExtensions.vendor_flag, false)
  assert.strictEqual(negativeFlags.rawExtensions.reasoning, null)
  const onlyReasoning = readModelCapabilities({ supports_vision: true, reasoning: true, efforts: ['low', 'high'] })
  assert.deepEqual(plain(onlyReasoning.inputModalities), ['text', 'image'])
  assert.equal(onlyReasoning.reasoningEfforts, undefined)
  assert.deepEqual(plain(onlyReasoning.rawExtensions.efforts), ['low', 'high'])
})

test('explicit inputs take precedence over booleans, including negative inputs and unusual modalities', () => {
  for (const [input, expected] of [[['text'], ['text']], [[], undefined], [['image'], ['image']], [['image', 'image', 'text'], ['image', 'text']], [['audio', 'image', 'text'], ['image', 'text']], ['image', ['image']], [['audio'], undefined], [null, undefined], [{}, undefined]]) {
    const result = readModelCapabilities({ input, supports_images: true, supports_vision: true })
    assert.deepEqual(result.inputModalities && plain(result.inputModalities), expected, JSON.stringify(input))
    const raw = projectModelListing({ id: 'test', input, supports_images: true }).rawExtensions
    assert.deepEqual(plain(raw.input), plain(input) ?? null)
    assert.strictEqual(raw.supports_images, true)
  }
  const fromFlat = readModelCapabilities({ input: ['image'], image: true })
  assert.deepEqual(plain(fromFlat.inputModalities), ['image'])
  assert.equal(fromFlat.rawExtensions.image, true)
  assert.equal(projectModelListing({ id: 'unknown-input', input: { hardcoded: true } }).rawExtensions.input.hardcoded, true)
  assert.deepEqual(plain(readModelCapabilities({ supports_image: true }).inputModalities), ['text', 'image'])
  assert.notEqual(readModelCapabilities({}) .rawExtensions, readModelCapabilities({}).rawExtensions)
  assert.deepEqual(plain(MODEL_INPUT_MODALITIES), ['text', 'image'])
})

test('reasoning levels and wire spellings retain their distinction; malformed or unknown values do not guess', () => {
  const legal = { off: null, minimal: 'think-min', low: 'low', medium: 'mid-wire', high: 'ultra', xhigh: 'x-high', max: 'maximum', ultra: { level: 'extreme', budget: 9000 } }
  const result = readModelCapabilities({ reasoning_efforts: legal })
  assert.deepEqual(plain(result.rawExtensions.reasoning_efforts), legal)
  assert.equal(result.reasoningEfforts, undefined)
  const supported = readModelCapabilities({ reasoning_efforts: { off: null, low: 'low', medium: 'mid', high: 'ultra' } })
  assert.deepEqual(plain(supported.reasoningEfforts), { off: null, low: 'low', medium: 'mid', high: 'ultra' })
  assert.deepEqual(plain(supported.rawExtensions.reasoning_efforts), { off: null, low: 'low', medium: 'mid', high: 'ultra' })
  assert.deepEqual(plain(result.rawExtensions.reasoning_efforts).ultra, legal.ultra)
  assert.equal(result.rawExtensions.reasoning_efforts.off, null)
  assert.deepEqual(plain(MODEL_REASONING_LEVELS), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  const invalid = [true, [], null, {}, { high: null }, { off: 'off' }, { low: null, high: 'high' }, { high: '' }, { high: 42 }, { high: 'high', ultra: 'ultra' }, { low: 'low', nested: { high: 'high' } }]
  for (const reasoning_efforts of invalid) {
    const output = readModelCapabilities({ reasoning_efforts })
    if (reasoning_efforts?.high === 'high' && reasoning_efforts.ultra === undefined) assert.equal(output.reasoningEfforts.high, 'high')
    else assert.equal(output.reasoningEfforts, reasoning_efforts?.low === 'low' || reasoning_efforts?.off === 'off' ? output.reasoningEfforts : undefined, JSON.stringify(reasoning_efforts))
    assert.deepEqual(plain(output.rawExtensions.reasoning_efforts), plain(reasoning_efforts))
  }
  assert.equal(readModelCapabilities({ reasoning_efforts: false }).reasoningEfforts, false)
  assert.equal(readModelCapabilities({ supports_reasoning: true }).reasoningEfforts, undefined)
  assert.equal(readModelCapabilities({ reasoning_efforts: { high: 'high' }, supported_endpoint_types: ['anthropic'] }).reasoningEfforts.high, 'high')
  const custom = projectModelListing({ id: 'custom', reasoning_efforts: { high: 'high', ultra: 'long-wire' } })
  assert.deepEqual(custom.warnings, [{ path: 'reasoningEfforts', code: 'CAPABILITY_UNMAPPED' }])
  assert.equal(custom.rawExtensions.reasoning_efforts.ultra, 'long-wire')
})

test('pre-existing native wire spellings are preserved without silently replacing named standard fields', () => {
  const canonical = readModelCapabilities({ input: ['text'], inputModalities: ['image'], reasoning_efforts: { high: 'mine' }, reasoningEfforts: { high: 'native' }, supports_images: true })
  assert.deepEqual(plain(canonical.inputModalities), ['text'])
  assert.deepEqual(plain(canonical.reasoningEfforts), { high: 'mine' })
  assert.deepEqual(plain(canonical.rawExtensions.reasoningEfforts), { high: 'native' })
  assert.equal(readModelCapabilities({ input: ['text'], inputModalities: ['text'] }).inputModalities.length, 1)
  const envelope = { id: 'wire', rawExtensions: { input: ['text', 'image'], reasoning_efforts: { low: 'low' }, inferenceOnlyKey: { flag: false } } }
  const projected = projectModelListing(envelope)
  assert.deepEqual(projected.warnings, [])
  assert.equal(projected.rawExtensions.inferenceOnlyKey.flag, false)
  assert.equal(projected.rawExtensions.id, undefined)
  assert.equal(readModelCapabilities({ rawExtensions: { reasoning: true } }).rawExtensions.reasoning, true)
})

test('capacity aliases accept only positive integers; priority and conflicts are deterministic', () => {
  const canonical = readModelCapabilities({ contextWindow: 0, maxTokens: undefined, max_output_tokens: 32, maxTokens: 64 })
  assert.equal(canonical.contextWindow, undefined)
  assert.equal(canonical.maxTokens, 32)
  assert.equal(canonical.rawExtensions.contextWindow, 0)
  const conflicts = readModelCapabilities({ contextWindow: 64, context_window: 65, maxTokens: 64, max_tokens: 65 })
  assert.equal(conflicts.contextWindow, 64)
  assert.equal(conflicts.maxTokens, 64)
  assert.equal(readModelCapabilities({ nestedContext: { context: 10 } }).contextWindow, undefined)
  assert.equal(readModelCapabilities({ nestedContext: { context: 10 } }).rawExtensions.nestedContext.context, 10)
  for (const invalid of [1.5, -1, '64', false, null, Infinity]) assert.equal(readModelCapabilities({ context_window: invalid }).contextWindow, undefined)
})

test('unknown key inventory accepts arbitrary registered fields and safely clones proto-like keys', () => {
  const custom = JSON.parse('{"id":"unknown","supports_audio":true,"supports_video":false,"supports_tools":false,"supports_tool_call":{"mode":"subset"},"__proto__":{"polluted":true}}')
  const result = readModelCapabilities(custom)
  assert.equal(result.inputModalities, undefined)
  assert.equal(result.reasoningEfforts, undefined)
  assert.strictEqual(result.rawExtensions.supports_audio, true)
  assert.strictEqual(result.rawExtensions.supports_video, false)
  assert.deepEqual(plain(result.rawExtensions.supports_tool_call), { mode: 'subset' })
  assert.equal(Object.getPrototypeOf(result.rawExtensions), null)
  assert.equal({}.polluted, undefined)
  assert.equal(Object.prototype.hasOwnProperty.call(result.rawExtensions, '__proto__'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(result.rawExtensions, 'id'), false)
  const noKeys = { rawExtensions: JSON.parse('{"__proto__":{"enabled":true}}') }
  assert.equal(Object.getPrototypeOf(readModelCapabilities(noKeys).rawExtensions), null)
  assert.equal(readModelCapabilities(noKeys).rawExtensions.enabled, undefined)
})

test('JSON validator rejects accessors, aliases, cycles and platform objects without invoking them', () => {
  let calls = 0
  const getter = { get probe() { calls += 1; return 'should not read' } }
  assert.equal(readModelCapabilityValue(getter).available, false, 'accessor')
  const cyclic = {}; cyclic.self = cyclic
  const key = Symbol('flag')
  assert.equal(readModelCapabilityValue(undefined).available, false)
  assert.equal(readModelCapabilityValue().available, false)
  assert.equal(readModelCapabilityValue(null).available, true)
  assert.equal(readModelCapabilityValue(null).value, null)
  for (const [name, value] of [['getter', getter], ['cyclic', cyclic], ['toJSON', { toJSON() { calls += 1; return { id: 'mutated' } } }], ['date', new Date()], ['map', new Map()], ['symbol-key', { [key]: true }], ['negative-zero', -0], ['nan', NaN], ['infinite', Infinity], ['bigint', 1n], ['function', () => {}]]) {
    assert.equal(readModelCapabilityValue(value).available, false, name)
  }
  assert.equal(readModelCapabilityValue([key]).value[0], null)
  assert.equal(readModelCapabilityValue(new String('wrapped')).available, false)
  assert.equal(calls, 0)
  assert.equal(readModelCapabilities({ rawExtensions: { nested: getter } }).rawExtensions.nested, undefined)
  for (const value of [{}, [], null, true, false, 0, 'text']) {
    assert.equal(readModelCapabilityValue(value).available, true)
  }
  assert.equal(readModelCapabilityValue('a'.repeat(MODEL_CAPABILITY_LIMITS.length + 1)).available, false)
  assert.equal(readModelCapabilityValue({ raw: true }, { nodes: 1 }).available, true)
  assert.equal(readModelCapabilityValue({ outer: { raw: true } }, { nodes: 1 }).available, false)
  assert.equal(readModelCapabilityValue({ raw: true }, { keys: 0 }).available, false)
  assert.equal(readModelCapabilityValue({ nested: getter }, { depth: 1 }).available, false)
  assert.equal(readModelCapabilityValue({ nested: { raw: true } }, { depth: 1 }).available, false)
  const jsonEnvelope = JSON.parse('{"__proto__":{"enabled":true}}')
  assert.equal(readModelCapabilityValue(jsonEnvelope).available, true)
  const normalizedEnvelope = readModelCapabilityValue(jsonEnvelope).value
  assert.equal(normalizedEnvelope.enabled, undefined)
  assert.equal(JSON.stringify(normalizedEnvelope), '{"__proto__":{"enabled":true}}')
  assert.equal(Object.getPrototypeOf(normalizedEnvelope), null)
  assert.deepEqual(Object.keys(normalizedEnvelope), ['__proto__'])
  assert.equal(normalizedEnvelope.enabled, undefined)
  assert.equal(readModelCapabilityValue([jsonEnvelope]).available, true)
})

test('module is Host-neutral and requires neither patched runtime modules nor a live DSH profile', () => {
  const source = readFileSync(new URL('../lib/model-capability-dictionary.js', import.meta.url), 'utf8')
  assert.equal(/\bimport\s/.test(source), false)
  assert.equal(/\b(?:fetch|structuredClone|process|node:fs|registerModelDiscovery|writeFile)\b/.test(source), false)
  assert.equal(projectModelListing({ id: 'projection-only', supports_reasoning: true }).publicModel.reasoningEfforts, undefined)
})