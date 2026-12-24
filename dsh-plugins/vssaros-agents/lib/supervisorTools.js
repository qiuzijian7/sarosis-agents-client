// @vssaros/dsh-agents — 主管 Bot 协调工具注册（6 个规划协调工具 + 2 个进度上报 / 完结报告工具）。
//
// 严格遵循 dsh-tools 校验契约：每个工具声明 output { schema, render }。

import { rowAgentOf } from './core/live.js';
import { readLiveSession } from './live.js';
import { scanAgentsFromConfig } from './store.js';
import {
	collectSupervisorResults,
	createSupervisorPlan,
	dispatchSupervisorTask,
	getSupervisorPlan,
	isSupervisorBotId,
	listAvailableWorkerBots,
	listSupervisorPlans,
	reportSupervisorTaskProgress,
	retrySupervisorTask,
	updateSupervisorPlan,
	writeSupervisorTaskReport,
} from './supervisor.js';

const textOutput = {
	schema: { type: 'string' },
	render: (_args, value) => [{ type: 'text', text: String(value) }],
};

function fmtPlan(plan) {
	const tasks = plan.tasks ?? [];
	const done = tasks.filter(t => t.status === 'done').length;
	const lines = [
		`计划「${plan.title}」（${plan.id}）状态：${plan.status} · 进度 ${done}/${tasks.length}`,
		...(plan.goal ? [`目标：${plan.goal}`] : []),
		...(plan.summary ? [`汇总：${plan.summary}`] : []),
	];
	for (const t of tasks) {
		const who = t.botName || t.botId || '未分配';
		const sess = t.sessionId ? ` · 会话 ${t.sessionId}` : '';
		const tail = t.error ? ` · 错误：${t.error}` : (t.result ? ` · 结果：${t.result.slice(0, 160)}` : '');
		const prog = Number.isFinite(t.progress) ? ` · ${t.progress}%` : '';
		const stage = t.stageNote ? ' · 阶段：' + t.stageNote : '';
		const readyTag = t.readyToDispatch ? ' [可派发]' : (Array.isArray(t.waitingOn) && t.waitingOn.length ? ' [等待依赖:' + t.waitingOn.join(',') + ']' : '');
		const stallTag = t.stalled ? ' [疑似停滞 ' + Math.max(1, Math.round((t.stalledDurationMs || 0) / 60000)) + '分钟]' : '';
		const retryTag = t.retryCount > 0 ? ' [重试 ' + t.retryCount + '/' + (t.maxRetries ?? 2) + ']' : '';
		const report = t.reportReady && t.reportPath ? ' · 报告：' + t.reportPath : '';
		lines.push('  - [' + t.status + ']' + readyTag + stallTag + retryTag + ' ' + t.title + '（' + t.id + '）→ ' + who + sess + prog + stage + tail + report);
	}
	const readyList = tasks.filter(t => t.readyToDispatch).map(t => t.title + '（' + t.id + '）');
	if (readyList.length > 0) {
		lines.push('  可派发子任务（readyTasks）：' + readyList.join('、'));
	}
	return lines.join('\n');
}

async function resolveCallerIdentity(config, exec) {
	const sessionId = exec?.agent?.id ?? exec?.agent?.session?.id ?? null;
	const directBotId = typeof exec?.agent?.botId === 'string' && exec.agent.botId.trim() ? exec.agent.botId.trim() : null;
	if (directBotId) {
		return { sessionId, botId: directBotId, botName: exec?.agent?.name || directBotId, isSupervisor: isSupervisorBotId(directBotId) };
	}
	if (!sessionId) {
		return { sessionId: null, botId: null, botName: null, isSupervisor: null };
	}
	try {
		const [scanned, selfRow] = await Promise.all([
			scanAgentsFromConfig(config).catch(() => null),
			readLiveSession(config, sessionId).catch(() => null),
		]);
		const owner = selfRow?.row && scanned ? rowAgentOf(selfRow.row, scanned.agents) : undefined;
		const botId = owner?.id ?? null;
		const botName = owner?.name ?? selfRow?.row?.presetId ?? null;
		return { sessionId, botId, botName, isSupervisor: botId ? isSupervisorBotId(botId) : null };
	} catch {
		return { sessionId, botId: null, botName: null, isSupervisor: null };
	}
}

