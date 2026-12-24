// @vssaros/dsh-agents — 主管 Bot（Supervisor Bot）定义与持久化协调计划存储。
//
// 职责：
//   1. 定义永久置顶、不可删除的内置「主管 Bot」（id: vssaros-supervisor），通过 registerAgentSource 注入名册；
//   2. 维护持久化协调计划存储 <dataRoot>/supervisor-plans.json（按文件串行写锁 + 原子写入 + 损坏备份保护）；
//   3. 与 lib/assignments.js 委派台账真实字段（botId / botName / report / error / updatedAt）联动对账；
//   4. 提供 /x/agents/api/supervisor HTTP 路由处理函数，供前端协调面板与单测直接调用。

import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { dirname, join, resolve } from 'node:path';
import { renameWithRetry } from './atomicWrite.js';
import { assignmentView, cancelAssignment, createAssignment, getAssignment, listAssignments } from './assignments.js';
import { isDelegatableAgent, isShownAgent } from './core/agents.js';
import { presetIdFor } from './core/presetRouting.js';
import { dataRootOf, registerAgentSource, scanAgentsFromConfig } from './store.js';
import { teamBus } from './teamBus.js';
import {
	findExistingReport,
	readValidatedReportFile,
	supervisorReportPathOf,
	supervisorReportsRootOf,
	validateReportFile,
	writeStandardSupervisorReport,
} from './supervisorReport.js';

export { SUPERVISOR_REPORT_HEADERS, supervisorReportPathOf, supervisorReportsRootOf } from './supervisorReport.js';

export const SUPERVISOR_BOT_ID = 'vssaros-supervisor';
export const SUPERVISOR_SOURCE_OWNER = '@vssaros/dsh-agents:supervisor';
export const MAX_SUPERVISOR_PLANS = 50;
export const MAX_TASKS_PER_PLAN = 50;
const MAX_TITLE_LEN = 200;
const MAX_DESC_LEN = 8000;

const VALID_PLAN_STATUSES = new Set(['planning', 'running', 'completed', 'failed', 'cancelled']);
const VALID_TASK_STATUSES = new Set(['pending', 'running', 'blocked', 'done', 'failed', 'cancelled']);
const ACTIVE_TASK_STATUSES = new Set(['pending', 'running', 'blocked']);
const MAX_STAGE_NOTE_LEN = 500;
const MAX_REPORT_LIST_ITEMS = 100;
const TERMINAL_PLAN_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const NOTIFY_TASK_STATUSES = new Set(['done', 'failed', 'blocked']);
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_STALL_THRESHOLD_MS = 5 * 60 * 1000;
const MAX_EVENTS_BYTES = 512 * 1024;
const KEEP_EVENTS_LINES = 500;

const httpError = (status, message, extra) => Object.assign(new Error(message), { httpStatus: status }, extra ?? {});

// ── 实时同步：单调递增 revision + 进程内变更事件（SSE /x/agents/api/supervisor/events 订阅） ──
const SUP_EVENTS_KEY = Symbol.for('vssaros.supervisor.events');
function supervisorEventState() {
	const g = globalThis;
	if (!g[SUP_EVENTS_KEY]) {
		g[SUP_EVENTS_KEY] = { listeners: new Set(), revisions: new Map() };
	}
	return g[SUP_EVENTS_KEY];
}

export function subscribeSupervisorChanges(fn) {
	const st = supervisorEventState();
	st.listeners.add(fn);
	return () => { st.listeners.delete(fn); };
}

function emitSupervisorChange(config, revision, reason) {
	const st = supervisorEventState();
	st.revisions.set(lockKeyOf(config), revision);
	for (const fn of [...st.listeners]) {
		try { fn({ revision, reason: reason || 'update', at: Date.now() }); } catch { /* 订阅者异常不影响写入 */ }
	}
}

export function supervisorRevisionOf(config, store) {
	const mem = supervisorEventState().revisions.get(lockKeyOf(config)) ?? 0;
	return Math.max(Number(store?.revision) || 0, mem);
}

/** 委派台账结束（done/cancelled）时即时对账并回写报告，无需等看板下一次轮询。 */
export function installSupervisorAssignmentSync(config, state = null) {
	let off = () => {};
	try {
		off = teamBus().subscribe(() => {
			reconcileSupervisorPlans(config, { persist: true, state }).catch(() => undefined);
		});
	} catch { /* 团队总线不可用时退化为轮询对账 */ }
	return () => { try { off(); } catch { /* noop */ } };
}

// 按文件路径维度的进程内串行写锁（M-1），防止并发 load→modify→save 覆盖丢更新。
const PLAN_LOCKS = new Map();
// M-5：审计流水（supervisor-events.jsonl）独立按路径串行写锁，避免与计划锁互相嵌套死锁。
const EVENT_LOCKS = new Map();

function lockKeyOf(config) {
	const p = resolve(plansFileOf(config));
	return process.platform === 'win32' ? p.toLowerCase() : p;
}

async function withPlanLock(config, fn) {
	const key = lockKeyOf(config);
	const prev = PLAN_LOCKS.get(key) ?? Promise.resolve();
	let release;
	const next = new Promise(r => { release = r; });
	const chained = prev.catch(() => {}).then(() => next);
	PLAN_LOCKS.set(key, chained);
	await prev.catch(() => {});
	try {
		return await fn();
	} finally {
		release();
		if (PLAN_LOCKS.get(key) === chained) {
			PLAN_LOCKS.delete(key);
		}
	}
}

export function isSupervisorBotId(id) {
	return String(id ?? '').trim().toLowerCase() === SUPERVISOR_BOT_ID;
}

export function isSupervisorAgent(agent) {
	if (!agent || typeof agent !== 'object') { return false; }
	return agent.isSupervisor === true || isSupervisorBotId(agent.id);
}

export const SUPERVISOR_SYSTEM_PROMPT = [
	'你是 VsSaros 的「主管 Bot（Supervisor Bot）」，永久置顶于 Bots 名册首位，负责全局规划、任务拆解、向其他普通 Bot 分派工作、跟踪执行状态并回收汇总最终成果。',
	'',
	'## 核心工作流',
	'1. **盘点可用 Bot**：接到复杂需求后，先调用 `supervisor_list_bots` 查看当前全部可用普通 Bot 的职责、技能、工具与忙碌状态，不要凭空猜测 Bot 名称。',
	'2. **制定协调计划**：调用 `supervisor_create_plan` 将目标拆解为清晰、可执行、边界明确的子任务（为每个子任务指定最合适的 `botId`、任务说明与依赖关系 `dependsOn`）。',
	'3. **分派执行**：调用 `supervisor_dispatch_task` 把子任务真正派发给对应的普通 Bot 会话执行；彼此无依赖的子任务可并行派发。派发时给出充分上下文与验收标准。',
	'4. **跟踪与纠偏**：调用 `supervisor_get_status` 查询计划与各子 Bot 的实时进度；若某子任务失败或需要补充，可通过 `supervisor_update_plan` 调整计划或重新派发。',
	'5. **回收与汇总**：待子任务完成后，调用 `supervisor_collect_results` 汇总全部子 Bot 产出、沉淀最终摘要并标记计划完成，向用户给出结构化汇报（注明各子 Bot 负责的部分与关键结论）。',
	'',
	'## 子 Bot 完结报告约定（强制）',
	'- 每个子 Bot 执行完分配的子任务后，**必须**生成一份离线可打开的完结报告 `report.html`，落盘到受控报告目录 `<dataRoot>/supervisor-reports/<planId>/<taskId>/report.html`（派发指令中会给出 planId / taskId）。',
	'- 报告须包含：任务目标与完成情况、核心改动、涉及文件清单、验证方式与结果、**内联 SVG UML 模块定位图**（框架全貌 + 本次改动模块高亮 + 上下游依赖/数据流）、自测说明；必须自包含、**0 外网 CDN**（不引用任何外部 CSS / JS / 字体 / 图片）。',
	'- 推荐子 Bot 调用 `supervisor_write_report` 一键生成标准离线报告并回写 `reportPath` / `reportReady: true`；执行中可用 `supervisor_report_progress` 上报阶段进度（progress / stageNote / blocked）。',
	'- 若子任务完成时子 Bot 尚未生成报告，系统会自动落盘一份标准兜底报告，保证每个已完成子任务都有真实可读的 `report.html`；汇总时请在汇报中列出各子任务的报告路径。',
	'',
	'## 原则',
	'- 绝不把子任务派发给自己（`vssaros-supervisor`）；',
	'- 如果当前没有合适的普通 Bot，如实告知用户并说明建议新建什么角色的 Bot；',
	'- 面向用户汇报时清晰、简洁、突出进度与结论，便于用户随时点进对应子 Bot 会话查看细节。',
].join('\n');

export function createSupervisorBotDefinition() {
	return {
		id: SUPERVISOR_BOT_ID,
		name: '主管 Bot',
		role: '规划与协调主管',
		description: '永久置顶的主管 Bot，负责规划拆解复杂目标、协调分派普通 Bot 执行并回收汇总结果。',
		icon: 'lucide:bot',
		userFacing: true,
		isSupervisor: true,
		pinned: true,
		protected: true,
		delegatable: false,
		tools: [],
		skills: [],
		suggestions: [
			'查看当前所有可用的普通 Bot 及其职责与忙碌状态',
			'帮我拆解一个多步骤目标并协调合适的 Bot 分工执行',
			'查看当前进行中的协调计划并汇总各子 Bot 进展',
		],
		persona: SUPERVISOR_SYSTEM_PROMPT,
	};
}

/**
 * 将主管 Bot 注册到 @vssaros/dsh-agents 的插件 Bot 源中（幂等，重复注册不会抛错）。
 * @returns {() => void} dispose 函数
 */
export function registerSupervisorBotSource(config) {
	try {
		return registerAgentSource(config, {
			owner: SUPERVISOR_SOURCE_OWNER,
			agents: [createSupervisorBotDefinition()],
		});
	} catch (e) {
		if (String(e?.message ?? '').includes('已注册')) {
			return () => {};
		}
		throw e;
	}
}

export function plansFileOf(config) {
	return join(dataRootOf(config), 'supervisor-plans.json');
}

export function supervisorEventsFileOf(config) {
	return join(dataRootOf(config), 'supervisor-events.jsonl');
}

async function withEventLock(file, fn) {
	const p = resolve(file);
	const key = process.platform === 'win32' ? p.toLowerCase() : p;
	const prev = EVENT_LOCKS.get(key) ?? Promise.resolve();
	let release;
	const next = new Promise(r => { release = r; });
	const chained = prev.catch(() => {}).then(() => next);
	EVENT_LOCKS.set(key, chained);
	await prev.catch(() => {});
	try {
		return await fn();
	} finally {
		release();
		if (EVENT_LOCKS.get(key) === chained) { EVENT_LOCKS.delete(key); }
	}
}

