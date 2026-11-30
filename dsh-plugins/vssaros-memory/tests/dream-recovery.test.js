/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runDream } from '../lib/dream/orchestrator.js'
import { readState, beginRun, finishRun, writeState } from '../lib/dream/state.js'
import { createLlmRoles, callModelOnce } from '../lib/dream/roles.js'
import { exportSessions, exportableOf } from '../lib/transcript/export.js'
import { renderTranscript } from '../lib/transcript/render.js'

async function fixture(work) {
	const dir = mkdtempSync(join(tmpdir(), 'dream-recovery-'))
	try { await work(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const proposal = { op: 'add', target: 'key', content: '项目约定', evidence: { file: 'a.txt', at: 4 } }

test('failed Dream retries only unfinished sessions and advances checkpoints after complete success', async () => fixture(async dir => {
	const stateFile = join(dir, 'state.json')
	const files = ['a', 'b'].map(name => ({ name: name + '.txt', size: 10, sourceContext: { sessionId: name, digest: name, cwd: join(dir, name) } }))
	const calls = { a: 0, b: 0 }
	let failing = true
	const options = { files, outDir: dir, stateFile, retries: 1,
		analyze: async file => { const name = file.name[0]; calls[name]++; if (name === 'b' && failing) throw new Error('temporary'); return { proposals: [] } },
		organize: async () => ({ proposals: [proposal], factsBefore: [], factsAfter: [] }), refute: async proposals => ({ verdicts: proposals.map(() => ({ keep: true })) }) }
	assert.equal((await runDream(options)).ok, false)
	assert.equal(readState(stateFile).sessions, undefined)
	failing = false
	const result = await runDream(options)
	assert.deepEqual(calls, { a: 1, b: 3 })
	assert.equal(result.proposals[0].sourceContext.cwd, join(dir, 'a'))
	assert.deepEqual(Object.keys(readState(stateFile).sessions).sort(), ['a', 'b'])
}))

test('dead Dream lease is recoverable and a living lease cannot be stolen', async () => fixture(async dir => {
	const stateFile = join(dir, 'state.json')
	writeState(stateFile, { running: true, pid: 2147483647, run_id: 'dead', runs: [] })
	const begun = beginRun(stateFile)
	assert.equal(begun.ok, true)
	assert.equal(begun.state.recoveredRun, 'dead')
	assert.equal(beginRun(stateFile).reason, 'already-running')
	finishRun(stateFile, { ok: false, runId: begun.runId })
	assert.equal(readState(stateFile).running, false)
}))

test('all LLM roles and retries share one total reservation budget', async () => {
	let calls = 0
	const llm = { async *stream() { calls++; yield { type: 'text-delta', text: '{"proposals":[],"summary":"ok"}' } } }
	const roles = createLlmRoles({ llm, budget: { maxTokens: 9000, maxTurns: 1 }, readFile: async () => 'transcript', maxTokens: 32 })
	await roles.analyze({ name: 'a.txt', path: 'a' })
	await assert.rejects(() => roles.organize([]), /budget/)
	assert.equal(calls, 1)
})

test('a stream that ignores abort still returns a timed out call', async () => {
	let signal
	const llm = { async *stream(options) { signal = options.signal; await new Promise(() => {}) } }
	const result = await callModelOnce({ llm, system: 'system', prompt: 'prompt', timeoutMs: 20 })
	assert.equal(result.ok, false)
	assert.equal(result.reason, 'dream-call-timeout')
	assert.equal(signal.aborted, true)
})

test('real host event shape exports completed sessions and content fingerprints skip unchanged sessions', async () => fixture(async dir => {
	const events = [{ type: 'session/create', data: { header: { cwd: join(dir, 'project'), agentPreset: 'vssaros-shared' } } },
		{ type: 'plugin:vssaros/bot-identity', ignorable: true, data: { presetId: 'vssaros-shared', botId: 'Writer.Bot' } }, { type: 'turn/start' },
		{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '真实用户' }] } },
		{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '任务结论' }] } } }, { type: 'turn/end' }]
	assert.equal(exportableOf(events).ok, true)
	assert.match(renderTranscript(events), /USER:\n真实用户/)
	const sessionDir = join(dir, 'sessions', 'a')
	mkdirSync(sessionDir, { recursive: true })
	writeFileSync(join(sessionDir, 'session.v4.jsonl.zstd'), events.map(event => JSON.stringify(event)).join('\n'))
	const options = { dshHome: dir, outDir: join(dir, 'out'), until: Date.now() + 1000, decode: async buffer => buffer.toString() }
	const first = await exportSessions(options)
	assert.equal(first.files[0].sourceContext.cwd, join(dir, 'project'))
	assert.equal(first.files[0].sourceContext.botIdentity.botId, 'Writer.Bot')
	const checkpoints = { a: { digest: first.files[0].sourceContext.digest, version: first.files[0].sourceContext.checkpointVersion } }
	const second = await exportSessions({ ...options, checkpoints })
	assert.deepEqual(second.files, [])
	assert.equal((await exportSessions({ ...options, checkpoints, checkpointVersion: 'new-model-and-prompts' })).files.length, 1)
	assert.equal(exportableOf(events.slice(0, -1)).ok, false)
}))

test('analyzer checkpoints invalidate on prompt, model and content changes', async () => fixture(async dir => {
	const path = join(dir, 'a.txt')
	writeFileSync(path, 'first content')
	let calls = 0
	const options = { files: [{ name: 'a.txt', path, size: 13 }], outDir: dir, stateFile: join(dir, 'state.json'),
		analyze: async () => { calls++; return { proposals: [] } }, organize: async () => ({ proposals: [], factsBefore: [], factsAfter: [] }),
		refute: async () => ({ verdicts: [] }), promptVersion: 'p1', models: { analyzer: 'm1' } }
	for (const opts of [options, options, { ...options, promptVersion: 'p2' }, { ...options, models: { analyzer: 'm2' } }]) assert.equal((await runDream(opts)).ok, true)
	assert.equal(calls, 3)
	writeFileSync(path, 'changed content')
	assert.equal((await runDream(options)).ok, true)
	assert.equal(calls, 4)
}))
