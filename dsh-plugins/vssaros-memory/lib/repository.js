/* Copyright (c) Sarosis. Licensed under the MIT License. */
/** One mutation boundary for tools, human edits, Bot writes and curation. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, openSync, fsyncSync, closeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { withLock, normalizeForMatch, splitEntryHead } from './store.js'
import { redactText } from './transcript/redact.js'

const MUTATIONS = new Set(['add', 'replace', 'remove', 'removeExact', 'updateEntryContent', 'setEntryBranches', 'setEntryDshOnly', 'write', 'archiveEntry', 'pinEntry', 'promoteEntry'])
const READS = new Set(['entriesOf', 'readRaw', 'query', 'peek', 'peekExact', 'charsOf'])
const PROTECTED = new Set(['memory', 'user', 'key', 'bot'])
const digest = text => createHash('sha256').update(String(text)).digest('hex')
const json = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
const bytes = file => existsSync(file) ? readFileSync(file).toString('base64') : null
const trusted = new WeakSet()

/** Authority is passed in process, never deserialized from a model or request body. */
export function humanMemoryContext(agent, options = {}) {
	const context = { ...options, actor: 'human', agent }
	trusted.add(context)
	return context
}

/** Trusted host observations retain the session identity but grant no human authority. */
export function hostMemoryContext(agent, options = {}) {
	const context = { ...options, actor: 'host', agent }
	trusted.add(context)
	return context
}

/** Attach scoped provenance while preserving only authority granted in process. */
export function scopedMemoryContext(context, agent, options = {}) {
	return trusted.has(context) && context.actor === 'human' ? humanMemoryContext(agent, options) : hostMemoryContext(agent, options)
}

function atomic(file, content) {
	mkdirSync(dirname(file), { recursive: true })
	const tmp = `${file}.tmp.${process.pid}.${randomUUID()}`
	const fd = openSync(tmp, 'wx')
	try { writeFileSync(fd, content); fsyncSync(fd) } finally { closeSync(fd) }
	try {
		for (let attempt = 0; ; attempt++) {
			try { renameSync(tmp, file); break } catch (error) {
				if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
			}
		}
	} finally { rmSync(tmp, { force: true }) }
}

function restore(file, before) {
	if (before === null) rmSync(file, { force: true })
	else atomic(file, Buffer.from(before, 'base64'))
}

function lockAll(dirs, work, index = 0) {
	return index === dirs.length ? work() : withLock(dirs[index], () => lockAll(dirs, work, index + 1))
}

function contentKey(entry, target) {
	const text = splitEntryHead(entry, target).body
	return normalizeForMatch(text).replace(/^\[\d{4}-\d{2}-\d{2}[^\]]*\]\s*/, '').replace(/\s+/g, ' ').trim()
}

function originOf(agent, context) {
	const events = agent?.session?.ownEvents?.() ?? agent?.session?.events ?? []
	const last = [...events].reverse().find(event => event?.type === 'user/message')
	return {
		actor: trusted.has(context) ? context.actor : 'model',
		sessionId: agent?.session?.id ?? agent?.id ?? null,
		cwd: agent?.session?.header?.cwd ?? null,
		seq: Number.isInteger(last?.seq) ? last.seq : null,
		contentHash: last ? digest(JSON.stringify(last.data ?? last)) : null,
		excerpt: last ? redactText(typeof last.data?.content === 'string' ? last.data.content : (Array.isArray(last.data?.content) ? last.data.content : []).filter(block => block?.type === 'text').map(block => block.text).join('\n')).text.slice(0, 1600) : '',
		kind: trusted.has(context) ? String(context.kind ?? 'manual') : 'tool',
		...(trusted.has(context) && context.evidence ? { evidence: context.evidence, excerpt: context.evidence.excerpt ?? '' } : {}),
	}
}

