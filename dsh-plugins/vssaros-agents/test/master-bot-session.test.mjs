import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import * as masterBot from '../lib/botSession.js';
import { BOT_IDENTITY_RECORD_TYPE, lastBotIdentityOf } from '../lib/core/botIdentity.js';
import { nativeInstallation, nativeMasterFixture, nativeMasterPermissions } from './native-master-fixture.mjs';

const shared = 'vssaros-shared';
const executorPreset = 'vssaros-master-exec';
const expectColor = "hsl(197 45% 42%)";
const sessionId = 'project.bot-01234567-89ab-4def-8123-0123456789ab';
const deferred = () => Promise.withResolvers();

async function fixture(t) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'master-bots-')));
	t.after(() => rm(root, { recursive: true, force: true }));
	const cwd = join(root, 'project');
	const external = join(root, 'external');
	await Promise.all([mkdir(join(cwd, 'nested'), { recursive: true }), mkdir(external)]);
	const bots = [
		{ id: 'reviewer', name: 'Reviewer', skills: ['folio-ui'], capabilities: ['analysis'], workspaces: { read: [cwd], write: [join(cwd, 'nested')] } },
		{ id: 'writer', name: 'Writer', workspaces: { write: [cwd] } },
		{ id: 'unscoped', name: 'Unscoped' },
		{ id: 'saros-claw', name: 'Hidden', workspaces: { write: [cwd] } },
	];
	const live = new Map();
	const stored = new Map();
	const calls = [];
	const attached = [];
	const workspaces = [];
	const controls = { beforeCreate: undefined, beforeFlush: undefined, append: true };
	const deps = {
		scan: async () => bots,
		presetOf: () => shared,
		preparePreset: async () => {},
		loadModelSelection: async () => () => calls.push('model'),
		loadAppend: async () => controls.append ? (session, type, data) => {
			calls.push('append');
			const seq = session.events.length;
			session.events.push({ type, data, ignorable: true, seq });
			return seq;
		} : undefined,
		getRuntime: () => ({
			workspaces: { list: () => workspaces },
			agents: { async create({ sessionId, meta, setup }) {
				await controls.beforeCreate?.();
				if (live.has(sessionId) || stored.has(sessionId)) { throw new Error('SessionAlreadyExists'); }
				calls.push('create');
				const session = { header: { id: sessionId, ...meta }, events: [] };
				live.set(sessionId, session);
				try { await setup({}, { id: sessionId, session }); }
				catch (error) { live.delete(sessionId); throw error; }
				calls.push('publish');
				return { agent: { id: sessionId, session }, dispose: async () => { live.delete(sessionId); calls.push('dispose'); } };
			} },
			defaults: { currentSelection: () => ({ provider: 'fake', model: 'fake' }) },
			presets: {
				resolve: async id => ({ id }),
				mount: async () => { calls.push('mount'); },
			},
			sessions: {
				get: id => live.get(id),
				async flush(session) {
					calls.push('flush');
					await controls.beforeFlush?.();
					stored.set(session.header.id, structuredClone(session));
					return true;
				},
			},
			persistence: {
				stat: async id => stored.get(id),
				async open(id, mode) {
					assert.equal(mode, 'read');
					const row = stored.get(id);
					if (!row) { throw new Error('not stored'); }
					return { header: row.header, read: async () => ({ events: row.events }), close: async () => {} };
				},
			},
			query: { async observeSession(id) {
				const row = live.get(id) ?? stored.get(id);
				if (!row) { throw new Error('not stored'); }
				const agentPreset = row.events.findLast(event => event.type === 'agent-preset/selected')?.data.agentPreset ?? row.header.agentPreset;
				const workingDirectory = row.events.findLast(event => event.type === 'workspace-root/change')?.data.cwd ?? row.header.cwd;
				return { ...row, projections: { values: { agentPreset, workingDirectory } }, [Symbol.dispose]() {} };
			} },
		}),
	};
	assert.equal(typeof masterBot.createMasterBotPort, 'function', 'Master-only host port must exist');
	return { ...masterBot.createMasterBotPort(deps), cwd, external, bots, live, stored, controls, calls, workspaces, attached };
}

