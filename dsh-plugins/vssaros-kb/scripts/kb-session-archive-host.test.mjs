import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { bindFoundation } from '../lib/foundationRef.js';
import * as foundationLock from '../../vssaros-foundation/lib/lock.js';
import { createArchiveState } from '../lib/core/kbSessionArchiveSettings.js';

// Use the installed runtime only as a module source. No CLI profile, real user data, HTTP or model account is loaded.
const installation = process.env.DSH_INSTALL_DIR || (process.env.DSH_RUNTIME_NM
	? join(process.env.DSH_RUNTIME_NM, '@deepseek-ai', 'dsh') : undefined);
const options = { timeout: 10_000, skip: !installation && 'Set DSH_INSTALL_DIR or DSH_RUNTIME_NM to a packaged DSH runtime' };
const provider = 'kb-archive-test';
const model = 'scripted';

function textBlocks(text, reason = 'stop') {
	return [
		{ type: 'block-start', index: 0, blockType: 'text' },
		{ type: 'text-delta', index: 0, text },
		{ type: 'block-end', index: 0, block: { type: 'text', text } },
		{ type: 'finish', reason: { kind: reason } },
	];
}

function deliver(path, id = 'archive-present-call', preamble) {
	const name = 'present';
	const args = JSON.stringify({ files: [{ path, description: 'Synthetic delivery' }] });
	const index = preamble ? 1 : 0;
	return [
		...(preamble ? textBlocks(preamble).slice(0, -1) : []),
		{ type: 'block-start', index, blockType: 'tool-call' },
		{ type: 'tool-call-delta', index, id, name, argumentsDelta: args },
		{ type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: args } },
		{ type: 'finish', reason: { kind: 'tool-calls' } },
	];
}

