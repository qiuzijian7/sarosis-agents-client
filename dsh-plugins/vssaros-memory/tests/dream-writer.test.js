/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, ArchiveStore } from '../lib/store.js'
import { createMemoryRepository, humanMemoryContext } from '../lib/repository.js'
import { applyProposals, INJECTED_TARGETS } from '../lib/dream/writer.js'
import { bindDreamProposal } from '../lib/dream/index.js'

const p = (op, target, content, match) => ({ op, target, content, match, evidence: { file: 'session.txt', at: 1 } })
function fixture(work) {
	const dir = mkdtempSync(join(tmpdir(), 'dream-transaction-'))
	const raw = new MemoryStore(dir, { entryDatePrefix: false })
	const archive = new ArchiveStore(dir)
	const store = createMemoryRepository(raw, archive, { getRuntime: () => ({ keyWriteMode: 'direct' }) })
	const agent = { session: { id: 'session', header: { cwd: dir } } }
	try { work({ dir, raw, store, archive, agent }) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('injected tracks remain explicit and dry run never writes', () => fixture(({ store, agent }) => {
	const result = applyProposals({ store, agent, proposals: [p('add', 'memory', 'fact')] })
	assert.deepEqual({ targets: [...INJECTED_TARGETS], ok: result.ok, applied: result.applied, entries: store.entriesOf('memory') }, { targets: ['memory', 'user', 'key', 'bot'], ok: true, applied: 0, entries: [] })
}))
test('Dream commits across tracks and retains replacement originals', () => fixture(({ store, archive, agent, dir }) => {
	store.add('memory', 'old', agent)
	const result = applyProposals({ store, archive, agent, runDir: join(dir, 'run'), apply: true, proposals: [p('replace', 'memory', 'new', 'old'), p('add', 'user', 'profile')] })
	assert.deepEqual({ ok: result.ok, applied: result.applied, memory: store.entriesOf('memory'), user: store.entriesOf('user'), archive: archive.entriesOf('memory') }, { ok: true, applied: 2, memory: ['new'], user: ['profile'], archive: ['old'] })
	assert.ok(result.snapshots.every(existsSync))
}))
test('later Dream failure rolls back every earlier mutation', () => fixture(({ store, archive, agent }) => {
	const result = applyProposals({ store, archive, agent, apply: true, proposals: [p('add', 'memory', 'fact'), p('replace', 'user', 'changed', 'missing')] })
	assert.deepEqual({ ok: result.ok, applied: result.applied, entries: store.entriesOf('memory') }, { ok: false, applied: 0, entries: [] })
}))
test('Dream rejects archive failure and false successful storage writes', () => fixture(({ store, raw, archive, agent }) => {
	store.add('memory', 'fact', agent)
	archive.append = () => ({ ok: false })
	assert.equal(applyProposals({ store, archive, agent, apply: true, proposals: [p('archive', 'memory', undefined, 'fact')] }).reason, 'ARCHIVE_FAILED')
	raw.add = () => ({ ok: true })
	assert.equal(applyProposals({ store, agent, apply: true, proposals: [p('add', 'user', 'missing')] }).reason, 'READBACK_FAILED')
	assert.deepEqual(store.entriesOf('memory'), ['fact'])
}))
test('Dream obeys pins, operation replay and source project routing', () => fixture(({ store, agent, dir }) => {
	store.add('memory', 'pinned', agent, humanMemoryContext(agent, { pinned: true }))
	assert.equal(applyProposals({ store, agent, apply: true, proposals: [p('replace', 'memory', 'model edit', 'pinned')] }).reason, 'PINNED_MEMORY')
	const sourceAgent = { session: { id: 'source', header: { cwd: join(dir, 'source') } } }
	const proposal = { ...p('add', 'key', 'source project fact'), sourceContext: { cwd: sourceAgent.session.header.cwd, sessionId: 'source' } }
	const options = { store, agent, apply: true, operationId: 'same-run', proposals: [proposal] }
	assert.equal(applyProposals(options).ok, true)
	assert.equal(applyProposals(options).ok, true)
	assert.deepEqual({ source: store.entriesOf('key', sourceAgent), current: store.entriesOf('key', agent) }, { source: ['source project fact'], current: [] })
}))

test('Dream cannot manufacture human authority from serialized context', () => fixture(({ store, agent }) => {
	store.add('memory', 'pinned', agent, humanMemoryContext(agent, { pinned: true }))
	const result = applyProposals({ store, agent, apply: true, context: { actor: 'human' }, proposals: [p('replace', 'memory', 'forged', 'pinned')] })
	assert.equal(result.reason, 'PINNED_MEMORY')
}))

test('shared Bot proposals route through the recorded source identity', () => fixture(({ store, agent }) => {
	const sourceContext = { cwd: agent.session.header.cwd, sessionId: 'source-bot', agentPreset: 'vssaros-shared', botIdentity: { presetId: 'vssaros-shared', botId: 'Writer.Bot' } }
	const result = applyProposals({ store, agent, apply: true, proposals: [{ ...p('add', 'bot', 'writer verified experience'), sourceContext }] })
	assert.equal(result.ok, true)
	const sourceAgent = { session: { id: 'source-bot', header: sourceContext } }
	assert.deepEqual(store.entriesOf('bot', sourceAgent), ['writer verified experience'])
	assert.equal(store.locate('bot', { session: { header: { agentPreset: 'vssaros-shared', cwd: sourceContext.cwd } } }), undefined)
}))

test('Dream review binds the observed revision and rejects edits made before approval', () => fixture(({ store, agent }) => {
	const added = store.add('memory', 'initial fact', agent)
	const proposal = bindDreamProposal(store, p('replace', 'memory', 'dream replacement', 'initial fact'))
	assert.equal(proposal.entryId, added.entryId)
	assert.equal(proposal.expectedRevision, 1)
	store.replace('memory', 'initial fact', 'human correction', agent, humanMemoryContext(agent))
	const result = applyProposals({ store, agent, apply: true, context: humanMemoryContext(agent), proposals: [proposal] })
	assert.equal(result.reason, 'REVISION_CONFLICT')
	assert.deepEqual(store.entriesOf('memory'), ['human correction'])
}))
