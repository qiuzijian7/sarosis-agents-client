import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, watch } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const version = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const installed = new URL(`../../dsh-runtime/${version}/node_modules/@deepseek-ai/`, import.meta.url);
const require = createRequire(new URL('dsh/package.json', installed));
const files = { 'dsh-api-remotes': 'lib/index.js', 'dsh-client-ui-skill': 'lib/client.js', 'dsh-client-ui-input-trigger': 'lib/client.js' };

function temporaryDirectory(t, dispose) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-skill-menu-'));
	// One hook owns the order; a failed deletion must not prevent resource disposal.
	t.after(async () => {
		try {
			await dispose?.();
		} finally {
			await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
		}
	});
	return root;
}

function fixture(t) {
	const root = temporaryDirectory(t);
	const path = (name, file) => join(root, 'node_modules', '@deepseek-ai', name, file);
	for (const [name, entry] of Object.entries(files)) {
		for (const file of ['package.json', entry]) {
			mkdirSync(dirname(path(name, file)), { recursive: true });
			copyFileSync(new URL(`${name}/${file}`, installed), path(name, file));
		}
	}
	return { root, source: name => readFileSync(path(name, files[name]), 'utf8'), path };
}

async function loadHost(source) {
	const resolved = source.replace(/from "(@deepseek-ai\/[^"\n]+)"/g, (_, spec) => `from "${pathToFileURL(require.resolve(spec)).href}"`);
	return import(`data:text/javascript;base64,${Buffer.from(resolved).toString('base64')}`);
}

function loadClient(source) {
	let client;
	const window = { __ModuleLoader__: { load: ({ factory }) => { client = factory(id => id === 'react/jsx-runtime' ? { jsx() {}, jsxs() {} } : {}); } } };
	runInNewContext(source, { window, AbortController, console });
	return client;
}

test('temporary directory stays available until asynchronous resource disposal finishes', async t => {
	let root;
	await t.test('owns a temporary directory', child => {
		root = temporaryDirectory(child, async () => {
			await setImmediate();
			assert.equal(existsSync(root), true, 'fixture removed before its resources were released');
		});
	});
	assert.equal(existsSync(root), false, 'test completion must include directory removal');
});

test('catalog change refreshes the already-mounted slash source without reloading', { timeout: 4000 }, async t => {
	const f = fixture(t);
	if (!process.env.VSSAROS_SKILL_MENU_BASELINE) {
		const { patchDshSkillMenu } = await import('./patch-dsh-skill-menu.mjs');
		patchDshSkillMenu(f.root);
	}
	const { apply } = await loadHost(f.source('dsh-api-remotes'));
	const handlers = new Map();
	const abort = new AbortController();
	t.after(() => abort.abort());
	let events;
	apply({ on: (event, listener) => { handlers.set(event, listener); return () => handlers.delete(event); },
		effect: run => run(), typertGateway: { registerRemoteEvents: source => { events = source(abort.signal); } } });
	const next = events.next(); // Installs the real forwarding listeners before the write.
	const onRemote = new Map();
	const a = { sessionId: 'existing-a' };
	const b = { sessionId: 'existing-b' };
	let skillNames = ['old-skill'];
	const calls = [];
	let source;
	let notified = () => {};
	const input = { registerSource: value => { source = value; return () => {}; } };
	const client = loadClient(f.source('dsh-client-ui-skill'));
	client.apply({
		effect: run => run(), on() {}, get: () => input,
		locale: { register() {}, bind: () => key => key }, slots: { inject() {} },
		uiConversation: { userText: { register() {} } },
		sessions: { subagentAddress() {}, binding: () => ({}), using: (_id, _options, cb) => cb({
			binding: { session: { getSnapshot: () => ({ openState: 'open' }) } },
		}) },
		remote: { $on: (event, listener) => onRemote.set(event, listener), skills: { list: async ({ sessionId }) => {
			calls.push(sessionId);
			return { ok: true, value: { skills: skillNames.map(name => ({ name, description: name, modelInvocable: true })) } };
		} } },
	});
	const candidates = async (session, query = '') => Array.from(await source.candidates(session, { query, signal: abort.signal }), v => v.name);
	assert.deepEqual(await candidates(a), ['old-skill']);
	assert.deepEqual(await candidates(b), ['old-skill']);
	assert.deepEqual(await candidates(a, 'old'), ['old-skill']);
	assert.deepEqual(calls, [a.sessionId, b.sessionId]);
	const off = source.subscribeLexicon(a, () => notified());
	t.after(off);
	// Keep the same session and source; the open-menu subscriber requests new candidates.
	let repaint;
	notified = () => { repaint = candidates(a, 'new'); };
	skillNames = ['old-skill', 'new-skill'];
	assert.equal(typeof handlers.get('skills/change'), 'function', 'Host must forward the existing skill registry event');
	handlers.get('skills/change')();
	const frame = (await next).value;
	assert.equal(frame.event, 'skills/change');
	assert.deepEqual(frame.args, []);
	onRemote.get(frame.event)?.(...frame.args);
	assert.ok(repaint, 'the already-open source must signal a repaint');
	assert.deepEqual(await repaint, ['new-skill']);
	assert.deepEqual(calls, [a.sessionId, b.sessionId, a.sessionId], 'idle session stays lazy');
	assert.deepEqual(await candidates(b, 'new'), ['new-skill']);
	assert.deepEqual(calls, [a.sessionId, b.sessionId, a.sessionId, b.sessionId]);
	assert.equal(source.onPick({ candidate: { name: 'new-skill' } }).text, '/new-skill ');
});