export async function appendSupervisorEvent(config, event) {
	const file = supervisorEventsFileOf(config);
	return withEventLock(file, () => appendSupervisorEventUnlocked(config, file, event));
}

async function appendSupervisorEventUnlocked(config, file, event) {
	let tmp = null;
	try {
		await mkdir(dirname(file), { recursive: true });
		const entry = {
			ts: Number.isFinite(event?.ts) ? event.ts : nowMs(),
			type: String(event?.type ?? 'unknown').trim() || 'unknown',
			planId: event?.planId ? String(event.planId) : null,
			taskId: event?.taskId ? String(event.taskId) : null,
			botId: event?.botId ? String(event.botId) : null,
			actor: event?.actor ? String(event.actor) : 'system',
			summary: clipText(event?.summary ?? '', 300),
			...(event?.meta && typeof event.meta === 'object' ? { meta: event.meta } : {}),
		};
		await appendFile(file, JSON.stringify(entry) + '\n', 'utf8');
		const st = await stat(file).catch(() => null);
		if (st && st.size > MAX_EVENTS_BYTES) {
			const raw = await readFile(file, 'utf8').catch(() => '');
			const lines = raw.split(/\r?\n/).filter(Boolean);
			if (lines.length > KEEP_EVENTS_LINES) {
				const trimmed = lines.slice(-KEEP_EVENTS_LINES).join('\n') + '\n';
				tmp = file + '.tmp-' + process.pid + '-' + randomUUID();
				await writeFile(tmp, trimmed, 'utf8');
				await renameWithRetry(tmp, file);
				tmp = null;
			}
		}
	} catch {
		/* 审计日志写入失败不得阻塞主流程 */
		if (tmp) { await unlink(tmp).catch(() => undefined); }
	}
}

export async function readSupervisorEvents(config, limit = 30) {
	const max = Math.max(1, Math.min(200, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 30));
	const file = supervisorEventsFileOf(config);
	let raw;
	try {
		raw = await readFile(file, 'utf8');
	} catch (e) {
		if (e?.code === 'ENOENT') { return []; }
		return [];
	}
	const out = [];
	for (const line of raw.split(/\r?\n/)) {
		const s = line.trim();
		if (!s) { continue; }
		try {
			const obj = JSON.parse(s);
			if (obj && typeof obj === 'object') { out.push(obj); }
		} catch { /* 跳过损坏行 */ }
	}
	return out.slice(-max).reverse();
}

export function resolveStallThresholdMs(config, options = {}) {
	const candidates = [
		options?.stallThresholdMs,
		config?.supervisorStallThresholdMs,
		process.env.VSSAROS_SUPERVISOR_STALL_MS !== undefined ? Number(process.env.VSSAROS_SUPERVISOR_STALL_MS) : undefined,
	];
	for (const c of candidates) {
		if (Number.isFinite(c) && c > 0) { return Math.floor(c); }
	}
	return DEFAULT_STALL_THRESHOLD_MS;
}

export function annotatePlanDerived(plan, options = {}) {
	if (!plan || !Array.isArray(plan.tasks)) { return plan; }
	const now = Number.isFinite(options?.now) ? options.now : nowMs();
	const threshold = resolveStallThresholdMs(options?.config, options);
	const byId = new Map(plan.tasks.map(t => [t.id, t]));
	for (const task of plan.tasks) {
		const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
		const waitingOn = [];
		let blockedByDep = false;
		for (const depId of deps) {
			const dep = byId.get(depId);
			if (!dep || dep.status !== 'done') {
				waitingOn.push(depId);
			}
			if (dep && (dep.status === 'failed' || dep.status === 'cancelled' || dep.status === 'blocked')) {
				blockedByDep = true;
			}
		}
		task.waitingOn = waitingOn;
		task.readyToDispatch = task.status === 'pending' && waitingOn.length === 0;
		task.blockedByDependency = task.status === 'pending' && blockedByDep;
		if (task.status === 'running') {
			const refTs = Number.isFinite(task.updatedAt) ? task.updatedAt : (Number.isFinite(task.dispatchedAt) ? task.dispatchedAt : null);
			const elapsed = refTs !== null ? Math.max(0, now - refTs) : 0;
			task.stalled = refTs !== null && elapsed >= threshold;
			task.stalledDurationMs = task.stalled ? elapsed : 0;
		} else {
			task.stalled = false;
			task.stalledDurationMs = 0;
		}
	}
	return plan;
}

export function collectReadyTasks(plans) {
	const list = Array.isArray(plans) ? plans : [];
	const ready = [];
	for (const p of list) {
		if (p.status !== 'planning' && p.status !== 'running') { continue; }
		for (const t of p.tasks ?? []) {
			if (t.readyToDispatch === true) {
				ready.push({
					planId: p.id,
					planTitle: p.title,
					taskId: t.id,
					title: t.title,
					botId: t.botId || null,
					botName: t.botName || null,
				});
			}
		}
	}
	return ready;
}

function taskNotifyStateKey(task) {
	const base = task.status + ':' + (task.assignmentId || 'manual') + ':' + (task.retryCount || 0);
	return task.status === 'blocked' ? base + ':' + (task.error || task.stageNote || '') : base;
}

function taskStalledNotifyKey(task) {
	return 'stalled:' + (task.assignmentId || task.dispatchedAt || task.updatedAt || task.id || 'run') + ':' + (task.retryCount || 0);
}

export async function notifySupervisorSession(config, state, plan, task, eventType) {
	const sessionId = plan?.supervisorSessionId;
	if (!sessionId) { return { delivered: false, reason: 'no_supervisor_session' }; }
	const live = state?.agents?.get?.(sessionId);
	if (!live) { return { delivered: false, reason: 'supervisor_session_offline' }; }
	const methods = ['followup', 'steer'].filter(m => typeof live[m] === 'function');
	if (!methods.length) { return { delivered: false, reason: 'session_no_delivery_method' }; }

	// 不在此处重新 annotate：默认阈值/当前时间会覆盖调用方注入的停滞判定结果
	const readyDownstream = (plan.tasks ?? []).filter(t => t.status === 'pending' && (t.dependsOn ?? []).every(depId => (plan.tasks ?? []).find(x => x.id === depId)?.status === 'done')).map(t => t.title + '（' + t.id + '）');
	const labelMap = { done: '已完成', failed: '执行失败', blocked: '已阻塞', stalled: '疑似停滞' };
	const statusLabel = labelMap[eventType] || eventType;
	const lines = [
		'[主管任务状态通知] 子任务「' + task.title + '」（' + task.id + '）' + statusLabel,
		'所属计划：' + plan.title + '（' + plan.id + '） · 计划状态：' + plan.status,
		'执行 Bot：' + (task.botName || task.botId || '未分配') + ' · 进度：' + (Number.isFinite(task.progress) ? task.progress : 0) + '%',
	];
	if (task.resultSummary || task.result) {
		lines.push('摘要：' + clipText(task.resultSummary || task.result, 300));
	}
	if (task.error || task.lastError) {
		lines.push('错误/阻塞原因：' + clipText(task.error || task.lastError, 300));
	}
	if (eventType === 'stalled' && task.stalledDurationMs > 0) {
		lines.push('无进展时长：约 ' + Math.max(1, Math.round(task.stalledDurationMs / 60000)) + ' 分钟');
	}
	if (task.reportReady && task.reportPath) {
		lines.push('完结报告：已就绪（' + task.reportPath + '）');
	} else if (eventType === 'done') {
		lines.push('完结报告：reportReady=' + String(task.reportReady === true));
	}
	if (readyDownstream.length > 0) {
		lines.push('当前依赖已就绪可派发：' + readyDownstream.join('、'));
	}
	lines.push('请根据当前状态决定：派发下一依赖任务、重试/纠偏、或调用 supervisor_collect_results 汇总交付。');

	const message = {
		id: randomUUID(),
		role: 'user',
		content: [{ type: 'text', text: lines.join('\n') }],
		source: { kind: 'vssaros-supervisor-notify', planId: plan.id, taskId: task.id, eventType },
	};
	// M-1：按 followup → steer 顺序尝试，await 捕获异步 rejection；前一个失败才回退下一个。
	let method = null;
	let lastError = null;
	for (const m of methods) {
		try {
			await Promise.resolve(live[m](message));
			method = m;
			break;
		} catch (e) {
			lastError = e;
		}
	}
	if (!method) {
		return { delivered: false, reason: String(lastError?.message ?? lastError ?? 'delivery_failed') };
	}
	await appendSupervisorEvent(config, {
		type: 'supervisor_notified',
		planId: plan.id,
		taskId: task.id,
		botId: task.botId || null,
		actor: 'system',
		summary: '已唤醒主管会话（' + sessionId + '）：' + task.title + ' ' + statusLabel,
		meta: { eventType, sessionId, method },
	});
	return { delivered: true, sessionId, method };
}

function nowMs() {
	return Date.now();
}

