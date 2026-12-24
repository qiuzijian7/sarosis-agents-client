import assert from 'node:assert/strict';
import { statSync, existsSync, readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getAssignment, installAssignmentTracker, listAssignments, resetAssignments } from '../lib/assignments.js';
import { createAgentFromDraft, deleteAgent, updateAgentFromDraft } from '../lib/create.js';
import { scanAgentsFromConfig } from '../lib/store.js';
import {
	MAX_SUPERVISOR_PLANS,
	appendSupervisorEvent,
	getSupervisorPlan,
	notifySupervisorSession,
	SUPERVISOR_BOT_ID,
	cancelSupervisorTask,
	collectSupervisorResults,
	createSupervisorPlan,
	deleteSupervisorPlan,
	dispatchSupervisorTask,
	handleSupervisorApi,
	isSupervisorAgent,
	listAvailableWorkerBots,
	listSupervisorPlans,
	loadSupervisorPlans,
	plansFileOf,
	readSupervisorOverview,
	reconcileSupervisorPlans,
	registerSupervisorBotSource,
	saveSupervisorPlans,
	updateSupervisorPlan,
	cancelSupervisorPlan,
	readSupervisorEvents,
	retrySupervisorTask,
	supervisorEventsFileOf,
} from '../lib/supervisor.js';
import { registerSupervisorTools } from '../lib/supervisorTools.js';

function makeTempConfig() {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-sup-test-'));
	return {
		dir,
		config: { dataRoot: dir, agentsRoot: join(dir, 'agents') },
		cleanup() {
			resetAssignments();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

function makeMockState() {
	let seq = 0;
	const sent = [];
	const cancelled = [];
	const liveAgents = new Map();
	return {
		sent,
		cancelled,
		agents: liveAgents,
		sessionController: {
			async create(opts) {
				seq++;
				const sessionId = `session-worker-${seq}`;
				liveAgents.set(sessionId, {
					steer(msg) { sent.push({ sessionId, msg }); },
					abort() { cancelled.push(sessionId); },
				});
				return { sessionId, id: sessionId, session: { id: sessionId }, ...opts };
			},
			async cancel(sessionId) {
				cancelled.push(sessionId);
				return { ok: true };
			},
		},
	};
}

test('Supervisor Bot 注册进名册、不可删除、update 保持 delegatable=false (M-4)', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		const off2 = registerSupervisorBotSource(env.config);
		off2();

		const scan = await scanAgentsFromConfig(env.config);
		const sup = scan.agents.find(a => a.id === SUPERVISOR_BOT_ID);
		assert.ok(sup);
		assert.equal(isSupervisorAgent(sup), true);
		assert.equal(sup.pinned, true);
		assert.equal(sup.protected, true);
		assert.equal(sup.delegatable, false);

		await assert.rejects(
			() => deleteAgent(env.config, SUPERVISOR_BOT_ID),
			(err) => err?.httpStatus === 403 && /不可删除/.test(String(err?.message)),
		);

		// M-4: 即使编辑配置尝试把 delegatable 改为 true，后端也强制保持 false
		await updateAgentFromDraft(env.config, SUPERVISOR_BOT_ID, { name: '总控主管', delegatable: true });
		const afterUpdate = (await scanAgentsFromConfig(env.config)).agents.find(a => a.id === SUPERVISOR_BOT_ID);
		assert.equal(afterUpdate.name, '总控主管');
		assert.equal(afterUpdate.delegatable, false);
		assert.equal(isSupervisorAgent(afterUpdate), true);

		// H-3: 改名后按新名称派发同样被拦截
		const state = makeMockState();
		await assert.rejects(
			() => dispatchSupervisorTask(env.config, state, { bot: '总控主管', task: '自己干' }),
			(err) => err?.httpStatus === 400 && /不能将任务派发给自己/.test(String(err?.message)),
		);
	} finally {
		off();
		env.cleanup();
	}
});

test('H-1: 走真实 assignments.js 对账回写 report / botId / botName，区分非致命告警与真实失败', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	const listeners = new Map();
	const fakeCtx = {
		on(ev, fn) {
			listeners.set(ev, fn);
			return () => listeners.delete(ev);
		},
	};
	const offTracker = installAssignmentTracker(fakeCtx, env.config, {});
	try {
		await createAgentFromDraft(env.config, {
			id: 'worker-qa',
			name: '测试 Bot',
			role: '质量验收',
			description: '负责自动化测试',
			persona: '你是测试 Bot。',
		});

		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, {
			title: '真实对账验收',
			goal: '验证 report 回写与失败判定',
			tasks: [
				{ id: 't-ok', title: '带非致命告警的成功任务', description: '跑单测' },
				{ id: 't-fail', title: '无文本产出的失败任务', description: '跑回归' },
			],
		});

		// 按中文名称派发（验证 H-1 botId 规范化为 worker-qa）
		const d1 = await dispatchSupervisorTask(env.config, state, {
			planId: plan.id,
			taskId: 't-ok',
			bot: '测试 Bot',
			task: '执行单测',
		});
		assert.equal(d1.task.botId, 'worker-qa');
		assert.equal(d1.task.botName, '测试 Bot');

		// 模拟创建时写入的非致命告警（如模型回落默认）
		const rec1 = await getAssignment(env.config, d1.task.assignmentId);
		rec1.error = '委派模型 foo/bar 没选上 ⇒ 跟随默认模型';

		// 触发真实 installAssignmentTracker 回合结束，产出真实 report
		const msgId1 = state.sent[0].msg.id;
		listeners.get('agent/turn-stopping')({
			agent: {
				session: {
					id: d1.task.sessionId,
					seq: 2,
					snapshotEvents: () => [
						{ type: 'agent/inbox/spliced', data: { inserted: [{ id: msgId1, role: 'user' }] } },
						{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '真实子 Bot 报告：12/12 全部通过' }] } } },
					],
				},
			},
		});

		// 派发第二个任务，模拟回合结束无文本产出（真实失败）
		const d2 = await dispatchSupervisorTask(env.config, state, {
			planId: plan.id,
			taskId: 't-fail',
			bot: 'worker-qa',
			task: '执行回归',
		});
		const msgId2 = state.sent[1].msg.id;
		listeners.get('agent/turn-stopping')({
			agent: {
				session: {
					id: d2.task.sessionId,
					seq: 2,
					snapshotEvents: () => [
						{ type: 'agent/inbox/spliced', data: { inserted: [{ id: msgId2, role: 'user' }] } },
					],
				},
			},
		});

		const { plans } = await reconcileSupervisorPlans(env.config);
		const reconciled = plans.find(p => p.id === plan.id);
		const tOk = reconciled.tasks.find(t => t.id === 't-ok');
		const tFail = reconciled.tasks.find(t => t.id === 't-fail');

		// 带非致命告警但有真实 report ⇒ status 必须是 done，且回写完整 report！
		assert.equal(tOk.status, 'done');
		assert.equal(tOk.result, '真实子 Bot 报告：12/12 全部通过');
		assert.match(tOk.warning, /跟随默认模型/);
		assert.equal(tOk.error, null);

		// 无文本产出且有 error ⇒ status 必须是 failed！
		assert.equal(tFail.status, 'failed');
		assert.equal(tFail.result, null);
		assert.match(tFail.error, /没有文本产出/);
	} finally {
		offTracker();
		off();
		env.cleanup();
	}
});

test('H-2: 损坏 JSON 自动备份并抛错，严禁静默清空覆盖；readSupervisorOverview 只读不写盘', async () => {
	const env = makeTempConfig();
	try {
		const file = plansFileOf(env.config);
		writeFileSync(file, '{ "plans": [ broken json !!!', 'utf8');

		await assert.rejects(
			() => loadSupervisorPlans(env.config),
			(err) => err?.httpStatus === 500 && /已损坏/.test(String(err?.message)),
		);

		const files = readdirSync(env.dir);
		assert.ok(files.some(f => f.startsWith('supervisor-plans.json.corrupt-')), '损坏文件应被改名备份');

		// 正常创建后 readSupervisorOverview 不触发写盘
		await createSupervisorPlan(env.config, { title: '只读验证' });
		const ov = await readSupervisorOverview(env.config);
		assert.equal(ov.totalPlans, 1);
		assert.equal(ov.activePlans, 1);
	} finally {
		env.cleanup();
	}
});

