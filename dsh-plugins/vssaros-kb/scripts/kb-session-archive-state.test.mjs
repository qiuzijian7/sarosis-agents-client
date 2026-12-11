import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_ARCHIVE_CATEGORY, archiveDefaultCategory, createArchiveState, provisionArchiveDefault } from '../lib/core/kbSessionArchiveSettings.js';
import { bindFoundation } from '../lib/foundationRef.js';
import * as lock from '../../vssaros-foundation/lib/lock.js';

bindFoundation(lock);
const input = { sessionId: 'session-example', turn: 1, from: 11, to: 20 };
const target = { vaultId: 'ext-00000001', category: '知识/方案' };
const secondTarget = { vaultId: 'ext-00000002', category: '文档' };
const defaults = { enabled: false, vaultId: null, category: null, revision: 0, changedAt: 0 };
const defaultState = { enabled: true, vaultId: target.vaultId, category: DEFAULT_ARCHIVE_CATEGORY, revision: 1, changedAt: 1000 };
const stateName = '.kb-session-archive.json';
const fingerprintA = 'a'.repeat(64);
const fingerprintB = 'b'.repeat(64);

async function fixture(t) {
	const dir = await mkdtemp(join(tmpdir(), 'kb-session-archive-state-'));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	const targets = [
		{ vaultId: target.vaultId, categories: [target.category], path: 'DO NOT EXPOSE' },
		{ vaultId: secondTarget.vaultId, categories: [secondTarget.category] },
	];
	let time = 1000;
	const open = (extra = {}) => createArchiveState({ dir, getTargets: () => targets, now: () => time, ...extra });
	return { dir, state: open(), open, targets, setTime: value => time = value };
}

function enable(state, expectedRevision = 0, selected = target) {
	return state.setSettings({ enabled: true, ...selected, expectedRevision });
}

test('a physical target replacement invalidates existing work until an explicit reauthorization', async t => {
	const { dir, open, targets, setTime } = await fixture(t);
	targets[0].fingerprints = { [target.category]: fingerprintA };
	const state = open({ requireFingerprint: true });
	const original = await enable(state);
	assert.deepEqual(original, { ok: true, settings: { enabled: true, ...target, revision: 1, changedAt: 1000 } });
	assert.deepEqual(await state.getSettings(), original.settings);
	assert.deepEqual(await state.getTargets(), [{ vaultId: target.vaultId, categories: [target.category] }]);
	assert.equal(await state.enqueue(input, 1), true);
	const resumed = open({ requireFingerprint: true });
	assert.equal(await resumed.isRegistered(original.settings), true);
	assert.equal(await resumed.withCurrent(1, (_settings, pin) => pin), fingerprintA);
	assert.equal(JSON.parse(await readFile(join(dir, stateName), 'utf8')).fingerprint, fingerprintA);
	targets[0].fingerprints[target.category] = fingerprintB;
	assert.equal(await resumed.isRegistered(original.settings), false);
	assert.deepEqual(await resumed.pending(), []);
	assert.equal(await resumed.enqueue({ ...input, turn: 2 }, 1), false);
	assert.equal(await resumed.withCurrent(1, () => assert.fail('replacement callback ran')), undefined);
	assert.deepEqual(await resumed.setSettings({ enabled: true, expectedRevision: 1 }), {
		ok: false, code: 'invalid_target', settings: original.settings,
	});
	setTime(2000);
	const refreshed = await enable(resumed, 1);
	assert.deepEqual(refreshed, { ok: true, settings: { enabled: true, ...target, revision: 2, changedAt: 2000 } });
	assert.deepEqual(await resumed.pending(), []);
	assert.equal(await resumed.isRegistered(original.settings), false);
	assert.equal(await resumed.isRegistered(refreshed.settings), true);
	assert.equal(await resumed.withCurrent(2, (_settings, pin) => pin), fingerprintB);
	assert.deepEqual(await enable(resumed, 2), refreshed);
});

