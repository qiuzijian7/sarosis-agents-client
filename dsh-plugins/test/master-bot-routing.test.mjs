import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { b as Store, n as Core, p as Delivery } from '../vssaros-master/lib/doctor-Oan5BeeQ.js';
import { managedBotToolRefusal } from '../vssaros-master/lib/bot-worker-policy.js';

function setup(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'master-bot-'));
  const store = new Store(join(root, 'test.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const created = []; const running = new Set(); const sent = [];
  const port = {
    async ensureSession() {},
    status: id => running.has(id) ? 'running' : 'idle',
    hasPendingTurn: () => false,
    async listMasterBots() { return [{ botId: 'reviewer', name: 'Reviewer' }]; },
    async authorizeMasterBot({ botId }) {
      if (botId !== 'reviewer') throw new Error('Bot not authorized');
      return { botId, agentPreset: 'shared-preset', writable: true };
    },
    async createMasterBotSession(input) {
      created.push(input); return { sessionId: input.sessionId, botId: input.botId, agentPreset: 'shared-preset', writable: true };
    },
    ...overrides,
  };
  const clock = () => 1796868000000;
  const delivery = new Delivery(store, { async deliver(message) {
    sent.push(message); if (message.to !== 'master') running.add(message.to);
    return 'delivered';
  } }, clock);
  const core = new Core(store, delivery, port, clock, { projectRoot: root, memberPrefix: 'test.' });
  core.kick = () => {};
  const dispatch = (task, args = {}) => core.dispatch({ task, title: task, kind: 'light', text: 'review', ...args }, 'master');
  return { core, dispatch, store, delivery, created, running, sent };
}

test('configured Bot runs two tasks in distinct managed sessions, and reports are owner-bound', async t => {
  const f = setup(t);
  const list = f.core.masterTools().find(tool => tool.name === 'master_bots');
  assert.ok(list, 'Master must expose the configured Bot catalog');
  assert.deepEqual((await list.run({}, 'master')).bots, [{ botId: 'reviewer', name: 'Reviewer' }]);
  const [a, b, retry] = await Promise.all([
    f.dispatch('L1210-1', { botId: 'reviewer' }), f.dispatch('L1210-2', { botId: 'reviewer' }),
    f.dispatch('L1210-1', { botId: 'reviewer' }),
  ]);
  assert.notEqual(a.to, b.to); assert.equal(retry.to, a.to); assert.equal(retry.status, 'duplicate');
  assert.equal(f.created.length, 2);
  assert.deepEqual(f.core.toolsFor(a.to).map(t => t.name), ['master_report']);
  await f.delivery.pump();
  assert.deepEqual([...f.running], [a.to, b.to]);
  await assert.rejects(f.core.report({ task: 'L1210-1', state: '完成', action: 'done' }, b.to), /不是派给你/);
  await f.core.report({ task: 'L1210-1', state: '完成', action: 'done' }, a.to);
  assert.equal(f.store.getTask('L1210-1').state, '完成');
  await f.delivery.pump();
  assert.ok(f.sent.some(m => m.to === 'master' && m.text.includes('状态=完成')));
});

test('managed Bot cannot escape through alternate tools or write outside its current claim', t => {
  const f = setup(t);
  const cwd = f.core.opts.projectRoot;
  const claim = join(cwd, 'out');
  const check = (name, args, extra = {}) => managedBotToolRefusal({ name, args, cwd, writable: true, claims: [claim], ...extra });
  assert.equal(check('master_report', {}), undefined);
  for (const name of ['heavy_run', 'pwsh', 'run_code', 'subagent', 'workflow_run', 'agent_message', 'mcp__x__tool']) assert.ok(check(name, {}), name);
  assert.ok(check('read', { file_path: '../outside.txt' }));
  assert.ok(check('read', { file_path: '@other:secret.txt' }));
  assert.ok(check('read', { file_path: 'file.txt:stream' }));
  assert.ok(check('read', { file_path: 'C:relative.txt' }));
  assert.ok(check('read', { file_path: 'ok.txt', sandbox_permissions: 'danger-full-access' }));
  assert.ok(check('write', { file_path: 'unclaimed.txt' }));
  assert.ok(check('write', { file_path: 'out/summary.md' }, { writable: false }));
  assert.equal(check('write', { file_path: 'out/summary.md' }), undefined);
  assert.equal(check('apply_patch', { input: '*** Begin Patch\n*** Add File: out/summary.md\n+ok\n*** End Patch' }), undefined);
  assert.ok(check('apply_patch', { input: '*** Begin Patch\n*** Add File: ../outside.md\n+ok\n*** End Patch' }));
});

test('Bot dispatch is opt-in and never falls back on authorization or preparation failure', async t => {
  const f = setup(t, { async createMasterBotSession() { throw new Error('identity persistence failed'); } });
  const { id } = await f.core.spawn({ name: 'ordinary', title: 'ordinary' }, 'master');
  await assert.rejects(f.dispatch('L1210-1', { botId: 'unlisted' }), /not authorized/);
  await assert.rejects(f.dispatch('L1210-1', { botId: 'reviewer', to: id }), /Bot/);
  await assert.rejects(f.dispatch('L1210-1', { botId: 'reviewer' }), /identity persistence failed/);
  assert.equal(f.store.getTask('L1210-1'), undefined);
  await f.delivery.pump(); assert.deepEqual(f.sent, []);
  assert.equal((await f.dispatch('L1210-1', { to: id })).to, id);
});

test('same Bot task resumes on its original session and a busy named member needs explicit queueing', async t => {
  const f = setup(t);
  const a = await f.dispatch('L1210-1', { botId: 'reviewer' });
  await assert.rejects(f.dispatch('L1210-2', { to: a.to }), /queue_if_busy/);
  const again = await f.dispatch('L1210-1', { text: 'continue' });
  assert.equal(again.to, a.to);
  assert.equal((await f.dispatch('L1210-2', { to: a.to, queue_if_busy: true })).to, a.to);
  assert.equal(f.created.length, 1);
});

test('a write is never authorized by other in-flight tasks in a queued worker', async t => {
  const f = setup(t);
  const a = await f.dispatch('L1210-1', { botId: 'reviewer', claims: ['a'] });
  await f.dispatch('L1210-2', { to: a.to, queue_if_busy: true, claims: ['b'] });
  assert.deepEqual(f.core.botWriteClaims(a.to), []);
  assert.deepEqual(f.core.botWriteClaims(a.to, 'L1210-1'), [join(f.core.opts.projectRoot, 'a')]);
  await f.core.report({ task: 'L1210-1', state: '完成', action: 'done' }, a.to);
  assert.deepEqual(f.core.botWriteClaims(a.to, 'L1210-1'), []);
  assert.deepEqual(f.core.botWriteClaims(a.to, 'L1210-2'), [join(f.core.opts.projectRoot, 'b')]);
});

test('recursive file tools are unavailable to managed Bot until traversal is bounded', t => {
  const f = setup(t);
  for (const name of ['grep', 'glob']) {
    assert.ok(managedBotToolRefusal({ name, args: { path: 'src', pattern: '**/*' }, cwd: f.core.opts.projectRoot }));
  }
});

const reviewRequirements = { skills: ["folio-ui"], capabilities: ["analysis"], tools: ["read"] };

function autoFixture(t, bots, overrides = {}) {
  return setup(t, {
    async listMasterBots() { return bots; },
    async authorizeMasterBot({ botId }) {
      const bot = bots.find(candidate => candidate.botId === botId);
      if (!bot) throw new Error("Bot not authorized");
      return { ...bot, agentPreset: "shared-preset" };
    },
    ...overrides,
  });
}

test('explicit busy recipient is rerouted to another active ordinary member', async t => {
  const f = setup(t, {
    async listMasterBots() { return []; },
    async authorizeMasterBot() { throw new Error('no bots'); },
    async createMasterBotSession() { throw new Error('no bots'); }
  });
  const first = 'test.ui-1'; const second = 'test.ui-2';
  f.store.upsertSession({ id: first, role: 'exec', title: 'UI 1', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-01-01' });
  f.store.upsertSession({ id: second, role: 'exec', title: 'UI 2', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-01-01' });
  await f.dispatch('L1211-1', { to: first, claims: ['out/a'] });
  const receipt = await f.dispatch('L1211-2', { to: first, claims: ['out/b'] });
  assert.equal(receipt.to, second, 'a busy explicit recipient must not queue');
  assert.equal(f.store.getTask('L1211-2').owner, second);
});
test('busy explicit recipient spawns a new ordinary member when nobody is idle', async t => {
  const ordinaryCreated = [];
  const f = setup(t, {
    async listMasterBots() { return []; },
    async authorizeMasterBot() { throw new Error('no bots'); },
    async createMasterBotSession() { throw new Error('no bots'); },
    async ensureSession(input) { ordinaryCreated.push(input); }
  });
  const first = 'test.ui-1';
  f.store.upsertSession({ id: first, role: 'exec', title: 'UI 1', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-01-01' });
  await f.dispatch('L1211-3', { to: first, claims: ['out/a'] });
  const receipt = await f.dispatch('L1211-4', { to: first, claims: ['out/b'] });
  assert.notEqual(receipt.to, first);
  assert.equal(f.store.getSession(receipt.to)?.role, 'exec');
  assert.equal(ordinaryCreated.length, 1);
  assert.equal(ordinaryCreated[0].id, receipt.to);
});

test('queue_if_busy and existing-task resume keep the original recipient', async t => {
  const f = setup(t, {
    async listMasterBots() { return []; },
    async authorizeMasterBot() { throw new Error('no bots'); },
    async createMasterBotSession() { throw new Error('no bots'); }
  });
  const first = 'test.ui-1'; const second = 'test.ui-2';
  f.store.upsertSession({ id: first, role: 'exec', title: 'UI 1', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-01-01' });
  f.store.upsertSession({ id: second, role: 'exec', title: 'UI 2', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-01-01' });
  await f.dispatch('L1211-5', { to: first, claims: ['out/a'] });
  const queued = await f.dispatch('L1211-6', { to: first, queue_if_busy: true, claims: ['out/b'] });
  assert.equal(queued.to, first);
  const resumed = await f.dispatch('L1211-5', { claims: ['out/a'] });
  assert.equal(resumed.to, first);
});
test('master_handover transfers the project master without touching tasks or claims', async t => {
  const calls = [];
  const f = setup(t, {
    handoverMaster: async input => { calls.push(input); return { ok: true }; }
  });
  f.core.opts.masterId = 'master-old';
  f.core.opts.handoverMaster = async input => { calls.push(input); return { ok: true }; };
  f.store.upsertSession({ id: 'master-old', role: 'master', title: '总管', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-01-01' });
  const tool = f.core.masterTools().find(x => x.name === 'master_handover');
  assert.ok(tool);
  const receipt = await tool.run({ to: 'master-new', reason: '归档交接' }, 'master-old');
  assert.deepEqual(receipt, { handedOver: true, from: 'master-old', to: 'master-new', reason: '归档交接' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].from, 'master-old');
  assert.equal(calls[0].to, 'master-new');
  assert.equal(f.store.getSession('master-new')?.role, 'master');
  assert.ok(f.store.events({ type: 'project/handover' }).length);
  assert.equal(f.store.getTask('L1210-1'), undefined);

  await assert.rejects(tool.run({ to: 'master-new' }, 'not-master'), /只有当前总管/);
});
test('master_reassign transfers an existing light task and its claim ownership', async t => {
  const f = setup(t);
  f.store.upsertSession({ id: 'test.folio-ui', role: 'exec', title: 'Folio UI', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-12-09' });
  const tool = f.core.masterTools().find(x => x.name === 'master_reassign');
  assert.ok(tool);
  await f.dispatch('L1213-1', { to: 'test.folio-ui', claims: ['UI/screens/a.rml'] });
  f.store.setMeta('claims:L1213-1', JSON.stringify({ task: 'L1213-1', owner: 'test.folio-ui', paths: ['UI/screens/a.rml'], at: '2026-12-13' }));
  f.store.upsertSession({ id: 'test.exec-bda7a031', role: 'exec', title: 'New exec', cwd: f.core.opts.projectRoot, handbook: null, created_at: '2026-12-13' });
  const receipt = await tool.run({ task: 'L1213-1', to: 'test.exec-bda7a031', reason: '协调认领' }, 'master');
  assert.equal(receipt.to, 'test.exec-bda7a031');
  assert.equal(f.store.getTask('L1213-1')?.owner, 'test.exec-bda7a031');
  assert.equal(JSON.parse(f.store.getMeta('claims:L1213-1')).owner, 'test.exec-bda7a031');
  assert.ok(f.store.events({ type: 'task/reassigned' }).length);
  await assert.rejects(tool.run({ task: 'L1213-1', to: 'test.folio-ui' }, 'not-master'), /只有当前总管/);
});
test("automatic selection requires all declared skills and capabilities, not the Bot name", async t => {
  const f = autoFixture(t, [
    { botId: "folio-ui", name: "folio-ui analysis", skills: ["folio-ui-extra"], capabilities: ["analysis"], writable: true },
    { botId: "skill-only", skills: ["folio-ui", "analysis"], writable: true },
    { botId: "reviewer", skills: ["folio-ui"], capabilities: ["analysis"], writable: false },
  ]);
  const receipt = await f.dispatch("L1210-3", { botRequirements: reviewRequirements });
  assert.equal(receipt.botId, "reviewer");
  assert.doesNotMatch(f.store.getSession(receipt.to).title, /reviewer|Bot /, 'session title must not contain the Bot name');
  assert.equal(f.core.botOf(receipt.to), 'reviewer', 'Bot identity remains in metadata');
  assert.equal(f.created[0].botId, "reviewer");
  assert.deepEqual(receipt.botSelection.skills, ["folio-ui"]);
  assert.deepEqual(receipt.botSelection.capabilities, ["analysis"]);
  assert.ok(f.store.events({ task: "L1210-3" }).some(e => e.type === "task/dispatched" && JSON.parse(e.data).botSelection));
});

test("automatic selection prefers idle reuse, then avoids a loaded Bot; replay keeps owner", async t => {
  const candidate = botId => ({ botId, skills: ["folio-ui"], capabilities: ["analysis"], writable: true });
  const f = autoFixture(t, [candidate("reviewer-b"), candidate("reviewer-a")]);
  const warmed = await f.dispatch("L1210-4", { botId: "reviewer-b" });
  await f.delivery.pump();
  await f.core.report({ task: "L1210-4", state: "完成", action: "ready" }, warmed.to);
  f.running.delete(warmed.to);
  const first = await f.dispatch("L1210-5", { botRequirements: reviewRequirements });
  assert.equal(first.botId, "reviewer-b");
  assert.equal(first.to, warmed.to);
  const second = await f.dispatch("L1210-6", { botRequirements: reviewRequirements });
  assert.equal(second.botId, "reviewer-a");
  assert.notEqual(second.to, first.to);
  const replay = await f.dispatch("L1210-5", { botRequirements: reviewRequirements });
  assert.equal(replay.status, "duplicate");
  assert.equal(replay.to, first.to);
  const next = await f.dispatch("L1210-5", { text: "continue", botRequirements: reviewRequirements });
  assert.equal(next.to, first.to);
  assert.equal(f.created.length, 2);
});

test("automatic selection rejects unsupported tools and no-match without side effects", async t => {
  const f = autoFixture(t, [{ botId: "reviewer", skills: ["folio-ui"], capabilities: ["analysis"], writable: false }]);
  await assert.rejects(f.dispatch("L1210-7", { botRequirements: { ...reviewRequirements, tools: ["pwsh"] } }), /pwsh/);
  await assert.rejects(f.dispatch("L1210-7", { botRequirements: { ...reviewRequirements, tools: ["write"] } }), /认领/);
  await assert.rejects(f.dispatch("L1210-7", { botRequirements: { skills: ["other"], tools: ["read"] } }), /没有.*Bot/);
  await assert.rejects(f.dispatch("L1210-7", { botRequirements: { tools: ["read"] } }), /skills|capabilities/);
  assert.equal(f.created.length, 0);
  assert.equal(f.store.getTask("L1210-7"), undefined);
});

test("claimed writes are allowed without a Bot-level workspaces-write grant", async t => {
  const f = autoFixture(t, [{ botId: "reviewer", skills: ["folio-ui"], capabilities: ["analysis"], writable: false }]);
  const receipt = await f.dispatch("L1210-10", { claims: ["out"], botRequirements: { ...reviewRequirements, tools: ["write"] } });
  assert.equal(receipt.botId, "reviewer");
  assert.equal(f.created.length, 1);
});
test("automatic selection preserves explicit routing and rechecks an expiring admission", async t => {
  const bot = { botId: "reviewer", skills: ["folio-ui"], capabilities: ["analysis"], writable: true };
  const f = autoFixture(t, [bot], { async authorizeMasterBot() { throw new Error("grant revoked"); } });
  const ordinary = await f.core.spawn({ name: "ordinary", title: "ordinary" }, "master");
  assert.equal((await f.dispatch("L1210-8", { to: ordinary.id })).to, ordinary.id);
  await assert.rejects(f.dispatch("L1210-9", { to: ordinary.id, botRequirements: reviewRequirements }), /不能.*to|不可.*to/);
  await assert.rejects(f.dispatch("L1210-9", { botRequirements: reviewRequirements }), /grant revoked/);
  assert.equal(f.store.getTask("L1210-9"), undefined);
});
