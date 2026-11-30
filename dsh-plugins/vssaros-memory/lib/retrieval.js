/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { createHash } from 'node:crypto'
import { parseEntryBranches } from './store.js'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const caches = new WeakMap()

/** Chinese words plus overlapping bigrams keep compound names and partial queries searchable. */
export function termsOf(text) {
	const normalized = String(text).normalize('NFKC').toLowerCase()
	const terms = [...segmenter.segment(normalized)].filter(part => part.isWordLike).map(part => part.segment)
	for (const run of normalized.matchAll(/[\p{Script=Han}]+/gu)) {
		for (let index = 0; index < run[0].length - 1; index++) terms.push(run[0].slice(index, index + 2))
	}
	return terms
}

/** UTF-8 bytes are a conservative upper bound for byte-based model tokenizer counts. */
export const tokenUpperBound = text => Buffer.byteLength(String(text), 'utf8')

export function truncateToBudget(text, budget) {
	let result = ''
	let used = 0
	for (const char of String(text)) {
		const cost = tokenUpperBound(char)
		if (used + cost > budget) break
		result += char; used += cost
	}
	return result
}

/** Expose bounded source coordinates; full host evidence stays in the repository. */
function sourceCoordinates(source) {
	if (!source) return null
	const keys = ['actor', 'kind', 'sessionId', 'cwd', 'seq', 'contentHash', 'digest', 'mtimeMs', 'agentPreset']
	const fieldsOf = value => Object.fromEntries(keys.filter(key => typeof value?.[key] === 'string' || typeof value?.[key] === 'number')
		.map(key => [key, typeof value[key] === 'string' ? truncateToBudget(value[key], 256) : value[key]]))
	return { ...fieldsOf(source), ...(source.evidence ? { evidence: fieldsOf(source.evidence) } : {}) }
}

/** Round-robin allocation prevents an oversized global track from starving project facts. */
export function boundMemorySections(sections, budget = 8192) {
	const limit = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 8192
	const lines = sections.map(section => section.split('\n'))
	const selected = sections.map(() => [])
	let remaining = limit
	const shares = sections.map(() => Math.floor(limit / Math.max(1, sections.length)))
	for (let row = 0; lines.some(list => row < list.length); row++) {
		for (let index = 0; index < lines.length; index++) {
			if (!lines[index][row] || remaining <= 1 || shares[index] <= 1) continue
			const prefix = selected[index].length ? '\n' : selected.some(list => list.length) ? '\n\n' : ''
			const line = truncateToBudget(lines[index][row], Math.max(0, Math.min(remaining, shares[index]) - tokenUpperBound(prefix)))
			if (!line) continue
			selected[index].push(line)
			remaining -= tokenUpperBound(prefix + line)
			shares[index] -= tokenUpperBound(prefix + line)
		}
	}
	return selected.filter(list => list.length).map(list => list.join('\n'))
}

function buildIndex(rows) {
	const inverted = new Map()
	let totalLength = 0
	const docs = rows.map((row, index) => {
		const terms = termsOf(row.content)
		totalLength += terms.length
		const counts = new Map()
		for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1)
		for (const [term, count] of counts) {
			if (!inverted.has(term)) inverted.set(term, [])
			inverted.get(term).push([index, count])
		}
		return { ...row, length: terms.length }
	})
	return { docs, inverted, average: totalLength / Math.max(1, rows.length) }
}

/** Scope is resolved by the store; never scan another project's memory directories. */
export function searchMemory(store, agent, { query, tracks = ['memory', 'user', 'key', 'bot'], limit = 10, budget = 4096, branch } = {}) {
	const start = performance.now()
	const allowed = new Set(['memory', 'user', 'key', 'bot', 'project', 'daily'])
	const rows = []
	for (const track of tracks) {
		if (!allowed.has(track)) continue
		if (['key', 'project'].includes(track) && !agent?.session?.header?.cwd) continue
		if (track === 'bot' && !store.locate('bot', agent)) continue
		for (const row of store.recordsOf(track, agent)) {
			if (['superseded', 'archived', 'rejected'].includes(row.status)) continue
			const scope = track === 'key' ? parseEntryBranches(row.content) : null
			if (branch && scope && !scope.includes(branch)) continue
			rows.push({ ...row, track })
		}
	}
	const signature = createHash('sha256').update(JSON.stringify(rows.map(row => [row.id, row.revision, row.contentHash, row.track]))).digest('hex')
	let cache = caches.get(store)
	if (cache?.signature !== signature) {
		cache = { signature, ...buildIndex(rows) }; caches.set(store, cache)
	}
	const scores = new Map()
	for (const term of new Set(termsOf(query ?? ''))) {
		const hits = cache.inverted.get(term) ?? []
		const idf = Math.log(1 + (rows.length - hits.length + 0.5) / (hits.length + 0.5))
		for (const [index, frequency] of hits) {
			const doc = cache.docs[index]
			const score = idf * frequency * 2.2 / (frequency + 1.2 * (0.25 + 0.75 * doc.length / Math.max(1, cache.average)))
			scores.set(index, (scores.get(index) ?? 0) + score)
		}
	}
	const ranked = [...scores].map(([index, score]) => ({ ...cache.docs[index], score })).sort((a, b) => b.score - a.score || Number(b.pinned) - Number(a.pinned) || a.id.localeCompare(b.id))
	const matches = []
	let remaining = Math.max(0, Math.min(32768, budget))
	for (const row of ranked.slice(0, Math.max(1, Math.min(100, limit)))) {
		const snippet = truncateToBudget(row.content, Math.min(remaining, 1200))
		if (!snippet) break
		remaining -= tokenUpperBound(snippet)
		matches.push({ entryId: row.id, revision: row.revision, track: row.track, score: row.score, pinned: row.pinned, snippet, source: sourceCoordinates(row.source) })
	}
	return { matches, tokens: matches.reduce((sum, row) => sum + tokenUpperBound(row.snippet), 0), latencyMs: performance.now() - start, total: rows.length }
}

/** Readback only accepts an ID from the current scoped repository, never an arbitrary path. */
export function readMemorySource(store, track, entryId, agent, budget = 4096, branch) {
	if (!['memory', 'user', 'key', 'project', 'daily', 'bot'].includes(track)) return { ok: false, code: 'INVALID_TRACK', message: 'Invalid memory track' }
	const row = store.recordsOf(track, agent).find(row => row.id === entryId)
	const scope = row && track === 'key' ? parseEntryBranches(row.content) : null
	if (!row || ['archived', 'rejected', 'superseded'].includes(row.status) || branch && scope && !scope.includes(branch)) return { ok: false, code: 'ENTRY_MISSING', message: 'Memory entry no longer exists in this scope' }
	const limit = Number.isFinite(budget) ? Math.max(0, Math.min(32768, Math.floor(budget))) : 4096
	const excerpt = String(row.source?.excerpt ?? '')
	const content = truncateToBudget(row.content, excerpt ? Math.floor(limit * 0.75) : limit)
	const sourceExcerpt = truncateToBudget(excerpt, limit - tokenUpperBound(content))
	return { ok: true, message: 'Memory source loaded', entryId: row.id, revision: row.revision,
		content, source: sourceCoordinates(row.source), pinned: row.pinned, sourceExcerpt,
		tokens: tokenUpperBound(content + sourceExcerpt), truncated: content !== row.content || sourceExcerpt !== excerpt }
}