async function assertSupervisorCaller(config, exec, toolName) {
	const identity = await resolveCallerIdentity(config, exec);
	if (identity.botId && !identity.isSupervisor) {
		return { denied: true, message: '权限拒绝：仅主管 Bot 可调用 ' + toolName + '（当前调用方为 ' + (identity.botName || identity.botId) + '）', identity };
	}
	// N-4 / M-3：无法识别调用者身份时对管理类工具 fail-closed，避免身份解析异常时子 Bot 越权。
	if (!identity.botId) {
		try { console.warn('[vssaros-agents] 无法识别调用者身份，已拒绝管理类工具 ' + toolName + (identity.sessionId ? '（会话 ' + identity.sessionId + '）' : '')); } catch { /* noop */ }
		return { denied: true, message: '权限拒绝：无法识别调用者身份，已拒绝调用管理类工具 ' + toolName + '（仅主管 Bot 可调用）', identity };
	}
	return { denied: false, identity };
}

async function assertTaskReporterCaller(config, exec, planId, taskId, toolName) {
	const identity = await resolveCallerIdentity(config, exec);
	if (!identity.botId || identity.isSupervisor) {
		return { denied: false, identity };
	}
	if (planId && taskId) {
		const plan = await getSupervisorPlan(config, planId, { persist: false }).catch(() => null);
		const task = plan?.tasks?.find?.(t => t.id === taskId);
		if (task) {
			const ownsBySession = Boolean(identity.sessionId && task.sessionId && task.sessionId === identity.sessionId);
			const ownsByBot = Boolean(task.botId && task.botId === identity.botId);
			if (!ownsBySession && !ownsByBot) {
				return {
					denied: true,
					message: '权限拒绝：子 Bot（' + (identity.botName || identity.botId) + '）只能通过 ' + toolName + ' 更新自己被派发的子任务，无权修改 ' + taskId,
					identity,
				};
			}
		}
	}
	return { denied: false, identity };
}

/**
 * 注册主管 Bot 的 6 个规划与协调工具。返回 dispose 函数。
 */