function bounded(promise, label) {
	let timer;
	const deadline = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), 3_000); });
	return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function fixture(t, persistent = false) {
	const root = await mkdtemp(join(tmpdir(), 'vssaros-kb-archive-host-'));
	let ctx;
	t.after(async () => {
		try { await ctx?.fiber.dispose(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const req = createRequire(join(installation, 'package.json'));
	assert.equal(req('./package.json').name, '@deepseek-ai/dsh');
	const load = name => import(pathToFileURL(req.resolve(`@deepseek-ai/${name}`)).href);
	const [{ Context }, { LlmAdapter, createUserMessage }] = await Promise.all([load('cordis'), load('dsh-llm')]);
	ctx = new Context();
	const packages = [
		['dsh-session-store', 'sessions'], ['dsh-session-data-persisted', 'sessionData'],
		['dsh-session-projection', 'sessionProjections'], ['dsh-system-prompt', 'systemPrompt'],
		['dsh-llm', 'llm'], ['dsh-tools', 'tools'], ['dsh-agent', 'agents'],
		['dsh-agent-loop', 'agentLoop'], ['dsh-fs-local', 'fs', { cwd: root }],
		['dsh-working-directory', 'workingDirectory', { defaultDirectory: root }],
		['dsh-tool-registry-native'], ['dsh-tool-present', undefined, { maxFiles: 4 }],
	];
	if (persistent) { packages.push(['dsh-session-persistence-jsonl', 'sessionPersistence', { root: join(root, 'session-store'), compression: 'none' }]); }
	for (const [name, service, config] of packages) {
		const module = await load(name);
		await bounded(ctx.plugin(module.default ?? module, config), `mount ${name}`);
		if (service) { assert.ok(ctx.get(service), `Missing real service ${service}`); }
	}
	assert.equal(!!ctx.get('sessionPersistence'), persistent);
	const scripted = new Map();
	const requests = [];
	class ScriptedAdapter extends LlmAdapter {
		async resolveModel(route, id) {
			return { provider: route, id, name: id, inputModalities: ['text'], context: { contextWindow: 200_000 } };
		}
		async *stream(request) {
			requests.push(request);
			const script = scripted.get(request.sessionId)?.shift();
			assert.ok(script, `Unexpected model call for ${request.sessionId}`);
			yield* typeof script === 'function' ? script(request) : script;
		}
	}
	ctx.llm.registerAdapter([provider], new ScriptedAdapter());
	const events = [];
	ctx.on('session/event', (session, event) => { events.push({ session, event }); });
	const eventsOf = (session, type) => events.filter(item => item.session === session && (type === undefined || item.event.type === type)).map(item => item.event);
	const userMessage = (text, source) => createUserMessage({ content: [{ type: 'text', text }], source });
	return {
		ctx, root, requests, events, eventsOf,
		async create(sessionId, scripts, extra = {}) {
			const dir = join(root, sessionId);
			await mkdir(dir);
			const cwd = await realpath(dir);
			scripted.set(sessionId, [...scripts]);
			const handle = await bounded(ctx.agents.create({ sessionId, meta: { cwd }, agentOptions: { provider, model }, ...extra }), `create ${sessionId}`);
			return { cwd, ...handle };
		},
		send(agent, prompt = 'Synthetic prompt', source = { kind: 'user' }) {
			agent.followup(userMessage(prompt, source));
		},
		inject(agent, text, source) { agent.inject(userMessage(text, source)); },
		async idle(agent) { await bounded(agent.whenIdle(), `await ${agent.id}`); },
	};
}

test('alpha.4: successful present, committed final text, session identity and turn boundary are genuine events', options, async t => {
	const f = await fixture(t);
	const a = await f.create('session-archive-a', [deliver('report.md'), textBlocks('# Final report'), textBlocks('Second turn')]);
	const b = await f.create('session-archive-b', [textBlocks('Other session')]);
	const scoped = [];
	a.agent.ctx.on('session/event', (session, event) => { scoped.push({ session, event }); });
	const path = join(a.cwd, 'report.md');
	await writeFile(path, '# Synthetic report bytes');
	f.send(a.agent);
	f.send(b.agent);
	await Promise.all([f.idle(a.agent), f.idle(b.agent)]);
	f.send(a.agent, 'A second synthetic prompt');
	await f.idle(a.agent);
	const session = a.agent.session;
	assert.equal(a.agent.id, 'session-archive-a');
	assert.equal(session.id, a.agent.id);
	assert.equal(session.header.id, session.id);
	assert.equal(session.header.origin, undefined);
	assert.equal(f.ctx.sessions.get(session.id), session);
	assert.equal(session.header.cwd, a.cwd);
	assert.equal(f.ctx.workingDirectory.get(session), a.cwd);
	assert.notEqual(b.cwd, a.cwd);
	assert.equal(f.eventsOf(b.agent.session, 'deliverables/presented').length, 0);
	assert.deepEqual(scoped.map(entry => entry.event), f.eventsOf(session));
	assert.ok(scoped.every(entry => entry.session === session));
	const [delivery] = f.eventsOf(session, 'deliverables/presented');
	assert.equal(f.eventsOf(session, 'deliverables/presented').length, 1);
	assert.deepEqual(delivery.data, { turn: 1, callId: 'archive-present-call', files: [{ path, description: 'Synthetic delivery' }] });
	const [trigger, final, followup] = f.eventsOf(session, 'assistant/message');
	assert.equal(trigger.data.message.content[0].type, 'tool-call');
	assert.deepEqual(final.data.message.content, [{ type: 'text', text: '# Final report' }]);
	assert.equal(final.data.message.source.kind, 'model');
	assert.equal(final.surfaceOp, 'append');
	assert.equal(final.data.interrupted, undefined);
	assert.deepEqual([final.data.turn, final.data.step, followup.data.turn], [1, 2, 2]);
	const [start1, start2] = f.eventsOf(session, 'turn/start');
	const [step1] = f.eventsOf(session, 'step/start');
	const [user] = f.eventsOf(session, 'user/message');
	assert.equal(user.data.source.kind, 'user');
	assert.equal(user.data.turn, undefined);
	assert.ok(start1.seq < step1.seq && step1.seq < user.seq && user.seq < trigger.seq);
	const [end1, end2] = f.eventsOf(session, 'turn/end');
	assert.deepEqual([end1.data, end2.data], [1, 2].map(turn => ({ turn, reason: { kind: 'completed' } })));
	assert.deepEqual([start1.seq, trigger.seq, delivery.seq, final.seq, end1.seq, start2.seq, followup.seq, end2.seq].sort((x, y) => x - y),
		[start1.seq, trigger.seq, delivery.seq, final.seq, end1.seq, start2.seq, followup.seq, end2.seq]);
	assert.deepEqual(f.requests.map(request => request.sessionId).sort(), [session.id, session.id, session.id, b.agent.session.id].sort());
	assert.ok(f.requests.find(request => request.sessionId === session.id).tools?.some(tool => tool.name === 'present'));
});

test('alpha.4: failed present produces no delivery; live cancel preserves partial text but does not complete the turn', options, async t => {
	const f = await fixture(t);
	const partial = Promise.withResolvers();
	const a = await f.create('session-archive-failure', [deliver('missing.md'), textBlocks('No delivery'), deliver('exists.md', 'before-cancel'), async function* (request) {
		yield { type: 'block-start', index: 0, blockType: 'text' };
		yield { type: 'text-delta', index: 0, text: 'Partial text, not a final reply' };
		partial.resolve();
		if (!request.signal.aborted) { await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true })); }
		request.signal.throwIfAborted();
	}]);
	const session = a.agent.session;
	await writeFile(join(a.cwd, 'exists.md'), 'Synthetic file delivered before cancellation');
	f.send(a.agent);
	await f.idle(a.agent);
	assert.equal(f.eventsOf(session, 'deliverables/presented').length, 0);
	const [error] = f.eventsOf(session, 'tool/result');
	assert.equal(error.data.message.isError, true);
	f.send(a.agent);
	await bounded(partial.promise, 'partial assistant stream');
	a.agent.cancel({ kind: 'user' });
	await f.idle(a.agent);
	const [delivery] = f.eventsOf(session, 'deliverables/presented');
	assert.equal(delivery.data.turn, 2);
	const [success, abort] = f.eventsOf(session, 'turn/end');
	assert.deepEqual(success.data, { turn: 1, reason: { kind: 'completed' } });
	assert.deepEqual(abort.data, { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } });
	const interrupted = f.eventsOf(session, 'assistant/message').at(-1);
	assert.equal(interrupted.data.interrupted, true);
	assert.deepEqual(interrupted.data.message.content, [{ type: 'text', text: 'Partial text, not a final reply' }]);
	assert.ok(delivery.seq < interrupted.seq && interrupted.seq < abort.seq);
});

