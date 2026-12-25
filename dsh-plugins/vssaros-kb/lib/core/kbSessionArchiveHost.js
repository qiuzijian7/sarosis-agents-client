import { isAbsolute, join } from 'node:path';
import { acquireFileLock, lockFileFor } from '../lock.js';
import { collectArchiveCandidates, collectSessionTranscript } from './kbSessionArchiveCandidates.js';
import { MAX_ARCHIVE_ITEMS, MAX_ARCHIVE_TURN_BYTES, prepareArchiveItem, publishArchiveItem, sessionIngestEnvelopeOf } from './kbSessionArchiveWriter.js';

export const ARCHIVE_RECORD = 'plugin:vssaros/session-archive';
export const ARCHIVE_PROJECTION = 'vssaros-session-archive';
const safeReasons = new Set(['invalid-path', 'outside-workspace', 'unsupported-format', 'file-limit', 'not-a-file', 'source-changed', 'invalid-source', 'unsafe-target', 'missing-target', 'original-conflict', 'note-name-conflict', 'ENOENT', 'item-limit', 'queue-limit', 'archive-unavailable']);
const skippedReasons = new Set(['invalid-path', 'outside-workspace', 'unsupported-format', 'file-limit', 'not-a-file', 'invalid-source', 'item-limit']);
const validTurn = value => Number.isSafeInteger(value) && value >= 0;
const rootSession = header => header?.origin === undefined && !!header;
const scopedPath = value => typeof value === 'string' && value.startsWith('知识库列表/') && !value.includes('\\') && value.split('/').every(p => p && p !== '.' && p !== '..') && value.endsWith('.md');

export function archiveProjection() {
	return {
		key: ARCHIVE_PROJECTION, stateVersion: 1, stateSchema: { parse: value => value }, init: () => ({}),
		apply(state, event) {
			if (event?.type !== ARCHIVE_RECORD || event.ignorable !== true || !validTurn(event.data?.turn) || !Array.isArray(event.data.items)) { return state; }
			const items = event.data.items.slice(0, MAX_ARCHIVE_ITEMS + 1).flatMap(item => {
				if (item?.status === 'archived' && scopedPath(item.note) && typeof item.vaultId === 'string') { return [{ status: item.status, note: item.note, vaultId: item.vaultId, ...(item.indexPending ? { indexPending: true } : {}) }]; }
				if (item?.status === 'skipped' || item?.status === 'failed') { return [{ status: item.status, reason: safeReasons.has(item.reason) ? item.reason : 'archive-unavailable' }]; }
				return [];
			});
			if (!items.length) { return state; }
			return Object.fromEntries(Object.entries({ ...state, [event.data.turn]: items }).slice(-128));
		}, wire: { viewSchema: { parse: value => value }, view: state => state },
	};
}

function failedItem(error, allowSkip = false) {
	const reason = [error?.code, error?.message].find(value => safeReasons.has(value)) ?? 'archive-unavailable';
	return { status: allowSkip && skippedReasons.has(reason) ? 'skipped' : 'failed', reason };
}