export function registerSupervisorTools(ctx, config, state) {
	const defs = [
		{
			name: 'supervisor_list_bots',
			description: '列出当前所有可被主管 Bot 协调分派的普通 Bot（含 id、名称、角色、描述、技能、工具、模型与当前运行中的委派数）。不包含主管 Bot 自身。',
			parameters: { type: 'object', properties: {} },
			output: textOutput,
			isConcurrencySafe: true,
			async execute() {
				const workers = await listAvailableWorkerBots(config);
				if (!workers.length) {
					return '当前没有可用的普通 Bot（请先在侧栏 Bots 页签点击「+」新建普通 Bot）。';
				}
				return workers.map(w => {
					const role = w.role ? ` · ${w.role}` : '';
					const busy = w.runningAssignments > 0 ? ` · 运行中 ${w.runningAssignments} 任务` : ' · 空闲';
					const skills = w.skills.length ? `\n  技能：${w.skills.join(', ')}` : '';
					const desc = w.description ? `\n  简介：${w.description}` : '';
					return `- ${w.name}（id: ${w.id}${role}${busy}）${desc}${skills}`;
				}).join('\n');
			},
		},
		{
			name: 'supervisor_create_plan',
			description: '创建一个持久化的主管协调计划（落盘至 supervisor-plans.json），将复杂目标拆解为多个子任务并可指定负责的普通 Bot。',
			parameters: {
				type: 'object',
				required: ['title'],
				properties: {
					title: { type: 'string', description: '计划标题' },
					goal: { type: 'string', description: '整体目标描述' },
					tasks: {
						type: 'array',
						description: '初始子任务列表',
						items: {
							type: 'object',
							properties: {
								id: { type: 'string', description: '可选自定义子任务 id' },
								title: { type: 'string', description: '子任务标题' },
								description: { type: 'string', description: '子任务详细说明与验收标准' },
								botId: { type: 'string', description: '计划负责的普通 Bot id' },
								dependsOn: { type: 'array', items: { type: 'string' }, description: '依赖的前置子任务 id 列表' },
							},
						},
					},
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertSupervisorCaller(config, exec, 'supervisor_create_plan');
				if (guard.denied) { return guard.message; }
				const payload = { ...(args ?? {}), supervisorSessionId: guard.identity.sessionId || args?.supervisorSessionId || undefined };
				const plan = await createSupervisorPlan(config, payload);
				return '已创建协调计划：\n' + fmtPlan(plan);
			},
		},
		{
			name: 'supervisor_update_plan',
			description: '更新已有协调计划的标题、目标、状态、摘要，或新增/更新子任务。',
			parameters: {
				type: 'object',
				required: ['planId'],
				properties: {
					planId: { type: 'string', description: '计划 id' },
					title: { type: 'string' },
					goal: { type: 'string' },
					status: { type: 'string', enum: ['planning', 'running', 'completed', 'failed', 'cancelled'] },
					summary: { type: 'string', description: '阶段性或最终汇总摘要' },
					addTasks: { type: 'array', items: { type: 'object' }, description: '追加的新子任务' },
					updateTasks: { type: 'array', items: { type: 'object' }, description: '按 id/taskId 更新已有子任务' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertSupervisorCaller(config, exec, 'supervisor_update_plan');
				if (guard.denied) { return guard.message; }
				const plan = await updateSupervisorPlan(config, args ?? {});
				return '已更新协调计划：\n' + fmtPlan(plan);
			},
		},
		{
			name: 'supervisor_dispatch_task',
			description: '向指定普通 Bot 派发子任务，真实驱动该 Bot 的会话执行并记录 assignmentId 与 sessionId 到持久化计划中。不可派发给主管 Bot 自身。派发消息会自动附带「进度上报与完结报告」强制约定：子 Bot 完成后必须在 <dataRoot>/supervisor-reports/<planId>/<taskId>/report.html 生成离线 report.html（含内联 SVG UML 模块定位图，0 外网 CDN）。',
			parameters: {
				type: 'object',
				required: ['bot', 'task'],
				properties: {
					planId: { type: 'string', description: '目标计划 id（不填则自动关联最近活跃计划或新建计划）' },
					taskId: { type: 'string', description: '计划内已有子任务 id（不填则自动新增子任务）' },
					bot: { type: 'string', description: '目标普通 Bot 的 id 或名称' },
					title: { type: 'string', description: '子任务短标题（自动新建子任务时使用）' },
					task: { type: 'string', description: '发送给目标普通 Bot 的完整任务说明与上下文' },
					cwd: { type: 'string', description: '可选工作目录路径' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertSupervisorCaller(config, exec, 'supervisor_dispatch_task');
				if (guard.denied) { return guard.message; }
				const payload = { ...(args ?? {}), supervisorSessionId: guard.identity.sessionId || args?.supervisorSessionId || undefined };
				const { plan, task } = await dispatchSupervisorTask(config, state, payload);
				return [
					'已派发子任务「' + task.title + '」（' + task.id + '）给 ' + (task.botName || task.botId),
					'所属计划：' + plan.title + '（' + plan.id + '）',
					'委派 ID：' + task.assignmentId + ' · 会话 ID：' + (task.sessionId || '待分配'),
				].join('\n');
			},
		},
		{
			name: 'supervisor_get_status',
			description: '查询指定协调计划或全部协调计划的实时状态（自动与委派台账对账，返回各子 Bot 最新进度、会话 ID 与结果摘要）。',
			parameters: {
				type: 'object',
				properties: {
					planId: { type: 'string', description: '可选，只查看某一条计划' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args) {
				const planId = String(args?.planId ?? '').trim();
				if (planId) {
					const plan = await getSupervisorPlan(config, planId, { state });
					if (!plan) { return '找不到协调计划：' + planId; }
					return fmtPlan(plan);
				}
				const { plans, overview, readyTasks } = await listSupervisorPlans(config, { state });
				if (!plans.length) {
					return '目前还没有协调计划。可以先调用 supervisor_create_plan 创建计划。';
				}
				const stallStr = overview.stalledTasksCount > 0 ? ' / 疑似停滞 ' + overview.stalledTasksCount : '';
				const head = '总览：共 ' + overview.totalPlans + ' 个计划（活跃 ' + overview.activePlans + '），子任务 运行中 ' + overview.runningTasks + ' / 待派发 ' + overview.pendingTasks + '（可派发 ' + (overview.readyTasksCount || 0) + '） / 已完成 ' + overview.doneTasks + ' / 失败 ' + overview.failedTasks + stallStr;
				const readyLine = readyTasks.length > 0 ? '就绪待派发（readyTasks）：' + readyTasks.map(r => r.planId + '/' + r.taskId + '「' + r.title + '」').join('、') : '';
				return [head, ...(readyLine ? [readyLine] : []), ...plans.slice(0, 10).map(fmtPlan)].join('\n\n');
			},
		},
		{
			name: 'supervisor_collect_results',
			description: '回收并汇总指定计划下全部子 Bot 的执行结果（含各子任务进度与完结报告路径；已完成但缺报告的子任务会自动补齐兜底 report.html），可选写入最终 summary 并把计划标记为 completed。',
			parameters: {
				type: 'object',
				required: ['planId'],
				properties: {
					planId: { type: 'string', description: '计划 id' },
					summary: { type: 'string', description: '主管综合整理后的最终总结（可选）' },
					markCompleted: { type: 'boolean', description: '是否将计划标记为已完成（默认 false）' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertSupervisorCaller(config, exec, 'supervisor_collect_results');
				if (guard.denied) { return guard.message; }
				const { plan, counts, items } = await collectSupervisorResults(config, args ?? {});
				const lines = [
					`计划「${plan.title}」（${plan.id}）结果汇总 · 状态：${plan.status}`,
					`统计：共 ${counts.total} 项（完成 ${counts.done} / 运行中 ${counts.running} / 待派发 ${counts.pending} / 失败 ${counts.failed} / 取消 ${counts.cancelled}）`,
					...(plan.summary ? [`最终摘要：${plan.summary}`] : []),
				];
				for (const item of items) {
					const who = item.botName || item.botId || '未分配';
					const body = item.error ? `错误：${item.error}` : (item.result || '（暂无产出）');
					lines.push(`- [${item.status}] ${item.title}（${who}）\n  ${body}` + (item.reportReady && item.reportPath ? `\n  📄 完结报告：${item.reportPath}` : ''));
				}
				return lines.join('\n');
			},
		},
		{
			name: 'supervisor_report_progress',
			description: '上报主管派发子任务的执行进度 / 阶段说明 / 状态（子 Bot 或主管均可调用）。status 支持 pending/running/blocked/done/failed/cancelled；progress 为 0–100；stageNote 为当前阶段进展说明。子任务变为 done 时会校验子 Bot 已落盘的 report.html，缺失则自动生成标准离线兜底报告。每次上报都会递增看板 revision 并实时推送到右侧栏「总管任务看板」。',
			parameters: {
				type: 'object',
				required: ['planId', 'taskId'],
				properties: {
					planId: { type: 'string', description: '计划 id（派发消息中给出）' },
					taskId: { type: 'string', description: '子任务 id（派发消息中给出）' },
					status: { type: 'string', enum: ['pending', 'running', 'blocked', 'done', 'failed', 'cancelled'] },
					progress: { type: 'number', description: '进度百分比 0–100' },
					stageNote: { type: 'string', description: '当前阶段进展说明' },
					resultSummary: { type: 'string', description: '阶段性或最终结果摘要' },
					error: { type: 'string', description: '失败 / 阻塞原因' },
					reportPath: { type: 'string', description: '可选：子 Bot 已落盘的 report.html 路径（必须位于受控报告目录内）' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertTaskReporterCaller(config, exec, args?.planId, args?.taskId, 'supervisor_report_progress');
				if (guard.denied) { return guard.message; }
				const { task, revision } = await reportSupervisorTaskProgress(config, { ...(args ?? {}), actor: guard.identity.botId || undefined }, state);
				return [
					`已更新子任务「${task.title}」（${task.id}）：状态 ${task.status} · 进度 ${task.progress}%` + (task.stageNote ? ` · 阶段：${task.stageNote}` : ''),
					task.reportReady && task.reportPath ? `📄 完结报告：${task.reportPath}` : '',
					`看板 revision：${revision}`,
				].filter(Boolean).join('\n');
			},
		},
		{
			name: 'supervisor_write_report',
			description: '为子任务生成（或登记）一份标准离线完结报告 report.html，落盘到受控报告目录 <dataRoot>/supervisor-reports/<planId>/<taskId>/report.html，并回写 reportPath / reportReady: true。报告自包含：任务目标与完成情况、核心改动、涉及文件清单、验证方式与结果、内联 SVG UML 模块定位图、自测说明，0 外网 CDN。传 useExisting: true 表示登记子 Bot 自行编写并已保存到该目录的 report.html。',
			parameters: {
				type: 'object',
				required: ['planId', 'taskId'],
				properties: {
					planId: { type: 'string', description: '计划 id' },
					taskId: { type: 'string', description: '子任务 id' },
					title: { type: 'string', description: '报告标题（可选）' },
					goal: { type: 'string', description: '任务目标（可选，默认取子任务说明）' },
					outcome: { type: 'string', description: '完成情况 / 结果摘要' },
					changes: { type: 'array', items: { type: 'string' }, description: '核心改动列表' },
					files: { type: 'array', items: { type: 'string' }, description: '涉及文件清单' },
					verification: { type: 'string', description: '验证方式与结果' },
					selfTest: { type: 'string', description: '自测说明' },
					notes: { type: 'string', description: '备注' },
					markDone: { type: 'boolean', description: '是否同时把子任务标记为 done（默认 false）' },
					useExisting: { type: 'boolean', description: '登记已落盘的自写 report.html，而不是重新生成' },
					reportPath: { type: 'string', description: 'useExisting 时可指定自写报告路径（必须位于受控报告目录内）' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertTaskReporterCaller(config, exec, args?.planId, args?.taskId, 'supervisor_write_report');
				if (guard.denied) { return guard.message; }
				const { task, reportPath } = await writeSupervisorTaskReport(config, { ...(args ?? {}), actor: guard.identity.botId || undefined }, state);
				return '已生成并登记子任务「' + task.title + '」（' + task.id + '）的离线完结报告：\n' + reportPath + '\n状态 ' + task.status + ' · reportReady: ' + task.reportReady;
			},
		},
		{
			name: 'supervisor_retry_task',
			description: '受控重试已失败（failed）或阻塞（blocked）的子任务：递增 retryCount，超过 maxRetries 时拒绝（409）；默认复位为 pending，传 dispatch: true 时立即重新派发。仅主管 Bot 可调用。',
			parameters: {
				type: 'object',
				required: ['planId', 'taskId'],
				properties: {
					planId: { type: 'string', description: '计划 id' },
					taskId: { type: 'string', description: '子任务 id' },
					dispatch: { type: 'boolean', description: '是否立即重新派发（默认 false，仅复位为待派发）' },
					bot: { type: 'string', description: '可选：立即派发时改派给其他普通 Bot' },
				},
			},
			output: textOutput,
			isConcurrencySafe: false,
			async execute(args, exec) {
				const guard = await assertSupervisorCaller(config, exec, 'supervisor_retry_task');
				if (guard.denied) { return guard.message; }
				const { plan, task } = await retrySupervisorTask(config, state, { ...(args ?? {}), actor: guard.identity.botId || undefined });
				return '已重试子任务「' + task.title + '」（' + task.id + '）：状态 ' + task.status + ' · 重试次数 ' + task.retryCount + '/' + task.maxRetries + ' · 计划：' + plan.title;
			},
		},
	];

	const disposers = defs.map(definition => ctx.tools.register(definition));
	return () => {
		for (const dispose of disposers) {
			try { dispose(); } catch { /* 忽略清理错误 */ }
		}
	};
}