test('alpha.4: persisted opening history never publishes as live session events', options, async t => {
	const f = await fixture(t);
	const source = await f.create('session-archive-source', [deliver('history.md'), textBlocks('Historical final')]);
	await writeFile(join(source.cwd, 'history.md'), 'Prior delivery bytes');
	f.send(source.agent);
	await f.idle(source.agent);
	const seed = await source.agent.session.readEvents();
	assert.ok(seed.some(event => event.type === 'deliverables/presented'));
	assert.equal(seed[0].seq, 0);
	const restored = await f.create('session-archive-seeded', [textBlocks('Live final')], { seed });
	const session = restored.agent.session;
	assert.equal(session.firstLiveSeq, seed.length);
	assert.deepEqual(await session.readEvents(0, seed.length), seed);
	assert.deepEqual(f.eventsOf(session, 'deliverables/presented'), []);
	assert.deepEqual(f.eventsOf(session, 'turn/end'), []);
	f.send(restored.agent);
	await f.idle(restored.agent);
	const [start] = f.eventsOf(session, 'turn/start');
	const [end] = f.eventsOf(session, 'turn/end');
	assert.deepEqual(end.data, { turn: 2, reason: { kind: 'completed' } });
	assert.ok(start.seq >= session.firstLiveSeq);
	assert.ok(f.eventsOf(session).every(event => event.seq >= session.firstLiveSeq));
	assert.deepEqual(await session.readEvents(start.seq, end.seq + 1),
		f.eventsOf(session).filter(event => start.seq <= event.seq && event.seq <= end.seq));
});

test('alpha.4: token-ceiling reply commits assistant content but does not complete the turn', options, async t => {
	const f = await fixture(t);
	const run = await f.create('session-archive-token-limit', [textBlocks('【交付定稿】\nTruncated reply', 'max-tokens')]);
	f.send(run.agent);
	await f.idle(run.agent);
	const [message] = f.eventsOf(run.agent.session, 'assistant/message');
	const [end] = f.eventsOf(run.agent.session, 'turn/end');
	assert.equal(message.data.message.content[0].text, '【交付定稿】\nTruncated reply');
	assert.deepEqual(end.data, { turn: 1, reason: { kind: 'max-tokens' } });
	assert.ok(message.seq < end.seq);
});

test('alpha.4: an injected working-directory notice can precede genuine user input', options, async t => {
	const f = await fixture(t);
	const a = await f.create('session-archive-context', [textBlocks('Final')]);
	f.inject(a.agent, 'Externally supplied context, not a request', { kind: 'working-directory' });
	f.send(a.agent);
	await f.idle(a.agent);
	const messages = f.eventsOf(a.agent.session, 'user/message');
	assert.deepEqual(messages.slice(0, 2).map(event => event.data.source.kind), ['working-directory', 'user']);
	const [step] = f.eventsOf(a.agent.session, 'step/start');
	const [reply] = f.eventsOf(a.agent.session, 'assistant/message');
	assert.ok(step.seq < messages[0].seq && messages[0].seq < messages[1].seq && messages[1].seq < reply.seq);
});