test('H-3 / M-1 / M-2 / M-3 / M-6 / L-1: 防按名自派发、并发写不丢数据、防孤儿、活跃计划不淘汰、状态机与依赖校验', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await createAgentFromDraft(env.config, {
			id: 'worker-coder',
			name: '研发 Bot',
			role: '前端开发',
			description: '实现组件',
			persona: '你是研发 Bot。',
		});
		const state = makeMockState();

		// H-3: 按 id / 按中文名 / 忽略大小写 全部拒绝自派发
		for (const ref of [SUPERVISOR_BOT_ID, '主管 Bot', '主管 bot']) {
			await assert.rejects(
				() => dispatchSupervisorTask(env.config, state, { bot: ref, task: '递归派发' }),
				(err) => err?.httpStatus === 400 && /不能将任务派发给自己/.test(String(err?.message)),
			);
		}

		// M-1: 并发创建 6 个计划不丢更新
		await Promise.all(
			Array.from({ length: 6 }, (_, i) => createSupervisorPlan(env.config, { title: `并发计划-${i + 1}` })),
		);
		const afterConc = await listSupervisorPlans(env.config);
		assert.equal(afterConc.plans.length, 6);

		// L-1: dependsOn 校验未知依赖 & 未完成前置阻断
		await assert.rejects(
			() => createSupervisorPlan(env.config, {
				title: '坏依赖',
				tasks: [{ id: 'a', title: 'A', dependsOn: ['non-existent'] }],
			}),
			(err) => err?.httpStatus === 400 && /不存在的前置任务/.test(String(err?.message)),
		);

		const depPlan = await createSupervisorPlan(env.config, {
			title: '依赖链路',
			tasks: [
				{ id: 'step-1', title: '步骤 1', description: '先做' },
				{ id: 'step-2', title: '步骤 2', description: '后做', dependsOn: ['step-1'] },
			],
		});
		await assert.rejects(
			() => dispatchSupervisorTask(env.config, state, { planId: depPlan.id, taskId: 'step-2', bot: 'worker-coder', task: '做步骤2' }),
			(err) => err?.httpStatus === 409 && /前置依赖尚未完成/.test(String(err?.message)),
		);

		// 正常派发 step-1
		const d1 = await dispatchSupervisorTask(env.config, state, { planId: depPlan.id, taskId: 'step-1', bot: 'worker-coder', task: '做步骤1' });

		// M-2: 对仍在 running 的任务重复派发被 409 拒绝
		await assert.rejects(
			() => dispatchSupervisorTask(env.config, state, { planId: depPlan.id, taskId: 'step-1', bot: 'worker-coder', task: '重复派发' }),
			(err) => err?.httpStatus === 409 && /正在执行中/.test(String(err?.message)),
		);

		// M-6: 仍有 running 任务时 markCompleted=true 被 409 拒绝
		await assert.rejects(
			() => collectSupervisorResults(env.config, { planId: depPlan.id, markCompleted: true }),
			(err) => err?.httpStatus === 409 && /仍有.*运行中/.test(String(err?.message)),
		);

		// M-6: 非法 status 被 400 拒绝
		await assert.rejects(
			() => updateSupervisorPlan(env.config, { planId: depPlan.id, status: 'bogus-status' }),
			(err) => err?.httpStatus === 400 && /非法计划状态/.test(String(err?.message)),
		);

		// M-6: 全部子任务取消 ⇒ 计划推导为 cancelled（不是 completed！）
		await cancelSupervisorTask(env.config, state, { planId: depPlan.id, taskId: 'step-1', reason: '取消1' });
		const afterCancelAll = await cancelSupervisorTask(env.config, state, { planId: depPlan.id, taskId: 'step-2', reason: '取消2' });
		assert.equal(afterCancelAll.plan.status, 'cancelled');

		// M-2: 向终态计划派发被 409 拒绝
		await assert.rejects(
			() => dispatchSupervisorTask(env.config, state, { planId: depPlan.id, bot: 'worker-coder', task: '往已取消计划派发' }),
			(err) => err?.httpStatus === 409 && /已处于终态/.test(String(err?.message)),
		);

		// M-2: delete-plan 自动取消运行中的委派
		const delTarget = await createSupervisorPlan(env.config, { title: '待删除活跃计划' });
		const dd = await dispatchSupervisorTask(env.config, state, { planId: delTarget.id, bot: 'worker-coder', task: '运行中任务' });
		await deleteSupervisorPlan(env.config, state, delTarget.id);
		const cancelledAsg = await getAssignment(env.config, dd.task.assignmentId);
		assert.equal(cancelledAsg.status, 'cancelled');

		// M-3: 超过 50 条上限时保留活跃计划，优先淘汰最旧终态计划
		const oldActive = { id: 'plan-active-old', title: '老活跃计划', status: 'running', createdAt: 100, updatedAt: 100, tasks: [] };
		const terminals = Array.from({ length: MAX_SUPERVISOR_PLANS + 3 }, (_, i) => ({
			id: `plan-term-${i}`, title: `终态-${i}`, status: 'completed', createdAt: 1000 + i, updatedAt: 1000 + i, tasks: [],
		}));
		const saved = await saveSupervisorPlans(env.config, { plans: [oldActive, ...terminals] });
		assert.equal(saved.plans.length, MAX_SUPERVISOR_PLANS);
		assert.ok(saved.plans.some(p => p.id === 'plan-active-old'), '活跃计划绝不可被淘汰');
	} finally {
		off();
		env.cleanup();
	}
});

test('主管 6 个 DSH 工具（含 M-1/M-5 真实正则断言）与 /api/supervisor HTTP 路由状态码', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await createAgentFromDraft(env.config, {
			id: 'worker-qa',
			name: '测试 Bot',
			role: '质量验收',
			description: '负责自动化测试',
			persona: '你是测试 Bot。',
		});

		const state = makeMockState();
		const registered = new Map();
		const fakeCtx = {
			tools: {
				register(def) {
					assert.ok(def.output && typeof def.output.render === 'function');
					registered.set(def.name, def);
					return () => registered.delete(def.name);
				},
			},
		};

		const offTools = registerSupervisorTools(fakeCtx, env.config, state);
		try {
			assert.equal(registered.get('supervisor_get_status').isConcurrencySafe, false);
			assert.equal(registered.get('supervisor_list_bots').isConcurrencySafe, true);

			const botsText = await registered.get('supervisor_list_bots').execute({});
			assert.match(botsText, /测试 Bot/);
			assert.doesNotMatch(botsText, /vssaros-supervisor/);

			const planText = await registered.get('supervisor_create_plan').execute({
				title: '上线前验收',
				goal: '完成回归',
				tasks: [{ id: 'qa-1', title: '执行冒烟', description: '跑通核心路径', botId: 'worker-qa' }],
			}, { agent: { id: 'sess-sup-tools', botId: SUPERVISOR_BOT_ID } });
			const planId = planText.match(/plan-[a-z0-9-]+/i)?.[0];
			assert.ok(planId);

			const dispText = await registered.get('supervisor_dispatch_task').execute({
				planId, taskId: 'qa-1', bot: 'worker-qa', task: '执行冒烟测试',
			}, { agent: { id: 'sess-sup-tools', botId: SUPERVISOR_BOT_ID } });
			assert.match(dispText, /已派发子任务/);
			assert.match(dispText, /session-worker-1/);

			// M-5: 修正后的真实字面量 [running] 正则断言
			const statusText = await registered.get('supervisor_get_status').execute({ planId });
			assert.match(statusText, /\[running\]/);

			// HTTP 路由错误码验证
			await assert.rejects(
				() => handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams('planId=missing-id')),
				(e) => e?.httpStatus === 404,
			);
			await assert.rejects(
				() => handleSupervisorApi(env.config, state, 'POST', { action: 'unknown' }, new URLSearchParams()),
				(e) => e?.httpStatus === 400,
			);
			await assert.rejects(
				() => handleSupervisorApi(env.config, state, 'PUT', {}, new URLSearchParams()),
				(e) => e?.httpStatus === 405,
			);
		} finally {
			offTools();
		}
	} finally {
		off();
		env.cleanup();
	}
});

test('二轮 N-2 / M-4：主管 Bot 允许自定义显示名与人设，锁定 id/isSupervisor/pinned/protected/delegatable，set-subagent 返回实际值', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		const { setAgentSubagent } = await import('../lib/create.js');
		await updateAgentFromDraft(env.config, SUPERVISOR_BOT_ID, {
			id: 'hijacked-id',
			name: '自定义主管',
			persona: '你是自定义人设的主管。',
			delegatable: true,
			isSupervisor: false,
			pinned: false,
			protected: false,
		});
		const row = (await scanAgentsFromConfig(env.config)).agents.find(a => a.id === SUPERVISOR_BOT_ID);
		assert.ok(row, 'id 被锁定，仍为 vssaros-supervisor');
		assert.equal((await scanAgentsFromConfig(env.config)).agents.some(a => a.id === 'hijacked-id'), false);
		assert.equal(row.name, '自定义主管', '允许自定义显示名');
		assert.match(String(row.persona ?? ''), /自定义人设/, '允许自定义人设');
		assert.equal(row.isSupervisor, true);
		assert.equal(row.pinned, true);
		assert.equal(row.protected, true);
		assert.equal(row.delegatable, false);

		// N-2：尝试把主管设为可委派 ⇒ 落盘仍 false，返回值也必须是实际存储值 false
		const r = await setAgentSubagent(env.config, SUPERVISOR_BOT_ID, true);
		assert.equal(r.delegatable, false, '返回值应为实际存储值 delegatable: false');
		const after = (await scanAgentsFromConfig(env.config)).agents.find(a => a.id === SUPERVISOR_BOT_ID);
		assert.equal(after.delegatable, false);

		// 普通 Bot 的 set-subagent 返回值不受影响
		await createAgentFromDraft(env.config, { id: 'worker-n2', name: '普通 N2', persona: '你是普通 Bot。' });
		const rn = await setAgentSubagent(env.config, 'worker-n2', true);
		assert.equal(rn.delegatable, true);
	} finally {
		off();
		env.cleanup();
	}
});

