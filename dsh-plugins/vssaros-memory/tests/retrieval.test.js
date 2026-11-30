/* Copyright (c) Sarosis. Licensed under the MIT License. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore, ArchiveStore } from '../lib/store.js'
import { createMemoryRepository, hostMemoryContext } from '../lib/repository.js'
import { termsOf, searchMemory, readMemorySource, boundMemorySections, tokenUpperBound } from '../lib/retrieval.js'
import { renderSnapshot, resolveConfig } from '../lib/index.js'

test('Chinese full text search handles compound queries, scoped project facts and replacement invalidation', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-search-'))
	try {
		const store = createMemoryRepository(new MemoryStore(dir, { entryDatePrefix: false }), new ArchiveStore(dir))
		const a = { session: { header: { cwd: join(dir, 'a') } } }
		const b = { session: { header: { cwd: join(dir, 'b') } } }
		store.add('key', '写入事务失败时必须回滚全部记忆轨', a)
		store.add('key', '数据库连接超时使用指数退避重试', a)
		store.add('key', '写入事务在另一个项目使用完全不同规则', b)
		const found = searchMemory(store, a, { query: '事务 回滚' })
		assert.equal(found.matches.length, 1)
		assert.match(found.matches[0].snippet, /回滚全部/)
		const source = readMemorySource(store, 'key', found.matches[0].entryId, a)
		assert.equal(source.revision, 1)
		assert.equal(readMemorySource(store, 'key', found.matches[0].entryId, b).ok, false)
		store.replace('key', '回滚全部', '当前写入采用提交前校验', a)
		assert.equal(searchMemory(store, a, { query: '回滚' }).matches.length, 0)
		assert.equal(readMemorySource(store, 'key', found.matches[0].entryId, a).revision, 2)
	} finally { rmSync(dir, { recursive: true, force: true }) }
})

test('four track aggregate allocation and oversized first entries stay within the hard bound', () => {
	const sections = ['全局\n' + 'x'.repeat(80000), '用户\n' + '用'.repeat(20000), '项目\n项目约定', 'Bot\nBot约定']
	const bounded = boundMemorySections(sections, 256).join('\n\n')
	assert.ok(tokenUpperBound(bounded) <= 256)
	assert.match(bounded, /项目/)
	assert.match(bounded, /Bot/)
	const dir = mkdtempSync(join(tmpdir(), 'memory-snapshot-budget-'))
	try {
		const store = new MemoryStore(dir, { entryDatePrefix: false })
		store.write('memory', ['x'.repeat(80000)])
		store.write('user', ['用'.repeat(20000)])
		const snapshot = renderSnapshot(resolveConfig({ memoryDir: dir, memoryInjectionTokenBudget: 256, perTurnKeyWrites: false, perTurnProjectWrites: false, perTurnDailyWrites: false }), store)
		assert.ok(snapshot.length < 2000)
		assert.ok(snapshot.includes('xxx'))
	} finally { rmSync(dir, { recursive: true, force: true }) }
})

test('branch filtered source readback refuses an entry from another branch', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-source-branch-'))
	try {
		const store = createMemoryRepository(new MemoryStore(dir, { entryDatePrefix: false }), new ArchiveStore(dir))
		const agent = { session: { header: { cwd: join(dir, 'project') } } }
		const added = store.add('key', 'branch specific deployment rule', agent)
		store.setEntryBranches('key', 'branch specific deployment rule', ['release'], agent)
		assert.equal(readMemorySource(store, 'key', added.entryId, agent, 4096, 'main').ok, false)
		assert.equal(readMemorySource(store, 'key', added.entryId, agent, 4096, 'release').ok, true)
		assert.deepEqual(searchMemory(store, agent, { query: 'deployment', branch: 'main' }).matches, [])
	} finally { rmSync(dir, { recursive: true, force: true }) }
})

test('source readback uses host evidence and independently bounds long content', () => {
	const dir = mkdtempSync(join(tmpdir(), 'memory-source-'))
	try {
		const store = createMemoryRepository(new MemoryStore(dir, { entryDatePrefix: false }), new ArchiveStore(dir))
		const evidence = { sessionId: 's1', seq: 4, excerpt: '原始用户纠正'.repeat(400), extra: 'x'.repeat(50000) }
		const added = store.add('memory', 'record', {}, hostMemoryContext({}, { kind: 'verification', evidence }))
		const result = readMemorySource(store, 'memory', added.entryId, {}, 16)
		assert.equal(result.source.evidence.seq, 4)
		assert.ok(tokenUpperBound(result.sourceExcerpt) <= 16)
		assert.ok(tokenUpperBound(result.content + result.sourceExcerpt) <= 16)
		assert.equal(result.source.evidence.extra, undefined)
		assert.ok(termsOf('中文全文检索 BM25').includes('全文'))
	} finally { rmSync(dir, { recursive: true, force: true }) }
})
