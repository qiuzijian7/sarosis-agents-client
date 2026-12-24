import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as store from '../lib/store.js';
import { presetIdOf } from '../lib/core/agents.js';
import { presetIdFor } from '../lib/core/presetRouting.js';
import { runtimePersonaOf, runtimeToolsOf } from '../lib/core/presetRuntime.js';
import { createRooms, installRooms } from '../lib/rooms.js';

// 三轮收尾：apply() 会注册内置主管 Bot（vssaros-supervisor），它常驻名册首位；
// 以下针对「测试自建 source / 用户 Bot」的旧断言统一排除它，再按原口径比较。
const SUPERVISOR_TEST_ID = 'vssaros-supervisor';
const withoutSupervisor = (agents) => (agents ?? []).filter(row => row?.id !== SUPERVISOR_TEST_ID);
const scanWithoutSupervisor = async (config) => withoutSupervisor((await store.scanAgentsFromConfig(config)).agents);

const bot = (id = 'wb-audit-reviewer') => ({
	id, name: '工作台审查员', role: '审查', systemPrompt: '检查工作台内容。',
	skills: ['audit-skill'], tools: ['read', 'mcp__audit__*'], capabilities: [],
});
const fixtureCleanups = new WeakMap();
const beforeFixtureRemove = (config, cleanup) => fixtureCleanups.get(config).push(cleanup);
const fixture = async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'vssaros-agent-source-'));
	const config = { dataRoot: root, dshHome: join(root, 'dsh'), agentsBuiltinRoot: join(root, 'builtin') };
	const cleanups = [];
	fixtureCleanups.set(config, cleanups);
	t.after(async () => {
		for (const cleanup of cleanups.splice(0).reverse()) { await cleanup(); }
		await rm(root, { recursive: true, force: true });
	});
	return config;
};
const writeAgent = async (root, id, name, extra = '') => {
	await mkdir(join(root, id), { recursive: true });
	await writeFile(join(root, id, '.agent.md'), `---\nname: ${name}${extra ? `\n${extra}` : ''}\n---\n${name}人格。\n`, 'utf8');
};

test('数组 source 进入统一扫描，保留能力字段并将 systemPrompt 映射到 persona', async (t) => {
	const config = await fixture(t);
	assert.equal(typeof store.registerAgentSource, 'function');
	const dispose = store.registerAgentSource(config, { owner: 'workbench:audit', agents: [bot()] });
	t.after(dispose);
	const scan = await store.scanAgentsFromConfig({ ...config });
	assert.equal(scan.agents.length, 1);
	const row = scan.agents[0];
	assert.equal(row.id, bot().id);
	assert.equal(row.persona, bot().systemPrompt);
	assert.equal(row.source, 'plugin');
	assert.equal(row.sourceOwner, 'workbench:audit');
	assert.deepEqual(row.skills, bot().skills);
	assert.deepEqual(row.tools, bot().tools);
	assert.equal(presetIdOf(row.id), 'vssaros-wb-audit-reviewer');
	assert.deepEqual(scan.sourceAgentIds, [row.id]);
	dispose();
	assert.deepEqual((await store.scanAgentsFromConfig(config)).agents, []);
});

test('用户覆写优先于插件；撤销只移除插件，用户文件与内置 Bot 不受影响', async (t) => {
	const config = await fixture(t);
	await writeAgent(config.agentsBuiltinRoot, 'builtin-helper', '内置助手');
	await writeAgent(join(config.dataRoot, 'agents'), bot().id, '用户覆写');
	const dispose = store.registerAgentSource(config, { owner: 'workbench:audit', agents: [bot()] });
	t.after(dispose);
	const scan = await store.scanAgentsFromConfig(config);
	assert.equal(scan.agents.find(a => a.id === bot().id).name, '用户覆写');
	assert.equal(scan.agents.find(a => a.id === bot().id).source, 'custom');
	assert.deepEqual(scan.sourceAgentIds, [bot().id]);
	dispose();
	assert.deepEqual((await store.scanAgentsFromConfig(config)).agents.map(a => a.name), ['内置助手', '用户覆写']);
});

test('owner 与跨 owner id 冲突明确拒绝，失败是原子的，旧 disposer 不撤新 source', async (t) => {
	const config = await fixture(t);
	const dispose = store.registerAgentSource(config, { owner: 'workbench:audit', agents: [bot()] });
	t.after(dispose);
	assert.throws(() => store.registerAgentSource(config, { owner: 'workbench:audit', agents: [] }), /owner|来源/);
	assert.throws(() => store.registerAgentSource(config, { owner: 'workbench:other', agents: [bot('wb-other-new'), bot()] }), /冲突|已注册/);
	assert.deepEqual((await store.scanAgentsFromConfig(config)).agents.map(a => a.id), [bot().id]);
	dispose();
	const replacement = store.registerAgentSource(config, { owner: 'workbench:audit', agents: [bot('wb-audit-replacement')] });
	t.after(replacement);
	dispose();
	assert.deepEqual((await store.scanAgentsFromConfig(config)).agents.map(a => a.id), ['wb-audit-replacement']);
});