test('二轮 M-6：markCompleted 与 update-plan status=completed 均拦截 running/pending 子任务（409）', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await createAgentFromDraft(env.config, { id: 'worker-m6', name: '状态机 Bot', persona: '你是状态机 Bot。' });
		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, {
			title: 'M-6 收口',
			tasks: [
				{ id: 'm1', title: '任务 1' },
				{ id: 'm2', title: '任务 2' },
			],
		});
		// 两个 pending
		await assert.rejects(
			() => collectSupervisorResults(env.config, { planId: plan.id, markCompleted: true }),
			(e) => e?.httpStatus === 409 && /待派发/.test(String(e?.message)),
		);
		await assert.rejects(
			() => updateSupervisorPlan(env.config, { planId: plan.id, status: 'completed' }),
			(e) => e?.httpStatus === 409 && /待派发/.test(String(e?.message)),
		);
		// 一个 running + 一个 pending
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'm1', bot: 'worker-m6', task: '做任务1' });
		await assert.rejects(
			() => collectSupervisorResults(env.config, { planId: plan.id, markCompleted: true }),
			(e) => e?.httpStatus === 409 && /运行中/.test(String(e?.message)),
		);
		await assert.rejects(
			() => updateSupervisorPlan(env.config, { planId: plan.id, status: 'completed' }),
			(e) => e?.httpStatus === 409 && /运行中/.test(String(e?.message)),
		);
		const still = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan.id);
		assert.notEqual(still.status, 'completed', '被拒绝后计划状态不应被改写');

		// 子任务全部落定后允许置为 completed
		await updateSupervisorPlan(env.config, { planId: plan.id, updateTasks: [{ id: 'm1', status: 'done' }, { id: 'm2', status: 'cancelled' }] });
		const ok = await updateSupervisorPlan(env.config, { planId: plan.id, status: 'completed' });
		assert.equal(ok.status, 'completed');
	} finally {
		off();
		env.cleanup();
	}
});

test('二轮 N-5：dependsOn 环检测返回 400；派发前先对账，前置刚完成不误返 409', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	const listeners = new Map();
	const offTracker = installAssignmentTracker({ on(ev, fn) { listeners.set(ev, fn); return () => listeners.delete(ev); } }, env.config, {});
	try {
		await createAgentFromDraft(env.config, { id: 'worker-n5', name: '依赖 Bot', persona: '你是依赖 Bot。' });
		const state = makeMockState();
		await assert.rejects(
			() => createSupervisorPlan(env.config, {
				title: '两节点环',
				tasks: [
					{ id: 'a', title: 'A', dependsOn: ['b'] },
					{ id: 'b', title: 'B', dependsOn: ['a'] },
				],
			}),
			(e) => e?.httpStatus === 400 && /循环/.test(String(e?.message)),
		);
		await assert.rejects(
			() => createSupervisorPlan(env.config, {
				title: '三节点环',
				tasks: [
					{ id: 'a', title: 'A', dependsOn: ['c'] },
					{ id: 'b', title: 'B', dependsOn: ['a'] },
					{ id: 'c', title: 'C', dependsOn: ['b'] },
				],
			}),
			(e) => e?.httpStatus === 400 && /循环/.test(String(e?.message)),
		);
		const dag = await createSupervisorPlan(env.config, {
			title: '合法 DAG',
			tasks: [
				{ id: 'a', title: 'A' },
				{ id: 'b', title: 'B', dependsOn: ['a'] },
				{ id: 'c', title: 'C', dependsOn: ['a', 'b'] },
			],
		});
		// 通过 addTasks 引入环同样拒绝
		await assert.rejects(
			() => updateSupervisorPlan(env.config, { planId: dag.id, addTasks: [{ id: 'd', title: 'D', dependsOn: ['e'] }, { id: 'e', title: 'E', dependsOn: ['d'] }] }),
			(e) => e?.httpStatus === 400 && /循环/.test(String(e?.message)),
		);

		// 前置刚完成、尚未对账 ⇒ 派发后置任务应成功而不是 409
		const d1 = await dispatchSupervisorTask(env.config, state, { planId: dag.id, taskId: 'a', bot: 'worker-n5', task: '做 A' });
		const msgId = state.sent[0].msg.id;
		listeners.get('agent/turn-stopping')({
			agent: {
				session: {
					id: d1.task.sessionId,
					seq: 2,
					snapshotEvents: () => [
						{ type: 'agent/inbox/spliced', data: { inserted: [{ id: msgId, role: 'user' }] } },
						{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'A 完成' }] } } },
					],
				},
			},
		});
		const beforeDisk = JSON.parse((await import('node:fs')).readFileSync(plansFileOf(env.config), 'utf8')).plans.find(p => p.id === dag.id);
		assert.equal(beforeDisk.tasks.find(t => t.id === 'a').status, 'running', '前置完成尚未对账落盘');
		const d2 = await dispatchSupervisorTask(env.config, state, { planId: dag.id, taskId: 'b', bot: 'worker-n5', task: '做 B' });
		assert.equal(d2.task.status, 'running');
		const afterDisk = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === dag.id);
		assert.equal(afterDisk.tasks.find(t => t.id === 'a').status, 'done', '派发前对账已把前置同步为 done');
	} finally {
		offTracker();
		off();
		env.cleanup();
	}
});

test('二轮 N-3：损坏 JSON 备份失败时不误报「已备份」，保留原错误', async () => {
	const env = makeTempConfig();
	const fsMod = await import('node:fs');
	const realNow = Date.now;
	try {
		const file = plansFileOf(env.config);
		writeFileSync(file, '{ "plans": [ broken json !!!', 'utf8');
		// 固定时间戳并在备份目标处预先放一个目录 ⇒ rename 必然失败
		fsMod.mkdirSync(file + '.corrupt-123456');
		Date.now = () => 123456;
		let err = null;
		try {
			await loadSupervisorPlans(env.config);
		} catch (e) {
			err = e;
		} finally {
			Date.now = realNow;
		}
		assert.ok(err, '损坏文件应抛错');
		assert.equal(err.httpStatus, 500);
		assert.match(String(err.message), /备份失败/);
		assert.doesNotMatch(String(err.message), /已备份至/);
		assert.match(String(err.message), /原文件保持不变/);
		assert.match(String(err.message), /拒绝覆盖原数据/);
		assert.match(String(err.message), /not valid JSON|Unexpected token/, '保留原始解析错误');
		assert.equal(err.backupFailed, true);
		assert.equal(err.backupFile, undefined);
		assert.equal(fsMod.readFileSync(file, 'utf8'), '{ "plans": [ broken json !!!', '备份失败时原文件保持不变');
	} finally {
		Date.now = realNow;
		env.cleanup();
	}
});

import { supervisorReportDirOf, supervisorReportPathOf, supervisorReportsRootOf, writeStandardSupervisorReport } from '../lib/supervisorReport.js';
import {
	installSupervisorAssignmentSync,
	readSupervisorTaskReport,
	reportSupervisorTaskProgress,
	subscribeSupervisorChanges,
	writeSupervisorTaskReport,
} from '../lib/supervisor.js';

