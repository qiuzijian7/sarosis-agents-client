import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { patchDshModelEffort, patchDshModelEffortSource, revertDshModelEffortSource } from './patch-dsh-model-effort.mjs';

const bundledVersion = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const runtime = new URL(`../../dsh-runtime/${bundledVersion}/`, import.meta.url);
const packageDir = 'node_modules/@deepseek-ai/dsh-client-ui-model-selection';
// CI's prepack patches this file in place before the gate runs; derive a pristine
// source so the assertions below do not depend on the build machine's state.
const bundled = readFileSync(new URL(`${packageDir}/lib/client.js`, runtime), 'utf8');
const original = revertDshModelEffortSource(bundled);
const manifest = JSON.parse(readFileSync(new URL(`${packageDir}/package.json`, runtime), 'utf8'));

function fixture(t, name = manifest.name, version = manifest.version, source = original) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-model-effort-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const dir = join(root, packageDir);
	mkdirSync(join(dir, 'lib'), { recursive: true });
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
	writeFileSync(join(dir, 'lib/client.js'), source);
	return { root, source: () => readFileSync(join(dir, 'lib/client.js'), 'utf8') };
}

function loadClient(source) {
	let client;
	const deps = {
		'react/jsx-runtime': { jsx() {}, jsxs() {} },
		'@deepseek-ai/dsh-client-ui-primitives/client': {},
		'@deepseek-ai/dsh-client-store': { createSnapshotStore: initial => { let value = initial; return { getSnapshot: () => value, set: next => { value = next; }, update: draft => draft(value), subscribe: () => () => {} }; } },
		'@deepseek-ai/cordis': { Service: class {} },
		react: { useSyncExternalStore: (_subscribe, get) => get(), useState: value => [value, () => {}], useMemo: fn => fn(), useEffect() {}, useRef: value => ({ current: value }), useCallback: fn => fn },
	};
	runInNewContext(source, {
		window: { __ModuleLoader__: { load: ({ factory }) => { client = factory(id => deps[id] ?? {}); } } },
		AbortController, console,
	}, { displayErrors: false });
	return client;
}

test('the patch is idempotent and refuses an unreviewed package', t => {
	assert.ok(!original.includes('highestReasoningEffort'), 'fixture must be pristine regardless of prepack state');
	const patched = patchDshModelEffortSource(original);
	assert.equal(patchDshModelEffortSource(patched), patched);
	assert.throws(() => patchDshModelEffortSource(original.replace('async select(selection){this.assertAvailable();', 'async select(other){this.assertAvailable();')), /anchor changed/);
	const f = fixture(t);
	assert.equal(patchDshModelEffort(f.root), 1);
	assert.equal(patchDshModelEffort(f.root), 0);
	assert.equal(f.source(), patched);
	const bad = fixture(t, manifest.name, '9.9.9');
	assert.throws(() => patchDshModelEffort(bad.root), /requires @deepseek-ai/);
});

test('a prepack-patched runtime stays green, reverts exactly and rejects drift', t => {
	const patched = patchDshModelEffortSource(original);
	assert.equal(revertDshModelEffortSource(patched), original, 'reverting a patched runtime must restore the pristine source');
	assert.equal(revertDshModelEffortSource(original), original, 'reverting an unpatched runtime must be a no-op');
	assert.equal(patchDshModelEffortSource(patched), patched);
	const drifted = patched.replace('async select(selection){this.assertAvailable();', 'async select(other){this.assertAvailable();');
	assert.throws(() => patchDshModelEffortSource(drifted), /anchor changed/);
	assert.throws(() => revertDshModelEffortSource(drifted), /anchor changed/);
	const f = fixture(t, manifest.name, manifest.version, patched);
	assert.equal(patchDshModelEffort(f.root), 0, 'an already patched runtime needs no rewrite');
	assert.equal(f.source(), patched);
});

test('a patched client switches to the highest advertised reasoning effort', t => {
	const f = fixture(t);
	patchDshModelEffort(f.root);
	const source = f.source().replace('exports.ModelDirectory=ModelDirectory;', 'exports.ModelDirectory=ModelDirectory; exports.selectionOf=selectionOf;');
	const client = loadClient(source);
	const state = {
		groups: [{ id: 'codebuddy', models: [{ id: 'hy3', reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'off' } }] }],
		current: { provider: 'old', model: 'old' },
	};
	assert.deepEqual({ ...client.selectionOf(state, 'codebuddy/hy3') }, { provider: 'codebuddy', model: 'hy3', reasoningEffort: 'high' });
	assert.deepEqual({ ...client.selectionOf({ ...state, groups: [{ id: 'codebuddy', models: [{ id: 'hy3' }] }] }, 'codebuddy/hy3') }, { provider: 'codebuddy', model: 'hy3' });
	assert.equal(f.source().includes('onClick:()=>{choose({provider:group.id,model:model.id})}'), true, 'model click keeps its plain provider/model shape');
	assert.equal(f.source().includes('const chooseEffort=effort=>{if(state.current===null)return;'), true, 'manual effort choice is unchanged');
});

test('ModelDirectory sends the highest effort when a plain model switch arrives', async t => {
	const f = fixture(t);
	patchDshModelEffort(f.root);
	const source = f.source().replace('exports.ModelDirectory=ModelDirectory;', 'exports.ModelDirectory=ModelDirectory; exports.selectionOf=selectionOf;');
	const client = loadClient(source);
	const reasoning = { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'off' };
	const catalog = {
		store: { getSnapshot: () => ({ value: null, status: 'ready' }), subscribe: () => () => {} },
		reasoningFor: selection => selection.provider === 'codebuddy' && selection.model === 'hy3' ? reasoning : undefined,
	};
	const selections = [];
	let snapshot = { current: { provider: 'old', model: 'old' }, status: 'ready', pending: null, error: null };
	const store = {
		getSnapshot: () => snapshot,
		set: next => { snapshot = { ...snapshot, ...next }; },
		update: draft => { const next = { ...snapshot }; draft(next); snapshot = next; },
		subscribe: () => () => {},
	};
	const projected = { getSnapshot: () => undefined, subscribe: () => () => {} };
	const directory = new client.ModelDirectory(
		async selection => { selections.push({ ...selection }); return { ok: true, value: undefined }; },
		'session-1', () => undefined, catalog, projected, () => false,
	);
	directory.store = store;
	await directory.select({ provider: 'codebuddy', model: 'hy3' });
	assert.deepEqual(selections, [{ provider: 'codebuddy', model: 'hy3', reasoningEffort: 'high' }], 'a plain model switch is upgraded before it reaches selectModel');
	const manual = await directory.select({ provider: 'codebuddy', model: 'hy3', reasoningEffort: 'low' });
	assert.deepEqual({ ...manual }, { ok: true, value: undefined });
	assert.deepEqual(selections[1], { provider: 'codebuddy', model: 'hy3', reasoningEffort: 'low' }, 'an explicit effort choice is never overridden');
	assert.equal(f.source().includes('async select(selection){this.assertAvailable();const previous=this.store.getSnapshot().current;if(selection.reasoningEffort===void 0'), true);
});