test('source 按数据根隔离；输入与扫描返回值不能修改注册快照', async (t) => {
	const config = await fixture(t);
	const other = await fixture(t);
	const row = bot();
	const dispose = store.registerAgentSource(config, { owner: 'workbench:audit', agents: [row] });
	const otherDispose = store.registerAgentSource(other, { owner: 'workbench:audit', agents: [bot()] });
	t.after(dispose);
	t.after(otherDispose);
	row.skills.push('mutated-input');
	const first = await store.scanAgentsFromConfig(config);
	first.agents[0].tools.push('mutated-result');
	const second = await store.scanAgentsFromConfig(config);
	assert.deepEqual(second.agents[0].skills, bot().skills);
	assert.deepEqual(second.agents[0].tools, bot().tools);
	dispose();
	assert.equal((await store.scanAgentsFromConfig(other)).agents.length, 1);
});

test('非法 owner、agents、非安全 id 和重复 id 拒绝且不留下半注册', async (t) => {
	const config = await fixture(t);
	assert.equal(typeof store.registerAgentSource, 'function');
	for (const source of [
		{ owner: '', agents: [bot()] },
		{ owner: 'invalid', agents: null },
		{ owner: 'invalid', agents: [bot('WB/Audit')] },
		{ owner: 'invalid', agents: [bot(), bot()] },
		{ owner: 'invalid', agents: [{ id: 'wb-empty-name', name: '' }] },
	]) {
		assert.throws(() => store.registerAgentSource(config, source));
	}
	assert.deepEqual((await store.scanAgentsFromConfig(config)).agents, []);
});

function hostFixture(presets, appReady) {
	const services = new Map();
	if (appReady) { services.set('appReady', appReady); }
	const cleanups = [];
	const injectors = [];
	const routes = [];
	const noop = () => undefined;
	const ctx = {
		tools: { register: () => noop, get: noop },
		logger: () => ({ info: noop, warn: noop, error: noop }),
		on: () => noop,
		reflect: { get: (name) => services.get(name) },
		get: (name) => services.get(name),
		provide: (name, value) => services.set(name, value),
		inject: (deps, callback) => {
			if (deps.length === 1 && deps[0] === 'agentPresets') {
				injectors.push(callback);
				if (presets) { callback({ agentPresets: presets, effect: ctx.effect, get: ctx.get }); }
			} else if (deps.join(',') === 'webServer,connection') {
				callback({ webServer: { register: route => { routes.push(route); return noop; } }, connection: { requestRejection: () => 0 }, effect: ctx.effect });
			}
		},
		effect: (fn) => {
			const cleanup = fn();
			if (typeof cleanup === 'function') { cleanups.push(cleanup); }
			return cleanup;
		},
	};
	return {
		ctx, services, routes,
		attachPresets: (value) => injectors.forEach(callback => callback({ agentPresets: value, effect: ctx.effect, get: ctx.get })),
		close: async () => { for (const cleanup of cleanups.splice(0).reverse()) { await cleanup(); } },
	};
}
function presetFixture() {
	const definitions = new Map();
	const registrations = [];
	let beforeRegister;
	let beforeDispose;
	return {
		definitions, registrations,
		setRegisterHook: (hook) => { beforeRegister = hook; },
		setDisposeHook: (hook) => { beforeDispose = hook; },
		register: async (definition) => {
			await beforeRegister?.(definition);
			assert.equal(definitions.has(definition.id), false, 'preset 不得重复注册');
			definitions.set(definition.id, definition);
			registrations.push(definition.id);
			return async () => { await beforeDispose?.(definition); definitions.delete(definition.id); };
		},
		list: async () => [...definitions.values()],
	};
}
const deferred = () => {
	let resolve;
	const promise = new Promise(r => { resolve = r; });
	return { promise, resolve };
};

test('群记录载入未完成时 close 必须等待，结束后不残留写租约', async t => {
	const config = await fixture(t);
	const started = deferred();
	const allowed = deferred();
	const file = join(config.dataRoot, 'agent-rooms.json');
	let firstRead = true;
	const rooms = createRooms({
		file,
		readFile: async (...args) => {
			if (firstRead) { firstRead = false; started.resolve(); await allowed.promise; }
			return readFile(...args);
		},
	});
	beforeFixtureRemove(config, async () => { allowed.resolve(); await rooms.close(); });
	const loading = rooms.load();
	await started.promise;
	let closed = false;
	const closing = rooms.close();
	assert.equal(rooms.close(), closing, '并发关闭共用同一收尾 Promise');
	void closing.then(() => { closed = true; });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(closed, false, '初始化尚未完成时不能声称已关闭');
	allowed.resolve();
	await loading;
	await closing;
	await assert.rejects(readFile(`${file}.owner`), { code: 'ENOENT' });
	await assert.rejects(rooms.load(), /已关闭/);
});