test('实时同步与完结报告闭环：建计划 → 派发(running) → 进度上报(revision 递增/SSE 事件) → 完成生成离线 report.html → 受控读取与路径穿越拒绝', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	const listeners = new Map();
	const offTracker = installAssignmentTracker({ on(ev, fn) { listeners.set(ev, fn); return () => listeners.delete(ev); } }, env.config, {});
	const offSync = installSupervisorAssignmentSync(env.config);
	const events = [];
	const offEvents = subscribeSupervisorChanges((e) => events.push(e));
	try {
		await createAgentFromDraft(env.config, { id: 'worker-dev', name: '开发 Bot', role: '研发', description: '负责开发', persona: '你是开发 Bot。' });
		const state = makeMockState();
		const rev = async () => (await handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams())).revision;

		// 1. 建计划
		const r0 = await rev();
		const plan = await createSupervisorPlan(env.config, {
			title: '实时同步验收 <script>alert(1)<\/script>',
			goal: '验证看板实时更新与报告闭环',
			tasks: [
				{ id: 'dev-1', title: '实现功能 A', description: '实现 A 并自测', botId: 'worker-dev' },
				{ id: 'dev-2', title: '实现功能 B', description: '实现 B 并自测', botId: 'worker-dev' },
			],
		});
		const r1 = await rev();
		assert.ok(r1 > r0, 'createPlan 应递增 revision');
		assert.equal(plan.tasks[0].progress, 0);
		assert.equal(plan.tasks[0].reportReady, false);
		assert.equal(plan.tasks[0].reportPath, null);

		// 2. 派发 → running，派发消息附带完结报告约定
		const d1 = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'dev-1', bot: 'worker-dev', task: '实现功能 A' });
		assert.equal(d1.task.status, 'running');
		assert.equal(d1.task.stageNote, '已派发，等待子 Bot 执行');
		const r2 = await rev();
		assert.ok(r2 > r1, 'dispatchTask 应递增 revision');
		const sentText = state.sent[0].msg.content[0].text;
		assert.match(sentText, /report\.html/);
		assert.match(sentText, /supervisor_write_report/);
		assert.match(sentText, /内联 SVG UML/);
		assert.ok(sentText.includes(supervisorReportPathOf(env.config, plan.id, 'dev-1')), '派发消息应给出受控报告路径');
		const snap = await handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams());
		assert.equal(snap.hasActiveWork, true);
		assert.equal(snap.revision, r2);

		// 3. 进度上报
		const eventsBefore = events.length;
		const p1 = await handleSupervisorApi(env.config, state, 'POST', { action: 'report-progress', planId: plan.id, taskId: 'dev-1', progress: 45, stageNote: '核心逻辑已完成，正在联调' }, new URLSearchParams());
		assert.equal(p1.task.progress, 45);
		assert.equal(p1.task.stageNote, '核心逻辑已完成，正在联调');
		assert.equal(p1.task.status, 'running');
		const r3 = await rev();
		assert.ok(r3 > r2, '进度上报应递增 revision');
		assert.ok(events.length > eventsBefore, '进度上报应触发变更事件');
		assert.equal(events[events.length - 1].revision, r3);
		const pb = await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'dev-1', status: 'blocked', stageNote: '等待接口契约' });
		assert.equal(pb.task.status, 'blocked');
		await assert.rejects(() => reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'dev-1', status: 'weird' }), (e) => e.httpStatus === 400);
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'dev-1', status: 'running', progress: 80 });

		// 报告未生成前读取 → 404
		await assert.rejects(() => readSupervisorTaskReport(env.config, new URLSearchParams('planId=' + plan.id + '&taskId=dev-1')), (e) => e.httpStatus === 404);

		// 4a. 子 Bot 通过工具生成标准报告并标记完成
		const w = await writeSupervisorTaskReport(env.config, {
			planId: plan.id, taskId: 'dev-1', markDone: true,
			outcome: '功能 A 已实现 <img src=x onerror=alert(2)>',
			changes: ['新增模块 A', '<b>粗体注入</b>'],
			files: ['src/a.ts'],
			verification: 'node --test 全部通过',
			selfTest: '本地自测通过',
		});
		assert.equal(w.task.status, 'done');
		assert.equal(w.task.progress, 100);
		assert.equal(w.task.reportReady, true);
		assert.equal(w.task.reportGeneratedBy, 'bot');
		const file1 = supervisorReportPathOf(env.config, plan.id, 'dev-1');
		assert.equal(w.reportPath, file1);
		assert.ok(existsSync(file1), '报告文件应真实落盘');
		const html1 = readFileSync(file1, 'utf8');
		assert.match(html1, /^<!doctype html>/);
		assert.match(html1, /<svg[^>]*data-vssaros-report-uml="1"/);
		assert.doesNotMatch(html1, /<script/i);
		assert.doesNotMatch(html1, /<img src=x/);
		assert.match(html1, /&lt;img src=x onerror=alert\(2\)&gt;/);
		assert.match(html1, /&lt;b&gt;粗体注入/);
		assert.match(html1, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
		assert.doesNotMatch(html1, /(src|href)\s*=\s*["']?(https?:)?\/\//i, '报告不得引用外网资源');
		assert.doesNotMatch(html1, /@import|url\(\s*["']?https?:/i);
		for (const sec of ['goal', 'changes', 'files', 'verification', 'uml', 'selftest']) {
			assert.ok(html1.includes('data-vssaros-report-section="' + sec + '"'), '报告缺少区块 ' + sec);
		}
		assert.match(html1, /src\/a\.ts/);

		// 4b. 第二个子任务：子 Bot 自行落盘报告后，回合结束 → reconcile 检测完成并登记该报告（不覆盖）
		const d2 = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'dev-2', bot: 'worker-dev', task: '实现功能 B' });
		const file2 = supervisorReportPathOf(env.config, plan.id, 'dev-2');
		mkdirSync(join(supervisorReportsRootOf(env.config), file2.slice(supervisorReportsRootOf(env.config).length + 1), '..'), { recursive: true });
		writeFileSync(file2, '<!doctype html><html><body>子 Bot 自写报告 B</body></html>', 'utf8');
		const msgId2 = state.sent[1].msg.id;
		listeners.get('agent/turn-stopping')({
			agent: { session: { id: d2.task.sessionId, seq: 2, snapshotEvents: () => [
				{ type: 'agent/inbox/spliced', data: { inserted: [{ id: msgId2, role: 'user' }] } },
				{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'B 已完成' }] } } },
			] } },
		});
		// 团队总线订阅（installSupervisorAssignmentSync）会异步对账；这里直接对账验证结果
		const { plans: afterPlans } = await reconcileSupervisorPlans(env.config);
		const t2 = afterPlans.find(p => p.id === plan.id).tasks.find(t => t.id === 'dev-2');
		assert.equal(t2.status, 'done');
		assert.equal(t2.progress, 100);
		assert.equal(t2.reportReady, true);
		assert.equal(t2.reportPath, file2);
		assert.equal(t2.reportGeneratedBy, 'bot');
		assert.match(readFileSync(file2, 'utf8'), /子 Bot 自写报告 B/, '子 Bot 自写报告不应被兜底报告覆盖');

		// 5. 受控读取 API
		const rep1 = await readSupervisorTaskReport(env.config, new URLSearchParams('planId=' + encodeURIComponent(plan.id) + '&taskId=dev-1'));
		assert.match(rep1.html, /data-vssaros-supervisor-report="1"/);
		assert.equal(rep1.path, file1);

		// 6. 路径穿越 / 非白名单参数拒绝
		for (const q of [
			'planId=..%2F..%2Fetc&taskId=dev-1',
			'planId=' + plan.id + '&taskId=..%2F..%2Fpasswd',
			'planId=' + plan.id + '&taskId=dev-1&path=..%2F..%2Fsecret.html',
			'planId=' + plan.id + '&taskId=' + encodeURIComponent('C:\\Windows\\win.html'),
			'planId=' + encodeURIComponent(plan.id + '/../x') + '&taskId=dev-1',
		]) {
			await assert.rejects(() => readSupervisorTaskReport(env.config, new URLSearchParams(q)), (e) => e.httpStatus === 400, '应拒绝：' + q);
		}
		await assert.rejects(() => readSupervisorTaskReport(env.config, new URLSearchParams('planId=plan-missing&taskId=dev-1')), (e) => e.httpStatus === 404);

		// 台账被篡改为根目录外路径 ⇒ 403；symlink 逃逸 ⇒ 403
		const outside = join(env.dir, 'outside.html');
		writeFileSync(outside, '<html>secret</html>', 'utf8');
		const store = JSON.parse(readFileSync(plansFileOf(env.config), 'utf8'));
		const sp = store.plans.find(p => p.id === plan.id);
		sp.tasks.find(t => t.id === 'dev-1').reportPath = outside;
		writeFileSync(plansFileOf(env.config), JSON.stringify(store), 'utf8');
		const tampered = await readSupervisorTaskReport(env.config, new URLSearchParams('planId=' + plan.id + '&taskId=dev-1&'));
		assert.doesNotMatch(tampered.html, /secret/, '根目录外的登记路径不得被读取');
		assert.equal(tampered.path, file1, '根目录外登记路径应回落到受控标准路径');
		// 注：根外登记路径会被忽略并回落到标准路径；标准路径被替换为指向根外的 symlink 时必须 403
		sp.tasks.find(t => t.id === 'dev-1').reportPath = file1;
		writeFileSync(plansFileOf(env.config), JSON.stringify(store), 'utf8');
		rmSync(file1);
		let linked = true;
		try {
			symlinkSync(outside, file1, 'file');
		} catch (e) {
			if (e && (e.code === 'EPERM' || e.code === 'ENOSYS')) { linked = false; } else { throw e; }
		}
		if (linked) {
			await assert.rejects(() => readSupervisorTaskReport(env.config, new URLSearchParams('planId=' + plan.id + '&taskId=dev-1')), (e) => e.httpStatus === 403, 'symlink 逃逸必须 403');
		} else {
			// Windows 无符号链接权限时，改为直接校验路径校验函数对根外文件的判定，并用 junction 模拟目录逃逸
			const { validateReportFile } = await import('../lib/supervisorReport.js');
			assert.equal((await validateReportFile(env.config, outside)).ok, false);
			const linkDir = join(supervisorReportsRootOf(env.config), 'junction-escape');
			try {
				symlinkSync(env.dir, linkDir, 'junction');
				const jv = await validateReportFile(env.config, join(linkDir, 'outside.html'));
				assert.equal(jv.ok, false, 'junction 逃逸必须被拒绝');
				assert.equal(jv.reason, 'symlink-escape');
			} catch (e) {
				if (!(e && e.code === 'EPERM')) { throw e; }
			}
		}
	} finally {
		offEvents();
		offSync();
		offTracker();
		off();
		env.cleanup();
	}
});

