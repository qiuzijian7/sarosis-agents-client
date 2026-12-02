/* Copyright (c) Sarosis. Licensed under the MIT License. */
/** Candidates are observations from persisted host events, consolidated at turn end. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { SuggestionQueue } from './store.js'
import { redactText } from './transcript/redact.js'
import { truncateToBudget } from './retrieval.js'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const textOf = message => typeof message?.content === 'string' ? message.content : (Array.isArray(message?.content) ? message.content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
const CORRECTION = /(?:纠正|更正|修正|改为|应该是|不是.{0,40}而是|correction|actually|instead of)/i
const VERIFIED = /(?:tests?\s+(?:passed|pass)|\bpass\s+\d+|\b0\s+fail|测试.{0,12}通过|验证.{0,12}通过)/i

export function createCandidateCollector({ memoryDir, queue, promoteToSuggestions = false }) {
	const pending = new SuggestionQueue(join(memoryDir, 'CANDIDATES.jsonl'))
	const cursors = new SuggestionQueue(join(memoryDir, 'CANDIDATE-CURSORS.jsonl'))
	function capture(agent, event, kind, content, index) {
		const source = { actor: 'host', kind, sessionId: agent?.session?.id ?? agent?.id, cwd: agent?.session?.header?.cwd ?? null,
			seq: event.seq ?? index, contentHash: hash(event), excerpt: truncateToBudget(redactText(content).text, 1600) }
		const id = hash([source.sessionId, source.seq, kind, source.contentHash])
		pending.mutate(entries => {
			if (!entries.some(entry => entry.id === id)) entries.push({ id, target: 'observation', content: source.excerpt, source, status: 'pending' })
		})
	}
	function collect(agent) {
		const events = agent?.session?.ownEvents?.() ?? agent?.session?.events ?? []
		const sessionId = agent?.session?.id ?? agent?.id
		if (!sessionId) return { candidates: 0, consolidated: 0 }
		const cursor = cursors.read().find(row => row.sessionId === sessionId)
		let failed = cursor?.failed === true
		let verified = false
		const seenIndex = cursor?.lastEventHash ? events.findLastIndex(event => hash(event) === cursor.lastEventHash) : -1
		for (let index = seenIndex + 1; index < events.length; index++) {
			const event = events[index]
			if (!event || event.type === 'turn/start') { verified = false; continue }
			const message = event.type === 'user/message' ? event.data : event.data?.message
			const text = textOf(message)
			if (event.type === 'user/message' && event.data?.source?.kind === 'user' && CORRECTION.test(text)) capture(agent, event, 'user-correction', text, index)
			if (event.type === 'tool/result') {
				let structured
				try { structured = JSON.parse(text) } catch { /* plain command output */ }
				const error = structured?.exit_code < 0 || structured?.exit_code > 0 || structured?.exitCode < 0 || structured?.exitCode > 0 || structured?.ok === false || message?.isError === true
				const success = !error && (structured?.exit_code === 0 || structured?.exitCode === 0 || structured?.ok === true || message?.isError === false)
				if (error) failed = true
				if (success && VERIFIED.test(text)) {
					verified = true
					capture(agent, event, 'verification-completed', text, index)
				}
				if (failed && success) { capture(agent, event, 'failure-recovered', text, index); failed = false }
				if (success && structured?.status === 'completed') capture(agent, event, 'task-completed', text, index)
			}
			if (event.type === 'assistant/message' && verified && text.trim()) capture(agent, event, 'task-completed', text, index)
		}
		cursors.mutate(rows => {
			const prior = rows.find(row => row.sessionId === sessionId)
			const next = { sessionId, failed, lastEventHash: events.length ? hash(events.at(-1)) : null }
			if (prior) Object.assign(prior, next)
			else rows.push(next)
		})
		return consolidate(agent)
	}
	function consolidate(agent) {
		const sessionId = agent?.session?.id ?? agent?.id
		const group = pending.read().filter(entry => entry.status === 'pending' && entry.source.sessionId === sessionId)
		const byFact = new Map()
		for (const entry of group) {
			const key = hash([entry.target, entry.source.cwd, entry.content.replace(/\s+/g, ' ').trim()])
			const prior = byFact.get(key)
			if (prior) prior.sources.push(entry.source)
			else byFact.set(key, { ...entry, sources: [entry.source] })
		}
		queue.mutate(suggestions => {
			for (const entry of byFact.values()) {
				if (suggestions.some(row => row.candidateId === entry.id)) continue
				if (!promoteToSuggestions) continue // 机械事件默认只留在 CANDIDATES.jsonl 供人工查阅，不进确认队列
				suggestions.push({ target: 'memory', content: entry.content, time: new Date().toISOString(),
					cwd: entry.source.cwd, sessionId, candidateId: entry.id, source: entry.source, sources: entry.sources,
					reason: entry.sources.map(source => source.kind).join(', '), hits: 1 })
			}
		})
		pending.mutate(entries => {
			const ids = new Set(group.map(entry => entry.id))
			for (const entry of entries) if (ids.has(entry.id)) entry.status = 'consolidated'
		})
		return { candidates: group.length, consolidated: byFact.size }
	}
	return { collect, consolidate, pending }
}

export function attachMemoryCandidates(ctx, collector) {
	ctx.effect(() => ctx.on('agent/turn-stopping', payload => {
		try { if (payload?.agent?.session) collector.collect(payload.agent) } catch (error) { console.error('[memory candidates]', error.message) }
	}))
}