async function archiveFixture(t, { persistent = false, autoStart = true, expireCatalog = false } = {}) {
	const { installSessionArchiveHost } = await import('../lib/core/kbSessionArchiveHost.js');
	const f = await fixture(t, persistent);
	const target = { vaultId: 'local-test-vault', category: '知识库列表/交付' };
	const vaultRoot = join(f.root, 'local-vault');
	const noteDir = join(vaultRoot, target.category);
	await mkdir(noteDir, { recursive: true });
	await mkdir(join(vaultRoot, '数据源', 'raw'), { recursive: true });
	bindFoundation(foundationLock);
	const archiveState = createArchiveState({
		dir: join(f.root, 'archive-state'),
		getTargets: async () => [{ vaultId: target.vaultId, categories: !expireCatalog || (await readdir(join(vaultRoot, '知识库列表'))).includes('交付') ? [target.category] : [] }],
	});
	const reports = [];
	const start = () => installSessionArchiveHost(f.ctx, {
		archiveState,
		resolveVault: async id => id === target.vaultId ? vaultRoot : undefined,
		refreshDerived: async () => {},
		report: async (session, result) => { reports.push({ session, ...result }); },
	});
	const host = autoStart ? start() : undefined;
	return {
		...f, reports, host, start, vaultRoot, archiveState,
		async configure(enabled) {
			const { revision: expectedRevision } = await archiveState.getSettings();
			assert.ok((await archiveState.setSettings({ enabled, ...target, expectedRevision })).ok);
		},
		async finish(agent) {
			await f.idle(agent);
			await bounded(host.whenIdle(), 'archive Host drain');
		},
		async notes() {
			return Promise.all((await readdir(noteDir)).sort().map(async file => ({ file, text: await readFile(join(noteDir, file), 'utf8') })));
		},
	};
}

test('archive Host publishes official present and explicit final text into the configured local vault', options, async t => {
	const f = await archiveFixture(t);
	try {
		await f.configure(true);
		const a = await f.create('session-archive-production', [deliver('report.md'), textBlocks('【交付定稿】\n# Final deliverable\n\nExplicit draft body')]);
		const b = await f.create('session-archive-normal-chat', [
			deliver('missing.md', 'unsuccessful-present', '【交付定稿】\nNot the final assistant message'),
			textBlocks('# Ordinary chat\n\nNot a final draft'),
		]);
		const bytes = '# Source report\n\nFinished artifact body\n';
		await writeFile(join(a.cwd, 'report.md'), bytes);
		f.inject(a.agent, 'Externally supplied context, not a request', { kind: 'working-directory' });
		f.send(a.agent);
		f.send(b.agent);
		await Promise.all([f.idle(a.agent), f.idle(b.agent)]);
		await bounded(f.host.whenIdle(), 'archive Host drain');
		const notes = await f.notes();
		assert.equal(notes.length, 2);
		assert.ok(notes.every(({ text }) => /sessionArchiveVisibility: local-only/.test(text)));
		assert.equal(notes.filter(({ text }) => text.includes('Finished artifact body')).length, 1);
		assert.equal(notes.filter(({ text }) => text.includes('Explicit draft body')).length, 1);
		assert.ok(notes.every(({ text }) => !text.includes('【交付定稿】') && !text.includes('Ordinary chat')));
		assert.ok(notes.every(({ text }) => !text.includes('Externally supplied context')));
		const raw = await readdir(join(f.vaultRoot, '数据源', 'raw'), { encoding: 'utf8', recursive: true, withFileTypes: true });
		const originals = raw.filter(entry => entry.isFile());
		assert.equal(originals.length, 1);
		const [original] = originals;
		assert.equal(await readFile(join(original.parentPath, original.name), 'utf8'), bytes);
		assert.deepEqual(await f.archiveState.pending(), []);
	} finally { await f.host.dispose(); }
});

test('archive Host reports a removed target without changing the completed reply', options, async t => {
	const f = await archiveFixture(t, { expireCatalog: true });
	try {
		await f.configure(true);
		const a = await f.create('session-archive-invalid-target', [textBlocks('【交付定稿】\nKeep the normal delivery')]);
		await rm(join(f.vaultRoot, '知识库列表', '交付'), { recursive: true });
		f.send(a.agent);
		await f.finish(a.agent);
		assert.equal(f.eventsOf(a.agent.session, 'turn/end').at(-1).data.reason.kind, 'completed');
		assert.deepEqual(f.reports[0]?.items, [{ status: 'failed', reason: 'missing-target' }]);
		assert.deepEqual(await readdir(join(f.vaultRoot, '知识库列表')), []);
		assert.deepEqual(await f.archiveState.pending(), []);
	} finally { await f.host.dispose(); }
});