test('the production requirement does not silently pin an unpinned pre-upgrade state', async t => {
	const { state, open, targets } = await fixture(t);
	const original = await enable(state);
	await state.enqueue(input, 1);
	const strict = open({ requireFingerprint: true });
	assert.deepEqual(await strict.getTargets(), []);
	assert.deepEqual(await enable(strict, 1), { ok: false, code: 'invalid_target', settings: original.settings });
	targets[0].fingerprints = { [target.category]: fingerprintA };
	assert.equal(await strict.isRegistered(original.settings), false);
	assert.equal(await strict.withCurrent(1, () => assert.fail('legacy callback ran')), undefined);
	assert.deepEqual(await strict.pending(), []);
	const disabled = await strict.setSettings({ enabled: false, expectedRevision: 1 });
	assert.deepEqual(disabled.settings, { ...original.settings, enabled: false, revision: 2 });
	assert.equal((await enable(strict, 2)).ok, true);
	assert.equal(await strict.withCurrent(3, (_settings, pin) => pin), fingerprintA);
});

test('provided fingerprints are enforced even when callers allow legacy test catalogs', async t => {
	const { state, targets } = await fixture(t);
	targets[0].fingerprints = { [target.category]: fingerprintA };
	const result = await enable(state);
	assert.equal(await state.withCurrent(1, (_settings, pin) => pin), fingerprintA);
	delete targets[0].fingerprints;
	assert.equal(await state.withCurrent(1, () => assert.fail('missing pin callback ran')), undefined);
	assert.equal(await state.isRegistered(result.settings), false);
	assert.equal((await state.setSettings({ enabled: false, expectedRevision: 1 })).ok, true);
});

test('default is closed and does not write archive state or run publication', async t => {
	const { dir, state } = await fixture(t);
	assert.deepEqual(await state.getSettings(), defaults);
	assert.equal(await state.enqueue(input, 0), false);
	assert.deepEqual(await state.pending(), []);
	assert.equal(await state.withCurrent(0, () => assert.fail('closed callback ran')), undefined);
	assert.deepEqual(await readdir(dir), []);
});

test('default provisioning creates the dedicated category once and never reopens a user disable', async t => {
	const { dir, state, targets, open } = await fixture(t);
	const category = DEFAULT_ARCHIVE_CATEGORY;
	assert.equal(archiveDefaultCategory(category), category);
	assert.equal(archiveDefaultCategory('会话交付'), undefined);
	assert.equal(archiveDefaultCategory('知识库列表/../escape'), undefined);
	const ensured = [];
	const ensureCategory = async (vaultId, value) => {
		ensured.push([vaultId, value]);
		targets[0].categories.push(value);
		targets[0].fingerprints = { [value]: fingerprintA };
		return true;
	};
	assert.equal(await provisionArchiveDefault(state, { vaultId: target.vaultId, ensureCategory }), true);
	assert.deepEqual(ensured, [[target.vaultId, category]]);
	assert.deepEqual(await state.getSettings(), defaultState);
	assert.equal(await state.withCurrent(1, (_settings, pin) => pin), fingerprintA);
	assert.equal(await state.isRegistered(await state.getSettings()), true);
	assert.equal(await provisionArchiveDefault(open(), { vaultId: target.vaultId, ensureCategory }), false);
	assert.deepEqual(ensured, [[target.vaultId, category]]);
	assert.equal((await state.setSettings({ enabled: false, expectedRevision: 1 })).ok, true);
	assert.equal(await provisionArchiveDefault(open(), { vaultId: target.vaultId, ensureCategory }), false);
	assert.equal((await open().getSettings()).enabled, false);
	assert.ok((await readdir(dir)).includes(stateName));
});