function isPlainObject(v) {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

function clipText(str, max) {
	const s = String(str ?? '').trim();
	return s.length > max ? s.slice(0, max) : s;
}

function normalizeTask(raw, idx = 0, strict = false) {
	if (strict && !isPlainObject(raw)) {
		throw httpError(400, `子任务第 ${idx + 1} 项必须是对象`);
	}
	const src = isPlainObject(raw) ? raw : {};
	if (strict && src.status !== undefined && !VALID_TASK_STATUSES.has(src.status)) {
		throw httpError(400, `非法子任务状态：${String(src.status)}`);
	}
	const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : `task-${idx + 1}-${randomUUID().slice(0, 6)}`;
	const title = clipText(src.title, MAX_TITLE_LEN) || `子任务 ${idx + 1}`;
	const description = clipText(src.description ?? src.task ?? '', MAX_DESC_LEN);
	const botId = typeof src.botId === 'string' && src.botId.trim() ? src.botId.trim() : (typeof src.bot === 'string' && src.bot.trim() ? src.bot.trim() : null);
	const botName = typeof src.botName === 'string' && src.botName.trim() ? src.botName.trim() : null;
	const status = VALID_TASK_STATUSES.has(src.status) ? src.status : 'pending';
	const dependsOn = Array.isArray(src.dependsOn) ? [...new Set(src.dependsOn.map(x => String(x ?? '').trim()).filter(Boolean))] : [];
	const result = typeof src.result === 'string' ? src.result : null;
	const resultSummary = typeof src.resultSummary === 'string' ? src.resultSummary : result;
	return {
		id,
		title,
		description,
		botId,
		botName,
		status,
		dependsOn,
		assignmentId: typeof src.assignmentId === 'string' && src.assignmentId.trim() ? src.assignmentId.trim() : null,
		sessionId: typeof src.sessionId === 'string' && src.sessionId.trim() ? src.sessionId.trim() : null,
		dispatchedAt: Number.isFinite(src.dispatchedAt) ? src.dispatchedAt : null,
		completedAt: Number.isFinite(src.completedAt) ? src.completedAt : null,
		result,
		warning: typeof src.warning === 'string' && src.warning.trim() ? src.warning.trim() : null,
		error: typeof src.error === 'string' ? src.error : null,
		// ── 进度与完结报告字段（兼容历史数据：缺字段给安全默认值） ──
		progress: normalizeProgress(src.progress, status),
		stageNote: typeof src.stageNote === 'string' && src.stageNote.trim() ? clipText(src.stageNote, MAX_STAGE_NOTE_LEN) : null,
		resultSummary,
		reportPath: typeof src.reportPath === 'string' && src.reportPath.trim() ? src.reportPath.trim() : null,
		reportReady: src.reportReady === true,
		reportGeneratedBy: src.reportGeneratedBy === 'bot' || src.reportGeneratedBy === 'fallback' ? src.reportGeneratedBy : null,
		updatedAt: Number.isFinite(src.updatedAt) ? src.updatedAt : null,
		// ── 重试与通知去重字段 ──
		retryCount: Number.isInteger(src.retryCount) && src.retryCount >= 0 ? src.retryCount : 0,
		maxRetries: Number.isInteger(src.maxRetries) && src.maxRetries >= 0 ? src.maxRetries : DEFAULT_MAX_RETRIES,
		lastError: typeof src.lastError === 'string' && src.lastError.trim() ? clipText(src.lastError, MAX_DESC_LEN) : null,
		notifiedStateKey: typeof src.notifiedStateKey === 'string' && src.notifiedStateKey.trim() ? src.notifiedStateKey.trim() : null,
		stalledNotifiedKey: typeof src.stalledNotifiedKey === 'string' && src.stalledNotifiedKey.trim() ? src.stalledNotifiedKey.trim() : null,
	};
}

function normalizeProgress(v, status) {
	const n = typeof v === 'string' && v.trim() ? Number(v) : v;
	if (Number.isFinite(n)) { return Math.max(0, Math.min(100, Math.round(n))); }
	return status === 'done' ? 100 : 0;
}

function toStringList(v) {
	if (Array.isArray(v)) {
		return v.map(x => (typeof x === 'string' ? x : (x && typeof x === 'object' ? JSON.stringify(x) : String(x ?? '')))).map(x => x.trim()).filter(Boolean).slice(0, MAX_REPORT_LIST_ITEMS);
	}
	if (typeof v === 'string' && v.trim()) {
		return v.split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(0, MAX_REPORT_LIST_ITEMS);
	}
	return [];
}

function validateTaskDependencies(tasks) {
	const ids = new Set(tasks.map(t => t.id));
	for (const t of tasks) {
		for (const dep of t.dependsOn ?? []) {
			if (dep === t.id) {
				throw httpError(400, `子任务 ${t.id} 不能依赖自身`);
			}
			if (!ids.has(dep)) {
				throw httpError(400, `子任务 ${t.id} 依赖了不存在的前置任务：${dep}`);
			}
		}
	}
	// N-5：环检测（DFS 三色），循环依赖的子任务将永远无法派发 ⇒ 创建/更新时直接拒绝
	const byId = new Map(tasks.map(t => [t.id, t]));
	const color = new Map();
	const visit = (id, path) => {
		const c = color.get(id) ?? 0;
		if (c === 2) { return; }
		if (c === 1) {
			const cycle = [...path.slice(path.indexOf(id)), id];
			throw httpError(400, `子任务依赖存在循环：${cycle.join(' → ')}`);
		}
		color.set(id, 1);
		for (const dep of byId.get(id)?.dependsOn ?? []) {
			if (byId.has(dep)) { visit(dep, [...path, id]); }
		}
		color.set(id, 2);
	};
	for (const t of tasks) { visit(t.id, []); }
}

function normalizePlan(raw, strict = false) {
	const now = nowMs();
	const rawTasks = Array.isArray(raw?.tasks) ? raw.tasks : [];
	if (strict && rawTasks.length > MAX_TASKS_PER_PLAN) {
		throw httpError(400, `单个协调计划最多允许 ${MAX_TASKS_PER_PLAN} 条子任务`);
	}
	const tasks = rawTasks.map((t, i) => normalizeTask(t, i, strict));
	if (strict) {
		validateTaskDependencies(tasks);
	}
	return {
		id: typeof raw?.id === 'string' && raw.id.trim() ? raw.id.trim() : `plan-${randomUUID().slice(0, 8)}`,
		title: clipText(raw?.title, MAX_TITLE_LEN) || '未命名协调计划',
		goal: clipText(raw?.goal, MAX_DESC_LEN),
		status: VALID_PLAN_STATUSES.has(raw?.status) ? raw.status : 'planning',
		summary: typeof raw?.summary === 'string' ? clipText(raw.summary, MAX_DESC_LEN) : '',
		supervisorSessionId: typeof raw?.supervisorSessionId === 'string' && raw.supervisorSessionId.trim() ? raw.supervisorSessionId.trim() : null,
		createdAt: Number.isFinite(raw?.createdAt) ? raw.createdAt : now,
		updatedAt: Number.isFinite(raw?.updatedAt) ? raw.updatedAt : now,
		tasks,
	};
}

/** 读取时按磁盘真实状态校正 reportReady（只改内存视图，不写盘）。 */
async function refreshReportReadiness(config, plans) {
	for (const plan of plans) {
		for (const task of plan.tasks ?? []) {
			if (!task.reportPath && !task.reportReady) { continue; }
			const v = await findExistingReport(config, plan.id, task.id, task.reportPath);
			task.reportReady = v.ok;
			if (v.ok && task.reportPath !== v.path) { task.reportPath = v.path; }
		}
	}
}

/**
 * 确保已完成子任务拥有真实可读的离线 report.html：
 *   1. 已登记路径合法且文件存在 ⇒ reportReady=true；
 *   2. 子 Bot 已在标准路径落盘 ⇒ 登记并 reportReady=true（视为 bot 生成）；
 *   3. 否则调用标准生成器落盘兜底报告。
 * @returns {Promise<boolean>} 是否修改了 task
 */
async function ensureTaskReport(config, plan, task) {
	if (task.status !== 'done') { return false; }
	let changed = false;
	if (task.reportPath) {
		const v = await validateReportFile(config, task.reportPath);
		if (v.ok) {
			if (!task.reportReady) { task.reportReady = true; changed = true; }
			return changed;
		}
	}
	const std = supervisorReportPathOf(config, plan.id, task.id);
	const existing = await validateReportFile(config, std);
	if (existing.ok) {
		task.reportPath = std;
		task.reportReady = true;
		task.reportGeneratedBy = task.reportGeneratedBy || 'bot';
		return true;
	}
	try {
		await writeStandardSupervisorReport(config, plan, task, { generatedBy: 'fallback' });
		task.reportPath = std;
		task.reportReady = true;
		task.reportGeneratedBy = 'fallback';
		return true;
	} catch (e) {
		task.reportReady = false;
		task.warning = task.warning || ('完结报告生成失败：' + String(e?.message ?? e));
		return true;
	}
}

async function ensureDoneReports(config, plans) {
	let changed = false;
	for (const plan of plans) {
		for (const task of plan.tasks ?? []) {
			if (await ensureTaskReport(config, plan, task)) {
				changed = true;
				plan.updatedAt = nowMs();
			}
		}
	}
	return changed;
}

/**
 * H-2：严格区分 ENOENT 与损坏/IO 错误。
 *   - ENOENT → 首次使用，返回空库；
 *   - JSON 损坏 → 自动改名备份为 supervisor-plans.json.corrupt-<ts> 后抛错，严禁静默清空覆盖；
 *   - 其他 IO 错误（EPERM/EBUSY/EACCES 等）→ 直接向上抛错，严禁后续覆盖写。
 */
export async function loadSupervisorPlans(config) {
	const file = plansFileOf(config);
	let raw;
	try {
		raw = await readFile(file, 'utf8');
	} catch (e) {
		if (e?.code === 'ENOENT') {
			return { version: 1, revision: 0, updatedAt: 0, plans: [] };
		}
		throw httpError(500, `读取协调计划文件失败（${e?.code || 'IO_ERROR'}）：${String(e?.message ?? e)}`, { cause: e });
	}
	let parsed;
	try {
		parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.plans)) {
			throw new SyntaxError('plans 字段缺失或不是数组');
		}
	} catch (e) {
		const backup = `${file}.corrupt-${Date.now()}`;
		let backedUp = false;
		let backupError = null;
		try {
			await renameWithRetry(file, backup);
			backedUp = true;
		} catch (be) {
			backupError = be;
		}
		// N-3：备份失败时如实说明，不误报「已备份」
		const backupNote = backedUp
			? `已备份至 ${backup}`
			: `备份失败（${backupError?.code || 'IO_ERROR'}：${String(backupError?.message ?? backupError)}），原文件保持不变`;
		throw httpError(500, `协调计划文件已损坏，${backupNote}，拒绝覆盖原数据：${String(e?.message ?? e)}`, {
			...(backedUp ? { backupFile: backup } : { backupFailed: true, backupError: String(backupError?.message ?? backupError) }),
			cause: e,
		});
	}
	const plans = parsed.plans.map(p => normalizePlan(p, false));
	plans.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
	await refreshReportReadiness(config, plans);
	return { version: 1, revision: Number.isFinite(parsed.revision) ? parsed.revision : 0, updatedAt: Number(parsed.updatedAt) || nowMs(), plans };
}

/**
 * M-3：超出 MAX_SUPERVISOR_PLANS 时优先保留全部活跃计划（planning / running），
 * 仅淘汰最旧的终态计划（completed / failed / cancelled）。
 */