test('archive Host uses the directory at each official delivery, not the initial or later directory', options, async t => {
	const f = await archiveFixture(t);
	try {
		await f.configure(true);
		const working = join(f.root, 'new-root');
		const later = join(f.root, 'later-root');
		await Promise.all([mkdir(working), mkdir(later)]);
		const a = await f.create('session-archive-change-root', [deliver('new.md'), textBlocks('No text archive'), textBlocks('Final after directory notice')]);
		await writeFile(join(working, 'new.md'), '# Archive from the changed directory');
		await f.ctx.workingDirectory.set(a.agent, working);
		const stop = f.ctx.on('session/event', (s, e) => {
			if (s === a.agent.session && e.type === 'deliverables/presented') {
				queueMicrotask(() => { void f.ctx.workingDirectory.set(a.agent, later).catch(() => {}); });
			}
		});
		try { f.send(a.agent); await f.finish(a.agent); } finally { stop(); }
		const notes = await f.notes();
		assert.equal(notes.length, 1, JSON.stringify({ reports: f.reports.map(r => r.items), events: (await a.agent.session.readEvents()).filter(e => e.type === 'workspace-root/change' || e.type === 'deliverables/presented' || e.type === 'turn/end' || e.type === 'tool/result').map(e => [e.type, e.data]) }));
		assert.match(notes[0].text, /changed directory/);
		const events = await a.agent.session.readEvents();
		const delivery = events.find(event => event.type === 'deliverables/presented');
		const changes = events.filter(event => event.type === 'workspace-root/change');
		assert.ok(changes[0].seq < delivery.seq && delivery.seq < changes[1].seq && changes[1].seq < events.find(event => event.type === 'turn/end').seq);
	} finally { await f.host.dispose(); }
});

test('archive Host ignores disabled runs, seed history and non-completed turns', options, async t => {
	const f = await archiveFixture(t);
	try {
		const disabled = await f.create('session-archive-disabled', [deliver('disabled.md'), textBlocks('【交付定稿】\nDisabled body')]);
		await writeFile(join(disabled.cwd, 'disabled.md'), '# Disabled artifact');
		f.send(disabled.agent);
		await f.finish(disabled.agent);
		assert.deepEqual(await f.notes(), []);
		const seed = await disabled.agent.session.readEvents();
		await f.configure(true);
		const seeded = await f.create('session-archive-seed-production', [textBlocks('Unmarked live reply')], { seed });
		const maxTokens = await f.create('session-archive-max-tokens-production', [textBlocks('【交付定稿】\nIncomplete body', 'max-tokens')]);
		const partial = Promise.withResolvers();
		const cancelled = await f.create('session-archive-cancel-production', [deliver('cancelled.md'), async function* (request) {
			yield { type: 'block-start', index: 0, blockType: 'text' };
			yield { type: 'text-delta', index: 0, text: '【交付定稿】\nPartial cancellation' };
			partial.resolve();
			if (!request.signal.aborted) { await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true })); }
			request.signal.throwIfAborted();
		}]);
		await writeFile(join(cancelled.cwd, 'cancelled.md'), '# Pre-cancel artifact');
		const side = await f.create('session-archive-side-production', [textBlocks('【交付定稿】\nSide reply')], {
			meta: { origin: 'side', parentSession: disabled.agent.session.id },
		});
		const synthetic = await f.create('session-archive-synthetic-production', [textBlocks('【交付定稿】\nUnsolicited reply')]);
		f.send(seeded.agent);
		f.send(maxTokens.agent);
		f.send(cancelled.agent);
		f.send(side.agent);
		f.send(synthetic.agent, 'Synthetic prompt that must not authorize archiving', { kind: 'working-directory' });
		await bounded(partial.promise, 'cancel after official present');
		cancelled.agent.cancel({ kind: 'user' });
		await Promise.all([seeded, maxTokens, cancelled, side, synthetic].map(run => f.idle(run.agent)));
		assert.equal(f.eventsOf(cancelled.agent.session, 'deliverables/presented').length, 1);
		assert.equal(f.eventsOf(cancelled.agent.session, 'turn/end').at(-1).data.reason.kind, 'aborted');
		assert.equal(side.agent.session.header.origin, 'side');
		assert.equal(f.eventsOf(synthetic.agent.session, 'turn/end').at(-1).data.reason.kind, 'completed');
		await bounded(f.host.whenIdle(), 'archive Host drain');
		assert.deepEqual(await f.notes(), []);
		assert.deepEqual(await f.archiveState.pending(), []);
	} finally { await f.host.dispose(); }
});

