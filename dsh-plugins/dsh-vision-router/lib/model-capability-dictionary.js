/** Open provider metadata with a narrow, optional mapping to DSH's standard model fields. */

export const MODEL_CAPABILITY_KEYS = Object.freeze({
  input: ['input', 'input_modalities', 'inputModalities'],
  reasoning: ['reasoning_efforts', 'reasoningEfforts'],
  image: ['supports_images', 'supports_vision', 'supports_image', 'supportsImages', 'supportsVision'],
  reasoningHint: ['reasoning', 'supports_reasoning', 'supportsReasoning'],
  contextWindow: ['contextWindow', 'context_window', 'context_length', 'max_input_tokens'],
  maxTokens: ['maxOutputTokens', 'max_output_tokens', 'maxTokens', 'max_tokens'],
})
export const MODEL_CAPABILITY_ALIASES = MODEL_CAPABILITY_KEYS
export const MODEL_INPUT_MODALITIES = Object.freeze(['text', 'image'])
export const MODEL_REASONING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export const MODEL_CAPABILITY_LIMITS = Object.freeze({ depth: 8, nodes: 512, keys: 128, length: 16384, entries: 256 })

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const unsafe = (key) => key === '__proto__' || key === 'constructor' || key === 'prototype'
const empty = () => Object.create(null)
const clone = (value) => Array.isArray(value) ? value.map(clone) : isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)])) : value
const put = (target, key, value) => Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
const warn = (diagnostics, path, code) => diagnostics.push(Object.freeze({ path, code }))

/** Copy ordinary JSON data only: reject accessors, cycles, class instances and missing values. */
export function readModelCapabilityValue(value, limits = {}) {
  const max = { ...MODEL_CAPABILITY_LIMITS, ...limits }
  const diagnostics = []
  let rejected = false
  const seen = new WeakSet()
  let nodes = 0
  function copy(item, path, depth) {
    if (typeof item === 'string') return item.length <= max.length && !item.includes('\u0000') ? item : undefined
    if (typeof item === 'boolean' || item === null) return item
    if (typeof item === 'number') return Number.isFinite(item) && !Object.is(item, -0) ? item : undefined
    if (typeof item !== 'object' || item === null) {
      if (depth === 1) rejected = true
      return undefined
    }
    if (seen.has(item) || depth > max.depth || nodes >= max.nodes) { rejected = true; warn(diagnostics, path, 'VALUE_LIMIT'); return undefined }
    const isArray = Array.isArray(item)
    const proto = Object.getPrototypeOf(item)
    if (proto !== Object.prototype && !(proto === null && !own(item, '__proto__')) && !(proto === Array.prototype && isArray && !own(item, 'toJSON'))) { rejected = true; return undefined }
    if (own(item, 'toJSON') && typeof item.toJSON === 'function') return undefined
    const keys = isArray ? Array.from({ length: item.length }, (_, index) => String(index)) : Object.keys(item).sort()
    if (!isArray && Object.getOwnPropertySymbols(item).some((key) => Object.getOwnPropertyDescriptor(item, key)?.enumerable)) return undefined
    if (isArray && Object.getOwnPropertySymbols(item).some((key) => { const descriptor = Object.getOwnPropertyDescriptor(item, key); return descriptor?.enumerable || descriptor?.writable || descriptor?.configurable })) return undefined
    if (keys.some((key) => { const descriptor = Object.getOwnPropertyDescriptor(item, key); return !descriptor?.enumerable || descriptor.get !== undefined || descriptor.set !== undefined })) return undefined
    if ((isArray ? item.length : keys.length) > max.entries) { rejected = true; return undefined }
    seen.add(item)
    nodes += 1
    depth += 1
    if (isArray) return item.map((entry, index) => {
      const child = copy(entry, `${path}[${index}]`, depth)
      if (child !== undefined) return child
      warn(diagnostics, `${path}[${index}]`, own(item, index) ? 'VALUE_NOT_JSON' : 'VALUE_MISSING')
      return null
    })
    const result = empty()
    for (const key of keys.slice(0, max.keys)) {
      const child = copy(item[key], `${path}.${key}`, depth)
      if (child === undefined) warn(diagnostics, `${path}.${key}`, 'VALUE_NOT_JSON')
      else put(result, key, child)
    }
    if (keys.length > max.keys) { rejected = true; warn(diagnostics, path, 'VALUE_LIMIT') }
    return result
  }
  const result = copy(value, '$', 1)
  return { available: result !== undefined && !rejected, value: result, warnings: diagnostics }
}

