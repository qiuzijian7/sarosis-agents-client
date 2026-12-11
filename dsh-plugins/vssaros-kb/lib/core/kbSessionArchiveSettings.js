import { mkdir, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import * as lock from '../lock.js';
import { validateKbName } from './kbLayoutOps.js';
import { addEntry, readQueue, readQueueEntry, removeEntry } from './kbSessionArchiveQueue.js';

const STATE_FILE = '.kb-session-archive.json';
const DEFAULTS = Object.freeze({ enabled: false, vaultId: null, category: null, revision: 0, changedAt: 0 });

/** Managed destination for the default-on product behavior; it must be a real category path. */
export const DEFAULT_ARCHIVE_CATEGORY = '知识库列表/会话交付';

/** Validate the managed category path with the same name rules as the rest of the vault. */
export function archiveDefaultCategory(category) {
	if (typeof category !== 'string' || !category.startsWith('知识库列表/') || category.includes('\\')) { return undefined; }
	const parts = category.split('/');
	if (parts.some(part => !part || part === '.' || part === '..')) { return undefined; }
	return parts.every(part => {
		const checked = validateKbName(part);
		return checked.ok && checked.name === part;
	}) ? category : undefined;
}

/** Only the unconfigured first generation is provisioned; a user's disable or changed target is never reopened. */
export async function provisionArchiveDefault(archiveState, { vaultId, category = DEFAULT_ARCHIVE_CATEGORY, ensureCategory } = {}) {
	const valid = archiveDefaultCategory(category);
	if (typeof vaultId !== 'string' || !valid || typeof ensureCategory !== 'function') { return false; }
	const settings = await archiveState.getSettings();
	if (settings.revision !== 0) { return false; }
	const created = await ensureCategory(vaultId, valid);
	if (!created) { return false; }
	const result = await archiveState.setSettings({ enabled: true, vaultId, category: valid, expectedRevision: 0 });
	return result.ok === true;
}

function isId(value) {
	return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(value);
}

function isFingerprint(value) {
	return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function isCategory(value) {
	return typeof value === 'string' && value.length <= 512
		&& value.split('/').every(part => {
			const checked = validateKbName(part);
			return checked.ok && checked.name === part;
		});
}

function readSettings(value) {
	const { enabled, vaultId, category, revision, changedAt } = value ?? {};
	if (typeof enabled !== 'boolean' || !Number.isSafeInteger(revision) || revision < 0
		|| !Number.isSafeInteger(changedAt) || changedAt < 0
		|| ((vaultId !== null || category !== null || enabled) && (!isId(vaultId) || !isCategory(category)))
		|| (revision === 0 && (enabled || vaultId !== null || changedAt !== 0))) {
		throw new Error('Invalid session archive state');
	}
	return { enabled, vaultId, category, revision, changedAt };
}

/** Fixed local destination and durable queue share one data-root transaction. */
export function createArchiveState({
	dir, getTargets: loadTargets, now = Date.now, requireFingerprint = false,
	lockFileFor = lock.lockFileFor, acquireFileLock = lock.acquireFileLock, atomicWriteFile = lock.atomicWriteFile,
}) {
	if (typeof dir !== 'string' || !isAbsolute(dir) || typeof loadTargets !== 'function') {
		throw new TypeError('Session archive requires an absolute data root and a target catalog');
	}
	const file = join(dir, STATE_FILE);

	async function readState() {
		let raw;
		try {
			raw = await readFile(file, 'utf8');
		} catch (error) {
			if (error.code === 'ENOENT') { return { settings: { ...DEFAULTS }, fingerprint: null, pending: [], completed: [], receipts: [] }; }
			throw error;
		}
		let value;
		try { value = JSON.parse(raw); } catch { throw new Error('Invalid session archive state'); }
		if (value?.version !== 1) { throw new Error('Invalid session archive state'); }
		const settings = readSettings(value.settings);
		const fingerprint = value.fingerprint ?? null;
		if (fingerprint !== null && (!isFingerprint(fingerprint) || !settings.enabled)) {
			throw new Error('Invalid session archive state');
		}
		const receipts = value.receipts ?? [];
		if (!Array.isArray(receipts) || receipts.length > 256 || receipts.some(receipt => !isId(receipt?.sessionId) || !Number.isSafeInteger(receipt?.turn) || receipt.turn < 0 || !Array.isArray(receipt.items) || receipt.items.length > 21)) { throw new Error('Invalid archive receipts'); }
		return { settings, fingerprint, ...readQueue(value, settings.revision), receipts };
	}

	async function writeState(value) {
		await atomicWriteFile(file, JSON.stringify({ version: 1, ...value }) + '\n');
	}

	async function withLock(fn) {
		await mkdir(dir, { recursive: true });
		const release = await acquireFileLock(lockFileFor(file), { label: '会话自动归档状态' });
		try { return await fn(await readState()); } finally { await release(); }
	}

	async function catalogTargets() {
		const catalog = await loadTargets();
		if (!Array.isArray(catalog)) { return []; }
		return catalog.flatMap(item => {
			if (!isId(item?.vaultId) || !Array.isArray(item.categories)) { return []; }
			const pins = new Map();
			for (const category of item.categories) {
				if (!isCategory(category)) { continue; }
				const raw = item.fingerprints;
				if (raw && typeof raw === 'object' && Object.hasOwn(raw, category) && isFingerprint(raw[category])) {
					pins.set(category, raw[category]);
				} else if (!requireFingerprint && raw === undefined) {
					pins.set(category, null);
				}
			}
			if (requireFingerprint && !pins.size) { return []; }
			return [{ vaultId: item.vaultId, pins, ...(typeof item.name === 'string' ? { name: item.name } : {}) }];
		});
	}

	async function getTargets() {
		return (await catalogTargets()).map(({ pins, ...target }) => ({ ...target, categories: [...pins.keys()] }));
	}

	async function currentFingerprint({ vaultId, category }) {
		const matches = (await catalogTargets()).filter(target => target.vaultId === vaultId && target.pins.has(category));
		return matches.length === 1 ? matches[0].pins.get(category) : undefined;
	}

	async function isCurrent({ settings, fingerprint }, revision) {
		return settings.enabled && revision === settings.revision && await currentFingerprint(settings) === fingerprint;
	}

	async function isRegistered(expected) {
		const state = await readState();
		return !!expected && expected.vaultId === state.settings.vaultId && expected.category === state.settings.category
			&& await isCurrent(state, expected.revision);
	}

	async function getSettings() { return (await readState()).settings; }

	async function setSettings(input = {}) {
		return withLock(async ({ settings, fingerprint, receipts }) => {
			const { enabled, vaultId = settings.vaultId, category = settings.category, expectedRevision } = input ?? {};
			if (expectedRevision !== settings.revision) { return { ok: false, code: 'stale_revision', settings }; }
			if (typeof enabled !== 'boolean') { return { ok: false, code: 'invalid_settings', settings }; }
			const sameTarget = vaultId === settings.vaultId && category === settings.category;
			const nextTarget = { vaultId, category };
			let nextFingerprint = null;
			if (enabled || (!sameTarget && (vaultId !== null || category !== null))) {
				const found = await currentFingerprint(nextTarget);
				const explicitTarget = input.vaultId === vaultId && input.category === category;
				if (found === undefined || (enabled && ((fingerprint !== null && found === null)
					|| (found !== fingerprint && !explicitTarget)))) {
					return { ok: false, code: 'invalid_target', settings };
				}
				if (enabled) { nextFingerprint = found; }
			}
			if (sameTarget && enabled === settings.enabled && nextFingerprint === fingerprint) { return { ok: true, settings }; }
			const time = now();
			if (!Number.isSafeInteger(time) || time < 0 || settings.revision === Number.MAX_SAFE_INTEGER) {
				throw new Error('Cannot advance session archive settings');
			}
			const next = { enabled, ...nextTarget, revision: settings.revision + 1, changedAt: Math.max(settings.changedAt, time) };
			await writeState({ settings: next, fingerprint: nextFingerprint, pending: [], completed: [], receipts });
			return { ok: true, settings: next };
		});
	}

	async function enqueue(input, expectedRevision) {
		const entry = readQueueEntry(input, expectedRevision);
		if (!entry) { return false; }
		return withLock(async state => {
			if (!await isCurrent(state, expectedRevision) || !addEntry(state, entry)) { return false; }
			await writeState(state);
			return true;
		});
	}

	async function pending() {
		const state = await readState();
		return state.pending.length && await isCurrent(state, state.settings.revision) ? state.pending : [];
	}

	async function finish(input, items) {
		const entry = readQueueEntry(input, input?.revision);
		if (!entry) { return false; }
		return withLock(async state => {
			if (state.settings.revision !== entry.revision || !removeEntry(state, entry)) { return false; }
			if (Array.isArray(items) && items.length) {
				state.receipts = state.receipts.filter(r => r.sessionId !== entry.sessionId || r.turn !== entry.turn);
				state.receipts.push({ sessionId: entry.sessionId, turn: entry.turn, items: items.slice(0, 21) });
				if (state.receipts.length > 256) { state.receipts.shift(); }
			}
			await writeState(state);
			return true;
		});
	}

	// The callback is the short publication step only; it must not re-enter this state's lock.
	async function withCurrent(revision, fn) {
		return withLock(async state => await isCurrent(state, revision) ? fn(state.settings, state.fingerprint) : undefined);
	}

	async function receiptsOf(sessionId) {
		return (await readState()).receipts.filter(receipt => receipt.sessionId === sessionId);
	}

	async function acknowledgeReceipt(receipt) {
		return withLock(async state => {
			const index = state.receipts.findIndex(entry => entry.sessionId === receipt.sessionId && entry.turn === receipt.turn && JSON.stringify(entry.items) === JSON.stringify(receipt.items));
			if (index < 0) { return; }
			state.receipts.splice(index, 1);
			await writeState(state);
		});
	}

	return { getSettings, setSettings, getTargets, isRegistered, enqueue, pending, finish, withCurrent, receiptsOf, acknowledgeReceipt };
}