test('未初始化的群记录关闭不主动读取或取得租约', async t => {
	const config = await fixture(t);
	let reads = 0;
	const file = join(config.dataRoot, 'agent-rooms.json');
	const rooms = createRooms({ file, readFile: async () => { reads++; return '{}'; } });
	await rooms.close();
	await assert.rejects(rooms.load(), /已关闭/);
	assert.equal(reads, 0);
	await assert.rejects(readFile(`${file}.owner`), { code: 'ENOENT' });
});

test('installRooms 卸载等待载入与关闭，晚到 agent 不能重新挂工具', async t => {
	const loading = deferred();
	const closeAllowed = deferred();
	const events = [];
	const handlers = new Map();
	const ctx = { on: (name, handler) => { handlers.set(name, handler); return () => { handlers.delete(name); }; } };
	const rooms = {
		load: () => loading.promise,
		isRoom: () => true,
		close: async () => { events.push('close'); await closeAllowed.promise; events.push('closed'); },
	};
	const dispose = installRooms(ctx, rooms);
	t.after(async () => { loading.resolve(); closeAllowed.resolve(); await dispose(); });
	const created = handlers.get('agent/created');
	created({ agent: { id: 'late-room', ctx: { tools: { register: () => { events.push('attach'); } } } } });
	let disposed = false;
	const closing = dispose();
	assert.equal(dispose(), closing);
	void closing.then(() => { disposed = true; });
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(events, []);
	assert.equal(disposed, false);
	loading.resolve();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(events, ['close']);
	assert.equal(disposed, false);
	created({ agent: { id: 'after-dispose' } });
	closeAllowed.resolve();
	await closing;
	assert.deepEqual(events, ['close', 'closed']);
	assert.equal(handlers.size, 0);
});

test('后台群记录载入失败会报告错误，卸载也保留失败而非产生未处理拒绝', async t => {
	const error = new Error('lease initialization failed');
	const warnings = [];
	const reports = [];
	let closed = false;
	t.mock.method(console, 'warn', message => warnings.push(message));
	const dispose = installRooms({ on: () => () => {} }, {
		load: () => Promise.reject(error),
		reportError: info => reports.push(info),
		close: async () => { closed = true; },
	});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(warnings.length, 1);
	assert.deepEqual(reports, [{ kind: 'load-failed', error: error.message }]);
	await assert.rejects(dispose(), error);
	assert.equal(closed, true);
});

test('真实apply的兜底等待appReady，慢启动60秒也不提前扫描', async t => {
	const config = await fixture(t);
	await writeAgent(join(config.dataRoot, 'agents'), 'ready-helper', '就绪助手');
	const presets = presetFixture();
	const started = deferred();
	presets.setRegisterHook(() => started.resolve());
	let readyCallback;
	const host = hostFixture(presets, { onReady(callback) { readyCallback = callback; return () => { readyCallback = undefined; }; } });
	beforeFixtureRemove(config, host.close);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	assert.equal(typeof readyCallback, 'function');
	t.mock.timers.tick(60_000);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(presets.registrations.length, 0);
	readyCallback();
	t.mock.timers.tick(14_999);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(presets.registrations.length, 0);
	t.mock.timers.tick(1);
	await started.promise;
	await host.close();
	assert.equal(readyCallback, undefined);
	assert.equal(presets.definitions.size, 0);
});

test('真实rescan日志区分触发来源、签名扫描、最近会话与花名册读取', async t => {
	const config = await fixture(t);
	await writeAgent(join(config.dataRoot, 'agents'), 'timed-helper', '计时助手');
	let onReady;
	const host = hostFixture(presetFixture(), { onReady(callback) { onReady = callback; return () => {}; } });
	beforeFixtureRemove(config, host.close);
	const records = [];
	t.mock.method(console, 'log', value => records.push(String(value)));
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	await host.services.get('vssarosAgents').rescan();
	for (const phase of ['source-signature', 'agent-scan', 'recent-sessions']) {
		assert.ok(records.some(line => line.includes(`phase=${phase} reason=service-rescan`) && /outcome=ok durationMs=\d+/.test(line)), phase);
	}
	assert.ok(!records.some(line => line.includes('phase=preset-roster')));
	onReady();
	await Promise.resolve();
	assert.ok(!records.some(line => line.includes('phase=preset-roster')));
	await new Promise(resolve => setTimeout(resolve, 5));
	assert.ok(records.some(line => /phase=preset-roster reason=post-ready outcome=ok durationMs=\d+/.test(line)));
	await host.close();
});