test('兜底报告：子任务完成但子 Bot 未生成报告时自动落盘标准离线 report.html；历史数据缺字段给安全默认值', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		// 历史 supervisor-plans.json（无 revision / progress / report 字段）
		writeFileSync(plansFileOf(env.config), JSON.stringify({
			version: 1,
			plans: [{ id: 'plan-legacy', title: '历史计划', status: 'completed', tasks: [{ id: 'legacy-1', title: '历史子任务', status: 'done', result: '历史结果 <ok>' }] }],
		}), 'utf8');
		const legacy = await loadSupervisorPlans(env.config);
		const lt = legacy.plans[0].tasks[0];
		assert.equal(lt.progress, 100);
		assert.equal(lt.reportReady, false);
		assert.equal(lt.stageNote, null);
		assert.equal(legacy.revision, 0);

		const { plans } = await reconcileSupervisorPlans(env.config);
		const t = plans[0].tasks[0];
		assert.equal(t.reportReady, true, '已完成历史子任务应补齐兜底报告');
		assert.equal(t.reportGeneratedBy, 'fallback');
		const html = readFileSync(t.reportPath, 'utf8');
		assert.match(html, /data-generated-by="fallback"/);
		assert.match(html, /<svg/);
		assert.match(html, /历史结果 &lt;ok&gt;/);

		// 报告文件被删除 ⇒ 读取视图 reportReady 回到 false
		rmSync(t.reportPath);
		const again = await loadSupervisorPlans(env.config);
		assert.equal(again.plans[0].tasks[0].reportReady, false);
	} finally {
		off();
		env.cleanup();
	}
});

// ═══════════ VSA-5 R1 整改 + VSA-6 第二阶段优化 回归单测 ═══════════

async function __mkWorker(config, id = 'worker-qa', name = '测试 Bot') {
	await createAgentFromDraft(config, { id, name, role: '执行', description: '执行子任务', persona: '你是执行 Bot。' });
}

function __supervisorState() {
	const state = makeMockState();
	const notes = [];
	state.notes = notes;
	state.agents.set('sup-session-1', { followup(msg) { notes.push(msg); } });
	return state;
}

function __events(dir) {
	const f = join(dir, 'supervisor-events.jsonl');
	if (!existsSync(f)) { return []; }
	return readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
}

test('R1 H-1 / M-1 / M-2：blocked 对账保持、取消覆盖 blocked 并取消底层委派、存在 blocked 时拒绝 completed（409）', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, { title: 'blocked 回归', tasks: [{ id: 'b1', title: '阻塞任务' }, { id: 'b2', title: '另一任务' }] });
		const d1 = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'b1', bot: 'worker-qa', task: '执行 b1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'b1', status: 'blocked', error: '等待外部依赖' });
		// H-1：底层委派仍 running，对账（含 GET 路径）后 blocked 必须保持
		await reconcileSupervisorPlans(env.config);
		const viaGet = await handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams('planId=' + plan.id));
		assert.equal(viaGet.plan.tasks.find(t => t.id === 'b1').status, 'blocked');
		const listed = (await listSupervisorPlans(env.config)).plans.find(p => p.id === plan.id);
		assert.equal(listed.tasks.find(t => t.id === 'b1').status, 'blocked');
		assert.equal(listed.status, 'running', '存在 blocked 子任务时计划不得被对账结算为 completed');

		// M-2
		await assert.rejects(() => collectSupervisorResults(env.config, { planId: plan.id, markCompleted: true }), (e) => e.httpStatus === 409 && /阻塞/.test(e.message));
		await assert.rejects(() => updateSupervisorPlan(env.config, { planId: plan.id, status: 'completed' }), (e) => e.httpStatus === 409 && /阻塞/.test(e.message));

		// M-1：取消 blocked 子任务须取消底层委派
		const c = await cancelSupervisorTask(env.config, state, { planId: plan.id, taskId: 'b1' });
		assert.equal(c.task.status, 'cancelled');
		assert.equal((await getAssignment(env.config, d1.task.assignmentId)).status, 'cancelled', 'blocked 子任务的底层委派应被取消');

		// M-1：取消整个计划覆盖 blocked
		const plan2 = await createSupervisorPlan(env.config, { title: 'blocked 计划取消', tasks: [{ id: 'x1', title: 'x1' }] });
		const d2 = await dispatchSupervisorTask(env.config, state, { planId: plan2.id, taskId: 'x1', bot: 'worker-qa', task: '执行 x1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan2.id, taskId: 'x1', status: 'blocked', error: '阻塞' });
		await cancelSupervisorPlan(env.config, state, { planId: plan2.id });
		const p2 = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan2.id);
		assert.equal(p2.status, 'cancelled');
		assert.equal(p2.tasks[0].status, 'cancelled', '取消计划时 blocked 子任务应变为 cancelled');
		assert.equal((await getAssignment(env.config, d2.task.assignmentId)).status, 'cancelled');
	} finally {
		off();
		env.cleanup();
	}
});

test('R1 L-1 / L-2 / L-4 / L-5：单次对账 revision 只递增一次、done 禁止回退、SSE 清理与上限、报告写入 realpath 校验', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, { title: 'L 项回归', tasks: [{ id: 'l1', title: 'l1' }, { id: 'l2', title: 'l2' }] });
		const d = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'l1', bot: 'worker-qa', task: '执行 l1' });
		const rec = await getAssignment(env.config, d.task.assignmentId);
		rec.status = 'done';
		rec.report = '完成';
		const before = (await loadSupervisorPlans(env.config)).revision;
		await reconcileSupervisorPlans(env.config, { state });
		const after = (await loadSupervisorPlans(env.config)).revision;
		assert.equal(after - before, 1, '单次对账状态变化只应使 revision 递增 1（L-1）');
		await reconcileSupervisorPlans(env.config, { state });
		assert.equal((await loadSupervisorPlans(env.config)).revision, after, '无变化的对账不应递增 revision');

		// L-2
		assert.equal((await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan.id).tasks.find(t => t.id === 'l1').status, 'done');
		await assert.rejects(() => reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'l1', status: 'pending' }), (e) => e.httpStatus === 409);

		// L-4：源码级断言（路由闭包不可直接单测）
		const idxSrc = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
		assert.ok(idxSrc.includes("res.on('close', cleanup)") && idxSrc.includes("res.on('error', cleanup)"), 'SSE 应监听 res close/error 清理');
		assert.ok(/MAX_SUPERVISOR_SSE = 32/.test(idxSrc) && /writeHead\(503/.test(idxSrc), 'SSE 应有 32 连接上限并返回 503');

		// L-5：预置 junction 逃逸目录
		const root = supervisorReportsRootOf(env.config);
		mkdirSync(root, { recursive: true });
		const outside = join(env.dir, 'outside-reports');
		mkdirSync(outside, { recursive: true });
		const seg = supervisorReportDirOf(env.config, 'esc-plan', 'e1');
		mkdirSync(join(root), { recursive: true });
		let linked = false;
		try { symlinkSync(outside, join(root, seg.split(/[\\/]/).slice(-2, -1)[0]), 'junction'); linked = true; } catch { /* 无权限 */ }
		if (linked) {
			await assert.rejects(() => writeStandardSupervisorReport(env.config, { id: 'esc-plan', title: 'x' }, { id: 'e1', title: 'y' }), (e) => e.httpStatus === 403);
			assert.equal(readdirSync(outside).length, 0, '不得写入根外目录');
		} else {
			const src = readFileSync(new URL('../lib/supervisorReport.js', import.meta.url), 'utf8');
			assert.ok(src.includes('realpath(targetDir)'), '写入前应 realpath 校验父目录');
		}
	} finally {
		off();
		env.cleanup();
	}
});