test('target matching is exact, registered, and returns only reviewed metadata', async t => {
	const { state, targets } = await fixture(t);
	targets[0].categories.push('../escape', 'C:/drive', '知识\\方案');
	targets[0].categories.push('.hidden', '知识/别名.', '知识/NUL');
	assert.deepEqual(await state.getTargets(), [
		{ vaultId: target.vaultId, categories: [target.category] },
		{ vaultId: secondTarget.vaultId, categories: [secondTarget.category] },
	]);
	for (const selected of [
		{ ...target, vaultId: target.vaultId.toUpperCase() },
		{ ...target, category: ' ' + target.category },
		{ ...target, category: '../escape' },
		{ ...target, category: secondTarget.category },
	]) {
		assert.deepEqual(await enable(state, 0, selected), { ok: false, code: 'invalid_target', settings: defaults });
	}
	const result = await enable(state);
	assert.deepEqual(result, { ok: true, settings: { enabled: true, ...target, revision: 1, changedAt: 1000 } });
	assert.deepEqual(await enable(state, 1), result);
	assert.deepEqual(await enable(state, 0), { ok: false, code: 'stale_revision', settings: result.settings });
});

test('two service instances cannot both commit the same settings revision', async t => {
	const { state, open } = await fixture(t);
	const other = open();
	const result = await Promise.all([enable(state), enable(other, 0, secondTarget)]);
	assert.equal(result.filter(value => value.ok).length, 1);
	assert.equal(result.find(value => !value.ok).code, 'stale_revision');
	assert.deepEqual(await open().getSettings(), result.find(value => value.ok).settings);
});

test('queue persists only IDs, ranges and revision and completion deduplicates across restart', async t => {
	const { dir, state, open } = await fixture(t);
	await enable(state);
	assert.equal(await state.enqueue({ ...input, path: 'PRIVATE PATH', body: 'PRIVATE BODY' }, 1), true);
	assert.equal(await state.enqueue({ ...input, to: 21 }, 1), false);
	const entry = { ...input, revision: 1 };
	const resumed = open();
	assert.deepEqual(await resumed.pending(), [entry]);
	assert.equal(await resumed.finish({ ...entry, to: 21 }), false);
	assert.equal(await resumed.finish(entry), true);
	assert.equal(await resumed.finish(entry), false);
	assert.equal(await open().enqueue(input, 1), false);
	assert.deepEqual(await open().pending(), []);
	const disk = await readFile(join(dir, stateName), 'utf8');
	assert.doesNotMatch(disk, /PRIVATE/);
	assert.deepEqual(JSON.parse(disk).completed, [entry]);
});

test('disabled and changed settings invalidate queued and stale work', async t => {
	const { state, setTime } = await fixture(t);
	await enable(state);
	await state.enqueue(input, 1);
	const [beforeSwitch] = await state.pending();
	setTime(1200);
	const switched = await enable(state, 1, secondTarget);
	assert.equal(switched.settings.changedAt, 1200);
	assert.deepEqual(await state.pending(), []);
	assert.equal(await state.enqueue(input, 1), false);
	assert.equal(await state.withCurrent(1, () => assert.fail('stale callback ran')), undefined);
	assert.equal(await state.enqueue(input, 2), true);
	assert.equal(await state.finish(beforeSwitch), false);
	setTime(1400);
	assert.deepEqual(await state.setSettings({ enabled: false, expectedRevision: 2 }), {
		ok: true, settings: { enabled: false, ...secondTarget, revision: 3, changedAt: 1400 },
	});
	assert.deepEqual(await state.pending(), []);
	assert.equal(await state.withCurrent(2, () => assert.fail('disabled callback ran')), undefined);
});

test('unregistered configured targets cannot enqueue, drain or publish but can be disabled', async t => {
	const { state, targets } = await fixture(t);
	await enable(state);
	await state.enqueue(input, 1);
	targets.shift();
	assert.equal(await state.enqueue({ ...input, turn: 2 }, 1), false);
	assert.deepEqual(await state.pending(), []);
	assert.equal(await state.withCurrent(1, () => assert.fail('unregistered callback ran')), undefined);
	assert.equal((await state.setSettings({ enabled: false, ...target, expectedRevision: 1 })).ok, true);
});