test('Master lists eligible configured Bots and reports only project-root-wide write grants', async t => {
	const host = await fixture(t);
	const listed = await host.listMasterBots({ cwd: host.cwd });
	assert.deepEqual(listed.map(({ botId, name, writable }) => ({ botId, name, writable })), [
		{ botId: 'reviewer', name: 'Reviewer', writable: false },
		{ botId: 'writer', name: 'Writer', writable: true },
	]);
	assert.deepEqual(await host.listMasterBots({ cwd: host.external }), []);
	assert.deepEqual(listed[0].skills, ['folio-ui']);
	assert.deepEqual(listed[0].capabilities, ['analysis']);
	await assert.rejects(host.authorizeMasterBot({ botId: 'Reviewer', cwd: host.cwd }), { code: 'MASTER_BOT_NOT_FOUND' });
	await assert.rejects(host.authorizeMasterBot({ botId: 'unscoped', cwd: host.cwd }), { code: 'MASTER_BOT_CWD_DENIED' });
});

test('Master rejects canonical escapes through a granted project and cannot treat child write as root write', async t => {
	const host = await fixture(t);
	const link = join(host.cwd, 'escape');
	await symlink(host.external, link, 'junction');
	await assert.rejects(host.authorizeMasterBot({ botId: 'writer', cwd: link }), { code: 'MASTER_BOT_CWD_DENIED' });
	await assert.rejects(host.authorizeMasterBot({ botId: 'writer', cwd: undefined }), { code: 'MASTER_BOT_CWD_DENIED' });
	assert.equal((await host.authorizeMasterBot({ botId: 'reviewer', cwd: host.cwd })).writable, false);
});

test('Master creates exactly the reserved session and waits for durable identity without sending a turn', async t => {
	const host = await fixture(t);
	const flushed = deferred();
	const finish = deferred();
	host.controls.beforeFlush = () => { flushed.resolve(); return finish.promise; };
	const creation = host.createMasterBotSession({ botId: 'reviewer', cwd: host.cwd, sessionId });
	let finished = false;
	void creation.then(() => { finished = true; }, () => {});
	await Promise.race([flushed.promise, creation]);
	assert.equal(finished, false);
	assert.ok(!host.stored.has(sessionId));
	assert.ok(!host.calls.includes('publish'));
	finish.resolve();
	assert.deepEqual(await creation, { botId: 'reviewer', agentPreset: shared, sessionId, writable: false,
		skills: ['folio-ui'], capabilities: ['analysis'], executorPreset, persona: '', display: { name: 'Reviewer', color: expectColor } });
	const durable = host.stored.get(sessionId);
	assert.deepEqual(durable.events.map(e => e.type), [BOT_IDENTITY_RECORD_TYPE]);
	assert.equal(lastBotIdentityOf(durable.events).botId, 'reviewer');
	assert.equal(durable.header.cwd, host.cwd);
	assert.equal(durable.header.agentPreset, executorPreset);
	assert.equal(lastBotIdentityOf(durable.events).presetId, executorPreset);
	assert.equal(lastBotIdentityOf(durable.events).name, 'Reviewer');
	assert.ok(host.calls.indexOf('append') < host.calls.indexOf('mount'));
	assert.ok(host.calls.indexOf('flush') < host.calls.indexOf('publish'));
});