test('Host vssarosAgents 按当前 .agent.md 授权总管 Bot，未装持久化时不降级建会话', async t => {
	const config = await fixture(t);
	const cwd = join(config.dataRoot, 'project');
	await mkdir(cwd);
	const root = join(config.dataRoot, 'agents');
	await writeAgent(root, 'master-reviewer', '审查助手', `\nworkspaces-read: ${cwd}\nskills: folio-ui\ncapabilities: analysis`);
	const host = hostFixture(presetFixture());
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const service = host.services.get('vssarosAgents');
	assert.deepEqual(await service.listMasterBots({ cwd }), [{
		botId: 'master-reviewer', name: '审查助手', agentPreset: 'vssaros-master-reviewer', writable: false,
		skills: ['folio-ui'], capabilities: ['analysis'], executorPreset: 'vssaros-agent-teams-exec',
	}]);
	assert.deepEqual(await service.authorizeMasterBot({ cwd, botId: 'master-reviewer' }), {
		botId: 'master-reviewer', agentPreset: 'vssaros-master-reviewer', writable: false,
		skills: ['folio-ui'], capabilities: ['analysis'], executorPreset: 'vssaros-agent-teams-exec',
		persona: '审查助手人格。', display: { name: '审查助手', color: 'hsl(216 45% 42%)' },
	});
	await assert.rejects(service.createMasterBotSession({ cwd, botId: 'master-reviewer', sessionId: 'project.bot-123' }),
		{ code: 'MASTER_BOT_HOST_UNAVAILABLE' });
	await writeAgent(root, 'master-reviewer', '审查助手');
	await assert.rejects(service.authorizeMasterBot({ cwd, botId: 'master-reviewer' }), { code: 'MASTER_BOT_CWD_DENIED' });
});

test('启动自动rescan合并到appReady，显式注册不等花名册，迟到诊断不能覆盖卸载态', async t => {
	const config = await fixture(t);
	await writeAgent(join(config.dataRoot, 'agents'), 'ready-helper', '就绪助手');
	const presets = presetFixture();
	const listAllowed = deferred();
	const listEntered = deferred();
	let reads = 0;
	presets.list = async () => { reads++; listEntered.resolve(); await listAllowed.promise; return [{ id: 'late-stale' }]; };
	let onReady;
	const host = hostFixture(presets, { onReady(callback) { onReady = callback; return () => {}; } });
	beforeFixtureRemove(config, async () => { listAllowed.resolve(); await host.close(); });
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const service = host.services.get('vssarosAgents');
	for (let i = 0; i < 8; i++) { assert.deepEqual(service.requestRescan(), { scheduled: true }); }
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(presets.registrations.length, 0);
	assert.equal(reads, 0);
	const registration = await service.registerSource({ owner: 'workbench:startup', agents: [bot()] });
	assert.ok(presets.definitions.has(presetIdOf(bot().id)));
	assert.equal(reads, 0);
	onReady();
	await listEntered.promise;
	await service.rescan();
	assert.equal(reads, 1, 'blocked diagnostics must coalesce');
	await registration();
	await host.close();
	listAllowed.resolve();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(presets.definitions.size, 0);
	assert.equal(reads, 1, 'unloaded scope must not restart list');
});

test('服务注册等待在飞同步；lazy 下插件立即可用，附件与异步撤销共享事实', async (t) => {
	const config = await fixture(t);
	for (let i = 0; i < 4; i++) { await writeAgent(join(config.dataRoot, 'agents'), `user-${i}`, `用户${i}`); }
	const presets = presetFixture();
	const firstStarted = deferred();
	const firstAllowed = deferred();
	let blocked = false;
	presets.setRegisterHook(async () => {
		if (!blocked) { blocked = true; firstStarted.resolve(); await firstAllowed.promise; }
	});
	const host = hostFixture(presets);
	beforeFixtureRemove(config, async () => { firstAllowed.resolve(); await host.close(); });
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const service = host.services.get('vssarosAgents');
	assert.equal(typeof service?.registerSource, 'function');
	assert.equal(service.presetIdOf(bot().id), presetIdOf(bot().id));
	const firstSync = service.rescan();
	await firstStarted.promise;
	let registered = false;
	const sourceBots = [bot(), bot('wb-audit-second'), bot('wb-audit-third'), bot('wb-audit-fourth')];
	const registration = service.registerSource({ owner: 'workbench:audit', agents: sourceBots }).then(value => { registered = true; return value; });
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(registered, false);
	firstAllowed.resolve();
	await firstSync;
	const dispose = await registration;
	assert.equal(typeof dispose, 'function');
	assert.ok(sourceBots.every(row => presets.definitions.has(presetIdOf(row.id))), '全部插件 Bot 都必须绕过 lazy 上限');
	const definition = presets.definitions.get(presetIdOf(bot().id));
	assert.ok(definition, '插件 Bot 不应被 lazy 延迟15秒');
	assert.equal(definition.plugins[0].config.persona, bot().systemPrompt);
	assert.deepEqual(definition.plugins[0].config.skills, bot().skills);
	assert.ok(definition.plugins[0].config.tools.includes('mcp__audit__*'));
	assert.deepEqual(await service.attachmentsOf(presetIdOf(bot().id)), { agentId: bot().id, capabilities: [], skills: bot().skills, declared: true });
	const disposeStarted = deferred();
	const disposeAllowed = deferred();
	presets.setDisposeHook(async (def) => { if (def.id === definition.id) { disposeStarted.resolve(); await disposeAllowed.promise; } });
	let removed = false;
	const removal = dispose().then(() => { removed = true; });
	await disposeStarted.promise;
	assert.equal(removed, false);
	disposeAllowed.resolve();
	await removal;
	await dispose();
	assert.equal(presets.definitions.has(definition.id), false);
	assert.equal((await store.scanAgentsFromConfig(config)).agents.some(a => a.id === bot().id), false);
	assert.equal((await service.attachmentsOf(definition.id)).declared, false);
});