function trimPlansPreservingActive(plans) {
	const sorted = plans.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
	if (sorted.length <= MAX_SUPERVISOR_PLANS) { return sorted; }
	const active = sorted.filter(p => !TERMINAL_PLAN_STATUSES.has(p.status));
	const terminal = sorted.filter(p => TERMINAL_PLAN_STATUSES.has(p.status));
	const keepTerminal = Math.max(0, MAX_SUPERVISOR_PLANS - active.length);
	return [...active, ...terminal.slice(0, keepTerminal)]
		.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function saveSupervisorPlans(config, data) {
	const file = plansFileOf(config);
	const normalized = (Array.isArray(data?.plans) ? data.plans : []).map(p => normalizePlan(p, false));
	const plans = trimPlansPreservingActive(normalized);
	let prevRevision = Number(data?.revision);
	if (!Number.isFinite(prevRevision)) {
		try { prevRevision = Number(JSON.parse(await readFile(file, 'utf8'))?.revision) || 0; } catch { prevRevision = 0; }
	}
	const revision = Math.max(prevRevision, supervisorEventState().revisions.get(lockKeyOf(config)) ?? 0) + 1;
	const payload = { version: 1, revision, updatedAt: nowMs(), plans };
	await mkdir(dirname(file), { recursive: true });
	const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
	try {
		await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
		await renameWithRetry(tmp, file);
	} catch (err) {
		// L-3：原子写失败时清理临时文件，避免残留
		await unlink(tmp).catch(() => {});
		throw err;
	}
	emitSupervisorChange(config, revision, data?.__reason);
	return payload;
}

export function supervisorOverviewOf(plans) {
	const list = Array.isArray(plans) ? plans : [];
	let activePlans = 0;
	let runningTasks = 0;
	let pendingTasks = 0;
	let doneTasks = 0;
	let failedTasks = 0;
	let blockedTasks = 0;
	let readyTasksCount = 0;
	let stalledTasksCount = 0;
	const activeWorkers = new Set();
	for (const p of list) {
		const isActivePlan = p.status === 'planning' || p.status === 'running';
		if (isActivePlan) { activePlans++; }
		for (const t of p.tasks ?? []) {
			if (t.status === 'running') {
				runningTasks++;
				if (t.stalled === true) { stalledTasksCount++; }
				if (t.botId) { activeWorkers.add(t.botId); }
			} else if (t.status === 'pending') {
				pendingTasks++;
				if (isActivePlan && t.readyToDispatch === true) { readyTasksCount++; }
			} else if (t.status === 'done') {
				doneTasks++;
			} else if (t.status === 'failed') {
				failedTasks++;
			} else if (t.status === 'blocked') {
				blockedTasks++;
				if (t.botId) { activeWorkers.add(t.botId); }
			}
		}
	}
	return {
		activePlans,
		totalPlans: list.length,
		runningTasks,
		pendingTasks,
		doneTasks,
		failedTasks,
		blockedTasks,
		readyTasksCount,
		stalledTasksCount,
		activeWorkers: activeWorkers.size,
	};
}

/**
 * H-2：纯只读汇总（供 GET /x/agents/api/home 使用），不触发任何写盘操作。
 */
export async function readSupervisorOverview(config) {
	const store = await loadSupervisorPlans(config);
	return supervisorOverviewOf(store.plans);
}

/**
 * 按与 tools.js/assignments.js 相同的口径解析目标 Agent（支持 id、精确名称、忽略大小写名称），
 * 用于 H-3 彻底阻止按名称或改名后名称向主管自身派发。
 */
async function resolveTargetAgent(config, botRef) {
	const wanted = String(botRef ?? '').trim();
	const scan = await scanAgentsFromConfig(config);
	const agents = scan.agents ?? [];
	const byId = agents.find(a => a.id === wanted);
	if (byId) { return byId; }
	const byName = agents.filter(a => a.name === wanted);
	if (byName.length === 1) { return byName[0]; }
	const byLower = agents.filter(a => String(a.name ?? '').toLowerCase() === wanted.toLowerCase());
	if (byLower.length === 1) { return byLower[0]; }
	return null;
}

/**
 * 推导计划聚合状态（M-6：全部子任务取消时推导为 cancelled 而非 completed）。
 */
function deriveSettledPlanStatus(tasks) {
	const anyDone = tasks.some(t => t.status === 'done');
	const anyFailed = tasks.some(t => t.status === 'failed');
	const allCancelled = tasks.length > 0 && tasks.every(t => t.status === 'cancelled');
	if (allCancelled) { return 'cancelled'; }
	if (anyFailed && !anyDone) { return 'failed'; }
	return 'completed';
}

/**
 * H-1 + M-1 + M-6：与 lib/assignments.js 委派台账真实字段对账。
 * assignmentView 字段：{ id, botId, botName, sessionId, status, report, error, createdAt, updatedAt }。
 * 非致命告警区分：当 status==='done' 且 report 非空时视为成功（done），error 记入 warning；
 * 仅当 report 为空且 error 非空时才判为 failed。
 */
export async function reconcileSupervisorPlans(config, options = {}) {
	const persist = options?.persist !== false;
	const run = () => reconcileLoadedStore(config, persist, options);
	return persist ? withPlanLock(config, run) : run();
}

/** 读取并在内存中对账（不加锁；persist 为 true 时按需写盘）。调用方在 persist 时须已持有写锁或接受其自行加锁语义。 */
async function reconcileLoadedStore(config, persist, options = {}) {
	{
		const store = await loadSupervisorPlans(config);
		let changed = false;
		const auditQueue = [];
		for (const plan of store.plans) {
			let planChanged = false;
			for (const task of plan.tasks) {
				if (!task.assignmentId) { continue; }
				if (task.status !== 'running' && task.status !== 'pending' && task.status !== 'blocked') { continue; }
				const rec = await getAssignment(config, task.assignmentId).catch(() => undefined);
				if (!rec) { continue; }
				const view = assignmentView(rec);
				if (view.sessionId && task.sessionId !== view.sessionId) {
					task.sessionId = view.sessionId;
					planChanged = true;
				}
				if (view.botId && task.botId !== view.botId) {
					task.botId = view.botId;
					planChanged = true;
				}
				if (view.botName && task.botName !== view.botName) {
					task.botName = view.botName;
					planChanged = true;
				}
				if (view.status === 'done') {
					const hasReport = typeof view.report === 'string' && view.report.trim().length > 0;
					const errText = typeof view.error === 'string' && view.error.trim() ? view.error.trim() : null;
					if (hasReport) {
						task.status = 'done';
						task.result = view.report.trim();
						task.warning = errText;
						task.error = null;
					} else if (errText) {
						task.status = 'failed';
						task.result = null;
						task.warning = null;
						task.error = errText;
						task.lastError = errText;
					} else {
						task.status = 'done';
						task.result = task.result || '已完成';
						task.warning = null;
						task.error = null;
					}
					task.completedAt = Number.isFinite(view.updatedAt) ? view.updatedAt : nowMs();
					task.updatedAt = nowMs();
					if (task.status === 'done') {
						task.progress = 100;
						task.resultSummary = task.result;
						task.stageNote = task.stageNote && task.stageNote !== '已派发，等待子 Bot 执行' ? task.stageNote : '子 Bot 会话已结束，结果已回收';
					} else {
						task.stageNote = '子 Bot 执行失败';
					}
					auditQueue.push({
						type: task.status === 'done' ? 'task_completed' : 'task_failed',
						planId: plan.id,
						taskId: task.id,
						botId: task.botId || null,
						actor: task.botId || 'reconcile',
						summary: task.status === 'done' ? '子任务「' + task.title + '」已完成' : '子任务「' + task.title + '」失败：' + (task.error || ''),
					});
					planChanged = true;
				} else if (view.status === 'cancelled') {
					task.status = 'cancelled';
					task.error = typeof view.error === 'string' && view.error.trim() ? view.error.trim() : '任务已取消';
					task.completedAt = Number.isFinite(view.updatedAt) ? view.updatedAt : nowMs();
					task.updatedAt = nowMs();
					auditQueue.push({
						type: 'task_canceled',
						planId: plan.id,
						taskId: task.id,
						botId: task.botId || null,
						actor: 'reconcile',
						summary: '子任务「' + task.title + '」已取消',
					});
					planChanged = true;
				} else if (view.status === 'running' && task.status !== 'running' && task.status !== 'blocked') {
					task.status = 'running';
					planChanged = true;
				}
			}
			if (plan.tasks.length > 0 && (plan.status === 'running' || plan.status === 'planning')) {
				const hasRunning = plan.tasks.some(t => t.status === 'running');
				const hasPending = plan.tasks.some(t => t.status === 'pending');
				const hasBlocked = plan.tasks.some(t => t.status === 'blocked');
				const allSettled = !hasRunning && !hasPending && !hasBlocked;
				if (hasRunning && plan.status !== 'running') {
					plan.status = 'running';
					planChanged = true;
				} else if (allSettled && plan.status === 'running') {
					plan.status = deriveSettledPlanStatus(plan.tasks);
					planChanged = true;
				}
			}
			if (planChanged) {
				plan.updatedAt = nowMs();
				changed = true;
			}
		}
		if (persist && await ensureDoneReports(config, store.plans)) {
			changed = true;
		} else if (!persist) {
			await refreshReportReadiness(config, store.plans);
		}
		for (const plan of store.plans) {
			annotatePlanDerived(plan, { config, now: options?.now, stallThresholdMs: options?.stallThresholdMs });
			// M-2：persist:false 为严格只读视图，严禁唤醒主管（去重标记无法落盘会导致重复唤醒）。
			if (persist && options?.state && plan.supervisorSessionId) {
				for (const task of plan.tasks ?? []) {
					if (NOTIFY_TASK_STATUSES.has(task.status)) {
						const key = taskNotifyStateKey(task);
						if (task.notifiedStateKey !== key) {
							const res = await notifySupervisorSession(config, options.state, plan, task, task.status);
							if (res.delivered) {
								task.notifiedStateKey = key;
								changed = true;
							}
						}
					} else if (task.stalled === true) {
						const sKey = taskStalledNotifyKey(task);
						if (task.stalledNotifiedKey !== sKey) {
							const res = await notifySupervisorSession(config, options.state, plan, task, 'stalled');
							if (res.delivered) {
								task.stalledNotifiedKey = sKey;
								changed = true;
							}
						}
					}
				}
			}
		}
		if (changed && persist) {
			await saveSupervisorPlans(config, store);
		}
		if (persist) {
			for (const ev of auditQueue) {
				await appendSupervisorEvent(config, ev);
			}
		}
		return {
			plans: store.plans,
			overview: supervisorOverviewOf(store.plans),
			readyTasks: collectReadyTasks(store.plans),
			changed,
			revision: supervisorRevisionOf(config, store),
		};
	}
}

/** 锁内对账并按需落盘（调用方已持有 withPlanLock）。 */
async function reconcileInLock(config, options = {}) {
	const r = await reconcileLoadedStore(config, true, options);
	return r;
}

export async function listSupervisorPlans(config, options = {}) {
	return reconcileSupervisorPlans(config, options);
}

export async function getSupervisorPlan(config, planId, options = {}) {
	const id = String(planId ?? '').trim();
	if (!id) { return undefined; }
	const { plans } = await reconcileSupervisorPlans(config, options);
	return plans.find(p => p.id === id);
}

export async function createSupervisorPlan(config, input) {
	const title = clipText(input?.title, MAX_TITLE_LEN);
	const goal = clipText(input?.goal, MAX_DESC_LEN);
	if (!title) { throw httpError(400, '创建协调计划需要提供 title'); }
	if (input?.tasks !== undefined && !Array.isArray(input.tasks)) {
		throw httpError(400, 'tasks 必须是数组');
	}
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const now = nowMs();
		const plan = normalizePlan({
			id: `plan-${randomUUID().slice(0, 8)}`,
			title,
			goal: goal || title,
			status: 'planning',
			summary: '',
			supervisorSessionId: input?.supervisorSessionId ?? null,
			createdAt: now,
			updatedAt: now,
			tasks: Array.isArray(input?.tasks) ? input.tasks : [],
		}, true);
		store.plans.unshift(plan);
		annotatePlanDerived(plan, { config });
		await saveSupervisorPlans(config, store);
		await appendSupervisorEvent(config, {
			type: 'plan_created',
			planId: plan.id,
			actor: input?.actor || SUPERVISOR_BOT_ID,
			summary: '创建协调计划「' + plan.title + '」（' + plan.tasks.length + ' 个子任务）',
		});
		return plan;
	});
}