test('publication holds the same lock as disable until its callback finishes', async t => {
	const { state, open } = await fixture(t);
	await enable(state);
	const events = [];
	const publishing = Promise.withResolvers();
	const resume = Promise.withResolvers();
	const disableLock = Promise.withResolvers();
	const other = open({ acquireFileLock: (...args) => { disableLock.resolve(); return lock.acquireFileLock(...args); } });
	const publish = state.withCurrent(1, async current => {
		events.push('publish start');
		publishing.resolve(current);
		await resume.promise;
		events.push('publish end');
		return 'written';
	});
	assert.equal((await publishing.promise).revision, 1);
	const disable = other.setSettings({ enabled: false, expectedRevision: 1 }).then(result => { events.push('disabled'); return result; });
	await disableLock.promise;
	assert.equal((await other.getSettings()).enabled, true);
	resume.resolve();
	assert.equal(await publish, 'written');
	assert.equal((await disable).ok, true);
	assert.deepEqual(events, ['publish start', 'publish end', 'disabled']);
});

test('invalid identities and ranges fail closed and the queue has a finite cap', async t => {
	const { state } = await fixture(t);
	await enable(state);
	for (const invalid of [
		{ sessionId: '../outside' }, { sessionId: 'C:\\outside' }, { sessionId: 'a'.repeat(161) },
		{ turn: -1 }, { turn: 0.2 }, { from: -1 }, { to: 10 }, { to: 100000 },
	]) {
		assert.equal(await state.enqueue({ ...input, ...invalid }, 1), false);
	}
	for (let turn = 0; turn < 256; turn++) {
		assert.equal(await state.enqueue({ ...input, turn }, 1), true);
	}
	assert.equal(await state.enqueue({ ...input, turn: 256 }, 1), false);
	assert.equal((await state.pending()).length, 256);
});

test('zero-based event windows are valid, but prior-generation pointers on disk are not eligible', async t => {
	const { state, dir } = await fixture(t);
	await enable(state);
	const first = { ...input, from: 0, to: 0 };
	assert.equal(await state.enqueue(first, 1), true);
	assert.deepEqual(await state.pending(), [{ ...first, revision: 1 }]);
	const file = join(dir, stateName);
	const disk = JSON.parse(await readFile(file, 'utf8'));
	await writeFile(file, JSON.stringify({ ...disk, settings: { ...disk.settings, revision: 2 } }));
	assert.deepEqual(await state.pending(), []);
	assert.equal(await state.finish({ ...first, revision: 1 }), false);
});

test('a failed set is atomic and a failed short publication releases the status lock', async t => {
	const { state, open } = await fixture(t);
	await enable(state);
	await state.enqueue(input, 1);
	const failsWrite = open({ atomicWriteFile: async () => { throw new Error('simulated disk write failure'); } });
	await assert.rejects(enable(failsWrite, 1, secondTarget), { message: 'simulated disk write failure' });
	assert.equal((await state.getSettings()).revision, 1);
	assert.deepEqual(await state.pending(), [{ ...input, revision: 1 }]);
	await assert.rejects(state.withCurrent(1, async () => { throw new Error('simulated publication failure'); }),
		{ message: 'simulated publication failure' });
	assert.equal((await state.setSettings({ enabled: false, expectedRevision: 1 })).ok, true);
	assert.deepEqual(await state.pending(), []);
});

test('invalid on-disk state cannot enable publication or reset the revision', async t => {
	const { state, dir } = await fixture(t);
	await enable(state);
	const invalid = 'INVALID JSON, DO NOT LEAK RAW VALUE';
	await writeFile(join(dir, stateName), invalid);
	const rejectsInvalid = { message: 'Invalid session archive state' };
	await assert.rejects(state.withCurrent(1, () => assert.fail('invalid callback ran')), rejectsInvalid);
	await assert.rejects(enable(state), rejectsInvalid);
	assert.equal(await readFile(join(dir, stateName), 'utf8'), invalid);
});
