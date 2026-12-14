import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import test from 'node:test';
import { createReadonlyCodeTool } from '../vssaros-master/lib/readonly-code.js';

test('read-only pilot is explicit opt-in and checks the live agent scope', async () => {
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  assert.match(source, /config\.readonlyCode === true && role === "exec" && u\.project/);
  const agent = {};
  const tool = createReadonlyCodeTool({ agent, isMember: () => true });
  await assert.rejects(tool.execute({ code: '1' }, { agent: {}, signal: new AbortController().signal }), /unavailable/);
  await assert.rejects(tool.execute({ code: '1' }, { agent, signal: new AbortController().signal, environment: {} }), /unavailable/);
});
import { createExecReachabilityGuard } from '../vssaros-master/lib/exec-reachability.js';
import { createExecJobBindings, jobBinding } from '../vssaros-master/lib/exec-job-binding.js';
import { b as Store, n as Core } from '../vssaros-master/lib/doctor-Oan5BeeQ.js';

test('job ownership survives closing and reopening the task database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-exec-binding-'));
  const file = join(dir, 'master.db');
  let store;
  try {
    store = new Store(file);
    const task = { id: 'T001', owner: 'exec-a', gate: 'G1', state: '进行中', kind: 'heavy' };
    store.insertTask({ ...task, title: 'fixture', meta: '{}', created_at: 'now', updated_at: 'now' });
    const seq = store.addEvent({ at: 'now', task: task.id, type: 'task/dispatched' });
    const exec = { agent: { id: task.owner }, name: 'bash', callId: 'call' };
    const jobs = createExecJobBindings();
    const unit = { store, core: { activeTasks: () => [task] } };
    jobs.start(unit, task.owner, exec);
    jobs.finish(unit, task.owner, exec, { value: { kind: 'background', jobId: 'bash-test' } });
    store.close();
    store = new Store(file);
    assert.deepEqual(jobBinding(store, 'bash-test'), { member: task.owner, task: task.id, gate: task.gate, epoch: seq });
  } finally {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function bindingFixture() {
  const task = { id: 'T001', owner: 'exec-a', gate: 'G1', state: '进行中', kind: 'heavy' };
  const meta = new Map();
  const events = [{ type: 'task/dispatched', seq: 1 }];
  const store = {
    getTask: () => task,
    events: ({ type }) => events.filter(e => e.type === type).slice(-1),
    getMeta: key => meta.get(key),
    setMeta: (key, value) => meta.set(key, value),
    tx: fn => fn(),
    updateTask: (_, fields) => Object.assign(task, fields),
    addEvent: event => events.push({ ...event, seq: events.length + 1 }),
    setLastReport: () => {},
  };
  const unit = { store, core: { activeTasks: () => [task] } };
  const exec = { agent: { id: task.owner }, name: 'pwsh', callId: 'call-1' };
  const jobs = createExecJobBindings();
  const bind = () => jobs.finish(unit, exec.agent.id, exec, { value: { kind: 'promoted', jobId: 'pwsh-example' } });
  const report = (args = {}) => Core.prototype.report.call({
    store, requireTask: () => task, roleOf: () => 'exec', clock: () => 0, masterId: 'master',
    enqueue: () => ({ status: 'queued' }), appendSpec: () => {}, renderBoard: () => {},
  }, { task: task.id, state: '就绪', action: 'verified', gate: 'G1', ...args }, exec.agent.id);
  return { task, events, store, unit, exec, jobs, bind, report };
}

test('background receipt persists ownership and a matching job can support review', async () => {
  const f = bindingFixture();
  f.jobs.start(f.unit, f.exec.agent.id, f.exec);
  assert.match(f.bind(), /任务 T001 \/ 闸门 G1/);
  assert.deepEqual(jobBinding(f.store, 'pwsh-example'), { task: 'T001', member: 'exec-a', gate: 'G1', epoch: 1 });
  assert.match(createExecJobBindings().finish(f.unit, f.exec.agent.id, { agent: f.exec.agent, name: 'job_output', arguments: { job_id: 'pwsh-example' } }, {}), /填写|填 job_id/);
  await f.report({ job_id: 'pwsh-example' });
  assert.equal(f.task.state, '待验收');
  assert.equal(f.events.at(-1).data.jobId, 'pwsh-example');
});

test('late results from a redispatch, different gate, reassignment or cancellation only leave a record', async () => {
  for (const change of [f => f.events.push({ type: 'task/dispatched', seq: 2 }), f => f.task.gate = 'G2', f => f.task.owner = 'exec-b', f => f.task.state = '取消', f => f.events.push({ type: 'task/reviewed', seq: 2 })]) {
    const f = bindingFixture();
    f.jobs.start(f.unit, f.exec.agent.id, f.exec);
    change(f);
    assert.match(f.bind(), /已过期/);
    const state = f.task.state;
    assert.equal((await f.report({ job_id: 'pwsh-example' })).late, true);
    assert.equal(f.task.state, state);
    assert.equal(f.events.at(-1).type, 'task/late-report');
  }
});

test('ambiguous work or non-job results never bind; legacy reports still advance', async () => {
  const f = bindingFixture();
  f.unit.core.activeTasks = () => [f.task, { id: 'T002' }];
  f.jobs.start(f.unit, f.exec.agent.id, f.exec);
  assert.equal(f.bind(), undefined);
  f.unit.core.activeTasks = () => [f.task];
  f.jobs.start(f.unit, f.exec.agent.id, f.exec);
  assert.equal(f.jobs.finish(f.unit, f.exec.agent.id, f.exec, { value: { kind: 'foreground', exitCode: 0 } }), undefined);
  await assert.rejects(() => f.report({ job_id: 'pwsh-example' }), /没有绑定/);
  await f.report();
  assert.equal(f.task.state, '待验收');
});

test('a result cannot bind across project or member boundaries', () => {
  const f = bindingFixture();
  f.jobs.start(f.unit, f.exec.agent.id, f.exec);
  assert.equal(f.jobs.finish({ ...f.unit }, f.exec.agent.id, f.exec, { value: { kind: 'background', jobId: 'foreign-job' } }), undefined);
  assert.equal(jobBinding(f.store, 'foreign-job'), undefined);
  f.store.setMeta('exec-job:bad-job', '{');
  assert.equal(jobBinding(f.store, 'bad-job'), undefined);
});

test('only explicit foreground pauses over five seconds are denied for members', () => {
  const guard = createExecReachabilityGuard();
  for (const [tool, command] of [['bash', 'sleep 6'], ['pwsh', 'Start-Sleep -Seconds 6'], ['pwsh', 'sleep -Milliseconds 5001']]) {
    assert.ok(guard('exec', 'a', tool, { command }));
    assert.equal(guard('exec', 'a', tool, { command, run_in_background: true }), undefined);
    assert.equal(guard('master', 'a', tool, { command }), undefined);
    assert.equal(guard(undefined, 'a', tool, { command }), undefined);
  }
  for (const [tool, command] of [['bash', 'sleep 5'], ['bash', '# sleep 20'], ['bash', 'echo "sleep 20"'], ['bash', 'sleep 20 &'], ['pwsh', 'Start-Sleep -Milliseconds 5000'], ['pwsh', 'Start-Sleep -Seconds $value'], ['pwsh', 'Write-Output "Start-Sleep 20"']]) {
    assert.equal(guard('exec', 'a', tool, { command }), undefined, command);
  }
});

test('poll budget is scoped by member and running job and expires after ten seconds', () => {
  let now = 0;
  let status = 'running';
  const guard = createExecReachabilityGuard({ now: () => now, jobsOf: () => ({ list: () => ['j', 'k'].map(id => ({ id, status })) }) });
  const poll = (member = 'a', id = 'j') => guard('exec', member, 'job_output', { job_id: id, wait: false });
  for (let i = 0; i < 3; i++) assert.equal(poll(), undefined);
  assert.match(poll(), /让出回合/);
  assert.equal(poll('b'), undefined);
  assert.equal(poll('a', 'k'), undefined);
  assert.equal(poll('a', 'unknown'), undefined);
  assert.equal(guard('exec', 'a', 'job_kill', { job_id: 'j' }), undefined);
  now = 9999;
  assert.ok(poll());
  now = 10000;
  assert.equal(poll(), undefined);
  assert.equal(poll(), undefined);
  assert.equal(poll(), undefined);
  assert.ok(poll());
  status = 'completed';
  assert.equal(poll(), undefined);
});

test('unavailable jobs service does not intercept host handling', () => {
  const guard = createExecReachabilityGuard({ jobsOf: () => { throw new Error('unavailable'); } });
  assert.equal(guard('exec', 'a', 'job_output', { job_id: 'j', wait: true }), undefined);
});

test('foreign jobs and ordinary approval requests remain with the host', () => {
  const guard = createExecReachabilityGuard({ jobsOf: () => ({ list: member => member === 'owner' ? [{ id: 'x', status: 'running' }] : [] }) });
  for (let i = 0; i < 4; i++) assert.equal(guard('exec', 'other', 'job_output', { job_id: 'x', wait: true }), undefined);
  assert.equal(guard('exec', 'owner', 'pwsh', { command: 'npm test', sandbox_permissions: 'workspace-write' }), undefined);
});

test('project master handover is an explicit master tool with roster and registry wiring', () => {
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../vssaros-master/lib/doctor-Oan5BeeQ.js', import.meta.url), 'utf8');
  assert.match(core, /name: "master_handover"/);
  assert.match(source, /async function handoverMaster\(/);
  assert.match(source, /registry\.setMaster\(/);
  assert.match(core, /project\/handover/);
  assert.match(source, /handoverMaster: \(input\) => handoverMaster\(u, input\)/);
  assert.match(source, /master_handover 把项目交接给本会话/);
});
test('startup replay reopens already-selected master preset sessions', () => {
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  assert.match(source, /async function reopenSelectedMasters\(/);
  assert.match(source, /agentPreset.*vssaros-master-master|MASTER_PRESET/);
  assert.match(source, /await onSessionCreated\(/);
  assert.match(source, /reopenSelectedMasters\(\)/);
  assert.match(source, /const result = await onSessionCreated\([^\n]*"startup-replay"\)/);
  assert.match(source, /const result = await onSessionCreated\([^\n]*"startup-replay"\)/);
});
test('master_reassign is an explicit master tool that keeps G2 resume semantics', () => {
  const core = readFileSync(new URL('../vssaros-master/lib/doctor-Oan5BeeQ.js', import.meta.url), 'utf8');
  assert.match(core, /name: "master_reassign"/);
  assert.match(core, /async reassign\(a, caller\)/);
  assert.match(core, /task\/reassigned/);
  assert.match(core, /G2 不支持改派/);
});
test('ordinary member sessions default to full permissions, Bot cap stays workspace-write', () => {
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../vssaros-master/lib/doctor-Oan5BeeQ.js', import.meta.url), 'utf8');
  assert.match(source, /memberPreset: config\.projectMemberPreset \?\? "danger-full-access"/);
  assert.match(core, /preset: root \? this\.opts\.memberPreset \?\? "danger-full-access" : void 0/);
  assert.match(source, /const cap = "workspace-write";/);
});
test('host wiring preserves prior checks, fallthrough and report protocol', () => {
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  const hook = source.slice(source.indexOf('ctx.on("tools/pre-execute"'), source.indexOf('ctx.on("tools/post-execute"'));
  const guardAt = hook.indexOf('execReachability(role, callerId, exec?.name, exec?.arguments)');
  for (const previous of ['guardDecision(call', 'claimHitFor', 'u.filePush.decide']) assert.ok(hook.indexOf(previous) >= 0 && hook.indexOf(previous) < guardAt);
  assert.ok(hook.indexOf('return next();', guardAt) > guardAt);
  assert.match(source, /实测结果[\s\S]*未验证项[\s\S]*回报「进展」或「等待」/);
  assert.match(source, /回报「就绪」后停下等验收/);
});

test('successful project opening starts a turn while refusal notices remain passive', () => {
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  const open = source.slice(source.indexOf('async function openOrRecord('), source.indexOf('ctx.on("session/created"'));
  assert.match(open, /key: .opened:\$\{p\.id\}.,\s*to: id,\s*mode: "followup"/u);
  assert.match(open, /tellLoose\(id, .second-master:.*"inject"\);/u);
  assert.match(open, /tellLoose\(id, .owned:.*"inject"\);/u);
});

test('only the execution preset and registered member guidance opt into conclusion delivery', () => {
  const root = new URL('../vssaros-master/', import.meta.url);
  const patch = readFileSync(new URL('cordis.patch.yml', root), 'utf8');
  const [exec, master] = patch.split('    - id: vssaros-master-master-preset');
  assert.match(exec, /name: '@deepseek-ai\/dsh-tool-present'/);
  assert.match(exec, /name: '@vssaros\/dsh-pele'/);
  assert.doesNotMatch(master, /dsh-tool-present|dsh-pele/);
  const source = readFileSync(new URL('lib/index.js', root), 'utf8');
  const rolePrompt = source.slice(source.indexOf('function rolePrompt('), source.indexOf('// src/heavy.ts'));
  const [masterPrompt, execPrompt] = rolePrompt.split('# 你是执行会话');
  assert.doesNotMatch(masterPrompt, /结论文档/);
  assert.match(execPrompt, /明确要求[^\n]*收尾/);
  assert.match(execPrompt, /背景[^\n]*解决方案[^\n]*Mermaid[^\n]*参考文献/);
  assert.match(execPrompt, /present[^\n]*ui_card[^\n]*本执行会话/);
  assert.match(execPrompt, /参考文献用可点击的 <a href="…">/);
  assert.match(execPrompt, /conclusionPath[^\n]*present 回执/);
  assert.match(execPrompt, /不替代 master_report/);
  assert.match(execPrompt, /轻任务[^\n]*回报「完成」之前交付/);
  assert.match(execPrompt, /重任务[^\n]*终闸门[^\n]*通过后[^\n]*不重复回报/);
  assert.match(source, /if \(!u \|\| !role\) return;/);
});

test('present checks every canonical attachment path before publishing', async () => {
  const { hasProtectedConclusionAttachment } = await import('../vssaros-master/lib/exec-conclusion.js');
  const dirs = ['C:\\sandbox\\logs', 'C:\\sandbox\\.env'];
  const allowed = { path: 'C:\\workspace\\out\\report.html' };
  const blocked = { path: 'c:/SANDBOX/logs/report.html' };
  const checks = (name, files, decision) => hasProtectedConclusionAttachment({ name }, { value: { files } }, decision, dirs, win32);
  assert.equal(checks('present', [allowed]), false);
  assert.equal(checks('present', [allowed, blocked]), true);
  assert.equal(checks('present', [blocked], { kind: 'accept', value: { files: [allowed] } }), true);
  assert.equal(checks('present', [allowed], { kind: 'accept', value: { files: [blocked] } }), true);
  assert.equal(checks('read', [blocked]), false);
});

test('only registered execution members can receive complete bounded SVG for HTML composition', async () => {
  const { conclusionSvg } = await import('../vssaros-master/lib/exec-conclusion.js');
  const exec = { name: 'render_diagram', arguments: { includeSvg: true } };
  const value = { ok: true, svg: '<svg><g/></svg>' };
  assert.equal(conclusionSvg('exec', exec, { value }), value.svg);
  assert.equal(conclusionSvg('exec', exec, { value }, { kind: 'accept', value }), undefined);
  assert.equal(conclusionSvg('exec', exec, { value }, { kind: 'block', feedback: [] }), undefined);
  assert.equal(conclusionSvg('exec', exec, { value }, { kind: 'accept', content: [] }), value.svg);
  for (const role of [undefined, 'master']) assert.equal(conclusionSvg(role, exec, { value }), undefined);
  assert.equal(conclusionSvg('exec', exec, { isError: true, value }), undefined);
  assert.equal(conclusionSvg('exec', exec, { value: { ...value, svg: '<svg>' } }), undefined);
  assert.equal(conclusionSvg('exec', exec, { value: { ...value, svg: '<svg>' + 'x'.repeat(8192) + '</svg>' } }), undefined);
  assert.equal(conclusionSvg('exec', { ...exec, arguments: { includeSvg: true, saveTo: 'x.svg' } }, { value }), undefined);
  const source = readFileSync(new URL('../vssaros-master/lib/index.js', import.meta.url), 'utf8');
  assert.match(source, /conclusionSvg\(role, exec, result, decision\)/);
});

function reviewFixture(acceptance) {
  const task = { id: 'T009', owner: 'exec-a', gate: 'G1', state: '进行中', kind: 'heavy' };
  const meta = new Map();
  const events = [{ type: 'task/dispatched', seq: 1 }];
  if (acceptance) meta.set('spec:T009', JSON.stringify({ title: 'fixture', body: {}, acceptance }));
  const store = {
    getTask: () => task,
    events: ({ type } = {}) => (type ? events.filter(e => e.type === type) : events).slice(-1),
    getMeta: key => meta.get(key),
    setMeta: (key, value) => meta.set(key, value),
    tx: fn => fn(),
    updateTask: (_, fields) => Object.assign(task, fields),
    addEvent: event => events.push({ ...event, seq: events.length + 1 }),
    setLastReport: () => {},
  };
  const core = {
    store, requireTask: () => task, roleOf: () => 'exec', clock: () => 0, masterId: 'master',
    enqueue: () => ({ status: 'queued' }), appendSpec: () => {}, renderBoard: () => {},
    openAsksNote: () => undefined, spec: Core.prototype.spec,
    get opts() { return {}; },
  };
  const review = (args) => Core.prototype.review.call(core, args, 'master');
  return { task, events, store, review };
}

test('acceptance items must be checked one by one before a gate can pass', async () => {
  const acceptance = [{ id: 'A1', text: 'typecheck 通过' }, { id: 'A2', text: '单测全绿' }];
  const missing = reviewFixture(acceptance);
  await assert.rejects(() => missing.review({ task: 'T009', verdict: '通过', notes: 'ok', gate: 'G1', checks: [{ id: 'A1', ok: true }] }), /还没逐条核对：A2/);
  assert.equal(missing.task.state, '进行中', 'a rejected review must not advance the task');

  const failed = reviewFixture(acceptance);
  await assert.rejects(() => failed.review({ task: 'T009', verdict: '通过', notes: 'ok', gate: 'G1', checks: [{ id: 'A1', ok: true }, { id: 'A2', ok: false }] }), /没通过：A2/);
  assert.equal(failed.task.state, '进行中');

  const ok = reviewFixture(acceptance);
  const res = await ok.review({ task: 'T009', verdict: '通过', notes: 'ok', gate: 'G1', final: true, checks: [{ id: 'A1', ok: true, evidence: 'tsc exit 0' }, { id: 'A2', ok: true }] });
  assert.equal(res.verdict, '通过');
  assert.equal(ok.task.state, '完成');
  const ev = ok.events.at(-1);
  assert.equal(ev.type, 'task/reviewed');
  assert.deepEqual(ev.data.checks.map(c => [c.id, c.ok]), [['A1', true], ['A2', true]]);
});

test('rejection needs no per-item checks and tasks without acceptance stay unchanged', async () => {
  const rejected = reviewFixture([{ id: 'A1', text: 'typecheck 通过' }]);
  const r = await rejected.review({ task: 'T009', verdict: '打回', notes: 'A1 挂了', gate: 'G1' });
  assert.equal(r.verdict, '打回');
  assert.equal(rejected.task.state, '打回');

  const legacy = reviewFixture(undefined);
  const res = await legacy.review({ task: 'T009', verdict: '通过', notes: '没有验收条目', gate: 'G1', final: true });
  assert.equal(legacy.task.state, '完成');
  assert.equal(legacy.events.at(-1).data.checks, undefined);
});

test('prompts and tool schemas teach the structured acceptance loop', () => {
  const root = new URL('../vssaros-master/', import.meta.url);
  const source = readFileSync(new URL('lib/index.js', root), 'utf8');
  const core = readFileSync(new URL('lib/doctor-Oan5BeeQ.js', root), 'utf8');
  const rolePrompt = source.slice(source.indexOf('function rolePrompt('), source.indexOf('// src/heavy.ts'));
  const [masterPrompt, execPrompt] = rolePrompt.split('# 你是执行会话');
  assert.match(masterPrompt, /acceptance 条目/, 'the master must be told to split acceptance criteria into items');
  assert.match(masterPrompt, /checks 必须逐条给 id \+ ok/, 'the master must be told to check every item');
  assert.match(execPrompt, /验收条目[^\n]*按条目编号逐条给出证据/, 'members must report evidence per acceptance item');
  assert.match(core, /\bacceptance: \{/);
  assert.match(core, /\bchecks: \{/);
  assert.match(core, /验收条目还没逐条核对/);
  assert.match(source, /超过 30 秒[^\n]*run_in_background: true/, 'the member prompt states the 30 second background rule');
  assert.match(source, /10 秒内最多查询 3 次/);
});
