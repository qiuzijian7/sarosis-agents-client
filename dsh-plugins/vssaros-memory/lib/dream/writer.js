/* Copyright (c) Sarosis. Licensed under the MIT License. */
/** Dream batches share the durable transaction and authority used by interactive writes. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeProposals } from './proposal.js'
import { createMemoryRepository, scopedMemoryContext } from '../repository.js'

export const INJECTED_TARGETS = new Set(['memory', 'user', 'key', 'bot'])
export const snapshotPathOf = (runDir, target) => join(runDir, 'snapshot', target + '.json')

export function applyProposals({ proposals = [], store, archive, agent, runDir, apply = false, context, operationId, now = () => new Date().toISOString() } = {}) {
	const result = { ok: false, dryRun: !apply, applied: 0, skipped: [], preview: [], changes: [], reason: null, snapshots: [] }
	if (!store?.entriesOf) return { ...result, reason: 'no-store' }
	const { accepted, rejected } = normalizeProposals(proposals)
	result.skipped = rejected.map(item => ({ op: item.proposal?.op, reason: item.reason }))
	const selected = accepted.filter(p => {
		if (!['add', 'replace', 'archive'].includes(p.op) || p.target === 'archive') {
			result.skipped.push({ op: p.op, reason: 'unsupported-operation' }); return false
		}
		if (p.op === 'archive' && !['memory', 'user', 'key'].includes(p.target)) {
			result.skipped.push({ op: p.op, reason: 'unsupported-archive-track' }); return false
		}
		return true
	})
	result.preview = selected.map(p => ({ op: p.op, target: p.target, content: p.content ?? null, match: p.match ?? null, evidence: p.evidence }))
	if (!apply) return { ...result, ok: true }
	const repository = store.transaction ? store : store.pathOf ? createMemoryRepository(store, archive) : null
	if (!repository) return { ...result, reason: 'transaction-service-required' }
	const operations = selected.map(p => {
		if (['key', 'project', 'bot'].includes(p.target) && !p.sourceContext?.cwd && !agent?.session?.header?.cwd) throw new Error('Dream project proposal requires a source project')
		const writeAgent = p.sourceContext?.cwd ? { session: { id: p.sourceContext.sessionId, header: { cwd: p.sourceContext.cwd, agentPreset: p.sourceContext.agentPreset, botIdentity: p.sourceContext.botIdentity } } } : agent
		const evidence = { ...(typeof p.evidence === 'object' ? p.evidence : { reference: p.evidence }), ...p.sourceContext }
		const writeContext = scopedMemoryContext(context, writeAgent, { kind: 'dream', evidence })
		return { action: p.op === 'archive' ? 'archiveEntry' : p.op, target: p.target,
			args: p.op === 'add' ? [p.content] : p.op === 'replace' ? [p.match, p.content] : [p.match],
			agent: writeAgent, context: writeContext, entryId: p.entryId, expectedRevision: p.expectedRevision }
	})
	if (runDir) {
		for (const op of operations) {
			const file = snapshotPathOf(runDir, op.target + '-' + operations.indexOf(op))
			mkdirSync(dirname(file), { recursive: true })
			writeFileSync(file, JSON.stringify({ target: op.target, cwd: op.agent?.session?.header?.cwd, before: repository.entriesOf(op.target, op.agent), at: now() }))
			result.snapshots.push(file)
		}
	}
	const outcome = repository.transaction(operations, { context, operationId, preserveOriginal: true })
	return { ...result, ok: outcome.ok, applied: outcome.applied ?? 0, reason: outcome.ok ? null : outcome.code ?? outcome.message,
		operationId: outcome.operationId, changes: outcome.ok ? selected.map(p => ({ op: p.op, target: p.target, match: p.match ?? null, evidence: p.evidence })) : [] }
}
