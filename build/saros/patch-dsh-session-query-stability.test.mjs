import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { patchDshSessionQueryStability, patchDshSessionQueryStabilitySource, revertDshSessionQueryStabilitySource } from './patch-dsh-session-query-stability.mjs';

const bundledVersion = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const runtime = new URL(`../../dsh-runtime/${bundledVersion}/`, import.meta.url);
const packageDir = 'node_modules/@deepseek-ai/dsh-session-query-sqlite';
const bundled = readFileSync(new URL(`${packageDir}/lib/index.js`, runtime), 'utf8');
const original = revertDshSessionQueryStabilitySource(bundled);
const manifest = JSON.parse(readFileSync(new URL(`${packageDir}/package.json`, runtime), 'utf8'));

function fixture(t, name = manifest.name, version = manifest.version, source = original) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-session-query-stability-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const dir = join(root, packageDir);
	mkdirSync(join(dir, 'lib'), { recursive: true });
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
	writeFileSync(join(dir, 'lib/index.js'), source);
	return { root, source: () => readFileSync(join(dir, 'lib/index.js'), 'utf8') };
}

function writeHook(patchedSource) {
	const hook = join(tmpdir(), `vssaros-session-query-hook-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
	writeFileSync(hook, `import { registerHooks } from 'node:module';\nconst patchedSource = ${JSON.stringify(patchedSource)};\nregisterHooks({\n  load(url, context, nextLoad) {\n    const result = nextLoad(url, context);\n    if (url.endsWith('/@deepseek-ai/dsh-session-query-sqlite/lib/index.js')) { return { ...result, source: patchedSource }; }\n    return result;\n  }\n});\n`);
	return 'file:///' + hook.replaceAll('\\', '/');
}

test('patch is idempotent, exact and refuses an unreviewed package', t => {
	assert.ok(!original.includes('STABLE_OBSERVATION_ATTEMPTS = 8;'), 'fixture must be pristine');
	const patched = patchDshSessionQueryStabilitySource(original);
	assert.ok(patched.includes('STABLE_OBSERVATION_ATTEMPTS = 8;'));
	assert.ok(patched.includes('STABLE_OBSERVATION_BACKOFF_MS = 15;'));
	assert.ok(patched.includes('await new Promise((resolve) => setTimeout(resolve, Math.min(STABLE_OBSERVATION_BACKOFF_MS * attempt, 120)))'));
	assert.equal(patchDshSessionQueryStabilitySource(patched), patched);
	assert.equal(revertDshSessionQueryStabilitySource(patched), original);
	assert.throws(() => patchDshSessionQueryStabilitySource(original.replace('const STABLE_OBSERVATION_ATTEMPTS = 2;', 'const STABLE_OBSERVATION_ATTEMPTS = 3;')), /anchor changed/);
	const f = fixture(t);
	assert.equal(patchDshSessionQueryStability(f.root), 1);
	assert.equal(patchDshSessionQueryStability(f.root), 0);
	assert.equal(f.source(), patched);
	const bad = fixture(t, manifest.name, '9.9.9');
	assert.throws(() => patchDshSessionQueryStability(bad.root), /requires @deepseek-ai/);
});

test('a prepack-patched runtime stays green, reverts exactly and rejects drift', t => {
	const patched = patchDshSessionQueryStabilitySource(original);
	assert.equal(revertDshSessionQueryStabilitySource(patched), original);
	assert.equal(revertDshSessionQueryStabilitySource(original), original);
	assert.equal(patchDshSessionQueryStabilitySource(patched), patched);
	const drifted = patched.replace('STABLE_OBSERVATION_ATTEMPTS = 8;', 'STABLE_OBSERVATION_ATTEMPTS = 9;');
	assert.throws(() => patchDshSessionQueryStabilitySource(drifted), /anchors changed/);
	assert.throws(() => revertDshSessionQueryStabilitySource(drifted), /anchors changed/);
	const f = fixture(t, manifest.name, manifest.version, patched);
	assert.equal(patchDshSessionQueryStability(f.root), 0);
	assert.equal(f.source(), patched);
});

test('patched observation tolerates live-session revision churn without failing', () => {
	// Real patched engine: the listed session is live and its revision changes on every list();
	// the upstream implementation would fail after 2 attempts, the patched one accepts after 1.
	const patched = patchDshSessionQueryStabilitySource(original);
	const enginePath = join(new URL(`../../dsh-runtime/${bundledVersion}/`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), packageDir, 'lib/index.js');
	const entryUrl = 'file:///' + enginePath.replaceAll('\\', '/');
	const probe = `
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { SqliteSessionQueryEngine } = await import(${JSON.stringify(entryUrl)});
const root = mkdtempSync(join(tmpdir(), 'vssaros-session-query-probe-'));
const dbPath = join(root, 'search.sqlite');
const events = Array.from({ length: 3 }, (_, seq) => ({ seq, time: 1 + seq, type: 'user/message', surfaceOp: 'append', data: { turn: seq, content: [{ type: 'text', text: 'hello world ' + seq }] } }));
const header = { id: 'fixture-session', version: 4, createdAt: 1, cwd: '/fixture' };
let calls = 0;
const persistence = {
  list: async () => { calls += 1; return [{ header, revision: 'rev-' + calls }]; },
  open: async () => ({ header, inheritedEventCount: 0, read: async () => ({ events, eventState: 'owned' }), close: async () => {} })
};
const session = { id: header.id, header, inheritedEventCount: 0, snapshotEvents: () => events };
const engine = Object.create(SqliteSessionQueryEngine.prototype);
engine.config = { path: dbPath, openAt: 'first-search', journalMode: 'wal', defaultLimit: 20, maxLimit: 100, snippetChars: 240, readWindowMax: 1000, persistedReadConcurrency: 2, preparedSessionCacheSize: 8 };
engine._ready = undefined; engine._closed = false; engine._tail = Promise.resolve(); engine._globalGeneration = 0; engine._localGeneration = 0;
engine._persistenceBinding = { identity: Symbol('p'), service: persistence };
engine.ctx = { sessions: { list: () => [session], get: () => session } };
const before = calls;
const result = await engine.searchEvents({ sessionId: header.id, query: 'hello' });
assert.ok(calls - before <= 2, 'live-session revision churn must not force retries: ' + (calls - before));
assert.ok(result.items.length > 0);
await engine.close();
console.log('live-ok:' + (calls - before));
`;
	const hook = writeHook(patched);
	const run = spawnSync(process.execPath, ['--import', hook, '--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 30_000 });
	assert.strictEqual(run.status, 0, run.stderr);
	assert.match(run.stdout, /live-ok:/);
});

test('non-live revision churn still retries and then succeeds once stable', () => {
	const patched = patchDshSessionQueryStabilitySource(original);
	const enginePath = join(new URL(`../../dsh-runtime/${bundledVersion}/`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), packageDir, 'lib/index.js');
	const entryUrl = 'file:///' + enginePath.replaceAll('\\', '/');
	const probe = `
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const { SqliteSessionQueryEngine } = await import(${JSON.stringify(entryUrl)});
const root = mkdtempSync(join(tmpdir(), 'vssaros-session-query-probe-'));
const dbPath = join(root, 'search.sqlite');
const events = Array.from({ length: 3 }, (_, seq) => ({ seq, time: 1 + seq, type: 'user/message', surfaceOp: 'append', data: { turn: seq, content: [{ type: 'text', text: 'hello world ' + seq }] } }));
const header = { id: 'cold-session', version: 4, createdAt: 1, cwd: '/fixture' };
let calls = 0;
const persistence = {
  list: async () => { calls += 1; return [{ header, revision: 'rev-' + Math.min(calls, 3) }]; },
  open: async () => ({ header, inheritedEventCount: 0, read: async () => ({ events, eventState: 'owned' }), close: async () => {} })
};
const engine = Object.create(SqliteSessionQueryEngine.prototype);
engine.config = { path: dbPath, openAt: 'first-search', journalMode: 'wal', defaultLimit: 20, maxLimit: 100, snippetChars: 240, readWindowMax: 1000, persistedReadConcurrency: 2, preparedSessionCacheSize: 8 };
engine._ready = undefined; engine._closed = false; engine._tail = Promise.resolve(); engine._globalGeneration = 0; engine._localGeneration = 0;
engine._persistenceBinding = { identity: Symbol('p'), service: persistence };
engine.ctx = { sessions: { list: () => [], get: () => undefined } };
const before = calls;
const result = await engine.searchEvents({ sessionId: header.id, query: 'hello' });
assert.ok(calls - before >= 3, 'cold-session churn must be retried until stable: ' + (calls - before));
assert.ok(result.items.length > 0);
await engine.close();
console.log('cold-ok:' + (calls - before));
`;
	const hook = writeHook(patched);
	const run = spawnSync(process.execPath, ['--import', hook, '--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 30_000 });
	assert.strictEqual(run.status, 0, run.stderr);
	assert.match(run.stdout, /cold-ok:/);
});