test('archive Host recovers a queued turn from real temporary JSONL without a live agent', options, async t => {
	const f = await archiveFixture(t, { persistent: true, autoStart: false });
	await f.configure(true);
	const sessionId = 'session-archive-cold-recovery';
	const run = await f.create(sessionId, [deliver('cold.md'), textBlocks('【交付定稿】\nCold stored final')]);
	const session = run.agent.session;
	await writeFile(join(run.cwd, 'cold.md'), '# Cold persisted artifact');
	f.send(run.agent);
	await f.idle(run.agent);
	const [start] = f.eventsOf(session, 'turn/start');
	const [end] = f.eventsOf(session, 'turn/end');
	assert.ok(await f.ctx.sessions.flush(session));
	const { revision } = await f.archiveState.getSettings();
	assert.ok(await f.archiveState.enqueue({ sessionId, turn: 1, from: start.seq, to: end.seq }, revision));
	await bounded(run.dispose(), 'release cold Session write handle');
	assert.equal(f.ctx.sessions.get(sessionId), undefined);
	const host = f.start();
	try {
		await bounded(host.whenIdle(), 'recover persisted turn');
		assert.equal(f.ctx.sessions.get(sessionId), undefined);
		const notes = await f.notes();
		assert.equal(notes.length, 2);
		assert.ok(notes.some(({ text }) => text.includes('# Cold persisted artifact')));
		assert.ok(notes.some(({ text }) => text.includes('Cold stored final')));
		assert.deepEqual(await f.archiveState.pending(), []);
	} finally { await host.dispose(); }
	const restarted = f.start();
	try {
		await bounded(restarted.whenIdle(), 'rerun recovery with an empty queue');
		assert.equal((await f.notes()).length, 2);
		const reopened = await bounded(f.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions: { provider, model } }), 'reopen archived session');
		try {
			await bounded(restarted.whenIdle(), 'publish only the stored receipt');
			assert.ok(f.reports.some(result => result.session === reopened.agent.session && result.turn === 1 && result.items.length === 2));
			assert.equal((await f.notes()).length, 2);
		} finally { await reopened.dispose(); }
	} finally { await restarted.dispose(); }
});