/** Wrap the existing file store without changing its on-disk entry format. */
export function createMemoryRepository(raw, archive, { getRuntime = () => ({}), fault = () => {} } = {}) {
	mkdirSync(raw.dir, { recursive: true })
	const canonical = file => process.platform === 'win32' ? file.toLowerCase() : file
	const root = realpathSync.native(resolve(raw.dir))
	const journalDir = join(root, '.transactions')
	const operationsFile = join(root, '.operations.json')
	const metadataFile = (target, agent) => `${raw.pathOf(target, agent)}.meta.json`
	const archiveMetadataFile = (target, agent) => `${archive.fileOf(target, agent?.session?.header?.cwd)}.meta.json`
	const safePath = file => {
		const value = resolve(file)
		let ancestor = value
		while (!existsSync(ancestor)) ancestor = dirname(ancestor)
		const physical = canonical(realpathSync.native(ancestor))
		const base = canonical(root)
		if (physical !== base && !physical.startsWith(base + '\\') && !physical.startsWith(base + '/')) throw new Error('memory transaction path escapes its root')
		return value
	}

	function recover() {
		if (!existsSync(journalDir)) return
		for (const name of readdirSync(journalDir).filter(name => name.endsWith('.json')).sort()) {
			const file = join(journalDir, name)
			const journal = json(file)
			if (!journal || !Array.isArray(journal.files)) throw new Error('memory transaction journal is unreadable')
			if (journal.state !== 'committed') {
				const files = journal.files.map(item => ({ ...item, path: safePath(item.path) }))
				lockAll([...new Set(files.map(item => dirname(item.path)))].sort(), () => {
					for (const item of files) restore(item.path, item.before)
				})
			}
			rmSync(file)
		}
	}

	function records(target, agent) {
		const file = raw.pathOf(target, agent)
		const entries = raw.entriesOf(target, agent)
		const old = json(metadataFile(target, agent))?.entries ?? []
		const byHash = new Map()
		for (const row of old) {
			if (!byHash.has(row.contentHash)) byHash.set(row.contentHash, [])
			byHash.get(row.contentHash).push(row)
		}
		const used = new Set()
		return entries.map((entry, index) => {
			const hash = digest(entry)
			const found = byHash.get(hash)?.find(item => !used.has(item.id))
			const row = found ?? { id: digest(`${file}\n${hash}\n${index}`).slice(0, 32), revision: 1, pinned: false, source: { actor: 'legacy', kind: 'import', cwd: agent?.session?.header?.cwd ?? null }, status: 'confirmed' }
			used.add(row.id)
			return { ...row, contentHash: hash, content: entry }
		})
	}

	function targetEntry(op, agent) {
		const rows = records(op.target, agent)
		if (op.entryId) return rows.find(row => row.id === op.entryId)
		const match = String(op.args?.[0] ?? '')
		const exact = ['removeExact', 'updateEntryContent', 'setEntryBranches', 'setEntryDshOnly', 'pinEntry'].includes(op.action) || op.exact
		const hits = rows.filter(row => exact ? normalizeForMatch(row.content) === normalizeForMatch(match) : row.content.includes(match))
		return hits.length === 1 ? hits[0] : null
	}

	function applyBatch(operations, options = {}) {
		const operationId = String(options.operationId ?? randomUUID())
		if (!operationId || operationId.length > 160) return { ok: false, message: 'Invalid operation id', code: 'INVALID_OPERATION' }
		return withLock(root, () => {
			recover()
			const history = json(operationsFile) ?? {}
			const fingerprint = digest(JSON.stringify(operations.map(op => ({ action: op.action, target: op.target, args: op.args, entryId: op.entryId, expectedRevision: op.expectedRevision, identity: { sessionId: (op.agent ?? options.agent)?.session?.id ?? null, cwd: (op.agent ?? options.agent)?.session?.header?.cwd ?? null, actor: originOf(op.agent ?? options.agent, op.context ?? options.context).actor } }))))
			if (history[operationId]) {
				if (history[operationId].fingerprint !== fingerprint) return { ok: false, message: 'Operation id was already used for a different mutation', code: 'OPERATION_CONFLICT', operationId }
				return { ...history[operationId].result, replayed: true }
			}
			const prepared = operations.map(op => {
				const agent = op.agent ?? options.agent
				const context = op.context ?? options.context
				const file = safePath(raw.pathOf(op.target, agent))
				return { ...op, agent, context, file }
			})
			const paths = new Set([operationsFile])
			const historyFile = join(root, '.history', `${randomUUID()}.json`)
			paths.add(historyFile)
			for (const op of prepared) {
				paths.add(op.file); paths.add(metadataFile(op.target, op.agent))
				if (op.action === 'archiveEntry' || op.action === 'promoteEntry' || (op.action === 'replace' && options.preserveOriginal && ['memory', 'user', 'key'].includes(op.target))) {
					if (!archive) return { ok: false, message: 'Archive service unavailable', code: 'ARCHIVE_UNAVAILABLE', operationId }
					paths.add(safePath(archive.fileOf(op.target, op.agent?.session?.header?.cwd)))
					paths.add(safePath(archiveMetadataFile(op.target, op.agent)))
				}
			}
			const dirs = [...new Set([...paths].map(dirname))].filter(dir => dir !== root).sort()
			return lockAll(dirs, () => {
				const before = [...paths].map(path => ({ path, before: bytes(path) }))
				const journalFile = join(journalDir, `${randomUUID()}.json`)
				atomic(journalFile, JSON.stringify({ state: 'prepared', operationId, files: before }))
				fault('prepared', { journalFile })
				const results = []
				let committedResult
				const notifications = []
				const onWrite = raw.onWrite
				raw.onWrite = (...args) => notifications.push(args)
				try {
					for (const op of prepared) {
						if (!MUTATIONS.has(op.action)) throw Object.assign(new Error('Unknown memory mutation'), { code: 'INVALID_OPERATION' })
						const source = originOf(op.agent, op.context)
						const human = source.actor === 'human'
						const subagent = op.agent?.session?.header?.origin === 'subagent'
						const runtime = getRuntime()
						if (!human && subagent && PROTECTED.has(op.target)) throw Object.assign(new Error('Subagent persistent writes require confirmation'), { code: 'APPROVAL_REQUIRED' })
						if (!human && op.target === 'key' && runtime.keyWriteMode === 'queue') throw Object.assign(new Error('Project key mutations require confirmation'), { code: 'APPROVAL_REQUIRED' })
						if (op.action === 'write' && !trusted.has(op.context)) throw Object.assign(new Error('Whole-track writes require host authority'), { code: 'APPROVAL_REQUIRED' })
						const oldRows = records(op.target, op.agent)
						const matched = ['add', 'write', 'promoteEntry'].includes(op.action) ? null : targetEntry(op, op.agent)
						if (op.action === 'write' && !human && oldRows.some(row => row.pinned && !(op.args?.[0] ?? []).includes(row.content))) throw Object.assign(new Error('Whole-track write would change human pinned memory'), { code: 'PINNED_MEMORY' })
						if (matched?.pinned && !human) throw Object.assign(new Error('Human pinned memory cannot be changed by a model'), { code: 'PINNED_MEMORY' })
						if (op.expectedRevision !== undefined && (!matched || matched.revision !== op.expectedRevision)) throw Object.assign(new Error('Memory revision has changed; reload before writing'), { code: 'REVISION_CONFLICT' })
						if (op.entryId && !matched) throw Object.assign(new Error('Memory entry no longer exists'), { code: 'ENTRY_MISSING' })
						if (op.entryId) op.args = [matched.content, ...(op.args ?? []).slice(1)]
						let result
						let promoted
						if (op.action === 'add' && PROTECTED.has(op.target)) {
							const duplicate = oldRows.find(row => contentKey(row.content, op.target) === contentKey(op.args[0], op.target))
							if (duplicate) { results.push({ ok: true, duplicate: true, target: op.target, message: 'Memory already exists', entryId: duplicate.id, revision: duplicate.revision }); continue }
						}
						if (op.action === 'pinEntry') {
							if (!human || !matched) throw Object.assign(new Error('Pinning requires a human and an existing entry'), { code: 'APPROVAL_REQUIRED' })
							result = { ok: true, message: 'Memory pin updated' }
						} else if (op.action === 'promoteEntry') {
							if (!human) throw Object.assign(new Error('Archive promotion requires human authority'), { code: 'APPROVAL_REQUIRED' })
							const cwd = op.agent?.session?.header?.cwd
							const original = archive.entriesOf(op.target, cwd).find(entry => normalizeForMatch(entry) === normalizeForMatch(op.args[0]))
							if (!original) throw Object.assign(new Error('Archive entry missing'), { code: 'ENTRY_MISSING' })
							promoted = json(archiveMetadataFile(op.target, op.agent))?.entries?.find(row => row.contentHash === digest(original))
							result = raw.add(op.target, op.args[1] ?? original, op.agent)
							if (!result?.ok) throw new Error(result?.message ?? 'Promotion failed')
							const removal = archive.removeExact(op.target, original, cwd)
							if (!removal?.ok || archive.entriesOf(op.target, cwd).includes(original)) throw Object.assign(new Error('Archive promotion removal failed'), { code: 'ARCHIVE_FAILED' })
							const archivedRows = (json(archiveMetadataFile(op.target, op.agent))?.entries ?? []).filter(row => row.contentHash !== digest(original))
							atomic(archiveMetadataFile(op.target, op.agent), JSON.stringify({ version: 1, entries: archivedRows }))
						} else if (op.action === 'archiveEntry') {
							if (!matched) throw Object.assign(new Error('Archive entry does not uniquely match'), { code: 'ENTRY_MISSING' })
							const archived = archive.append(op.target, matched.content, op.agent?.session?.header?.cwd)
							if (!archived?.ok || !archive.entriesOf(op.target, op.agent?.session?.header?.cwd).includes(matched.content)) throw Object.assign(new Error('Archive write or readback failed'), { code: 'ARCHIVE_FAILED' })
							const archivedRows = json(archiveMetadataFile(op.target, op.agent))?.entries ?? []
							archivedRows.push({ ...matched, revision: matched.revision + 1, status: 'archived' })
							atomic(archiveMetadataFile(op.target, op.agent), JSON.stringify({ version: 1, entries: archivedRows }))
							result = raw.removeExact(op.target, matched.content, op.agent)
						} else {
							if (matched && options.preserveOriginal && op.action === 'replace' && ['memory', 'user', 'key'].includes(op.target)) {
								const archived = archive.append(op.target, matched.content, op.agent?.session?.header?.cwd)
								if (!archived?.ok || !archive.entriesOf(op.target, op.agent?.session?.header?.cwd).includes(matched.content)) throw Object.assign(new Error('Archive write or readback failed'), { code: 'ARCHIVE_FAILED' })
							}
							result = raw[op.action](op.target, ...(op.args ?? []), op.agent)
							if (op.action === 'write') result = { ok: true, message: 'Memory track imported' }
						}
						if (!result?.ok) throw Object.assign(new Error(result?.message ?? 'Memory write failed'), { code: result?.code ?? 'WRITE_FAILED' })
						const nextEntries = raw.entriesOf(op.target, op.agent)
						const deleting = ['remove', 'removeExact', 'archiveEntry'].includes(op.action)
						const expectedCount = oldRows.length + (['add', 'promoteEntry'].includes(op.action) ? result.duplicate ? 0 : 1 : deleting ? -1 : 0)
						if (op.action === 'write' ? JSON.stringify(nextEntries) !== JSON.stringify(op.args[0]) : nextEntries.length !== expectedCount || oldRows.some(row => row.id !== matched?.id && !nextEntries.includes(row.content)) || (deleting && nextEntries.includes(matched?.content)) || (op.action === 'add' && !nextEntries.some(entry => contentKey(entry, op.target) === contentKey(op.args[0], op.target))) || (op.action === 'replace' && !nextEntries.some(entry => contentKey(entry, op.target) === contentKey(op.args[1], op.target)))) throw Object.assign(new Error('Memory write readback failed'), { code: 'READBACK_FAILED' })
						const oldByHash = new Map(oldRows.map(row => [row.contentHash, row]))
						const matchedIndex = matched ? oldRows.findIndex(row => row.id === matched.id) : -1
						const nextRows = nextEntries.map((entry, index) => {
							const hash = digest(entry)
							let prior = oldByHash.get(hash)
							if (!prior && promoted && index === nextEntries.length - 1) prior = promoted
							if (!prior && matched && index === matchedIndex && !['remove', 'removeExact', 'archiveEntry'].includes(op.action)) prior = matched
							const changed = !prior || prior.contentHash !== hash
							return { ...(prior ?? {}), id: prior?.id ?? randomUUID(), contentHash: hash,
								revision: prior ? prior.revision + (changed || op.action === 'promoteEntry' && prior.id === promoted?.id || op.action === 'pinEntry' && prior.id === matched.id ? 1 : 0) : 1,
								pinned: op.action === 'pinEntry' && prior?.id === matched.id ? op.args[1] === true : prior?.pinned ?? (human && op.context?.pinned === true),
								source: changed ? source : prior.source, previousSources: changed && prior ? [...(prior.previousSources ?? []), prior.source] : prior?.previousSources ?? [], status: op.action === 'promoteEntry' ? 'confirmed' : changed ? human ? 'confirmed' : 'candidate' : prior.status,
								updatedAt: changed ? new Date().toISOString() : prior.updatedAt }
						})
						atomic(metadataFile(op.target, op.agent), JSON.stringify({ version: 1, entries: nextRows.map(({ content, ...row }) => row) }))
						fault('applied', { target: op.target, count: results.length + 1 })
						const changed = nextRows.find(row => !oldRows.some(old => old.id === row.id && old.revision === row.revision))
						results.push({ ...result, ...(changed ? { entryId: changed.id, revision: changed.revision } : {}), operationId })
					}
					const result = { ok: true, applied: results.filter(result => !result.duplicate).length, results: results.map(({ entries, removed, ...outcome }) => outcome), operationId, message: 'Memory transaction committed' }
					history[operationId] = { fingerprint, result }
					atomic(operationsFile, JSON.stringify(history))
					atomic(historyFile, JSON.stringify({ operationId, at: new Date().toISOString(), files: before.filter(item => item.path !== historyFile && item.path !== operationsFile), operations: prepared.map(op => ({ action: op.action, target: op.target, source: originOf(op.agent, op.context) })) }))
					atomic(journalFile, JSON.stringify({ state: 'committed', operationId, files: before }))
					committedResult = result
					fault('committed', { journalFile })
					rmSync(journalFile)
					raw.onWrite = onWrite
					for (const args of notifications) { try { onWrite?.(...args) } catch { /* commit is already durable */ } }
					return result
				} catch (error) {
					if (committedResult) {
						for (const args of notifications) { try { onWrite?.(...args) } catch { /* durable commit */ } }
						return { ...committedResult, cleanupPending: true }
					}
					try { for (const item of before) restore(item.path, item.before); rmSync(journalFile) } catch (restoreError) {
						return { ok: false, applied: 0, operationId, code: 'RECOVERY_REQUIRED', message: restoreError.message }
					}
					return { ok: false, applied: 0, operationId, code: error.code ?? 'WRITE_FAILED', message: error.message }
				} finally { raw.onWrite = onWrite }
			})
		})
	}

	return new Proxy(raw, {
		get(target, key) {
			if (key === 'transaction') return (operations, options) => { try { return applyBatch(operations, options) } catch (error) { return { ok: false, applied: 0, code: 'WRITE_FAILED', message: error.message } } }
			if (key === 'recordsOf') return (track, agent) => withLock(root, () => { recover(); return records(track, agent) })
			if (key === 'snapshotOf') return (track, agent) => withLock(root, () => { recover(); return { ...raw.readRaw(track, agent), records: records(track, agent) } })
			if (key === 'recoverTransactions') return () => withLock(root, recover)
			if (MUTATIONS.has(key)) return (track, ...args) => {
				const count = { add: 1, replace: 2, remove: 1, removeExact: 1, updateEntryContent: 2, setEntryBranches: 2, setEntryDshOnly: 2, write: 1, archiveEntry: 1, pinEntry: 2, promoteEntry: 2 }[key]
				const agent = args[count]
				const context = args[count + 1]
				let result
				try { result = applyBatch([{ action: key, target: track, args: args.slice(0, count), agent, context, expectedRevision: context?.expectedRevision, entryId: context?.entryId }], { operationId: context?.operationId }) } catch (error) { return { ok: false, applied: 0, code: 'WRITE_FAILED', message: error.message } }
				return result.ok ? { ...result.results[0], operationId: result.operationId, ...(result.replayed ? { replayed: true } : {}), ...(result.cleanupPending ? { cleanupPending: true } : {}) } : result
			}
			if (READS.has(key)) return (...args) => withLock(root, () => { recover(); return target[key](...args) })
			const value = target[key]
			return typeof value === 'function' ? value.bind(target) : value
		},
	})
}