test('VSA-6 P0-1 / P0-2：终态/阻塞唤醒主管且去重；readyToDispatch / waitingOn / blockedByDependency 计算', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = __supervisorState();
		const plan = await createSupervisorPlan(env.config, {
			title: '唤醒与依赖',
			supervisorSessionId: 'sup-session-1',
			tasks: [
				{ id: 'a', title: '前置 A' },
				{ id: 'b', title: '后置 B', dependsOn: ['a'] },
				{ id: 'c', title: '后置 C', dependsOn: ['a'] },
			],
		});
		assert.equal(plan.supervisorSessionId, 'sup-session-1');
		let p = (await listSupervisorPlans(env.config, { state })).plans.find(x => x.id === plan.id);
		assert.equal(p.tasks.find(t => t.id === 'a').readyToDispatch, true);
		assert.equal(p.tasks.find(t => t.id === 'b').readyToDispatch, false);
		assert.deepEqual(p.tasks.find(t => t.id === 'b').waitingOn, ['a']);

		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'a', bot: 'worker-qa', task: '做 A' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'a', status: 'done', resultSummary: 'A 完成' }, state);
		assert.equal(state.notes.length, 1, '子任务 done 应唤醒主管一次');
		const text = state.notes[0].content[0].text;
		assert.match(text, /已完成/);
		assert.match(text, /后置 B/);
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'a', status: 'done', stageNote: '重复上报' }, state);
		await reconcileSupervisorPlans(env.config, { state });
		await reconcileSupervisorPlans(env.config, { state });
		assert.equal(state.notes.length, 1, '同一状态变化不得重复唤醒主管');

		const listed = await listSupervisorPlans(env.config, { state });
		p = listed.plans.find(x => x.id === plan.id);
		assert.equal(p.tasks.find(t => t.id === 'b').readyToDispatch, true);
		assert.ok(listed.readyTasks.some(r => r.taskId === 'b') && listed.readyTasks.some(r => r.taskId === 'c'));
		assert.equal(listed.overview.readyTasksCount, 2);
		const api = await handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams());
		assert.ok(Array.isArray(api.readyTasks) && api.readyTasks.length === 2);

		// 前置失败 ⇒ 下游 blockedByDependency
		const plan2 = await createSupervisorPlan(env.config, { title: '前置失败', tasks: [{ id: 'f1', title: 'F1' }, { id: 'f2', title: 'F2', dependsOn: ['f1'] }] });
		await updateSupervisorPlan(env.config, { planId: plan2.id, updateTasks: [{ id: 'f1', status: 'failed' }] });
		const p2 = (await listSupervisorPlans(env.config)).plans.find(x => x.id === plan2.id);
		assert.equal(p2.tasks.find(t => t.id === 'f2').blockedByDependency, true);
		assert.equal(p2.tasks.find(t => t.id === 'f2').readyToDispatch, false);

		// blocked 唤醒
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'b', bot: 'worker-qa', task: '做 B' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'b', status: 'blocked', error: '缺资料' }, state);
		assert.equal(state.notes.length, 2);
		assert.match(state.notes[1].content[0].text, /已阻塞/);

		// 主管会话不存在 / 无主管会话：不抛错
		const plan3 = await createSupervisorPlan(env.config, { title: '无主管会话', supervisorSessionId: 'offline-session', tasks: [{ id: 'n1', title: 'N1' }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan3.id, taskId: 'n1', bot: 'worker-qa', task: '做 N1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan3.id, taskId: 'n1', status: 'failed', error: 'x' }, state);
		assert.equal(state.notes.length, 2);
	} finally {
		off();
		env.cleanup();
	}
});

test('VSA-6 P0-3：管理类工具仅主管可调用；子 Bot 只能上报自己的子任务；无身份时不误拦', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		await __mkWorker(env.config, 'worker-other', '其他 Bot');
		const state = makeMockState();
		const registered = new Map();
		const fakeCtx = { tools: { register(def) { registered.set(def.name, def); return () => registered.delete(def.name); } } };
		const offTools = registerSupervisorTools(fakeCtx, env.config, state);
		try {
			const workerExec = { agent: { id: 'sess-w', botId: 'worker-qa' } };
			const supExec = { agent: { id: 'sess-sup', botId: SUPERVISOR_BOT_ID } };
			const denied = await registered.get('supervisor_create_plan').execute({ title: '越权' }, workerExec);
			assert.match(denied, /权限拒绝/);
			const okText = await registered.get('supervisor_create_plan').execute({
				title: '角色校验',
				tasks: [{ id: 'r1', title: 'R1', botId: 'worker-qa' }, { id: 'r2', title: 'R2', botId: 'worker-other' }],
			}, supExec);
			const planId = okText.match(/plan-[a-z0-9-]+/i)?.[0];
			assert.ok(planId);
			const stored = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === planId);
			assert.equal(stored.supervisorSessionId, 'sess-sup', '主管建计划应记录主管会话 id');
			assert.match(await registered.get('supervisor_dispatch_task').execute({ planId, taskId: 'r1', bot: 'worker-qa', task: 'x' }, workerExec), /权限拒绝/);
			assert.match(await registered.get('supervisor_update_plan').execute({ planId, title: 'y' }, workerExec), /权限拒绝/);
			await registered.get('supervisor_dispatch_task').execute({ planId, taskId: 'r1', bot: 'worker-qa', task: 'x' }, supExec);
			await registered.get('supervisor_dispatch_task').execute({ planId, taskId: 'r2', bot: 'worker-other', task: 'y' }, supExec);
			const other = await registered.get('supervisor_report_progress').execute({ planId, taskId: 'r2', progress: 50 }, workerExec);
			assert.match(other, /权限拒绝/, '子 Bot 不得更新他人子任务');
			const own = await registered.get('supervisor_report_progress').execute({ planId, taskId: 'r1', progress: 50 }, workerExec);
			assert.match(own, /已更新子任务/);
			const anon = await registered.get('supervisor_report_progress').execute({ planId, taskId: 'r2', progress: 10 });
			assert.match(anon, /已更新子任务/, '无法识别调用者身份时不做猜测性拦截');
		} finally {
			offTools();
		}
	} finally {
		off();
		env.cleanup();
	}
});