test('服务 preset 注册失败回滚 source 并明确拒绝；宿主卸载清理未手动撤销的 source', async (t) => {
	const config = await fixture(t);
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, { ...config, presetMode: 'eager' });
	const service = host.services.get('vssarosAgents');
	assert.equal(typeof service?.registerSource, 'function');
	presets.setRegisterHook(async (def) => { if (def.id === presetIdOf(bot().id)) { throw new Error('preset failure'); } });
	await assert.rejects(() => service.registerSource({ owner: 'workbench:audit', agents: [bot()] }), /preset failure|注册.*失败/);
	assert.deepEqual(await scanWithoutSupervisor(config), []);
	presets.setRegisterHook(undefined);
	await service.registerSource({ owner: 'workbench:audit', agents: [bot()] });
	await host.close();
	assert.deepEqual([...presets.definitions.keys()].filter(id => id !== presetIdOf(SUPERVISOR_TEST_ID)), []);
	assert.deepEqual(await scanWithoutSupervisor(config), []);
});

test('agentPresets 未就绪时注册拒绝且不留 source，rescan 保持明确错误', async (t) => {
	const config = await fixture(t);
	const host = hostFixture();
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const service = host.services.get('vssarosAgents');
	assert.equal(typeof service?.registerSource, 'function');
	await assert.rejects(() => service.registerSource({ owner: 'workbench:audit', agents: [bot()] }), /还没就绪/);
	await assert.rejects(() => service.rescan(), /还没就绪/);
	assert.deepEqual(await scanWithoutSupervisor(config), []);
});

test('HTTP home 不等待冷启动 preset 注册，返回 pending 并在注册完成后收敛', { timeout: 5000 }, async t => {
	const config = await fixture(t);
	await writeAgent(join(config.dataRoot, 'agents'), 'cold-helper', '冷启动助手');
	const presets = presetFixture();
	const started = deferred();
	const allowed = deferred();
	presets.setRegisterHook(async () => { started.resolve(); await allowed.promise; });
	const host = hostFixture(presets);
	beforeFixtureRemove(config, async () => { allowed.resolve(); await host.close(); });
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const route = host.routes.find(row => row.path === '/x/agents');
	const call = async () => {
		const response = { status: 0, body: '', writeHead(status) { this.status = status; }, end(text) { this.body = text; } };
		await route.handler({ url: '/x/agents/api/home', method: 'GET', headers: {} }, response);
		assert.equal(response.status, 200, response.body);
		return JSON.parse(response.body);
	};
	const first = call();
	await started.promise;
	const pending = await first;
	assert.deepEqual({ pending: pending.presetsPending, ids: withoutSupervisor(pending.agents).map(row => row.id), registered: withoutSupervisor(pending.agents)[0].registered },
		{ pending: true, ids: ['cold-helper'], registered: false });
	assert.equal((await call()).presetsPending, true);
	allowed.resolve();
	await host.services.get('vssarosAgents').registrar.lazyFill.fillNow();
	const ready = await call();
	assert.deepEqual({ pending: ready.presetsPending, registered: ready.agents.find(row => row.id === 'cold-helper').registered }, { pending: false, registered: true });
});