export async function updateSupervisorPlan(config, input) {
	const planId = String(input?.planId ?? input?.id ?? '').trim();
	if (!planId) { throw httpError(400, '更新计划需要提供 planId'); }
	if (input?.status !== undefined && !VALID_PLAN_STATUSES.has(input.status)) {
		throw httpError(400, `非法计划状态：${String(input.status)}（合法值：${[...VALID_PLAN_STATUSES].join(', ')}）`);
	}
	if (input?.addTasks !== undefined && !Array.isArray(input.addTasks)) {
		throw httpError(400, 'addTasks 必须是数组');
	}
	if (input?.updateTasks !== undefined && !Array.isArray(input.updateTasks)) {
		throw httpError(400, 'updateTasks 必须是数组');
	}
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const plan = store.plans.find(p => p.id === planId);
		if (!plan) { throw httpError(404, `找不到协调计划：${planId}`); }
		if (input?.status !== undefined && TERMINAL_PLAN_STATUSES.has(plan.status) && input.status !== plan.status && input?.force !== true) {
			throw httpError(409, `计划已处于终态（${plan.status}），不允许直接修改为 ${input.status}`);
		}
		if (typeof input?.title === 'string' && input.title.trim()) { plan.title = clipText(input.title, MAX_TITLE_LEN); }
		if (typeof input?.goal === 'string') { plan.goal = clipText(input.goal, MAX_DESC_LEN); }
		if (typeof input?.summary === 'string') { plan.summary = clipText(input.summary, MAX_DESC_LEN); }
		if (input?.status !== undefined) { plan.status = input.status; }
		if (Array.isArray(input?.addTasks)) {
			if (plan.tasks.length + input.addTasks.length > MAX_TASKS_PER_PLAN) {
				throw httpError(400, `子任务总数超过上限（${MAX_TASKS_PER_PLAN}）`);
			}
			for (const raw of input.addTasks) {
				plan.tasks.push(normalizeTask(raw, plan.tasks.length, true));
			}
		}
		if (Array.isArray(input?.updateTasks)) {
			for (const patch of input.updateTasks) {
				if (!isPlainObject(patch)) { throw httpError(400, 'updateTasks 元素必须是对象'); }
				if (patch.status !== undefined && !VALID_TASK_STATUSES.has(patch.status)) {
					throw httpError(400, `非法子任务状态：${String(patch.status)}`);
				}
				const tid = String(patch.id ?? patch.taskId ?? '').trim();
				const target = plan.tasks.find(t => t.id === tid);
				if (!target) { continue; }
				if (typeof patch.title === 'string' && patch.title.trim()) { target.title = clipText(patch.title, MAX_TITLE_LEN); }
				if (typeof patch.description === 'string') { target.description = clipText(patch.description, MAX_DESC_LEN); }
				if (typeof patch.botId === 'string') { target.botId = patch.botId.trim() || null; }
				if (typeof patch.botName === 'string') { target.botName = patch.botName.trim() || null; }
				if (patch.status !== undefined) { target.status = patch.status; }
				if (typeof patch.result === 'string') { target.result = patch.result; target.resultSummary = patch.result; }
				if (typeof patch.resultSummary === 'string') { target.resultSummary = patch.resultSummary; if (typeof patch.result !== 'string') { target.result = patch.resultSummary; } }
				if (typeof patch.error === 'string' || patch.error === null) { target.error = patch.error; }
				if (patch.progress !== undefined) { target.progress = normalizeProgress(patch.progress, target.status); }
				if (typeof patch.stageNote === 'string' || patch.stageNote === null) { target.stageNote = patch.stageNote ? clipText(patch.stageNote, MAX_STAGE_NOTE_LEN) : null; }
				if (patch.status === 'done') {
					target.progress = 100;
					if (!Number.isFinite(target.completedAt)) { target.completedAt = nowMs(); }
				}
				target.updatedAt = nowMs();
				await ensureTaskReport(config, plan, target);
			}
		}
		validateTaskDependencies(plan.tasks);
		// M-6：直接把计划置为 completed 时与 markCompleted 同一校验（仍有 running/pending 子任务 ⇒ 409）
		if (input?.status === 'completed') {
			const running = plan.tasks.filter(t => t.status === 'running').length;
			const pending = plan.tasks.filter(t => t.status === 'pending').length;
			const blocked = plan.tasks.filter(t => t.status === 'blocked').length;
			if (running > 0 || pending > 0 || blocked > 0) {
				throw httpError(409, '计划「' + plan.title + '」仍有 ' + running + ' 个运行中、' + pending + ' 个待派发、' + blocked + ' 个阻塞中的子任务，不能标记为已完成');
			}
		}
		plan.updatedAt = nowMs();
		await saveSupervisorPlans(config, store);
		return plan;
	});
}

/**
 * N-1 / H-1：重试或重派前终止子任务仍在运行的旧底层委派，避免遗留孤儿会话或同一子任务双会话并发。
 * 取消失败不静默吞掉，返回告警文本（口径与 cancelSupervisorTask 一致）。
 */
async function cancelActiveAssignmentBeforeRedispatch(config, state, task, reason) {
	if (!task || !task.assignmentId) { return null; }
	let rec = null;
	try { rec = await getAssignment(config, task.assignmentId); } catch { rec = null; }
	if (!rec || rec.status !== 'running') { return null; }
	try {
		await cancelAssignment(config, state, { id: task.assignmentId, reason });
	} catch (e) {
		return '旧底层委派 ' + task.assignmentId + ' 取消失败：' + String(e?.message ?? e);
	}
	const after = await getAssignment(config, task.assignmentId).catch(() => null);
	if (after && after.status === 'running') {
		return '旧底层委派 ' + task.assignmentId + ' 取消后仍处于运行中';
	}
	return null;
}

export async function dispatchSupervisorTask(config, state, input) {
	const botRef = String(input?.bot ?? input?.botId ?? '').trim();
	const prompt = clipText(input?.task ?? input?.description ?? '', MAX_DESC_LEN);
	if (!botRef) { throw httpError(400, '派发任务需要指定目标普通 Bot（bot / botId）'); }
	if (!prompt) { throw httpError(400, '派发任务需要提供具体任务说明（task / description）'); }

	// H-3：先按 id 与名称解析真实 Agent，彻底堵住按名称或改名后名称绕过自派发防护
	if (isSupervisorBotId(botRef)) {
		throw httpError(400, '主管 Bot 不能将任务派发给自己，请选择其他普通 Bot');
	}
	const resolved = await resolveTargetAgent(config, botRef);
	if (resolved && isSupervisorAgent(resolved)) {
		throw httpError(400, '主管 Bot 不能将任务派发给自己，请选择其他普通 Bot');
	}

	return withPlanLock(config, async () => {
		// N-5：先对账，避免前置任务刚完成但尚未同步时被误判为未完成（409）
		const { plans: reconciledPlans } = await reconcileInLock(config);
		const store = { plans: reconciledPlans };
		let plan = input?.planId ? store.plans.find(p => p.id === String(input.planId).trim()) : store.plans.find(p => p.status === 'planning' || p.status === 'running');
		if (input?.planId && !plan) {
			throw httpError(404, `找不到协调计划：${input.planId}`);
		}
		// M-2：禁止向终态计划继续派发任务
		if (plan && TERMINAL_PLAN_STATUSES.has(plan.status)) {
			throw httpError(409, `计划「${plan.title}」已处于终态（${plan.status}），不能继续派发任务`);
		}
		const supSess = typeof input?.supervisorSessionId === 'string' && input.supervisorSessionId.trim() ? input.supervisorSessionId.trim() : null;
		if (!plan) {
			const now = nowMs();
			plan = normalizePlan({
				id: 'plan-' + randomUUID().slice(0, 8),
				title: clipText(input?.planTitle ?? input?.title ?? prompt.slice(0, 40), MAX_TITLE_LEN),
				goal: clipText(input?.goal ?? prompt, MAX_DESC_LEN),
				status: 'running',
				supervisorSessionId: supSess,
				createdAt: now,
				updatedAt: now,
				tasks: [],
			});
			store.plans.unshift(plan);
		} else if (supSess && !plan.supervisorSessionId) {
			plan.supervisorSessionId = supSess;
		}

		let task = input?.taskId ? plan.tasks.find(t => t.id === String(input.taskId).trim()) : undefined;
		if (input?.taskId && !task) {
			throw httpError(404, `计划 ${plan.id} 中找不到子任务：${input.taskId}`);
		}
		// M-2：禁止覆盖仍在运行中的子任务旧委派（防孤儿委派）
		if (task && task.status === 'running' && task.assignmentId) {
			throw httpError(409, `子任务「${task.title}」正在执行中（委派 ${task.assignmentId}），请先取消后再重新派发`);
		}
		// N-1 / H-1：blocked 等非 running 子任务若仍挂着运行中的旧委派，重派前先取消旧委派。
		let staleCancelWarning = null;
		if (task && task.assignmentId && task.status !== 'running') {
			staleCancelWarning = await cancelActiveAssignmentBeforeRedispatch(config, state, task, '重新派发子任务前终止旧委派');
		}
		// L-1：检查前置依赖是否全部已完成
		if (task && Array.isArray(task.dependsOn) && task.dependsOn.length > 0) {
			const unfinished = task.dependsOn.filter(depId => {
				const dep = plan.tasks.find(t => t.id === depId);
				return !dep || dep.status !== 'done';
			});
			if (unfinished.length > 0) {
				throw httpError(409, `子任务「${task.title}」的前置依赖尚未完成：${unfinished.join(', ')}`);
			}
		}
		if (!task) {
			if (plan.tasks.length >= MAX_TASKS_PER_PLAN) {
				throw httpError(400, `子任务总数超过上限（${MAX_TASKS_PER_PLAN}）`);
			}
			task = normalizeTask({
				title: clipText(input?.title ?? prompt.slice(0, 48), MAX_TITLE_LEN),
				description: prompt,
				botId: resolved?.id || botRef,
				botName: resolved?.name || null,
			}, plan.tasks.length);
			plan.tasks.push(task);
		}

		const reportPath = supervisorReportPathOf(config, plan.id, task.id);
		const assignment = await createAssignment(config, state, {
			agent: resolved?.id || botRef,
			task: prompt + buildDispatchReportInstructions(plan, task, reportPath),
			cwd: input?.cwd,
			fromName: '主管 Bot',
		}, { scan: scanAgentsFromConfig });
		const view = assignmentView(assignment);

		// H-3 二次兜底：若真实解析结果落到主管 Bot，立即取消委派并拒绝
		if (isSupervisorBotId(view.botId)) {
			await cancelAssignment(config, state, { id: view.id, reason: '禁止主管自我派发' }).catch(() => undefined);
			throw httpError(400, '主管 Bot 不能将任务派发给自己，请选择其他普通 Bot');
		}

		// H-1：使用 assignmentView 的真实字段 botId / botName
		task.botId = view.botId || resolved?.id || botRef;
		task.botName = view.botName || resolved?.name || task.botName || botRef;
		task.description = prompt;
		task.assignmentId = view.id;
		task.sessionId = view.sessionId || null;
		task.status = view.status === 'done' ? 'done' : view.status === 'cancelled' ? 'cancelled' : 'running';
		task.dispatchedAt = nowMs();
		task.updatedAt = task.dispatchedAt;
		task.progress = task.status === 'done' ? 100 : 0;
		task.stageNote = task.status === 'done' ? '子任务已完成' : '已派发，等待子 Bot 执行';
		task.reportPath = null;
		task.reportReady = false;
		task.reportGeneratedBy = null;
		task.notifiedStateKey = null;
		task.stalledNotifiedKey = null;
		if (Number.isInteger(input?.maxRetries) && input.maxRetries >= 0) {
			task.maxRetries = input.maxRetries;
		}
		if (task.status === 'done') {
			task.completedAt = task.dispatchedAt;
			await ensureTaskReport(config, plan, task);
		}
		task.warning = typeof view.error === 'string' && view.error.trim() ? view.error.trim() : null;
		if (staleCancelWarning) { task.warning = task.warning ? task.warning + '；' + staleCancelWarning : staleCancelWarning; }
		task.error = null;
		plan.status = 'running';
		plan.updatedAt = nowMs();
		annotatePlanDerived(plan, { config });
		await saveSupervisorPlans(config, store);
		await appendSupervisorEvent(config, {
			type: 'task_dispatched',
			planId: plan.id,
			taskId: task.id,
			botId: task.botId || null,
			actor: input?.actor || SUPERVISOR_BOT_ID,
			summary: '派发子任务「' + task.title + '」给 ' + (task.botName || task.botId),
			meta: { assignmentId: task.assignmentId, sessionId: task.sessionId },
		});
		if (task.status === 'done' && state && plan.supervisorSessionId) {
			const key = taskNotifyStateKey(task);
			const nr = await notifySupervisorSession(config, state, plan, task, 'done');
			if (nr.delivered) {
				task.notifiedStateKey = key;
				await saveSupervisorPlans(config, store);
			}
		}
		return { plan, task, assignment: view };
	});
}

