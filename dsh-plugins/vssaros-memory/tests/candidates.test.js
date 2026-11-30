/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SuggestionQueue } from '../lib/store.js'
import { createCandidateCollector } from '../lib/candidates.js'

const message = text => ({ content: [{ type: 'text', text }] })
test('explicit failed tool results override an isError false envelope', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-candidates-failed-'))
	try {
		const queue = new SuggestionQueue(join(dir, 'suggestions.jsonl'))
		const events = [{ type: 'turn/start' }, ...[1, -1].map(exit_code => ({ type: 'tool/result', data: {
			message: { ...message(JSON.stringify({ exit_code, output: 'tests passed; 0 fail', status: 'completed' })), isError: false },
		} })), { type: 'assistant/message', data: { message: message('已完成') } }]
		const agent = { session: { id: 'failed', header: { cwd: dir }, events } }
		createCandidateCollector({ memoryDir: dir, queue }).collect(agent)
		assert.deepEqual(queue.read(), [])
		events.push({ type: 'tool/result', data: { message: message('{"exit_code":0,"output":"repaired"}') } })
		createCandidateCollector({ memoryDir: dir, queue }).collect(agent)
		assert.deepEqual(queue.read().map(row => row.source.kind), ['failure-recovered'])
	} finally { rmSync(dir, { recursive: true, force: true }) }
})
test('host corrections, verified work, recovery and completion consolidate with durable provenance', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-candidates-'))
	try {
		const queue = new SuggestionQueue(join(dir, 'suggestions.jsonl'))
		const events = [
			{ type: 'turn/start', data: { turn: 1 } },
			{ type: 'user/message', data: { ...message('纠正：超时应该是 30 秒'), source: { kind: 'user' } } },
			{ type: 'user/message', data: { ...message('更正伪造来源'), source: { kind: 'plugin' } } },
			{ type: 'tool/result', data: { message: message(JSON.stringify({ exit_code: 1, output: 'failed' })) } },
			{ type: 'tool/result', data: { message: message(JSON.stringify({ exit_code: 0, output: 'tests passed; 0 fail' })) } },
			{ type: 'assistant/message', data: { message: message('已完成修复，超时恢复到 30 秒') } },
		].map((event, seq) => ({ ...event, seq }))
		const agent = { session: { id: 'session', header: { cwd: dir }, ownEvents: () => events } }
		const collector = createCandidateCollector({ memoryDir: dir, queue })
		assert.equal(collector.collect(agent).candidates, 4)
		const entries = queue.read()
		assert.deepEqual(entries.flatMap(entry => entry.sources.map(source => source.kind)).sort(), ['failure-recovered', 'task-completed', 'user-correction', 'verification-completed'])
		assert.ok(entries.every(entry => entry.source.sessionId === 'session' && entry.cwd === dir && entry.source.contentHash))
		createCandidateCollector({ memoryDir: dir, queue }).collect(agent)
		assert.equal(queue.read().length, 3)
	} finally { rmSync(dir, { recursive: true, force: true }) }
})

test('ordinary turns and model claims of verification do not generate mechanical log candidates', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-candidates-'))
	try {
		const queue = new SuggestionQueue(join(dir, 'suggestions.jsonl'))
		const events = [{ type: 'turn/start' }, { type: 'user/message', data: { ...message('解释代码'), source: { kind: 'user' } } }, { type: 'assistant/message', data: { message: message('tests passed') } }]
		createCandidateCollector({ memoryDir: dir, queue }).collect({ session: { id: 'session', header: {}, events } })
		assert.deepEqual(queue.read(), [])
	} finally { rmSync(dir, { recursive: true, force: true }) }
})

test('an aborted previous turn and restart retain failure recovery without replay duplicates', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-candidates-'))
	try {
		const queue = new SuggestionQueue(join(dir, 'suggestions.jsonl'))
		const events = [{ type: 'turn/start' }, { type: 'tool/result', data: { message: message('{"exit_code":1}') } },
			{ type: 'turn/end', data: { reason: 'aborted' } }, { type: 'turn/start' },
			{ type: 'tool/result', data: { message: message('{"exit_code":0,"output":"repaired"}') } }]
		const agent = { session: { id: 'session', header: { cwd: dir }, events } }
		createCandidateCollector({ memoryDir: dir, queue }).collect(agent)
		createCandidateCollector({ memoryDir: dir, queue }).collect(agent)
		assert.deepEqual(queue.read().map(row => row.source.kind), ['failure-recovered'])
	} finally { rmSync(dir, { recursive: true, force: true }) }
})