test('Master rechecks durable identity, current preset, current directory and current grants for an existing member', async t => {
	const host = await fixture(t);
	const args = { botId: 'reviewer', cwd: host.cwd, sessionId };
	await host.createMasterBotSession(args);
	assert.deepEqual(await host.authorizeMasterBot(args), { botId: 'reviewer', agentPreset: shared, writable: false,
		skills: ['folio-ui'], capabilities: ['analysis'], executorPreset, persona: '', display: { name: 'Reviewer', color: expectColor } });
	await assert.rejects(host.authorizeMasterBot({ ...args, botId: 'writer' }), { code: 'MASTER_BOT_IDENTITY_MISMATCH' });
	const row = host.live.get(sessionId);
	row.events.push({ type: 'agent-preset/selected', data: { agentPreset: 'standard' } });
	await assert.rejects(host.authorizeMasterBot(args), { code: 'MASTER_BOT_IDENTITY_MISMATCH' });
	row.events.pop();
	row.events.push({ type: 'workspace-root/change', data: { cwd: host.external } });
	await assert.rejects(host.authorizeMasterBot(args), { code: 'MASTER_BOT_IDENTITY_MISMATCH' });
	row.events.pop();
	host.live.delete(sessionId);
	assert.equal((await host.authorizeMasterBot(args)).botId, 'reviewer');
	host.stored.get(sessionId).events.length = 0;
	await assert.rejects(host.authorizeMasterBot(args), { code: 'MASTER_BOT_IDENTITY_MISMATCH' });
	host.bots[0].workspaces = { read: [host.external] };
	await assert.rejects(host.authorizeMasterBot(args), { code: 'MASTER_BOT_CWD_DENIED' });
});

test('Master cannot rebind an unrelated existing session even when it appears after the preflight', async t => {
	const host = await fixture(t);
	const args = { botId: 'writer', cwd: host.cwd, sessionId };
	const unrelated = { header: { id: sessionId, cwd: host.cwd, agentPreset: 'standard' }, events: [] };
	host.live.set(sessionId, unrelated);
	await assert.rejects(host.createMasterBotSession(args), { code: 'MASTER_BOT_SESSION_EXISTS' });
	assert.deepEqual(host.calls, []);
	host.live.delete(sessionId);
	host.controls.beforeCreate = () => host.stored.set(sessionId, unrelated);
	await assert.rejects(host.createMasterBotSession(args), /SessionAlreadyExists/);
	assert.equal(host.stored.get(sessionId), unrelated);
	assert.deepEqual(unrelated.events, []);
});

test('Master fails closed if durable identity cannot be written', async t => {
	const host = await fixture(t);
	host.controls.append = false;
	await assert.rejects(host.createMasterBotSession({ botId: 'writer', cwd: host.cwd, sessionId }), { code: 'MASTER_BOT_HOST_UNAVAILABLE' });
	assert.deepEqual(host.calls, []);
	assert.equal(host.stored.size, 0);
	host.controls.append = true;
	host.controls.beforeFlush = () => { throw new Error('storage unavailable'); };
	await assert.rejects(host.createMasterBotSession({ botId: 'writer', cwd: host.cwd, sessionId }), /storage unavailable/);
	assert.ok(!host.calls.includes('publish'));
	assert.equal(host.live.size, 0);
});

test('Master attaches only to an existing workspace for the exact canonical project directory', async t => {
	const host = await fixture(t);
	for (const path of [host.external, host.cwd]) {
		host.workspaces.push({ path, attachSession: async id => {
			assert.ok(host.stored.has(id), 'the workspace API needs the durable Session header');
			host.attached.push({ path, id });
		} });
	}
	await host.createMasterBotSession({ botId: 'writer', cwd: host.cwd, sessionId });
	assert.deepEqual(host.attached, [{ path: host.cwd, id: sessionId }]);
});

