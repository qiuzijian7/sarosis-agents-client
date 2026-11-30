/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, ArchiveStore } from '../lib/store.js'
import { createMemoryRepository, humanMemoryContext, hostMemoryContext } from '../lib/repository.js'
import { SuggestionQueue } from '../lib/store.js'
import { enqueueMemoryMutation, approveSuggestions } from '../lib/review.js'

function fixture(work) {
	const dir = mkdtempSync(join(tmpdir(), 'memory-repository-'))
	const raw = new MemoryStore(dir, { entryDatePrefix: false })
	const archive = new ArchiveStore(dir)
	const store = createMemoryRepository(raw, archive, { getRuntime: () => ({ keyWriteMode: 'direct' }) })
	const agent = { id: 'session', session: { id: 'session', header: { cwd: dir } } }
	try { return work({ dir, raw, archive, store, agent }) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('committed cleanup failures never undo a durable transaction', () => fixture(({ dir, raw, archive }) => {
	const store = createMemoryRepository(raw, archive, { fault: phase => { if (phase === 'committed') throw new Error('cleanup failed') } })
	const result = store.add('memory', 'durable', undefined, { operationId: 'durable-op' })
	assert.equal(result.ok, true)
	assert.deepEqual(store.entriesOf('memory'), ['durable'])
	assert.equal(store.add('memory', 'durable', undefined, { operationId: 'durable-op' }).replayed, true)
}))

test('queued replacements apply the observed revision and stale approval preserves the whole batch', () => fixture(({ dir, store, agent }) => {
	const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
	store.add('key', 'timeout 10', agent)
	enqueueMemoryMutation(queue, store, 'replace', { match: 'timeout 10', content: 'timeout 30' }, agent)
	approveSuggestions(store, null, queue, [1], agent)
	assert.deepEqual(store.entriesOf('key', agent), ['timeout 30'])
	assert.equal(queue.read().length, 0)
	enqueueMemoryMutation(queue, store, 'remove', { match: 'timeout 30' }, agent)
	queue.mutate(rows => rows.push({ target: 'memory', content: 'must not partially commit', cwd: dir }))
	store.replace('key', 'timeout 30', 'timeout 60', agent)
	approveSuggestions(store, null, queue, [1, 2], agent)
	assert.deepEqual({ key: store.entriesOf('key', agent), memory: store.entriesOf('memory'), remaining: queue.read().length }, { key: ['timeout 60'], memory: [], remaining: 2 })
}))

test('batch failures restore every track and accurately report zero applied', () => fixture(({ store, agent }) => {
	store.add('memory', 'initial', agent)
	const result = store.transaction([
		{ action: 'add', target: 'memory', args: ['new fact'] },
		{ action: 'add', target: 'user', args: ['new user fact'] },
		{ action: 'replace', target: 'user', args: ['missing', 'replacement'] },
	], { agent })
	assert.deepEqual({ ok: result.ok, applied: result.applied, memory: store.entriesOf('memory'), user: store.entriesOf('user') },
		{ ok: false, applied: 0, memory: ['initial'], user: [] })
}))

test('archive returning failure never removes the main entry', () => fixture(({ archive, store, agent }) => {
	store.add('memory', 'original', agent)
	archive.append = () => ({ ok: false })
	const result = store.archiveEntry('memory', 'original', agent)
	assert.deepEqual({ code: result.code, entries: store.entriesOf('memory') }, { code: 'ARCHIVE_FAILED', entries: ['original'] })
}))

test('stable identities, revision preconditions and operation replay', () => fixture(({ store, agent }) => {
	const added = store.add('memory', 'original', agent, { operationId: 'one' })
	const first = store.recordsOf('memory')[0]
	assert.equal(first.id, added.entryId)
	assert.equal(store.add('memory', 'original', agent, { operationId: 'one' }).replayed, true)
	const changed = store.replace('memory', 'original', 'updated', agent, { entryId: first.id, expectedRevision: 1 })
	assert.equal(changed.entryId, first.id)
	assert.equal(changed.revision, 2)
	assert.equal(store.replace('memory', 'updated', 'stale overwrite', agent, { entryId: first.id, expectedRevision: 1 }).code, 'REVISION_CONFLICT')
	assert.deepEqual(store.entriesOf('memory'), ['updated'])
}))

test('pinned human facts reject model edits and fabricated human contexts', () => fixture(({ store, agent }) => {
	store.add('user', 'human rule', agent, humanMemoryContext(agent, { pinned: true }))
	assert.equal(store.replace('user', 'human rule', 'model rule', agent).code, 'PINNED_MEMORY')
	assert.equal(store.replace('user', 'human rule', 'forged rule', agent, { actor: 'human' }).code, 'PINNED_MEMORY')
	assert.equal(store.replace('user', 'human rule', 'human update', agent, humanMemoryContext(agent)).ok, true)
}))

test('subagent KEY replacement, removal and archive share the same gate', () => fixture(({ store, agent }) => {
	store.add('key', 'project rule', agent)
	const child = { ...agent, session: { ...agent.session, header: { ...agent.session.header, origin: 'subagent' } } }
	for (const action of ['replace', 'remove', 'archiveEntry']) {
		const result = store.transaction([{ action, target: 'key', args: action === 'replace' ? ['project rule', 'changed'] : ['project rule'] }], { agent: child })
		assert.equal(result.code, 'APPROVAL_REQUIRED')
	}
	assert.deepEqual(store.entriesOf('key', agent), ['project rule'])
}))

test('durable facts deduplicate independent of program dates', () => fixture(({ store, agent }) => {
	store.add('memory', '[2026-11-27] same fact', agent)
	assert.equal(store.add('memory', '[2026-11-28] same fact', agent).duplicate, true)
	assert.equal(store.entriesOf('memory').length, 1)
}))

test('successful return without persisted content fails readback and rolls back', () => fixture(({ raw, store }) => {
	raw.add = () => ({ ok: true })
	assert.deepEqual({ result: store.add('memory', 'lost').code, entries: store.entriesOf('memory') }, { result: 'READBACK_FAILED', entries: [] })
}))

test('host bulk imports cannot bypass human pins', () => fixture(({ store, agent }) => {
	store.add('memory', 'fixed', agent, humanMemoryContext(agent, { pinned: true }))
	assert.equal(store.write('memory', ['replacement'], agent, hostMemoryContext(agent)).code, 'PINNED_MEMORY')
}))

test('archiving and promoting preserve the stable identity, revision and human pin', () => fixture(({ store, agent }) => {
	const added = store.add('memory', 'fixed', agent, humanMemoryContext(agent, { pinned: true }))
	store.archiveEntry('memory', 'fixed', agent, humanMemoryContext(agent))
	const promoted = store.promoteEntry('memory', 'fixed', 'fixed', agent, humanMemoryContext(agent))
	assert.equal(promoted.entryId, added.entryId)
	const record = store.recordsOf('memory', agent)[0]
  assert.deepEqual({ id: record.id, revision: record.revision, pinned: record.pinned }, { id: added.entryId, revision: 3, pinned: true })
}))

test('a killed process is recovered before any subsequent reader or writer', () => fixture(({ dir, store, agent }) => {
	store.add('memory', 'original', agent)
	const repositoryUrl = new URL('../lib/repository.js', import.meta.url).href
	const storeUrl = new URL('../lib/store.js', import.meta.url).href
	const script = `import { MemoryStore, ArchiveStore } from ${JSON.stringify(storeUrl)}; import { createMemoryRepository } from ${JSON.stringify(repositoryUrl)};
	const dir = process.argv[1]; const raw = new MemoryStore(dir, { entryDatePrefix: false });
	const store = createMemoryRepository(raw, new ArchiveStore(dir), { fault: (phase) => { if (phase === 'applied') process.kill(process.pid, 'SIGKILL') } });
	store.transaction([{ action: 'add', target: 'memory', args: ['interrupted'] }, { action: 'add', target: 'user', args: ['also interrupted'] }]);`
	const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, dir])
	assert.notEqual(child.status, 0)
	assert.deepEqual({ memory: store.entriesOf('memory'), user: store.entriesOf('user') }, { memory: ['original'], user: [] })
	assert.equal(store.add('memory', 'after recovery').ok, true)
}))

test('independent processes serialize writes without losing entries', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-concurrent-'))
	const repositoryUrl = new URL('../lib/repository.js', import.meta.url).href
	const storeUrl = new URL('../lib/store.js', import.meta.url).href
	const script = `import { MemoryStore, ArchiveStore } from ${JSON.stringify(storeUrl)}; import { createMemoryRepository } from ${JSON.stringify(repositoryUrl)};
	const store = createMemoryRepository(new MemoryStore(process.argv[1], { entryDatePrefix: false }), new ArchiveStore(process.argv[1]));
	for(let i=0;i<8;i++) { if (!store.add('memory', process.argv[2] + ':' + i).ok) process.exit(2) }`
	try {
		await Promise.all(['one', 'two'].map(name => new Promise((resolve, reject) => {
			const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir, name], { windowsHide: true })
			child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error('writer failed: ' + code)))
		})))
		const store = createMemoryRepository(new MemoryStore(dir), new ArchiveStore(dir))
		assert.equal(store.entriesOf('memory').length, 16)
	} finally { rmSync(dir, { recursive: true, force: true }) }
})