test('无 preset 的 HTTP 花名册和未读读口也包含插件 source', async (t) => {
	const config = await fixture(t);
	const { __test: seenTest } = await import('../lib/seen.js');
	seenTest.resetSeenCache();
	t.after(seenTest.resetSeenCache);
	const cacheRoot = join(config.dshHome, 'storages', 'session_projcache', 'sessions');
	await mkdir(cacheRoot, { recursive: true });
	await writeFile(join(cacheRoot, 'plugin-session.json'), JSON.stringify({ record: { rows: { agentPreset: { val: presetIdOf(bot().id) }, sessionListMetadata: { val: { lastPromptAt: 1 } } } } }), 'utf8');
	const withdraw = store.registerAgentSource(config, { owner: 'workbench:audit', agents: [bot(), bot('wb-audit-seen')] });
	t.after(withdraw);
	const host = hostFixture();
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const route = host.routes.find(row => row.path === '/x/agents');
	assert.ok(route);
	const call = async (url, method = 'GET', body) => {
		const response = { status: 0, body: '', writeHead(status) { this.status = status; }, end(text) { this.body = text; } };
		await route.handler({ url, method, headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body ?? {})); } }, response);
		assert.equal(response.status, 200, response.body);
		return JSON.parse(response.body);
	};
	assert.deepEqual(withoutSupervisor((await call('/x/agents/api/agents')).agents).map(row => row.id), [bot().id, 'wb-audit-seen']);
	assert.equal((await call('/x/agents/api/unread')).counts[bot().id], 1);
	assert.equal((await call('/x/agents/api/agents', 'POST', { action: 'seen', id: 'wb-audit-seen' })).counts[bot().id], 1);
});

test('lazy 窗口内可委派插件 Bot 完成两阶段，注销清除别的 preset 中的引用', async (t) => {
	const config = await fixture(t);
	await writeAgent(join(config.dataRoot, 'agents'), 'user-keeper', '保留用户 Bot');
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, config);
	const service = host.services.get('vssarosAgents');
	const agents = [bot('wb-team-a'), bot('wb-team-b')].map(row => ({ ...row, delegatable: true }));
	const withdraw = await service.registerSource({ owner: 'workbench:team', agents });
	const findSubagent = definition => definition.plugins.find(row => row.id === 'delegation').config.find(row => row.id === 'tool-subagent');
	assert.deepEqual(findSubagent(presets.definitions.get(presetIdOf(agents[0].id))).config.allowedAgentPresets, [presetIdOf(agents[1].id)]);
	assert.deepEqual(findSubagent(presets.definitions.get(presetIdOf('user-keeper'))).config.allowedAgentPresets, agents.map(row => presetIdOf(row.id)));
	await withdraw();
	assert.ok(agents.every(row => !presets.definitions.has(presetIdOf(row.id))));
	assert.deepEqual(findSubagent(presets.definitions.get(presetIdOf('user-keeper'))).config.allowedAgentPresets, [presetIdOf('wb-team-a'), presetIdOf('wb-team-b')].sort());
});

test('root source 复用原格式，只读已声明 Bot，映射 skills/tools/MCP 并保留外部能力', async (t) => {
	const config = await fixture(t);
	const root = join(config.dataRoot, 'package', 'bots');
	await writeAgent(root, 'reviewer', '包内 Bot');
	await writeFile(join(root, 'reviewer', '.agent.md'), '---\nname: 包内 Bot\nrole: 审查\nsubagent: true\nskills:\n  - audit\n  - external-skill\ntools:\n  - inspect\n  - inspect_*\n  - !inspect_secret\n  - read\n  - mcp__local__search\n  - !mcp__local__*\n  - mcp__external__*\n---\n包内人格正文。\n', 'utf8');
	await mkdir(join(root, 'undeclared'), { recursive: true });
	await writeFile(join(root, 'undeclared', '.agent.md'), '---\nid: invalid\n---\n没有name，不应读取。\n', 'utf8');
	const source = { owner: '@tests/audit-workbench', root,
		ids: new Map([['reviewer', 'wb-12345678-reviewer']]),
		skills: { audit: 'wb-12345678-audit' },
		tools: new Map([['inspect', 'wb_12345678_inspect'], ['inspect_detail', 'wb_12345678_detail'], ['inspect_secret', 'wb_12345678_secret']]),
		mcp: { local: 'wb_12345678_local' } };
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, { ...config, presetMode: 'eager' });
	const service = host.services.get('vssarosAgents');
	const withdraw = await service.registerSource(source);
	const scan = await store.scanAgentsFromConfig(config);
	assert.deepEqual(withoutSupervisor(scan.agents).map(row => row.id), ['wb-12345678-reviewer']);
	const row = withoutSupervisor(scan.agents)[0];
	assert.equal(row.role, '审查');
	assert.equal(row.delegatable, true);
	assert.equal(row.persona, '包内人格正文。');
	assert.deepEqual(row.skills, ['wb-12345678-audit', 'external-skill']);
	assert.deepEqual(row.tools, ['wb_12345678_inspect', 'wb_12345678_detail', 'wb_12345678_secret', '!wb_12345678_secret', 'read', 'mcp__wb_12345678_local__search', '!mcp__wb_12345678_local__*', 'mcp__external__*']);
	assert.deepEqual((await service.attachmentsOf('vssaros-wb-12345678-reviewer')).skills, row.skills);
	assert.ok(presets.definitions.has('vssaros-wb-12345678-reviewer'));
	await withdraw();
	assert.deepEqual(await scanWithoutSupervisor(config), []);
	assert.equal(presets.definitions.has('vssaros-wb-12345678-reviewer'), false);
});