test('product apply authenticates archive settings, enforces CAS, and publishes the turn-tail wire receipt', options, async t => {
	const f = await fixture(t, true);
	const previousInstallDir = process.env.DSH_INSTALL_DIR;
	if (!previousInstallDir) {
		process.env.DSH_INSTALL_DIR = installation;
		t.after(() => { if (previousInstallDir === undefined) { delete process.env.DSH_INSTALL_DIR; } else { process.env.DSH_INSTALL_DIR = previousInstallDir; } });
	}
	const [foundation, knowledgeBase] = await Promise.all([
		import('../../vssaros-foundation/lib/index.js'),
		import('../lib/index.js'),
	]);
	await bounded(f.ctx.plugin(foundation), 'mount the production foundation');
	assert.ok(f.ctx.get('vssarosFoundation'));
	const routes = new Map();
	const connection = {};
	f.ctx.provide('connection', connection);
	f.ctx.provide('webServer', {
		register(route) {
			assert.ok(!routes.has(route.path), `Duplicate route ${route.path}`);
			routes.set(route.path, route);
			return () => { routes.delete(route.path); };
		},
	});
	const vaultId = 'ext-archive-route-fixture';
	const category = '知识库列表/会话交付';
	const vault = join(f.root, 'route-vault');
	const dataRoot = join(f.root, 'product-data');
	await mkdir(join(vault, category), { recursive: true });
	await mkdir(join(vault, '数据源', 'raw'), { recursive: true });
	const previousNote = join(vault, category, 'existing-note.md');
	const previousBytes = '---\ntype: concept\nstatus: active\n---\n\n# Keep existing status\n';
	await writeFile(previousNote, previousBytes);
	const kb = f.ctx.plugin(knowledgeBase, {
		hostHalf: true, dataRoot, dshHome: join(f.root, 'home'), kbRoot: join(f.root, 'vault-container'),
		kbVaults: [{ id: vaultId, path: vault, name: 'Isolated route vault' }],
	});
	let session;
	const key = 'vssaros-session-archive';
	try {
		await bounded(kb, 'mount the real knowledge base apply');
		const route = routes.get('/x/kb');
		assert.equal(route?.kind, 'prefix');
		assert.equal(route.auth, 'required');
		const owner = { principal: { kind: 'owner' } };
		const guest = { principal: { kind: 'guest' } };
		async function request(method, { peer = owner, body, headers = {}, url = '/x/kb/api/session-archive-settings' } = {}) {
			const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
			Object.assign(req, { method, url, headers });
			const reply = {};
			await route.handler(req, {
				writeHead(status, responseHeaders) { Object.assign(reply, { status, responseHeaders }); },
				end(payload) { reply.body = payload; },
			}, peer);
			assert.equal(typeof reply.status, 'number', 'the handler must terminate each request');
			if (reply.responseHeaders['content-type']?.startsWith('application/json')) { reply.body = JSON.parse(reply.body); }
			return reply;
		}
		const readyBy = Date.now() + 2_000;
		let initial = await request('GET');
		while (Date.now() < readyBy) {
			if (initial.status === 200) { break; }
			await delay(10);
			initial = await request('GET');
		}
		assert.equal(initial.status, 200, JSON.stringify(initial));
		// ★ 默认关闭：宿主不再自动建专用分类/启用，用户必须显式开启。
		assert.equal(initial.body.settings.enabled, false, 'session archive must stay disabled until the user enables it');
		assert.deepEqual(initial.body.settings, { enabled: false, vaultId: null, category: null, revision: 0, changedAt: 0 });
		const enabled = await request('POST', { body: { enabled: true, vaultId, category, expectedRevision: 0 }, headers: { 'content-type': 'application/json' } });
		assert.equal(enabled.status, 200, JSON.stringify(enabled));
		initial = await request('GET');
		assert.equal(initial.responseHeaders['cache-control'], 'no-store');
		assert.deepEqual(initial.body, {
			ok: true,
			settings: { enabled: true, vaultId, category, revision: 1, changedAt: initial.body.settings.changedAt },
			targets: [{ vaultId, name: 'Isolated route vault', categories: [category] }],
		});
		assert.ok(initial.body.settings.changedAt > 0, 'default provisioning must record a change time');
		const settings = { enabled: true, vaultId, category, expectedRevision: 1 };
		const json = { 'content-type': 'application/json' };
		assert.equal((await request('GET', { peer: null })).status, 401);
		assert.equal((await request('GET', { peer: guest })).status, 403);
		connection.requestRejection = () => undefined; // Older route-level admission must not bypass the owner check.
		const forbidden = await request('POST', { peer: guest, headers: json, body: settings });
		assert.equal(forbidden.status, 403);
		assert.deepEqual(forbidden.body, { ok: false, code: 'forbidden' });
		assert.equal((await request('PUT')).status, 405);
		assert.equal((await request('POST', { body: settings })).status, 415);
		assert.equal((await request('POST', { body: settings, headers: { ...json, 'sec-fetch-site': 'cross-site' } })).status, 415);
		assert.equal((await request('POST', { body: '{', headers: json })).status, 400);
		assert.equal((await request('POST', { body: 'x'.repeat(4097), headers: json })).status, 413);
		const invalid = await request('POST', { body: { ...settings, category: '知识库列表/不在名单' }, headers: json });
		assert.equal(invalid.status, 400);
		assert.equal(invalid.body.code, 'invalid_target');
		assert.equal((await request('POST', { body: { ...settings, path: vault }, headers: json })).status, 400);
		assert.deepEqual((await request('GET')).body, initial.body, 'rejected requests must not mutate configuration');
		const disabled = await request('POST', { body: { ...settings, enabled: false }, headers: json });
		assert.equal(disabled.status, 200, JSON.stringify(disabled));
		assert.deepEqual(disabled.body.settings, { enabled: false, vaultId, category, revision: 2, changedAt: disabled.body.settings.changedAt });
		const saved = await request('POST', { body: { ...settings, expectedRevision: 2 }, headers: json });
		assert.equal(saved.status, 200, JSON.stringify(saved));
		assert.deepEqual(saved.body.settings, { enabled: true, vaultId, category, revision: 3, changedAt: saved.body.settings.changedAt });
		assert.ok(saved.body.settings.changedAt > 0);
		const stale = await request('POST', { body: { ...settings, enabled: false }, headers: json });
		assert.equal(stale.status, 409);
		assert.equal(stale.body.code, 'stale_revision');
		assert.deepEqual(stale.body.settings, saved.body.settings);
		assert.deepEqual((await request('GET')).body.settings, saved.body.settings);
		const run = await f.create('session-archive-product-route', [deliver('route.md'), textBlocks('An unmarked reply')]);
		await writeFile(join(run.cwd, 'route.md'), '# Archived by the actual route\n');
		session = run.agent.session;
		const projection = f.ctx.sessionProjections;
		assert.deepEqual(projection.snapshot(session, [key]).values, { [key]: {} });
		const changed = Promise.withResolvers();
		const off = projection.onEventChanged((source, changes, seq) => {
			const update = changes.find(entry => entry.key === key);
			if (source === session && update) { changed.resolve({ value: update.val, seq }); }
		});
		try {
			f.send(run.agent);
			await f.idle(run.agent);
			const { value, seq } = await bounded(changed.promise, 'production session archive wire update');
			assert.deepEqual(Object.keys(value), ['1']);
			const [item] = value[1];
			assert.equal(value[1].length, 1);
			assert.deepEqual(item, { status: 'archived', vaultId, note: item.note });
			assert.ok(item.note.startsWith(`${category}/`) && item.note.endsWith('.md'));
			const text = await readFile(join(vault, item.note), 'utf8');
			assert.match(text, /sessionArchiveVisibility: local-only/);
			assert.match(text, /Archived by the actual route/);
			assert.equal(await readFile(previousNote, 'utf8'), previousBytes);
			const originalKey = text.match(/sessionArchiveKey: ([a-f0-9]{64})/)?.[1];
			assert.ok(originalKey);
			const docUrl = '/x/kb/doc?' + new URLSearchParams({ archiveVault: vaultId, archiveNote: item.note });
			const doc = await request('GET', { url: docUrl });
			assert.match(doc.body, /Archived by the actual route/);
			const originalUrl = '/x/kb/api/session-archive-original?' + new URLSearchParams({ vault: vaultId, key: originalKey, name: 'original.md' });
			assert.ok(doc.body.includes(originalUrl.replaceAll('&', '&amp;')));
			const original = await request('GET', { url: originalUrl });
			assert.equal(original.status, 200);
			assert.match(original.responseHeaders['content-disposition'], /^attachment/);
			assert.equal(String(original.body), '# Archived by the actual route\n');
			assert.equal((await request('GET', { url: originalUrl, peer: guest })).status, 403);
			assert.equal((await request('GET', { url: originalUrl.replace('original.md', '..%2Froute.md') })).status, 404);
			const [record] = await session.readEvents(seq, seq + 1);
			assert.equal(record.type, 'plugin:vssaros/session-archive');
			assert.equal(record.ignorable, true);
			assert.deepEqual(record.data, { turn: 1, items: [item] });
			assert.deepEqual(projection.snapshot(session, [key]).values, { [key]: value });
			const stateFile = join(dataRoot, '.kb-session-archive.json');
			const settledBy = Date.now() + 2_000;
			let state = JSON.parse(await readFile(stateFile, 'utf8'));
			while (state.pending.length && Date.now() < settledBy) {
				await delay(10);
				state = JSON.parse(await readFile(stateFile, 'utf8'));
			}
			assert.deepEqual(state.pending, []);
		assert.equal(state.completed.length, 1);
		assert.deepEqual(state.completed[0], { sessionId: session.id, turn: 1, revision: 3,
			from: f.eventsOf(session, 'turn/start')[0].seq, to: f.eventsOf(session, 'turn/end')[0].seq });
		const outside = join(f.root, 'outside-index');
		assert.equal((await request('GET', { url: '/x/kb/api/view-data' })).status, 200);
		await mkdir(outside);
		await rm(join(vault, '.kb'), { recursive: true, force: true });
		await symlink(outside, join(vault, '.kb'), process.platform === 'win32' ? 'junction' : 'dir');
		const second = await f.create('session-archive-derived-boundary', [textBlocks('【交付定稿】\nDo not put this in an external index')]);
		const observed = Promise.withResolvers();
		const detach = projection.onEventChanged((source, changes) => {
			if (source === second.agent.session) { const update = changes.find(entry => entry.key === key); if (update) { observed.resolve(update.val); } }
		});
		try {
			f.send(second.agent);
			await f.idle(second.agent);
			const result = await bounded(observed.promise, 'safe index receipt');
			assert.equal(result[1][0].indexPending, true);
			const reopened = await request('GET', { url: '/x/kb/api/doc?' + new URLSearchParams({ uri: join(vault, result[1][0].note) }) });
			assert.equal(reopened.status, 200);
			assert.match(reopened.body.content, /Do not put this in an external index/);
			assert.equal(reopened.body.cached, false);
			assert.deepEqual(await readdir(outside), []);
		} finally { detach(); }
		await bounded(run.dispose(), 'close the production fixture session');
			const handle = await f.ctx.sessionPersistence.open(session.id, 'read');
			try { assert.deepEqual((await handle.read(seq, 1)).events, [record]); }
			finally { await handle.close(); }
		} finally { off(); }
	} finally { await kb.dispose(); }
	assert.equal(routes.has('/x/kb'), false);
	assert.deepEqual(f.ctx.sessionProjections.snapshot(session, [key]).values, {});
});