test('the active menu refreshes even if Lexical re-tracks the same draft', async t => {
	const f = fixture(t);
	const { patchDshSkillMenu } = await import('./patch-dsh-skill-menu.mjs');
	patchDshSkillMenu(f.root);
	assert.equal(patchDshSkillMenu(f.root), 0, 'the runtime patch is idempotent');
	const window = { __ModuleLoader__: { load({ factory }) {
		const deps = { 'react/jsx-runtime': { jsx() {}, jsxs() {} }, '@deepseek-ai/cordis': { Service: class {} }, '@deepseek-ai/dsh-client-store': { createSnapshotStore(initial) {
				let value = initial;
				return { getSnapshot: () => value, set: next => { value = next; } };
		} } };
		window.Controller = factory(name => deps[name] ?? {}).Controller;
	} } };
	const source = f.source('dsh-client-ui-input-trigger').replace('exports.apply=apply;', 'exports.apply=apply; exports.Controller=InputTriggerController;');
	runInNewContext(source, { window, AbortController, console }, { displayErrors: false });
	let notify;
	let names = ['old-skill'];
	const skill = { name: 'skill', trigger: '/', lexicon: () => names,
		subscribeLexicon(_session, listener) { notify = listener; return () => {}; },
		async candidates() { return names.map(name => ({ name })); } };
	const roster = { all: () => [skill], sources: () => [skill] };
	const controller = new window.Controller({ sessionId: 'existing', roster, actx: {} });
	t.after(() => controller.dispose());
	const track = () => controller.track('/', 1, { tier: 'plain' }, 1);
	const items = () => Array.from(controller.menu.getSnapshot().groups[0]?.items ?? [], item => item.name);
	track(); await setImmediate();
	assert.deepEqual(items(), ['old-skill']);
	names = ['new-skill'];
	notify();
	track(); // An unchanged composer render can replace the hit object before the microtask.
	await setImmediate();
	assert.deepEqual(items(), ['new-skill']);
	controller.dismiss();
	notify(); await setImmediate();
	assert.equal(controller.menu.getSnapshot().open, false);
});

test('the first installed skill invalidates a snapshot taken before the directory exists', { timeout: 3000 }, async t => {
	const state = {};
	let keepAlive;
	const parent = temporaryDirectory(t, async () => {
		clearTimeout(keepAlive);
		clearTimeout(state.skillWatchTimer);
		const watcher = state.skillWatcher;
		if (watcher) {
			const closed = once(watcher, 'close');
			watcher.close();
			await closed;
		}
	});
	const root = join(parent, 'skills');
	const source = readFileSync(new URL('../../dsh-plugins/vssaros-skills/lib/index.js', import.meta.url), 'utf8');
	const start = source.indexOf('function ensureSkillWatcher()');
	const end = source.indexOf('\n\t// 技能来源', start);
	assert.ok(start > 0 && end > start);
	let changed;
	const invalidated = new Promise(resolve => { changed = resolve; });
	state.providerControl = { invalidate: changed };
	const ensure = runInNewContext(`${source.slice(start, end)}\nensureSkillWatcher`, { state, config: {}, skillsRootOf: () => root, existsSync, watch, dirname, basename, join, setTimeout, clearTimeout });
	// Keep the native watcher unref'ed while this test awaits its notification.
	keepAlive = setTimeout(() => {}, 3000);
	ensure();
	assert.equal(existsSync(root), false, 'catalog reads must not create the skills directory');
	mkdirSync(join(root, 'first-skill'), { recursive: true });
	await invalidated;
});