export async function cancelSupervisorTask(config, state, input) {
	const planId = String(input?.planId ?? '').trim();
	const taskId = String(input?.taskId ?? '').trim();
	if (!planId || !taskId) { throw httpError(400, '取消子任务需要 planId 与 taskId'); }
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const plan = store.plans.find(p => p.id === planId);
		if (!plan) { throw httpError(404, `找不到协调计划：${planId}`); }
		const task = plan.tasks.find(t => t.id === taskId);
		if (!task) { throw httpError(404, `找不到子任务：${taskId}`); }
		let cancelWarning = null;
		if (task.assignmentId && (task.status === 'running' || task.status === 'blocked')) {
			try {
				await cancelAssignment(config, state, { id: task.assignmentId, reason: input?.reason || '主管取消子任务' });
			} catch (e) {
				// L-5：不静默吞掉取消失败
				cancelWarning = `底层委派取消失败：${String(e?.message ?? e)}`;
			}
		}
		task.status = 'cancelled';
		task.warning = cancelWarning;
		task.error = String(input?.reason || '已取消') + (cancelWarning ? `（${cancelWarning}）` : '');
		task.completedAt = nowMs();
		task.updatedAt = task.completedAt;
		if (plan.status === 'running' && plan.tasks.every(t => t.status !== 'running' && t.status !== 'pending' && t.status !== 'blocked')) {
			plan.status = deriveSettledPlanStatus(plan.tasks);
		}
		plan.updatedAt = nowMs();
		annotatePlanDerived(plan, { config });
		await saveSupervisorPlans(config, store);
		await appendSupervisorEvent(config, {
			type: 'task_canceled',
			planId: plan.id,
			taskId: task.id,
			botId: task.botId || null,
			actor: input?.actor || 'user',
			summary: '取消子任务「' + task.title + '」' + (input?.reason ? '：' + input.reason : ''),
		});
		return { plan, task, ...(cancelWarning ? { warning: cancelWarning } : {}) };
	});
}

export async function retrySupervisorTask(config, state, input) {
	const planId = String(input?.planId ?? '').trim();
	const taskId = String(input?.taskId ?? '').trim();
	if (!planId || !taskId) { throw httpError(400, '重试子任务需要 planId 与 taskId'); }
	const shouldDispatch = input?.dispatch === true || input?.mode === 'dispatch';
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const plan = store.plans.find(p => p.id === planId);
		if (!plan) { throw httpError(404, '找不到协调计划：' + planId); }
		const task = plan.tasks.find(t => t.id === taskId);
		if (!task) { throw httpError(404, '找不到子任务：' + taskId); }
		if (task.status !== 'failed' && task.status !== 'blocked') {
			throw httpError(409, '仅失败或阻塞的子任务支持重试，当前状态为：' + task.status);
		}
		const maxRetries = Number.isInteger(task.maxRetries) && task.maxRetries >= 0 ? task.maxRetries : DEFAULT_MAX_RETRIES;
		const currentRetries = Number.isInteger(task.retryCount) && task.retryCount >= 0 ? task.retryCount : 0;
		if (currentRetries >= maxRetries) {
			throw httpError(409, '子任务「' + task.title + '」已达到最大重试次数（' + currentRetries + '/' + maxRetries + '），请人工介入或调整计划', {
				code: 'MAX_RETRIES_EXCEEDED',
				retryCount: currentRetries,
				maxRetries,
			});
		}
		if (plan.status === 'cancelled') {
			throw httpError(409, '计划「' + plan.title + '」已取消，不能重试其子任务');
		}
		// N-1 / H-1：blocked 子任务的旧底层委派通常仍在运行，复位或重派前先取消，杜绝孤儿会话 / 双会话并发。
		const staleCancelWarning = await cancelActiveAssignmentBeforeRedispatch(config, state, task, '重试子任务前终止旧委派');
		if (task.error) { task.lastError = task.error; }
		task.retryCount = currentRetries + 1;
		task.notifiedStateKey = null;
		task.stalledNotifiedKey = null;
		const now = nowMs();

		if (shouldDispatch) {
			const botRef = String(input?.bot ?? input?.botId ?? task.botId ?? '').trim();
			if (!botRef) { throw httpError(400, '重试并立即派发需要目标普通 Bot（bot / botId）'); }
			if (isSupervisorBotId(botRef)) { throw httpError(400, '主管 Bot 不能将任务派发给自己'); }
			const resolved = await resolveTargetAgent(config, botRef);
			if (resolved && isSupervisorAgent(resolved)) { throw httpError(400, '主管 Bot 不能将任务派发给自己'); }
			const prompt = clipText(input?.task ?? task.description ?? task.title, MAX_DESC_LEN);
			const reportPath = supervisorReportPathOf(config, plan.id, task.id);
			const assignment = await createAssignment(config, state, {
				agent: resolved?.id || botRef,
				task: prompt + buildDispatchReportInstructions(plan, task, reportPath),
				cwd: input?.cwd,
				fromName: '主管 Bot',
			}, { scan: scanAgentsFromConfig });
			const view = assignmentView(assignment);
			task.botId = view.botId || resolved?.id || botRef;
			task.botName = view.botName || resolved?.name || task.botName || botRef;
			task.assignmentId = view.id;
			task.sessionId = view.sessionId || null;
			task.status = view.status === 'done' ? 'done' : view.status === 'cancelled' ? 'cancelled' : 'running';
			task.dispatchedAt = now;
			task.updatedAt = now;
			task.completedAt = task.status === 'done' ? now : null;
			task.progress = task.status === 'done' ? 100 : 0;
			task.stageNote = '第 ' + task.retryCount + '/' + maxRetries + ' 次重试已派发';
			task.error = null;
			task.warning = staleCancelWarning;
			task.reportPath = null;
			task.reportReady = false;
			task.reportGeneratedBy = null;
			plan.status = 'running';
		} else {
			task.status = 'pending';
			task.assignmentId = null;
			task.sessionId = null;
			task.completedAt = null;
			task.updatedAt = now;
			task.progress = 0;
			task.stageNote = '已复位待重试（第 ' + task.retryCount + '/' + maxRetries + ' 次）';
			task.error = null;
			task.warning = staleCancelWarning;
			// M-4：含 done + failed 的计划会被结算为 completed，重试后须恢复 running，否则被 readyTasks / 概览过滤。
			if (plan.status === 'failed' || plan.status === 'completed') { plan.status = 'running'; }
		}
		plan.updatedAt = now;
		annotatePlanDerived(plan, { config });
		await saveSupervisorPlans(config, store);
		await appendSupervisorEvent(config, {
			type: 'task_retried',
			planId: plan.id,
			taskId: task.id,
			botId: task.botId || null,
			actor: input?.actor || 'user',
			summary: '重试子任务「' + task.title + '」（第 ' + task.retryCount + '/' + maxRetries + ' 次' + (shouldDispatch ? '，已立即派发' : '，已复位为待派发') + '）',
			meta: { retryCount: task.retryCount, maxRetries, dispatch: shouldDispatch },
		});
		return { plan, task };
	});
}

