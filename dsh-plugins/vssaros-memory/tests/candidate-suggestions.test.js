/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveStore, MemoryStore, SuggestionQueue } from '../lib/store.js'
import { createMemoryRepository } from '../lib/repository.js'
import { approveSuggestions, enqueueMemoryMutation, reviewCommand } from '../lib/review.js'
import { TodoStore } from '../lib/todo.js'
import { getLocale, setLocale } from '../lib/i18n.js'

function fixture(work) {
  const dir = mkdtempSync(join(tmpdir(), 'memory-candidate-suggestions-'))
  const archive = new ArchiveStore(dir)
  const store = createMemoryRepository(new MemoryStore(dir, { entryDatePrefix: false }), archive)
  const queue = new SuggestionQueue(join(dir, 'SUGGESTIONS.jsonl'))
  const todoStore = new TodoStore(dir)
  const agent = { id: 'session', session: { id: 'session', header: { cwd: dir } } }
  const legacy = { target: 'key', content: 'Found 111 matches', candidateId: 'host-event', cwd: dir }
  const locale = getLocale()
  try {
    setLocale('en')
    queue.append(legacy)
    return work({ dir, archive, store, queue, todoStore, agent, legacy,
      command: reviewCommand({ commandName: 'memory_review' }, store, todoStore, archive, queue) })
  } finally {
    setLocale(locale)
    rmSync(dir, { recursive: true, force: true })
  }
}

test('CLI list and individual operations retain evidence and use original queue indices', () => fixture(({ command, queue, store, archive, agent, legacy }) => {
  queue.append({ target: 'user', content: 'User fact' })
  const list = command.handler({ rawInput: 'list', agent })
  assert.ok(list.text.includes('2. [user] User fact') && !list.text.includes(legacy.content))
  for (const op of ['approve', 'archive', 'reject']) {
    command.handler({ rawInput: `${op} 1`, agent })
    assert.deepEqual(queue.read(), [legacy, { target: 'user', content: 'User fact' }])
  }
  command.handler({ rawInput: 'approve 2', agent })
  assert.deepEqual({ user: store.entriesOf('user'), key: store.entriesOf('key', agent),
    archive: archive.entriesOf('key', agent.session.header.cwd), queue: queue.read() },
  { user: ['User fact'], key: [], archive: [], queue: [legacy] })
  assert.equal(command.handler({ rawInput: 'list', agent }).text, 'No memory suggestions are pending confirmation.')
}))

for (const op of ['approve-all', 'reject-all']) {
  test(`CLI ${op} processes only pending facts`, () => fixture(({ command, queue, store, agent, legacy }) => {
    queue.append({ target: 'memory', content: 'Durable fact' })
    command.handler({ rawInput: op, agent })
    const repeated = command.handler({ rawInput: op, agent })
    assert.deepEqual({ queue: queue.read(), key: store.entriesOf('key', agent), memory: store.entriesOf('memory') },
      { queue: [legacy], key: [], memory: op === 'approve-all' ? ['Durable fact'] : [] })
    assert.ok(!repeated.text.includes(legacy.content))
  }))
}

test('shared approval excludes evidence from transactions even with edits and target overrides', () => fixture(({ queue, store, todoStore, agent, legacy }) => {
  queue.append({ target: 'memory', content: 'Durable fact' })
  const report = approveSuggestions(store, todoStore, queue, [1, 2], agent,
    new Map([[1, 'Do not write evidence'], [2, 'Edited fact']]), new Map([[1, 'user']]))
  assert.deepEqual({ remaining: report.remaining, queue: queue.read(), key: store.entriesOf('key', agent),
    user: store.entriesOf('user'), memory: store.entriesOf('memory') },
  { remaining: 0, queue: [legacy], key: [], user: [], memory: ['Edited fact'] })
}))

test('queued mutations never reuse legacy evidence signatures', () => fixture(({ queue, store, agent }) => {
  store.add('key', 'Original fact', agent)
  enqueueMemoryMutation(queue, store, 'replace', { match: 'Original fact', content: 'Updated fact' }, agent)
  queue.mutate(entries => { entries[1].candidateId = 'legacy-mutation' })
  const legacy = queue.read()
  enqueueMemoryMutation(queue, store, 'replace', { match: 'Original fact', content: 'Updated fact' }, agent)
  assert.deepEqual(queue.read().slice(0, 2), legacy)
  const report = approveSuggestions(store, null, queue, [1, 2, 3], agent)
  assert.deepEqual({ remaining: report.remaining, queue: queue.read(), key: store.entriesOf('key', agent) },
    { remaining: 0, queue: legacy, key: ['Updated fact'] })
}))