test('root source 拒绝缺失文件、目录声明与frontmatter id不符、非法路径及映射', async (t) => {
	const config = await fixture(t);
	const root = join(config.dataRoot, 'package', 'bots');
	await writeAgent(root, 'reviewer', '测试 Bot');
	const base = { owner: 'root-invalid', root, ids: { reviewer: 'wb-12345678-reviewer' } };
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, { ...config, presetMode: 'eager' });
	const service = host.services.get('vssarosAgents');
	for (const source of [
		{ ...base, ids: { missing: 'wb-12345678-missing' } },
		{ ...base, ids: { '../reviewer': 'wb-12345678-reviewer' } },
		{ ...base, ids: { reviewer: 'BAD/namespace' } },
		{ ...base, skills: [] },
		{ ...base, tools: { inspect: 42 } },
		{ ...base, root: 'relative/bots' },
		{ ...base, ids: undefined },
		{ ...base, agents: [bot()] },
	]) { await assert.rejects(() => service.registerSource(source)); }
	await writeFile(join(root, 'reviewer', '.agent.md'), '---\nid: different\nname: 不匹配的 Bot\n---\n正文。\n', 'utf8');
	await assert.rejects(() => service.registerSource(base), /id|声明/);
	assert.deepEqual(await scanWithoutSupervisor(config), []);
});

test('root source 命名空间 id 的用户覆写优先且撤销保留用户文件', async (t) => {
	const config = await fixture(t);
	const root = join(config.dataRoot, 'package', 'bots');
	await writeAgent(root, 'reviewer', '插件 Bot');
	await writeAgent(join(config.dataRoot, 'agents'), 'wb-12345678-reviewer', '用户覆写');
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, { ...config, presetMode: 'eager' });
	const withdraw = await host.services.get('vssarosAgents').registerSource({ owner: 'root-override', root, ids: { reviewer: 'wb-12345678-reviewer' } });
	assert.equal(presets.definitions.get('vssaros-wb-12345678-reviewer').name, '用户覆写');
	await withdraw();
	assert.equal((await scanWithoutSupervisor(config))[0].name, '用户覆写');
	assert.equal(presets.definitions.get('vssaros-wb-12345678-reviewer').name, '用户覆写');
});

test('兼容主流程真实10位hash runtimeId与Object映射，所有能力引用和注销对齐', async (t) => {
	const { resourceId } = await import('../../vssaros-workbenches/lib/pluginPackage.js');
	const config = await fixture(t);
	const owner = '@tests/main-resource-runtime';
	const original = 'abcdefghijklmnopq-rstuvwxyz';
	const runtime = resourceId(owner, original);
	assert.match(runtime, /^wb-[a-f0-9]{10}-[a-z0-9]+$/);
	const skill = resourceId(owner, 'audit');
	const tool = resourceId(owner, 'inspect-detail');
	const server = resourceId(owner, 'local');
	assert.ok(server.length <= 32);
	const root = join(config.dataRoot, 'package', 'bots');
	await writeAgent(root, original, '真实主流程 Bot');
	await writeFile(join(root, original, '.agent.md'), '---\nname: 真实主流程 Bot\nskills: audit\ntools:\n  - inspect-detail\n  - !inspect-*\n  - mcp__local__*\n---\n主流程人格。\n', 'utf8');
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, { ...config, presetMode: 'eager' });
	const service = host.services.get('vssarosAgents');
	const dispose = await service.registerSource({ owner, root, ids: { [original]: runtime }, skills: { audit: skill }, tools: { 'inspect-detail': tool }, mcp: { local: server } });
	const row = (await scanWithoutSupervisor(config))[0];
	assert.equal(row.id, runtime);
	assert.deepEqual(row.skills, [skill]);
	assert.deepEqual(row.tools, [tool, '!' + tool, `mcp__${server}__*`]);
	assert.equal(service.presetIdOf(runtime), 'vssaros-' + runtime);
	assert.ok(presets.definitions.has('vssaros-' + runtime));
	assert.deepEqual((await service.attachmentsOf('vssaros-' + runtime)).skills, [skill]);
	await dispose();
	assert.equal(presets.definitions.has('vssaros-' + runtime), false);
	assert.deepEqual(await scanWithoutSupervisor(config), []);
});