test('VSA-6 P1-1 / P1-2 / P1-3 / P1-4：重试计数与上限 409、停滞检测、取消/重试 API、审计流水落盘', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = __supervisorState();
		const plan = await createSupervisorPlan(env.config, { title: '重试与停滞', supervisorSessionId: 'sup-session-1', tasks: [{ id: 'k1', title: 'K1', maxRetries: 2 }, { id: 'k2', title: 'K2' }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'k1', bot: 'worker-qa', task: 'K1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'k1', status: 'failed', error: '第一次失败' }, state);
		let r = await handleSupervisorApi(env.config, state, 'POST', { action: 'retry-task', planId: plan.id, taskId: 'k1' }, new URLSearchParams());
		assert.equal(r.task.status, 'pending');
		assert.equal(r.task.retryCount, 1);
		assert.equal(r.task.lastError, '第一次失败');
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'k1', status: 'blocked', error: '阻塞' }, state);
		r = await retrySupervisorTask(env.config, state, { planId: plan.id, taskId: 'k1', dispatch: true });
		assert.equal(r.task.retryCount, 2);
		assert.equal(r.task.status, 'running');
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'k1', status: 'failed', error: '第三次失败' }, state);
		await assert.rejects(
			() => handleSupervisorApi(env.config, state, 'POST', { action: 'retry-task', planId: plan.id, taskId: 'k1' }, new URLSearchParams()),
			(e) => e.httpStatus === 409 && e.code === 'MAX_RETRIES_EXCEEDED',
		);
		await assert.rejects(() => retrySupervisorTask(env.config, state, { planId: plan.id, taskId: 'k2' }), (e) => e.httpStatus === 409);

		// P1-2 停滞检测（注入短阈值与可控时间）
		const d2 = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'k2', bot: 'worker-qa', task: 'K2' });
		const base = d2.task.updatedAt;
		let listed = await listSupervisorPlans(env.config, { state, stallThresholdMs: 1000, now: base + 500 });
		assert.equal(listed.plans.find(p => p.id === plan.id).tasks.find(t => t.id === 'k2').stalled, false);
		const notesBefore = state.notes.length;
		listed = await listSupervisorPlans(env.config, { state, stallThresholdMs: 1000, now: base + 5000 });
		const k2 = listed.plans.find(p => p.id === plan.id).tasks.find(t => t.id === 'k2');
		assert.equal(k2.stalled, true);
		assert.ok(k2.stalledDurationMs >= 5000);
		assert.equal(k2.status, 'running', '停滞检测不改变任务状态');
		assert.equal(listed.overview.stalledTasksCount, 1);
		assert.equal(state.notes.length, notesBefore + 1, '疑似停滞应通知主管一次');
		await listSupervisorPlans(env.config, { state, stallThresholdMs: 1000, now: base + 9000 });
		assert.equal(state.notes.length, notesBefore + 1, '停滞通知去重');

		// P1-3 取消 API
		const c = await handleSupervisorApi(env.config, state, 'POST', { action: 'cancel-task', planId: plan.id, taskId: 'k2' }, new URLSearchParams());
		assert.equal(c.task.status, 'cancelled');

		// P1-4 审计
		const types = new Set(__events(env.dir).map(e => e.type));
		for (const t of ['plan_created', 'task_dispatched', 'task_failed', 'task_blocked', 'task_retried', 'task_canceled', 'supervisor_notified']) {
			assert.ok(types.has(t), '审计流水应包含 ' + t + '，实际：' + [...types].join(','));
		}
		const ev = await handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams('events=1&limit=5'));
		assert.ok(ev.events.length > 0 && ev.events.length <= 5);
		const api = await handleSupervisorApi(env.config, state, 'GET', null, new URLSearchParams());
		assert.ok(Array.isArray(api.recentEvents) && api.recentEvents.length > 0);
		assert.equal(supervisorEventsFileOf(env.config), join(env.dir, 'supervisor-events.jsonl'));
		const recent = await readSupervisorEvents(env.config, 3);
		assert.ok(recent.length <= 3);
		await handleSupervisorApi(env.config, state, 'POST', { action: 'cancel-plan', planId: plan.id }, new URLSearchParams());
		assert.ok(__events(env.dir).some(e => e.type === 'plan_canceled'));
	} finally {
		off();
		env.cleanup();
	}
});

// ═══════════ live-sync R2 收口（N-1 + N-2~N-5）+ vs-dsh-supervisor 优化 R1 整改（H-1 / M-1~M-5 / L）回归单测 ═══════════

test('R2 N-1 / 优化 H-1：重试 blocked 子任务（复位与立即重派）及直接重派 blocked 子任务前均取消仍在运行的旧底层委派', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		// 1) 默认重试：复位 pending，旧委派 cancelled
		const plan = await createSupervisorPlan(env.config, { title: 'blocked 重试', tasks: [{ id: 'n1', title: 'N1', maxRetries: 3 }] });
		const d1 = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'n1', bot: 'worker-qa', task: 'N1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'n1', status: 'blocked', error: '等待依赖' });
		assert.equal((await getAssignment(env.config, d1.task.assignmentId)).status, 'running');
		const r1 = await retrySupervisorTask(env.config, state, { planId: plan.id, taskId: 'n1' });
		assert.equal(r1.task.status, 'pending');
		assert.equal(r1.task.assignmentId, null);
		assert.equal((await getAssignment(env.config, d1.task.assignmentId)).status, 'cancelled', '复位重试前应取消 blocked 子任务的旧委派');

		// 2) dispatch:true 立即重派：旧委派 cancelled，新委派不同且 running
		const plan2 = await createSupervisorPlan(env.config, { title: 'blocked 重派', tasks: [{ id: 'n2', title: 'N2', maxRetries: 3 }] });
		const d2 = await dispatchSupervisorTask(env.config, state, { planId: plan2.id, taskId: 'n2', bot: 'worker-qa', task: 'N2' });
		await reportSupervisorTaskProgress(env.config, { planId: plan2.id, taskId: 'n2', status: 'blocked', error: '阻塞' });
		const r2 = await retrySupervisorTask(env.config, state, { planId: plan2.id, taskId: 'n2', dispatch: true });
		assert.equal(r2.task.status, 'running');
		assert.notEqual(r2.task.assignmentId, d2.task.assignmentId);
		assert.equal((await getAssignment(env.config, d2.task.assignmentId)).status, 'cancelled', '立即重派前应取消旧委派');
		assert.equal((await getAssignment(env.config, r2.task.assignmentId)).status, 'running');

		// 3) 直接向 blocked 子任务派发
		const plan3 = await createSupervisorPlan(env.config, { title: 'blocked 直接派发', tasks: [{ id: 'n3', title: 'N3' }] });
		const d3 = await dispatchSupervisorTask(env.config, state, { planId: plan3.id, taskId: 'n3', bot: 'worker-qa', task: 'N3' });
		await reportSupervisorTaskProgress(env.config, { planId: plan3.id, taskId: 'n3', status: 'blocked', error: '阻塞' });
		const d3b = await dispatchSupervisorTask(env.config, state, { planId: plan3.id, taskId: 'n3', bot: 'worker-qa', task: 'N3 再派' });
		assert.notEqual(d3b.task.assignmentId, d3.task.assignmentId);
		assert.equal((await getAssignment(env.config, d3.task.assignmentId)).status, 'cancelled', '直接重派 blocked 子任务前应取消旧委派');
		const running = (await listAssignments(env.config)).items.filter(a => a.status === 'running');
		assert.equal(running.length, 2, '不应遗留孤立 running 委派（仅 plan2 / plan3 新委派在运行）');
	} finally {
		off();
		env.cleanup();
	}
});

test('R2 N-2：failed 子任务禁止经进度上报退回 pending / running / blocked（409），重新执行须走重试接口', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, { title: 'failed 回退', tasks: [{ id: 'f1', title: 'F1' }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'f1', bot: 'worker-qa', task: 'F1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'f1', status: 'failed', error: '失败' });
		for (const st of ['pending', 'running', 'blocked']) {
			await assert.rejects(() => reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'f1', status: st }), (e) => e.httpStatus === 409 && /重试/.test(e.message), 'failed → ' + st + ' 应 409');
		}
		const cur = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan.id).tasks[0];
		assert.equal(cur.status, 'failed');
		const again = await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'f1', stageNote: '补充说明' });
		assert.equal(again.task.status, 'failed', '不带 status 的补充上报仍允许');
		const rt = await retrySupervisorTask(env.config, state, { planId: plan.id, taskId: 'f1' });
		assert.equal(rt.task.status, 'pending');
		assert.equal(rt.task.retryCount, 1);
	} finally {
		off();
		env.cleanup();
	}
});

test('R2 N-4 / 优化 M-3：管理类工具无法识别调用者时 fail-closed；supervisorSessionId 优先取可信执行上下文', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const registered = new Map();
		const fakeCtx = { tools: { register(def) { registered.set(def.name, def); return () => registered.delete(def.name); } } };
		const offTools = registerSupervisorTools(fakeCtx, env.config, state);
		const warn = console.warn;
		console.warn = () => {};
		try {
			const supExec = { agent: { id: 'trusted-sup-session', botId: SUPERVISOR_BOT_ID } };
			for (const name of ['supervisor_create_plan', 'supervisor_update_plan', 'supervisor_dispatch_task', 'supervisor_collect_results', 'supervisor_retry_task']) {
				assert.match(await registered.get(name).execute({ title: 'x', planId: 'p', taskId: 't', bot: 'worker-qa', task: 'x' }), /权限拒绝：无法识别调用者身份/, name + ' 无身份应拒绝');
				assert.match(await registered.get(name).execute({ title: 'x', planId: 'p', taskId: 't', bot: 'worker-qa', task: 'x' }, { agent: { id: 'unresolvable-session' } }), /权限拒绝：无法识别调用者身份/, name + ' 会话无法解析身份应拒绝');
			}
			assert.equal((await loadSupervisorPlans(env.config)).plans.length, 0, '被拒绝的调用不得创建计划');
			const okText = await registered.get('supervisor_create_plan').execute({ title: '可信会话', supervisorSessionId: 'attacker-session' }, supExec);
			const planId = okText.match(/plan-[a-z0-9-]+/i)?.[0];
			assert.ok(planId);
			const stored = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === planId);
			assert.equal(stored.supervisorSessionId, 'trusted-sup-session', '入参 supervisorSessionId 不得覆盖可信上下文会话');
		} finally {
			console.warn = warn;
			offTools();
		}
	} finally {
		off();
		env.cleanup();
	}
});