function safeValue(raw, max) {
  if (raw === null || raw === undefined) return raw
  const read = readModelCapabilityValue(raw, max)
  return read.available && read.warnings.length === 0 ? read.value : undefined
}

/** Raw metadata is authoritative when supplied; only kinded wire fields are preserved from the legacy view. */
function inventory(raw, max) {
  const result = empty()
  if (!isRecord(raw)) return result
  for (const key of Object.keys(raw).sort()) {
    if (key === 'id' || ['rawExtensions', 'rawCapabilities', 'capabilities'].includes(key) || unsafe(key)) continue
    const value = raw[key]
    if (key === 'compat') {
      if (isRecord(value) && Object.keys(value).some((field) => /^(?:reasoning|efforts|thinking(?:LevelMap)?|thinkingFormat|supported)[A-Za-z_]*$/.test(field))) {
        put(result, 'reasoning', safeValue(value.reasoning, max) ?? (typeof value.reasoning === 'string' ? undefined : null))
        for (const effort of [value.efforts, value.thinkingLevelMap]) if (isRecord(effort) && safeValue(effort, max) !== undefined)
          for (const [level, wire] of Object.entries(effort)) if (wire === null || wire === false) put(result, level, wire)
      }
      continue
    }
    const safe = safeValue(value, max)
    if (safe !== undefined) put(result, key, safe)
  }
  return result
}

function readInput(modalities, canonical, diagnostics) {
  if (typeof modalities === 'string') {
    if (MODEL_INPUT_MODALITIES.includes(modalities)) canonical.inputModalities = Object.freeze([modalities])
    else warn(diagnostics, 'inputModalities', 'CAPABILITY_UNMAPPED')
    return
  }
  if (!Array.isArray(modalities)) { warn(diagnostics, 'inputModalities', 'CAPABILITY_INVALID'); return }
  const known = [...new Set(modalities.filter((entry) => MODEL_INPUT_MODALITIES.includes(entry)))]
  if (known.length > 0) canonical.inputModalities = Object.freeze(known)
  if (modalities.some((entry) => !MODEL_INPUT_MODALITIES.includes(entry))) warn(diagnostics, 'inputModalities', 'CAPABILITY_UNMAPPED')
  else if (modalities.length === 0) warn(diagnostics, 'inputModalities', 'CAPABILITY_EMPTY')
}