test('native DSH: preset setup sees durable Bot identity before publication and the reserved session stays blank', {
	timeout: 10_000, skip: !nativeInstallation && 'Set DSH_INSTALL_DIR or DSH_RUNTIME_NM to a packaged DSH runtime',
}, async t => {
	const { ctx, cwd, load } = await nativeMasterFixture(t);
	const { agentPresetProjectionDefinition } = await load('dsh-agent-preset-registry');
	await ctx.sessionProjections.register(agentPresetProjectionDefinition);
	const { installModelSelection } = await load('dsh-agent');
	const { appendPluginRecord } = await load('dsh-session-store');
	const bot = { id: 'native-bot', name: 'Native Bot', workspaces: { write: [cwd] } };
	let mounted;
	const port = masterBot.createMasterBotPort({
		scan: async () => [bot],
		presetOf: () => shared,
		preparePreset: async () => {},
		loadModelSelection: async () => installModelSelection,
		loadAppend: async () => appendPluginRecord,
		getRuntime: () => ({
			agents: ctx.agents, sessions: ctx.sessions, persistence: ctx.sessionPersistence, query: ctx.sessionQuery,
			defaults: { currentSelection: () => ({ provider: 'native-test', model: 'unused' }) },
			presets: {
				resolve: async id => ({ id }),
				async mount(_scope, id) {
					assert.equal(id, executorPreset);
					assert.equal(ctx.agents.get(sessionId), undefined);
					const durable = await ctx.sessionPersistence.open(sessionId, 'read');
					try { assert.equal(lastBotIdentityOf((await durable.read()).events)?.botId, bot.id); }
					finally { await durable.close(); }
					mounted = true;
				},
			},
		}),
	});
	const args = { botId: bot.id, cwd, sessionId };
	assert.deepEqual(await port.createMasterBotSession(args), { botId: bot.id, sessionId, agentPreset: shared, writable: true,
		skills: [], capabilities: [], executorPreset, persona: '', display: { name: 'Native Bot', color: 'hsl(345 45% 42%)' } });
	assert.equal(mounted, true);
	const agent = ctx.agents.get(sessionId);
	assert.equal(agent.id, sessionId);
	assert.equal(ctx.agents.turnBoundaryOf(agent.session).lastTurn, 0);
	assert.equal(agent.inbox.nextTurn.length, 0);
	const observed = await ctx.sessionQuery.observeSession(sessionId);
	try {
		assert.deepEqual(observed.events.filter(event => event.type === 'turn/start' || event.type === 'user/message'), []);
	} finally { observed[Symbol.dispose](); }
	assert.deepEqual(await port.authorizeMasterBot(args), { botId: bot.id, agentPreset: shared, writable: true,
		skills: [], capabilities: [], executorPreset, persona: '', display: { name: 'Native Bot', color: 'hsl(345 45% 42%)' } });
	await assert.rejects(port.createMasterBotSession(args), { code: 'MASTER_BOT_SESSION_EXISTS' });
});

test('native DSH: a scoped Master report is visible without exposing inherited Bot-denied tools', {
	timeout: 10_000, skip: !nativeInstallation && 'Set DSH_INSTALL_DIR or DSH_RUNTIME_NM to a packaged DSH runtime',
}, async t => {
	const fixture = await nativeMasterFixture(t);
	await nativeMasterPermissions(fixture);
	const { ctx, cwd } = fixture;
	const definition = name => ({ name, description: name, parameters: { type: 'object' },
		output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
		execute: async () => ({ value: 'reported' }),
	});
	ctx.tools.register(definition('unapproved_bot_tool'));
	const { agent } = await ctx.agents.create({ sessionId, meta: { cwd },
		agentOptions: { provider: 'native-test', model: 'unused' },
		setup: scope => { scope.tools.restrict({ deny: ['unapproved_bot_tool'] }); },
	});
	assert.equal(ctx.get('sandboxPolicy').resolve({ session: agent.session }).mode, 'danger-full-access');
	ctx.permissionPresets.set(agent.session, 'workspace-write');
	assert.equal(ctx.get('sandboxPolicy').resolve({ session: agent.session }).mode, 'workspace-write');
	ctx.permissionPresets.set(agent.session, 'read-only');
	assert.equal(ctx.get('sandboxPolicy').resolve({ session: agent.session }).mode, 'read-only');
	assert.equal(ctx.get('sandboxPolicy').resolve({ session: agent.session }).workspaceRoot, cwd);
	assert.equal(agent.ctx.tools.get('unapproved_bot_tool', agent), undefined);
	agent.ctx.tools.register(definition('master_report'));
	assert.equal(ctx.tools.get('master_report'), undefined);
	assert.equal(agent.ctx.tools.get('master_report', agent).name, 'master_report');
	assert.deepEqual(await agent.ctx.tools.get('master_report', agent).execute({}), { value: 'reported' });
	assert.equal(agent.ctx.tools.get('unapproved_bot_tool', agent), undefined);
});