test('R2 N-5：SSE 心跳定时器声明位于清理闭包之前（消除 TDZ 风险）；优化 L-3：supervisor 错误分支带 cache-control: no-store', () => {
	const idxSrc = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	const decl = idxSrc.indexOf('let supBeat = null;');
	const beat = idxSrc.indexOf('supBeat = setInterval(');
	assert.ok(decl > 0 && beat > decl, 'supBeat 声明应在赋值之前');
	const cleanup = idxSrc.lastIndexOf('const cleanup = () => {', beat);
	assert.ok(cleanup > decl, 'supBeat 声明应在 cleanup 闭包之前');
	assert.ok(!idxSrc.includes('const supBeat = setInterval('), 'supBeat 不应再以 const 在 cleanup 之后声明');
	const route = idxSrc.indexOf('/api/supervisor\`) {');
	assert.ok(route > 0);
	const seg = idxSrc.slice(route, route + 1200);
	assert.match(seg, /catch \(e\) \{\s*const status[^\n]*\n\s*res\.writeHead\(status, \{ 'content-type': 'application\/json; charset=utf-8', 'cache-control': 'no-store' \}\);/);
});

test('优化 M-1：followup 抛错 / 异步拒绝时回退 steer；全部失败返回 delivered:false 且不写 notifiedStateKey', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const calls = [];
		let mode = 'throw';
		state.agents.set('sup-session-1', {
			followup() { calls.push('followup'); if (mode === 'throw') { throw new Error('followup 被拒绝'); } return Promise.reject(new Error('followup 异步拒绝')); },
			steer(msg) { calls.push('steer'); state.notes.push(msg); if (mode === 'allfail') { return Promise.reject(new Error('steer 失败')); } },
		});
		state.notes = [];
		const plan = await createSupervisorPlan(env.config, { title: '回退投递', supervisorSessionId: 'sup-session-1', tasks: [{ id: 'm1', title: 'M1' }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'm1', bot: 'worker-qa', task: 'M1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'm1', status: 'done', resultSummary: 'ok' }, state);
		assert.deepEqual(calls, ['followup', 'steer'], 'followup 同步抛错应回退 steer');
		assert.equal(state.notes.length, 1);

		mode = 'reject';
		calls.length = 0;
		const plan2 = await createSupervisorPlan(env.config, { title: '异步拒绝', supervisorSessionId: 'sup-session-1', tasks: [{ id: 'm2', title: 'M2' }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan2.id, taskId: 'm2', bot: 'worker-qa', task: 'M2' });
		const res = await notifySupervisorSession(env.config, state, plan2, { id: 'm2', title: 'M2', status: 'failed' }, 'failed');
		assert.equal(res.delivered, true);
		assert.equal(res.method, 'steer');
		assert.deepEqual(calls, ['followup', 'steer'], 'followup 返回 rejected Promise 应被捕获并回退 steer');

		mode = 'allfail';
		const plan3 = await createSupervisorPlan(env.config, { title: '全部失败', supervisorSessionId: 'sup-session-1', tasks: [{ id: 'm3', title: 'M3' }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan3.id, taskId: 'm3', bot: 'worker-qa', task: 'M3' });
		await reportSupervisorTaskProgress(env.config, { planId: plan3.id, taskId: 'm3', status: 'failed', error: 'x' }, state);
		const t3 = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan3.id).tasks[0];
		assert.ok(!t3.notifiedStateKey, '发送失败不得写入 notifiedStateKey，允许下次重试');
		mode = 'throw';
		await reconcileSupervisorPlans(env.config, { state });
		const t3b = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan3.id).tasks[0];
		assert.ok(t3b.notifiedStateKey, '下次对账应补发成功并记录去重标记');
	} finally {
		off();
		env.cleanup();
	}
});

test('优化 M-2：persist:false 只读对账不唤醒主管、不写审计流水、不落盘', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = __supervisorState();
		const plan = await createSupervisorPlan(env.config, { title: '只读对账', supervisorSessionId: 'sup-session-1', tasks: [{ id: 'r1', title: 'R1' }] });
		const d = await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'r1', bot: 'worker-qa', task: 'R1' });
		const rec = await getAssignment(env.config, d.task.assignmentId);
		rec.status = 'done';
		rec.report = '完成';
		const notesBefore = state.notes.length;
		const eventsBefore = __events(env.dir).length;
		const revBefore = (await loadSupervisorPlans(env.config)).revision;
		await reconcileSupervisorPlans(env.config, { persist: false, state });
		await getSupervisorPlan(env.config, plan.id, { persist: false, state });
		assert.equal(state.notes.length, notesBefore, 'persist:false 不得唤醒主管');
		assert.equal(__events(env.dir).length, eventsBefore, 'persist:false 不得写审计流水');
		assert.equal((await loadSupervisorPlans(env.config)).revision, revBefore, 'persist:false 不得落盘');
		await reconcileSupervisorPlans(env.config, { state });
		assert.equal(state.notes.length, notesBefore + 1, '持久化对账应正常唤醒一次');
		await reconcileSupervisorPlans(env.config, { state });
		assert.equal(state.notes.length, notesBefore + 1, '唤醒去重');
	} finally {
		off();
		env.cleanup();
	}
});

test('优化 M-4：done + failed 的 completed 计划重试失败子任务（dispatch:false）后恢复 running 并进入 readyTasks', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, { title: '部分完成', tasks: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', maxRetries: 2 }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'a', bot: 'worker-qa', task: 'A' });
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'b', bot: 'worker-qa', task: 'B' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'a', status: 'done', resultSummary: 'A ok' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'b', status: 'failed', error: 'B 失败' });
		let stored = (await loadSupervisorPlans(env.config)).plans.find(p => p.id === plan.id);
		assert.equal(stored.status, 'completed', '前置：done+failed 计划结算为 completed');
		const rt = await retrySupervisorTask(env.config, state, { planId: plan.id, taskId: 'b' });
		assert.equal(rt.task.status, 'pending');
		assert.equal(rt.plan.status, 'running', '重试后计划应恢复 running');
		const listed = await listSupervisorPlans(env.config);
		assert.ok(listed.readyTasks.some(r => r.planId === plan.id && r.taskId === 'b'), '重试后的待派发子任务应出现在 readyTasks');
	} finally {
		off();
		env.cleanup();
	}
});

test('优化 M-5：supervisor-events.jsonl 超 512KB 并发轮转不丢事件、临时文件名唯一且无 .tmp 残留', async () => {
	const env = makeTempConfig();
	try {
		const file = supervisorEventsFileOf(env.config);
		const seed = [];
		for (let i = 0; i < 2600; i++) { seed.push(JSON.stringify({ ts: i, type: 'seed', planId: null, taskId: null, botId: null, actor: 'system', summary: '种子事件 ' + i + ' ' + 'x'.repeat(200) })); }
		writeFileSync(file, seed.join('\n') + '\n', 'utf8');
		assert.ok(statSync(file).size > 512 * 1024);
		await Promise.all(Array.from({ length: 40 }, (_, i) => appendSupervisorEvent(env.config, { type: 'concurrent', summary: '并发事件 ' + i })));
		const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
		const concurrent = lines.map(l => JSON.parse(l)).filter(e => e.type === 'concurrent');
		assert.equal(concurrent.length, 40, '并发追加的审计事件不得丢失');
		assert.ok(lines.length <= 500 + 40, '轮转后应只保留最近事件');
		const leftovers = readdirSync(env.dir).filter(n => n.includes('.tmp-'));
		assert.deepEqual(leftovers, [], '不得残留 .tmp 临时文件');
		const src = readFileSync(new URL('../lib/supervisor.js', import.meta.url), 'utf8');
		assert.ok(src.includes("tmp = file + '.tmp-' + process.pid + '-' + randomUUID();"), '轮转临时文件名应使用 randomUUID');
	} finally {
		env.cleanup();
	}
});

test('优化 L-1：上游依赖处于 blocked 时下游 pending 子任务标记 blockedByDependency', async () => {
	const env = makeTempConfig();
	const off = registerSupervisorBotSource(env.config);
	try {
		await __mkWorker(env.config);
		const state = makeMockState();
		const plan = await createSupervisorPlan(env.config, { title: '上游阻塞', tasks: [{ id: 'u1', title: 'U1' }, { id: 'u2', title: 'U2', dependsOn: ['u1'] }] });
		await dispatchSupervisorTask(env.config, state, { planId: plan.id, taskId: 'u1', bot: 'worker-qa', task: 'U1' });
		await reportSupervisorTaskProgress(env.config, { planId: plan.id, taskId: 'u1', status: 'blocked', error: '阻塞' });
		const p = (await listSupervisorPlans(env.config)).plans.find(x => x.id === plan.id);
		const u2 = p.tasks.find(t => t.id === 'u2');
		assert.equal(u2.blockedByDependency, true);
		assert.deepEqual(u2.waitingOn, ['u1']);
		assert.equal(u2.readyToDispatch, false);
	} finally {
		off();
		env.cleanup();
	}
});