/** Pure standard projection. All original keys remain available in rawExtensions. */
export function readModelCapabilities(raw, options = {}) {
  const max = { ...MODEL_CAPABILITY_LIMITS, ...options.limits }
  const diagnostics = []
  const source = raw?.rawExtensions ?? raw?.rawCapabilities ?? raw?.capabilities
  const supplied = source === undefined ? undefined : safeValue(source, max)
  const suppliedKeys = supplied ? Object.keys(supplied) : []
  if (source !== undefined && !isRecord(source)) warn(diagnostics, '$', 'CAPABILITY_INVALID')
  const extensions = isRecord(source) ? supplied ?? empty() : inventory(raw, max)
  const canonical = { rawExtensions: extensions }
  const entries = Object.entries(extensions)
  const descriptor = Object.fromEntries(entries)
  for (const [parent, child, alias] of [['limit', 'context', 'context_window'], ['limit', 'output', 'max_output_tokens'], ['top_provider', 'max_completion_tokens', 'max_output_tokens']]) {
    if (isRecord(extensions[parent]) && own(extensions[parent], child) && !own(descriptor, alias)) descriptor[alias] = extensions[parent][child]
    if (own(extensions, parent) && typeof extensions[parent] !== 'object') warn(diagnostics, parent, 'CAPABILITY_INVALID')
  }
  const choose = (aliases) => {
    const present = aliases.filter((key) => descriptor[key] !== undefined)
    if (present.length > 1) warn(diagnostics, aliases[0], 'CAPABILITY_CONFLICT')
    return present.find((key) => !key.includes('.')) ?? present[0]
  }
  const inputKey = choose(MODEL_CAPABILITY_KEYS.input)
  if (inputKey !== undefined && descriptor[inputKey] !== undefined && descriptor[inputKey] !== null) readInput(descriptor[inputKey], canonical, diagnostics)
  else if (inputKey === undefined && MODEL_CAPABILITY_KEYS.image.some((key) => descriptor[key] === true)) canonical.inputModalities = Object.freeze(['text', 'image'])
  if (MODEL_CAPABILITY_KEYS.image.some((key) => descriptor[key] !== undefined && typeof descriptor[key] !== 'boolean')) warn(diagnostics, 'inputModalities', 'CAPABILITY_INVALID')
  const effortsKey = choose(MODEL_CAPABILITY_KEYS.reasoning)
  const efforts = descriptor[effortsKey]
  if (effortsKey !== undefined) {
    if (efforts === false) canonical.reasoningEfforts = false
    else if (isRecord(efforts)) {
      const standard = {}
      for (const level of MODEL_REASONING_LEVELS) {
        if (!own(efforts, level)) continue
        const wire = efforts[level]
        if (wire === undefined || wire === null && level !== 'off') { warn(diagnostics, `reasoningEfforts.${level}`, 'CAPABILITY_UNMAPPED'); continue }
        if ((typeof wire === 'string' && wire.length > 0) || (level === 'off' && wire === null)) standard[level] = wire
        else warn(diagnostics, `reasoningEfforts.${level}`, 'CAPABILITY_INVALID')
      }
      const unknown = Object.keys(efforts).some((level) => !MODEL_REASONING_LEVELS.includes(level))
      if (unknown) warn(diagnostics, 'reasoningEfforts', 'CAPABILITY_UNMAPPED')
      if (!unknown && Object.values(standard).some((value) => value !== null)) canonical.reasoningEfforts = Object.freeze(standard)
      else if (!unknown) warn(diagnostics, 'reasoningEfforts', 'CAPABILITY_INVALID')
    } else warn(diagnostics, 'reasoningEfforts', 'CAPABILITY_INVALID')
  }
  for (const field of ['contextWindow', 'maxTokens']) {
    const key = choose(MODEL_CAPABILITY_KEYS[field])
    if (key === undefined) continue
    const value = descriptor[key]
    if (Number.isSafeInteger(value) && value > 0) canonical[field] = value
    else warn(diagnostics, field, 'CAPABILITY_INVALID')
  }
  if (options.diagnostics) options.diagnostics.push(...diagnostics)
  return canonical
}

/** Legacy camelCase names are aliases, without assumptions about new abilities. */
export function mapCapabilityAliases(raw, options = {}) {
  const canonical = readModelCapabilities(raw, options)
  const mapped = { rawExtensions: clone(canonical.rawExtensions) }
  for (const key of ['inputModalities', 'reasoningEfforts', 'contextWindow', 'maxTokens'])
    if (canonical[key] !== undefined) mapped[key] = clone(canonical[key])
  return mapped
}

export function projectModelListing(raw, options = {}) {
  const diagnostics = []
  const canonical = readModelCapabilities(raw, { ...options, diagnostics })
  const id = raw?.id
  if (typeof id !== 'string' || id.length === 0 || id.length > (options.limits?.length ?? MODEL_CAPABILITY_LIMITS.length)) return { publicModel: undefined, rawExtensions: canonical.rawExtensions, warnings: [{ path: 'id', code: 'MODEL_INVALID' }] }
  const publicModel = { id }
  const label = raw.name ?? raw.displayName ?? raw.display_name
  if (typeof label === 'string' && label.length > 0) publicModel.name = label
  for (const key of ['inputModalities', 'reasoningEfforts', 'contextWindow', 'maxTokens']) if (canonical[key] !== undefined) publicModel[key] = clone(canonical[key])
  return { publicModel, rawExtensions: canonical.rawExtensions, warnings: diagnostics }
}