test('native DSH: production Master selects another matching Bot while the first is busy', {
	timeout: 12_000, skip: !nativeInstallation && 'Set DSH_INSTALL_DIR or DSH_RUNTIME_NM to a packaged DSH runtime',
}, async t => {
	const fixture = await nativeMasterFixture(t);
	await nativeMasterPermissions(fixture);
	const { ctx, cwd, root, load } = fixture;
	const master = await import('../../vssaros-master/lib/index.js');
	const { agentPresetProjectionDefinition } = await load('dsh-agent-preset-registry');
	await ctx.sessionProjections.register(agentPresetProjectionDefinition);
	const { installModelSelection } = await load('dsh-agent');
	const { appendPluginRecord } = await load('dsh-session-store');
	const { LlmAdapter } = await load('dsh-llm');
	const bot = { id: 'native-reviewer', name: 'Native Reviewer', skills: ['folio-ui'], capabilities: ['analysis'], workspaces: { read: [cwd] } };
	const peerBot = { ...bot, id: 'native-reviewer-peer', name: 'Native Reviewer Peer' };
	const route = { provider: 'native-test', model: 'scripted' };
	const requested = [];
	const reports = new Map();
	const entered = [];
	const bothRunning = deferred();
	class ScriptedAdapter extends LlmAdapter {
		async resolveModel(provider, id) {
			return { provider, id, name: id, inputModalities: ['text'], context: { contextWindow: 200_000 } };
		}
		async *stream(request) {
			const firstBotStep = request.sessionId.includes('.bot-') && !requested.includes(request.sessionId);
			requested.push(request.sessionId);
			if (firstBotStep) {
				const name = 'master_report';
				const slot = entered.push(request.sessionId);
				if (slot === 2) { bothRunning.resolve(); }
				await bothRunning.promise;
				const id = `master-native-report-${slot}`;
				const args = JSON.stringify({ task: `L1201-${slot}`, state: '完成', action: '原生 Bot 回报' });
				yield { type: 'block-start', index: 0, blockType: 'tool-call' };
				yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args };
				yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } };
				yield { type: 'finish', reason: { kind: 'tool-calls' } };
				return;
			}
			yield { type: 'block-start', index: 0, blockType: 'text' };
			yield { type: 'text-delta', index: 0, text: 'ack' };
			yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ack' } };
			yield { type: 'finish', reason: { kind: 'stop' } };
		}
	}
	ctx.llm.registerAdapter([route.provider], new ScriptedAdapter());
	ctx.provide('vssarosAgents', masterBot.createMasterBotPort({
		scan: async () => [bot, peerBot], presetOf: () => shared, preparePreset: async () => {},
		loadModelSelection: async () => installModelSelection, loadAppend: async () => appendPluginRecord,
		getRuntime: () => ({
			agents: ctx.agents, sessions: ctx.sessions, persistence: ctx.sessionPersistence, query: ctx.sessionQuery,
			defaults: { currentSelection: () => route },
			presets: { resolve: async id => ({ id }), mount: async () => {} },
		}),
	}));
	ctx.provide('sessionController', {
		async resolveAgent(id) {
			const agent = ctx.agents.get(id);
			return agent ? { agent } : { error: { code: 'session/not-found' } };
		},
		async rename() {},
		async list() { return { items: [] }; },
	});
	ctx.provide('workspaceRegistry', {});
	ctx.provide('webServer', { register: () => () => {} });
	ctx.provide('connection', { fetch: { register: () => () => {} } });
	const oldHome = process.env.DSH_HOME;
	process.env.DSH_HOME = root;
	try { await ctx.plugin(master, { stateDir: join(root, 'master-state'), legacy: 'off', scheduleEverySeconds: 0 }); }
	finally {
		if (oldHome === undefined) { delete process.env.DSH_HOME; } else { process.env.DSH_HOME = oldHome; }
	}
	const systemTexts = [];
	ctx.on('session/event', (_session, event) => {
		if (event.type === 'system/message') systemTexts.push({ sid: _session.id, text: JSON.stringify(event.data?.message ?? event.data) });
		if (event.type === 'tool/result' && event.data?.message?.toolCallId?.startsWith('master-native-report-')) { reports.set(_session.id, event); }
	});
	const { agent: leader } = await ctx.agents.create({ sessionId: 'native-master', meta: { cwd, agentPreset: master.MASTER_PRESET }, agentOptions: route });
	const members = [];
	try {
		let dispatch = leader.ctx.tools.get('master_dispatch', leader);
		for (let i = 0; !dispatch && i < 100; i++) {
			await delay(20);
			dispatch = leader.ctx.tools.get('master_dispatch', leader);
		}
		assert.ok(dispatch, 'production Master registered project tools');
		await assert.rejects(dispatch.execute({ task: 'L1201-3', kind: 'light', title: 'Unavailable local tool',
			botRequirements: { skills: ['folio-ui'], tools: ['read'] }, text: 'Read the project file.' }), /缺少所需工具.*read/);
		assert.deepEqual(entered, [], 'a failed tool check must not start a worker turn');
		const receipt = await dispatch.execute({ task: 'L1201-1', kind: 'light', title: 'Native test', botId: bot.id, text: 'Report completion.' });
		members.push(ctx.agents.get(receipt.to));
		const second = await dispatch.execute({ task: 'L1201-2', kind: 'light', title: 'Native test 2', botRequirements: { skills: ['folio-ui'], capabilities: ['analysis'], tools: ['master_report'] }, text: 'Report completion.' });
		assert.equal(second.botId, peerBot.id);
		assert.deepEqual(second.botSelection.skills, ['folio-ui']);
		members.push(ctx.agents.get(second.to));
		assert.notEqual(receipt.to, second.to);
		for (const member of members) {
			assert.ok(member?.id.startsWith('project.bot-'));
			assert.equal(member.session.header?.agentPreset, executorPreset, 'managed Bot keeps the master executor preset');
			assert.equal(member.ctx.tools.get('master_report', member).name, 'master_report');
			assert.equal(ctx.get('sandboxPolicy').resolve({ session: member.session }).mode, 'workspace-write');
		}
		for (let i = 0; reports.size < 2 && i < 100; i++) { await delay(20); }
		for (const member of members) {
			assert.ok(systemTexts.some(p => p.sid === member.id && /Native Reviewer/.test(p.text) && /folio-ui/.test(p.text)),
				'managed Bot persona and declarations reach the executor session');
		}
		assert.deepEqual(entered, [receipt.to, second.to]);
		assert.equal(reports.size, 2, 'both workers entered their model runs before either could report');
		for (const result of reports.values()) {
			assert.equal(result.data.message.isError, false, JSON.stringify(result.data.message));
			assert.match(JSON.stringify(result.data.message), /完成/);
		}
	} finally {
		bothRunning.resolve();
		await Promise.all(members.map(member => member?.whenIdle()));
		await leader.whenIdle();
		// Master delivery settles asynchronously after live turn acceptance.
		await delay(300);
	}
});