/** Single lifecycle observer; the notification itself never waits for filesystem or vault work. */
export function installSessionArchiveHost(ctx, { archiveState, resolveVault, refreshDerived = async () => {}, enqueueIngest = null, python, report = async () => {}, log = () => {} }) {
	const sessions = ctx.get('sessions');
	const persistence = ctx.get('sessionPersistence');
	const seenStarts = new WeakMap();
	const lifecycleAbort = new AbortController();
	let active = true;
	let intake = Promise.resolve();
	let next = Promise.resolve();
	let scheduled = 0;
	const schedule = task => {
		next = next.then(async () => { if (active) { await task(); } }).catch(() => log('archive-unavailable'));
	};
	async function readWindow(entry, live) {
		const collect = async (header, read) => {
			const events = await read(entry.from, entry.to + 1);
			// Read only metadata from the bounded prefix of this exact session; never replay old turns.
			const min = Math.max(0, entry.from - 16384);
			let directory = min === 0 ? header.cwd ?? null : null;
			for (let to = entry.from; to > min;) {
				const from = Math.max(min, to - 512);
				const latest = (await read(from, to)).findLast(event => event.type === 'workspace-root/change');
				if (latest) {
					directory = latest.data?.environment === undefined ? latest.data?.cwd ?? null : null;
					break;
				}
				to = from;
			}
			return { header, events, directory };
		};
		if (live) { return collect(live.header, (from, to) => live.readEvents(from, to)); }
		if (!persistence) { return; }
		const handle = await persistence.open(entry.sessionId, 'read', { signal: lifecycleAbort.signal });
		try { return await collect(handle.header, async (from, to) => (await handle.read(from, to - from, { signal: lifecycleAbort.signal })).events); }
		finally { await handle.close(); }
	}
	async function archive(entry, captured) {
		const live = sessions?.get?.(entry.sessionId);
		let current;
		try { current = captured ?? await readWindow(entry, live); } catch { log('archive-unavailable'); return; }
		if (!current || !active) { return; }
		const { header, events, directory } = current;
		if (!rootSession(header) || events[0]?.seq !== entry.from || events.at(-1)?.seq !== entry.to) { await archiveState.finish(entry); return; }
		const candidates = collectArchiveCandidates({ turn: entry.turn, events, directory });
		const items = [];
		// ★ P0-4 双轨归档：既有「交付物 → 知识库列表/会话交付」笔记轨一行不改，
		//   另把「原始轮次 + 交付物原件引用」投给统一幂等异步入库队列（数据源/raw/）。
		const published = [];
		const seen = new Set();
		let remainingBytes = MAX_ARCHIVE_TURN_BYTES;
		// Include the explicit chat draft when the current turn also contains many files.
		candidates.sort((a, b) => Number(b.kind === 'text') - Number(a.kind === 'text'));
		for (const candidate of candidates.slice(0, MAX_ARCHIVE_ITEMS)) {
			if (!active) { return; }
			let prepared;
			try { prepared = await prepareArchiveItem({ ...entry, workspace: candidate.directory }, candidate, { remainingBytes, python }); }
			catch (error) { items.push(failedItem(error, true)); continue; }
			if (seen.has(prepared.key)) { continue; }
			seen.add(prepared.key);
			remainingBytes -= prepared.original?.bytes.length ?? 0;
			try {
				const result = await archiveState.withCurrent(entry.revision, async (settings, fingerprint) => {
					if (!active) { return; }
					const vaultRoot = await resolveVault(settings.vaultId);
					if (typeof vaultRoot !== 'string' || !isAbsolute(vaultRoot)) { throw new Error('missing-target'); }
					const release = await acquireFileLock(lockFileFor(vaultRoot), { label: '会话产物自动入库', signal: lifecycleAbort.signal });
					try {
						if (!active) { return; }
						return { ...await publishArchiveItem({ vaultRoot, category: settings.category, fingerprint }, prepared), vaultId: settings.vaultId, vaultRoot };
					} finally { await release(); }
				});
				if (!result) { return; }
				let indexPending = false;
				try {
					const release = await acquireFileLock(lockFileFor(result.vaultRoot), { label: '会话归档索引', signal: lifecycleAbort.signal });
					try {
						const resultIndex = await refreshDerived(result.vaultRoot, [join(result.vaultRoot, result.note)]);
						indexPending = !!(resultIndex?.error || resultIndex?.kernel?.error);
					} finally { await release(); }
				} catch { indexPending = true; }
				items.push({ status: 'archived', note: result.note, vaultId: result.vaultId, ...(indexPending ? { indexPending: true } : {}) });
				published.push({ result, prepared });
			} catch (error) { items.push(failedItem(error)); }
		}
		if (candidates.length > MAX_ARCHIVE_ITEMS) { items.push({ status: 'skipped', reason: 'item-limit' }); }
		/* ★ P0-4：投递统一入库信封（只追加、幂等、异步、local-only）。
		   普通问答（无交付物）也由 collectSessionTranscript 采到原始轮次 ⇒ 至少投一份。
		   失败只记日志，绝不阻断既有会话交付流程。 */
		const transcript = enqueueIngest ? collectSessionTranscript({ turn: entry.turn, events }) : null;
		if (enqueueIngest && (published.length || transcript)) {
			try {
				const targets = published.length ? published : [{ result: {}, prepared: { key: '' } }];
				for (const { result, prepared } of targets) {
					const envelope = sessionIngestEnvelopeOf({ record: entry, item: prepared, result, transcript: transcript?.text || '' });
					void Promise.resolve(enqueueIngest(envelope)).catch(() => log('archive-unavailable'));
				}
			} catch { log('archive-unavailable'); }
		}
		if (!active) { return; }
		await archiveState.finish(entry, items);
		const attached = sessions?.get?.(entry.sessionId);
		if (attached && items.length) { await publishReceipts(attached); }
	}

	async function publishReceipts(session) {
		for (const receipt of await archiveState.receiptsOf(session.id)) {
			if (!active || sessions?.get?.(session.id) !== session) { return; }
			if (await report(session, receipt) === false) { return; }
			await archiveState.acknowledgeReceipt(receipt);
		}
	}
	const offCreated = ctx.on('session/created', session => { if (rootSession(session?.header)) { schedule(() => publishReceipts(session)); } });
	const off = ctx.on('session/event', (session, event) => {
		if (!active || !rootSession(session?.header) || !validTurn(event?.data?.turn) || !validTurn(event.seq) || !validTurn(session.firstLiveSeq) || event.seq < session.firstLiveSeq) { return; }
		const turn = event.data.turn;
		if (event.type === 'turn/start') { seenStarts.set(session, { turn, from: event.seq, time: event.time }); return; }
		if (event.type !== 'turn/end') { return; }
		const start = seenStarts.get(session);
		seenStarts.delete(session);
		if (!start || start.turn !== turn || event.data.reason?.kind !== 'completed' || event.seq - start.from >= 16384) { return; }
		if (scheduled >= 256) { void Promise.resolve().then(() => report(session, { turn, items: [{ status: 'skipped', reason: 'queue-limit' }] })).catch(() => log('archive-unavailable')); return; }
		scheduled++;
		intake = intake.then(async () => {
			if (!active) { return; }
			const settings = await archiveState.getSettings();
			if (!settings.enabled || !Number.isFinite(start.time) || start.time < settings.changedAt) { return; }
			const entry = { sessionId: session.id, turn, from: start.from, to: event.seq, revision: settings.revision };
			const captured = await readWindow(entry, session);
			if (!collectArchiveCandidates({ turn, events: captured.events }).length) { return; }
			if (!await archiveState.isRegistered(settings)) {
				const current = await archiveState.getSettings();
				if (active && current.enabled && current.revision === settings.revision) { await report(session, { turn, items: [{ status: 'failed', reason: 'missing-target' }] }); }
				return;
			}
			// Durable turn records precede the durable queue pointer, so recovery never relies on an unflushed tail.
			if (persistence && !await sessions.flush(session)) { throw new Error('archive-unavailable'); }
			if (await archiveState.enqueue(entry, settings.revision)) {
				schedule(() => archive(entry, captured));
			} else if (active && !await archiveState.isRegistered(settings)) {
				const current = await archiveState.getSettings();
				if (current.enabled && current.revision === settings.revision) { await report(session, { turn, items: [{ status: 'failed', reason: 'missing-target' }] }); }
			}
		}).catch(() => log('archive-unavailable')).finally(() => { scheduled--; });
	});
	schedule(async () => { for (const entry of await archiveState.pending()) { if (!active) { break; } await archive(entry); } });
	const whenIdle = async () => { await intake; await next; };
	return { whenIdle, dispose: () => { active = false; lifecycleAbort.abort(); off?.(); offCreated?.(); return whenIdle(); } };
}