test('合组（presetGrouping=shared）：共享档只注册一次，可委派/审查族独立，路由与运行期取值正确', async (t) => {
	const config = await fixture(t);
	const root = join(config.dataRoot, 'agents');
	await writeAgent(root, 'shared-helper', '共享助手', 'tools: read\ncapabilities: web\nskills: audit');
	await writeAgent(root, 'delegate-helper', '委派助手', 'subagent: true');
	await writeAgent(root, 'solo-reviewer', '单席审查', 'subagents: false');
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	apply(host.ctx, { ...config, presetMode: 'eager', presetGrouping: 'shared' });
	const service = host.services.get('vssarosAgents');
	await service.rescan();

	// ① 注册面：共享档一份；可委派 / 审查族保留独立；被合组的 bot 不再有自己的 preset。
	assert.ok(presets.definitions.has('vssaros-shared'));
	assert.ok(presets.definitions.has('vssaros-delegate-helper'));
	assert.ok(presets.definitions.has('vssaros-solo-reviewer'));
	assert.equal(presets.definitions.has('vssaros-shared-helper'), false);
	assert.equal(presets.registrations.filter(id => id === 'vssaros-shared').length, 1, '共享档只能注册一次');
	const shared = presets.definitions.get('vssaros-shared');
	assert.equal(shared.name, '共享档（VsSaros）');
	const row = shared.plugins[0];
	assert.equal(row.id, 'persona');
	assert.equal(row.config.persona, '', '空串保持角色判据（typeof === string）');
	assert.equal(row.config.runtimePersona, true);
	assert.equal(row.config.runtimeTools, true);
	assert.equal('tools' in row.config, false);
	assert.equal('skills' in row.config, false);
	assert.equal('agentId' in row.config, false);
	assert.equal(presets.definitions.get('vssaros-solo-reviewer').plugins.some(plugin => plugin.id === 'delegation'), false);

	// ② 路由：bot → 实际 preset（共享成员 / 独立成员 / 未知名回退）。
	assert.equal(presetIdFor('shared-helper'), 'vssaros-shared');
	assert.equal(presetIdFor('delegate-helper'), 'vssaros-delegate-helper');
	assert.equal(presetIdFor('solo-reviewer'), 'vssaros-solo-reviewer');
	assert.equal(presetIdFor('unknown-bot'), 'vssaros-unknown-bot');

	// ③ 运行期取值：人设 / 工具（能力包展开）都来自本 bot 的 .agent.md，而不是共享档声明。
	const session = { header: { id: 's1' } };
	const projections = { stateOf: (_session, key) => (key === 'vssaros-bot' ? { botId: 'shared-helper', presetId: 'vssaros-shared' } : undefined) };
	assert.equal(runtimePersonaOf(projections, { agent: { session } }), '共享助手人格。');
	assert.deepEqual(runtimeToolsOf(projections, { session }), ['read', 'web_search', 'web_fetch']);
	// 没有身份记录 ⇒ 不猜（退回静态，由 applyPersona 的 `?? staticPersona` 接住）
	assert.equal(runtimePersonaOf({ stateOf: () => null }, { agent: { session } }), undefined);
	assert.equal(runtimeToolsOf({ stateOf: () => null }, { session }), undefined);

	// ④ 附件服务：共享档 + botId 能查到本 bot 的声明（skills provider 走这条）。
	assert.deepEqual(await service.attachmentsOf('vssaros-shared', 'shared-helper'), {
		agentId: 'shared-helper', capabilities: ['web'], skills: ['audit'], declared: true,
	});
	// 只给 preset、不给 botId ⇒ 共享档没有唯一 bot（如实返回空 agentId，不瞎猜）。
	const noBot = await service.attachmentsOf('vssaros-shared');
	assert.equal(noBot.agentId, 'shared');
	assert.equal(noBot.declared, false);

	// ⑤ 卸载后路由清空（下一份挂载 / eager 模式不能继承旧表）。
	await host.close();
	assert.equal(presetIdFor('shared-helper'), 'vssaros-shared-helper');
});

test('合组 + lazy（默认 presetMode）：共享档仍首轮注册，成员不再逐个注册', async (t) => {
	const config = await fixture(t);
	const root = join(config.dataRoot, 'agents');
	await writeAgent(root, 'lazy-shared-a', '懒加载共享A');
	await writeAgent(root, 'lazy-shared-b', '懒加载共享B');
	const presets = presetFixture();
	const host = hostFixture(presets);
	beforeFixtureRemove(config, host.close);
	const { apply } = await import('../lib/index.js');
	// 不传 presetMode ⇒ 默认 lazy（与线上默认一致）；只看共享档是否被首轮捞进去。
	apply(host.ctx, { ...config, presetGrouping: 'shared' });
	const service = host.services.get('vssarosAgents');
	await service.rescan();
	assert.ok(presets.definitions.has('vssaros-shared'), '共享档必须在首轮注册（否则每个新会话都要等 10s 补齐）');
	assert.equal(presets.definitions.has('vssaros-lazy-shared-a'), false, '合组后成员不再有自己的 preset');
	assert.equal(presetIdFor('lazy-shared-a'), 'vssaros-shared');
});