export async function cancelSupervisorPlan(config, state, input) {
	const planId = String(input?.planId ?? input?.id ?? '').trim();
	if (!planId) { throw httpError(400, '取消计划需要 planId'); }
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const plan = store.plans.find(p => p.id === planId);
		if (!plan) { throw httpError(404, `找不到协调计划：${planId}`); }
		const warnings = [];
		for (const task of plan.tasks) {
			let cancelWarning = null;
			if ((task.status === 'running' || task.status === 'blocked') && task.assignmentId) {
				try {
					await cancelAssignment(config, state, { id: task.assignmentId, reason: input?.reason || '主管取消整个计划' });
				} catch (e) {
					cancelWarning = '底层委派 ' + task.assignmentId + ' 取消失败：' + String(e?.message ?? e);
					warnings.push(cancelWarning);
				}
			}
			if (task.status === 'running' || task.status === 'pending' || task.status === 'blocked') {
				task.status = 'cancelled';
				task.warning = cancelWarning;
				task.error = String(input?.reason || '计划已取消') + (cancelWarning ? '（' + cancelWarning + '）' : '');
				task.completedAt = nowMs();
				task.updatedAt = task.completedAt;
			}
		}
		plan.status = 'cancelled';
		plan.updatedAt = nowMs();
		annotatePlanDerived(plan, { config });
		await saveSupervisorPlans(config, store);
		await appendSupervisorEvent(config, {
			type: 'plan_canceled',
			planId: plan.id,
			actor: input?.actor || 'user',
			summary: '终止协调计划「' + plan.title + '」',
		});
		return warnings.length ? { ...plan, warnings } : plan;
	});
}

/**
 * M-2：删除计划时自动取消该计划下仍在运行的子任务委派，避免孤儿委派继续占用并发槽。
 */
export async function deleteSupervisorPlan(config, state, planId) {
	// 兼容旧调用签名 deleteSupervisorPlan(config, planId)
	const actualState = typeof state === 'string' ? null : state;
	const id = String(typeof state === 'string' ? state : (planId ?? '')).trim();
	if (!id) { throw httpError(400, '删除计划需要 planId'); }
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const target = store.plans.find(p => p.id === id);
		if (!target) { throw httpError(404, `找不到协调计划：${id}`); }
		const warnings = [];
		if (actualState) {
			for (const task of target.tasks ?? []) {
				if ((task.status === 'running' || task.status === 'blocked') && task.assignmentId) {
					try {
						await cancelAssignment(config, actualState, { id: task.assignmentId, reason: '所属协调计划已删除' });
					} catch (e) {
						warnings.push(`取消委派 ${task.assignmentId} 失败：${String(e?.message ?? e)}`);
					}
				}
			}
		}
		store.plans = store.plans.filter(p => p.id !== id);
		await saveSupervisorPlans(config, store);
		return { ok: true, id, ...(warnings.length ? { warnings } : {}) };
	});
}

export async function collectSupervisorResults(config, input) {
	const planId = String(input?.planId ?? input?.id ?? '').trim();
	if (!planId) { throw httpError(400, '汇总结果需要 planId'); }
	await reconcileSupervisorPlans(config, { persist: true });
	return withPlanLock(config, async () => {
		const store = await loadSupervisorPlans(config);
		const plan = store.plans.find(p => p.id === planId);
		if (!plan) { throw httpError(404, `找不到协调计划：${planId}`); }

		const counts = { total: plan.tasks.length, done: 0, running: 0, pending: 0, blocked: 0, failed: 0, cancelled: 0 };
		const items = plan.tasks.map(t => {
			if (t.status in counts) { counts[t.status]++; }
			return {
				id: t.id,
				title: t.title,
				botId: t.botId,
				botName: t.botName,
				status: t.status,
				sessionId: t.sessionId,
				assignmentId: t.assignmentId,
				result: t.result,
				warning: t.warning ?? null,
				error: t.error,
				progress: t.progress,
				stageNote: t.stageNote ?? null,
				resultSummary: t.resultSummary ?? null,
				reportPath: t.reportPath ?? null,
				reportReady: t.reportReady === true,
				completedAt: t.completedAt ?? null,
			};
		});

		// M-6：仍有运行中或待派发的子任务时拒绝强行标记完成
		if (input?.markCompleted === true && (counts.running > 0 || counts.pending > 0 || counts.blocked > 0)) {
			throw httpError(409, '计划「' + plan.title + '」仍有 ' + counts.running + ' 个运行中、' + counts.pending + ' 个待派发、' + counts.blocked + ' 个阻塞中的子任务，不能强行标记为已完成');
		}

		if (typeof input?.summary === 'string' && input.summary.trim()) {
			plan.summary = clipText(input.summary, MAX_DESC_LEN);
		}
		if (input?.markCompleted === true) {
			plan.status = deriveSettledPlanStatus(plan.tasks);
		}
		if (typeof input?.summary === 'string' || input?.markCompleted === true) {
			plan.updatedAt = nowMs();
			await saveSupervisorPlans(config, store);
		}
		return { plan, counts, items };
	});
}

export async function listAvailableWorkerBots(config) {
	const [scan, assignments] = await Promise.all([
		scanAgentsFromConfig(config),
		listAssignments(config).catch(() => ({ items: [] })),
	]);
	const runningByBot = new Map();
	for (const a of assignments?.items ?? []) {
		const bid = a?.botId ?? a?.agentId;
		if (a && a.status === 'running' && bid) {
			runningByBot.set(bid, (runningByBot.get(bid) ?? 0) + 1);
		}
	}
	return (scan.agents ?? [])
		.filter(a => isShownAgent(a) && !isSupervisorAgent(a))
		.map(a => ({
			id: a.id,
			name: a.name ?? a.id,
			role: a.role ?? '',
			description: a.description ?? '',
			skills: Array.isArray(a.skills) ? a.skills : [],
			tools: Array.isArray(a.tools) ? a.tools : [],
			model: a.model ?? null,
			source: a.source ?? 'custom',
			presetId: presetIdFor(a.id),
			delegatable: isDelegatableAgent(a),
			runningAssignments: runningByBot.get(a.id) ?? 0,
		}));
}


export function supervisorHasActiveWork(plans) {
	for (const p of Array.isArray(plans) ? plans : []) {
		if ((p?.tasks ?? []).some(t => t?.status === 'running' || t?.status === 'blocked')) { return true; }
		if ((p?.status === 'planning' || p?.status === 'running') && (p.tasks ?? []).some(t => t?.status === 'pending')) { return true; }
	}
	return false;
}

/** 派发给子 Bot 的委派消息尾部：完结报告强制约定 + 进度上报方式。 */
export function buildDispatchReportInstructions(plan, task, reportPath) {
	return [
		'',
		'',
		'──────── 主管委派约定 · 进度上报与完结报告（强制） ────────',
		'所属计划 planId：' + plan.id,
		'子任务 taskId：' + task.id,
		'1. 执行过程中如需同步阶段进展，可调用工具 supervisor_report_progress({ planId, taskId, progress, stageNote })；遇到阻塞时传 status: "blocked" 并说明原因。',
		'2. 任务执行完毕后，你必须生成一份离线可打开的完结报告 report.html，保存到：',
		'   ' + reportPath,
		'   报告必须包含：任务目标与完成情况、核心改动、涉及文件清单、验证方式与结果、内联 SVG UML 模块定位图（框架全貌 + 本次改动模块高亮 + 上下游依赖/数据流）、自测说明；必须自包含，0 外网 CDN（不引用任何外部 CSS / JS / 字体 / 图片）。',
		'3. 推荐直接调用工具 supervisor_write_report({ planId, taskId, outcome, changes, files, verification, selfTest }) 一键生成标准离线报告并回写 reportPath / reportReady: true；若你自行编写 report.html，请保存到上述路径后调用 supervisor_write_report({ planId, taskId, useExisting: true }) 登记。',
		'4. 若完成时仍未生成报告，系统会自动生成一份标准兜底报告；但这不替代你按规范提交完整报告的责任。',
		'最后在最终答复中给出结果摘要，并注明报告路径。',
	].join('\n');
}

function locatePlanTask(store, input) {
	const planId = String(input?.planId ?? '').trim();
	const taskId = String(input?.taskId ?? input?.id ?? '').trim();
	if (!planId || !taskId) { throw httpError(400, '需要提供 planId 与 taskId'); }
	const plan = store.plans.find(p => p.id === planId);
	if (!plan) { throw httpError(404, '找不到协调计划：' + planId); }
	const task = plan.tasks.find(t => t.id === taskId);
	if (!task) { throw httpError(404, '计划 ' + planId + ' 中找不到子任务：' + taskId); }
	return { plan, task };
}

function settlePlanIfAllDone(plan) {
	if ((plan.status === 'running' || plan.status === 'planning') && plan.tasks.length > 0
		&& plan.tasks.every(t => t.status !== 'running' && t.status !== 'pending' && t.status !== 'blocked')) {
		plan.status = deriveSettledPlanStatus(plan.tasks);
	}
}

/**
 * 子任务进度 / 状态上报（子 Bot 或主管均可调用）。
 * input: { planId, taskId, status?, progress?, stageNote?, resultSummary?, result?, error?, reportPath? }
 */
export async function reportSupervisorTaskProgress(config, input, state = null) {
	if (input?.status !== undefined && !VALID_TASK_STATUSES.has(input.status)) {
		throw httpError(400, '非法子任务状态：' + String(input.status) + '（合法值：' + [...VALID_TASK_STATUSES].join(', ') + '）');
	}
	if (input?.progress !== undefined && !Number.isFinite(Number(input.progress))) {
		throw httpError(400, 'progress 必须是 0–100 的数字');
	}
	return withPlanLock(config, async () => {
		const { plans } = await reconcileInLock(config);
		const store = { plans };
		const { plan, task } = locatePlanTask(store, input);
		const prevStatus = task.status;
		if (task.status === 'cancelled' && input?.status !== 'cancelled') {
			throw httpError(409, '子任务「' + task.title + '」已取消，不能再上报进度');
		}
		if (task.status === 'done' && input?.status !== undefined && input.status !== 'done') {
			throw httpError(409, '子任务「' + task.title + '」已完成，禁止回退状态为 ' + input.status + '（如需重新执行请使用重试接口）');
		}
		// N-2：failed 子任务不得经进度上报退回 pending/running/blocked 绕过 retrySupervisorTask 的重试上限。
		if (task.status === 'failed' && input?.status !== undefined && input.status !== 'failed' && input.status !== 'done' && input.status !== 'cancelled') {
			throw httpError(409, '子任务「' + task.title + '」已失败，禁止通过进度上报回退为 ' + input.status + '（如需重新执行请使用重试接口）');
		}
		const now = nowMs();
		if (input?.status !== undefined) { task.status = input.status; }
		else if (task.status === 'pending') { task.status = 'running'; }
		if (input?.progress !== undefined) { task.progress = normalizeProgress(input.progress, task.status); }
		if (typeof input?.stageNote === 'string') { task.stageNote = clipText(input.stageNote, MAX_STAGE_NOTE_LEN) || null; }
		const summary = typeof input?.resultSummary === 'string' ? input.resultSummary : (typeof input?.result === 'string' ? input.result : undefined);
		if (summary !== undefined) { task.resultSummary = summary; task.result = summary; }
		if (typeof input?.error === 'string' || input?.error === null) {
			task.error = input.error;
			if (task.error && (task.status === 'failed' || task.status === 'blocked')) { task.lastError = task.error; }
		}
		if (typeof input?.reportPath === 'string' && input.reportPath.trim()) {
			const v = await validateReportFile(config, input.reportPath.trim());
			if (!v.ok) {
				throw httpError(400, 'reportPath 非法或不可读（' + v.reason + '）：只接受受控报告目录 ' + supervisorReportsRootOf(config) + ' 内真实存在的 .html 文件');
			}
			task.reportPath = v.path;
			task.reportReady = true;
			task.reportGeneratedBy = 'bot';
		}
		if (task.status === 'done') {
			task.progress = 100;
			if (!Number.isFinite(task.completedAt)) { task.completedAt = now; }
		} else if (task.status === 'failed' && !Number.isFinite(task.completedAt)) {
			task.completedAt = now;
		}
		await ensureTaskReport(config, plan, task);
		task.updatedAt = now;
		if ((task.status === 'running' || task.status === 'blocked') && plan.status === 'planning') { plan.status = 'running'; }
		settlePlanIfAllDone(plan);
		plan.updatedAt = now;
		annotatePlanDerived(plan, { config });
		let notified = false;
		if (NOTIFY_TASK_STATUSES.has(task.status) && state && plan.supervisorSessionId) {
			const key = taskNotifyStateKey(task);
			if (task.notifiedStateKey !== key) {
				const nr = await notifySupervisorSession(config, state, plan, task, task.status);
				if (nr.delivered) { task.notifiedStateKey = key; notified = true; }
			}
		}
		const saved = await saveSupervisorPlans(config, store);
		const evType = task.status !== prevStatus
			? (task.status === 'done' ? 'task_completed' : task.status === 'failed' ? 'task_failed' : task.status === 'blocked' ? 'task_blocked' : task.status === 'cancelled' ? 'task_canceled' : 'task_progress')
			: 'task_progress';
		await appendSupervisorEvent(config, {
			type: evType,
			planId: plan.id,
			taskId: task.id,
			botId: task.botId || null,
			actor: input?.actor || task.botId || 'worker',
			summary: '子任务「' + task.title + '」' + task.status + '（' + task.progress + '%）' + (task.stageNote ? ' · ' + task.stageNote : ''),
		});
		return { plan, task, revision: saved.revision, notified };
	});
}

/**
 * 生成 / 登记子任务完结报告。
 * input: { planId, taskId, title?, goal?, outcome?, changes?, files?, verification?, selfTest?, notes?, useExisting?, markDone? }
 */
export async function writeSupervisorTaskReport(config, input, state = null) {
	return withPlanLock(config, async () => {
		const { plans } = await reconcileInLock(config);
		const store = { plans };
		const { plan, task } = locatePlanTask(store, input);
		const std = supervisorReportPathOf(config, plan.id, task.id);
		const now = nowMs();
		if (input?.useExisting === true) {
			const candidate = typeof input?.reportPath === 'string' && input.reportPath.trim() ? input.reportPath.trim() : std;
			const v = await validateReportFile(config, candidate);
			if (!v.ok) {
				throw httpError(400, '未找到可登记的报告（' + v.reason + '）：报告必须位于受控报告目录 ' + supervisorReportsRootOf(config) + ' 内且为非空 .html 文件');
			}
			task.reportPath = v.path;
		} else {
			const content = {
				title: input?.title,
				goal: input?.goal,
				outcome: input?.outcome ?? input?.completion,
				changes: input?.changes ?? input?.coreChanges,
				files: input?.files ?? input?.changedFiles,
				verification: input?.verification,
				selfTest: input?.selfTest,
				notes: input?.notes,
			};
			if (typeof content.outcome === 'string' && content.outcome.trim()) {
				task.resultSummary = content.outcome.trim();
				if (!task.result) { task.result = task.resultSummary; }
			}
			if (input?.markDone === true && task.status !== 'cancelled') {
				task.status = 'done';
				task.progress = 100;
				if (!Number.isFinite(task.completedAt)) { task.completedAt = now; }
			}
			await writeStandardSupervisorReport(config, plan, task, { content, generatedBy: 'bot' });
			task.reportPath = std;
		}
		task.reportReady = true;
		task.reportGeneratedBy = 'bot';
		task.updatedAt = now;
		settlePlanIfAllDone(plan);
		plan.updatedAt = now;
		annotatePlanDerived(plan, { config });
		if (task.status === 'done' && state && plan.supervisorSessionId) {
			const key = taskNotifyStateKey(task);
			if (task.notifiedStateKey !== key) {
				const nr = await notifySupervisorSession(config, state, plan, task, 'done');
				if (nr.delivered) { task.notifiedStateKey = key; }
			}
		}
		const saved = await saveSupervisorPlans(config, store);
		await appendSupervisorEvent(config, {
			type: 'report_written',
			planId: plan.id,
			taskId: task.id,
			botId: task.botId || null,
			actor: input?.actor || task.botId || 'worker',
			summary: '子任务「' + task.title + '」已生成完结报告（' + (task.reportGeneratedBy || 'bot') + '）',
			meta: { reportPath: task.reportPath },
		});
		return { plan, task, reportPath: task.reportPath, reportReady: true, revision: saved.revision };
	});
}

/**
 * 受控报告读取：只接受 planId + taskId，从台账取登记路径，并校验其位于受控报告根目录内。
 * 请求中若夹带 path / file / reportPath 等参数一律拒绝（400），杜绝任意路径读取。
 */
export async function readSupervisorTaskReport(config, query) {
	const get = (k) => String(query?.get?.(k) ?? '').trim();
	for (const forbidden of ['path', 'file', 'reportPath', 'filepath']) {
		if (query?.has?.(forbidden)) {
			throw httpError(400, '报告读取不接受 ' + forbidden + ' 参数，请使用 planId + taskId');
		}
	}
	const planId = get('planId');
	const taskId = get('taskId');
	if (!planId || !taskId) { throw httpError(400, '读取报告需要 planId 与 taskId'); }
	const traversal = (v) => v.includes('..') || v.includes('/') || v.includes('\\') || v.includes('\0') || /^[A-Za-z]:/.test(v) || v.includes('%');
	if (planId.length > 200 || taskId.length > 200 || traversal(planId) || traversal(taskId)) {
		throw httpError(400, 'planId / taskId 含非法路径字符（疑似路径穿越），拒绝读取');
	}
	const store = await loadSupervisorPlans(config);
	const plan = store.plans.find(p => p.id === planId);
	if (!plan) { throw httpError(404, '找不到协调计划：' + planId); }
	const task = plan.tasks.find(t => t.id === taskId);
	if (!task) { throw httpError(404, '找不到子任务：' + taskId); }
	const candidates = [task.reportPath, supervisorReportPathOf(config, plan.id, task.id)].filter(Boolean);
	let lastReason = 'missing';
	for (const c of candidates) {
		const r = await readValidatedReportFile(config, c);
		if (r.ok) {
			return { html: r.html, path: r.path, planId, taskId, generatedBy: task.reportGeneratedBy ?? null };
		}
		lastReason = r.reason;
		if (r.reason === 'outside-root' || r.reason === 'symlink-escape') {
			throw httpError(403, '报告路径不在受控报告目录内（' + r.reason + '），拒绝读取');
		}
	}
	throw httpError(404, '子任务「' + task.title + '」尚无可读的完结报告（' + lastReason + '）');
}

export async function handleSupervisorApi(config, state, method, body, query) {
	if (method === 'GET') {
		if (query?.get?.('events') === '1') {
			const limit = Number(query?.get?.('limit') || 30);
			const events = await readSupervisorEvents(config, limit);
			return { ok: true, events };
		}
		const planId = query?.get?.('planId') || query?.get?.('id') || '';
		if (planId) {
			const plan = await getSupervisorPlan(config, planId, { state });
			if (!plan) { throw httpError(404, '找不到协调计划：' + planId); }
			return { ok: true, supervisorBotId: SUPERVISOR_BOT_ID, plan };
		}
		const { plans, overview, readyTasks, revision } = await listSupervisorPlans(config, { state });
		const workers = await listAvailableWorkerBots(config).catch(() => []);
		const recentEvents = await readSupervisorEvents(config, 25).catch(() => []);
		return {
			ok: true,
			supervisorBotId: SUPERVISOR_BOT_ID,
			overview,
			readyTasks,
			workers,
			plans,
			recentEvents,
			revision: Number(revision) || 0,
			hasActiveWork: supervisorHasActiveWork(plans),
			reportsRoot: supervisorReportsRootOf(config),
			serverTime: Date.now(),
		};
	}
	if (method === 'POST') {
		const action = String(body?.action ?? '').trim();
		if (action === 'create-plan') {
			const plan = await createSupervisorPlan(config, body);
			return { ok: true, plan };
		}
		if (action === 'update-plan') {
			const plan = await updateSupervisorPlan(config, body);
			return { ok: true, plan };
		}
		if (action === 'dispatch-task') {
			const res = await dispatchSupervisorTask(config, state, body);
			return { ok: true, ...res };
		}
		if (action === 'cancel-task') {
			const res = await cancelSupervisorTask(config, state, body);
			return { ok: true, ...res };
		}
		if (action === 'retry-task') {
			const res = await retrySupervisorTask(config, state, body);
			return { ok: true, ...res };
		}
		if (action === 'cancel-plan') {
			const plan = await cancelSupervisorPlan(config, state, body);
			return { ok: true, plan };
		}
		if (action === 'delete-plan') {
			return deleteSupervisorPlan(config, state, body?.planId ?? body?.id);
		}
		if (action === 'collect-results') {
			const res = await collectSupervisorResults(config, body);
			return { ok: true, ...res };
		}
		if (action === 'report-progress' || action === 'update-task-progress') {
			const res = await reportSupervisorTaskProgress(config, body, state);
			return { ok: true, ...res };
		}
		if (action === 'write-report') {
			const res = await writeSupervisorTaskReport(config, body, state);
			return { ok: true, ...res };
		}
		throw httpError(400, `未知主管接口 action：${action || '(空)'}`);
	}
	throw httpError(405, `不支持的 HTTP 方法：${method}`);
}
