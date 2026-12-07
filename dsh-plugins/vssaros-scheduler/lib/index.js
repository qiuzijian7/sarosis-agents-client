// @vssaros/dsh-scheduler — 自建定时任务引擎与工作台。
//
// 服务 vssarosScheduler / 工具 vssaros_schedule_* 与官方 schedule / schedule_* 独立。
// 任务库沿用 <dataRoot>/scheduler/tasks.json，支持 prompt 投递与 Dream action 订阅。
// 工作台与 legacy 迁移走 /x/scheduler/api/*，不调用官方 schedule 服务。
// foundation / webServer / connection 可选注入，tools 为工具注册的静态依赖。

import { randomUUID } from 'node:crypto';

import { describeRule, officialToSelfRule } from './core/task.js';
import { createScheduleEngine, shouldProvideSchedule } from './engine.js';
import { registerScheduleTools } from './tools.js';
import { escapeHtml, renderShell } from './pageShell.js';
import { bindFoundation } from './foundationRef.js';
import { migrateLegacySchedules } from './migrate.js';
import { bindingOf } from './sessionBinding.js';

export const name = 'vssaros-scheduler';
/**
 * ★ **`tools` 必须写进静态 inject**（2026-10-31 真机事故）：
 *   自建引擎在 apply 里注册 `vssaros_schedule_create / list / update / delete / history`，
 *   而 `ctx.tools` 是 cordis 服务 —— **没声明就直读会抛
 *   `cannot get property "tools" without inject`** ⇒ 整个 apply 失败 ⇒ 插件激活不了
 *   （页面路由也没注册，工作台打不开）。与 `vssaros-loop` 同款（`inject = ['tools']`）。
 *
 * 其余（webServer / connection / vssarosFoundation / vssarosWorkItems）仍走**可选注入**：
 *   它们只在特定 profile 存在，写进静态 inject 会让插件在缺它们的组合里**永久 pending**
 *   （连工具一起失效，kanban 实测过）。
 */
export const inject = ['tools'];

const ROUTE_PREFIX = '/x/scheduler';

/** One route per actual server; surviving planes keep their own handler and credentials. */
export function registerPageRouteOnce(page, route) {
	const server = page.webServer;
	const identity = server[Symbol.for('cordis.original')] ?? server;
	const registry = globalThis[Symbol.for('vssaros.sharedPageRoutes.v2')] ??= new WeakMap();
	let routes = registry.get(identity);
	if (!routes) { routes = new Map(); registry.set(identity, routes); }
	const key = `${route.kind}:${route.path}`;
	let entry = routes.get(key);
	const member = { handler: route.handler };
	if (!entry) {
		entry = { members: new Set([member]), dispose: null };
		routes.set(key, entry);
		try {
			entry.dispose = server.register({ ...route, handler: (...args) => entry.members.values().next().value.handler(...args) });
		} catch (error) { routes.delete(key); throw error; }
	} else { entry.members.add(member); }
	let closed = false;
	return () => {
		if (closed) { return; }
		closed = true;
		entry.members.delete(member);
		if (entry.members.size) { return; }
		try { entry.dispose(); } finally { if (routes.get(key) === entry) { routes.delete(key); } }
	};
}

/**
 * 自建引擎的引用（工具与 API 都从这里取；未就绪时两者都明确报错，不静默）。
 *
 * ★★ **必须是模块级**（2026-10-31 真机事故）：`listSchedules` / `createSchedule` / `updateSchedule`
 *    / `deleteSchedule` 都是**模块级**函数，取不到 `apply()` 里的局部变量。原先 `let engine` 写在
 *    apply 的块里 ⇒ 每个请求都抛 `ReferenceError: engine is not defined` ⇒ `dsh-host-webserver`
 *    把它兜成 **400 空响应** ⇒ 前端只能显示 "Unexpected end of JSON input"（工作台一片空白）。
 */
let engine = null;

/** `atMinute`（当日分钟数）→ 官方要的 `HH:mm:ss`。 */
function clockOf(atMinute) {
	const value = Number(atMinute);
	const minutes = Number.isFinite(value) ? Math.max(0, Math.min(24 * 60 - 1, Math.trunc(value))) : 0;
	const pad = (n) => String(n).padStart(2, '0');
	return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`;
}

/**
 * 把一条任务整理成页面要的一行。
 *
 * ★★ 2026-10-31（用户要求「UI 复刻 dsh 官方」）：工作台用的是官方 `TaskManagerPage`，
 *   它按**官方扁平形状**取字段 —— `{id,title,prompt,kind,scheduledAt,sessionId,status}`
 *   加上规则自己的字段（`daily`⇒`time`+`timeZone`、`weekly`⇒+`weekdays`、`every`⇒`everySeconds`、
 *   `cron`⇒`expression`+`timeZone`）。写成自建形状（`rule:{kind,atMinute}`）官方组件**读不到**
 *   ⇒ 规则文本、时间编辑器全是空白。
 *   ⇒ 这里统一输出官方形状；`ruleText/next/lastDelivered` 作为**兼容字段**留给 SSR 页与探针。
 */
export function rowOf(task) {
	const rule = task?.rule ?? {};
	const zone = String(rule.timeZone || 'UTC');
	const atMs = Number(task?.next?.target);
	const scheduledAt = Number.isFinite(atMs) ? new Date(atMs).toISOString() : new Date().toISOString();
	const base = {
		id: String(task?.id ?? ''),
		title: String(task?.title ?? ''),
		prompt: String(task?.prompt ?? ''),
		kind: String(rule.kind ?? 'daily'),
		scheduledAt,
		sessionId: String(task?.sessionId ?? ''),
		status: task?.status === 'active' ? 'active' : 'inactive',
		// 兼容字段（SSR 页 / 旧探针在读；官方 UI 不认这些）
		ruleText: describeRule(rule),
		next: Number.isFinite(atMs) ? new Date(atMs).toISOString().slice(0, 16).replace('T', ' ') : '',
		lastDelivered: task?.lastRun?.at ? new Date(task.lastRun.at).toISOString().slice(0, 16).replace('T', ' ') : '',
		// ★ 2026-10-31（编辑弹窗）：有效期与消息推送（卡片开关与下拉的回填源）。
		expiresAt: String(task?.expiresAt ?? ''),
		notify: task?.notify === true,
	};
	switch (rule.kind) {
		case 'daily':
			return { ...base, time: clockOf(rule.atMinute), timeZone: zone };
		case 'weekly':
			// 自建用 JS 约定（0=周日），官方用 ISO（1=周一…7=周日）⇒ 0 → 7。
			return {
				...base,
				time: clockOf(rule.atMinute),
				timeZone: zone,
				weekdays: (Array.isArray(rule.weekdays) ? rule.weekdays : []).map((d) => (Number(d) === 0 ? 7 : Number(d))),
			};
		case 'every':
			return { ...base, everySeconds: Number(rule.everySeconds ?? 3600) };
		case 'at':
			return { ...base, time: clockOf(rule.atMinute), timeZone: zone };
		case 'cron':
			return { ...base, expression: String(rule.expression ?? ''), timeZone: zone };
		default:
			return base;
	}
}

function renderPage(entries, scheduleAvailable, migrateNote) {
	const rows = entries.map(e => `<tr data-id="${escapeHtml(e.id)}">
	<td>${escapeHtml(e.title)}</td>
	<td>${escapeHtml(e.ruleText)}</td>
	<td>${escapeHtml(e.status === 'active' ? '已开启' : '未运行')}</td>
	<td>${escapeHtml(e.next)}</td>
	<td>${escapeHtml(e.lastDelivered)}</td>
	<td><button data-delete="${escapeHtml(e.id)}" data-session="${escapeHtml(e.sessionId)}">删除</button></td>
</tr>`).join('');
	const body = !scheduleAvailable
		? `<p class="empty">自建调度服务 vssarosScheduler 未就绪，请检查 foundation 是否可用。</p>`
		: entries.length === 0
			? '<p class="empty">还没有定时任务。在聊天框里让 Agent 帮你建一个（自建 <code>vssaros_schedule_create</code> 工具），或跑一次 legacy 迁移。</p>'
			: `<table><thead><tr><th>名称</th><th>规则</th><th>状态</th><th>下次运行（UTC）</th><th>最近投递</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
	// renderShell 的件区是 headerHtml / bodyHtml / script（不是 body ✗ —— 参数名写错会被静默丢掉，
	// p3-98 的"迁移按钮在场"断言就是抓这个的 ✓）。
	return renderShell({
		kind: 'scheduler',
		title: '定时任务',
		headerHtml: `<div class="dsh-header"><h1>定时任务</h1><div class="dsh-ops" style="padding:4px 10px;display:flex;gap:8px">
	<button id="refresh">刷新</button>
	<button id="migrate">迁移 legacy 定义</button>
</div></div>`,
		bodyHtml: `${migrateNote ? `<p class="note">${escapeHtml(migrateNote)}</p>` : ''}
<main id="list">${body}</main>`,
		script: `
async function call(path, body) {
	const res = await fetch('${ROUTE_PREFIX}' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
	return res.json();
}
document.getElementById('refresh').addEventListener('click', () => location.reload());
document.getElementById('migrate').addEventListener('click', async () => {
	const r = await call('/api/migrate');
	alert(r.ok ? '迁移完成：新建 ' + r.created + ' 条，跳过 ' + r.skipped + ' 条，失败 ' + r.failed.length + ' 条' + (r.failed.length ? '\\n' + r.failed.join('\\n') : '') : ('迁移失败：' + (r.error ?? '未知原因')));
	location.reload();
});
document.querySelectorAll('[data-delete]').forEach(btn => btn.addEventListener('click', async () => {
	if (!confirm('删除这个定时任务？')) { return; }
	const r = await call('/api/delete', { id: btn.dataset.delete, sessionId: btn.dataset.session });
	if (!r.ok) { alert('删除失败：' + (r.error ?? '未知原因')); }
	location.reload();
}));
`,
	});
}

// ★ 2026-10-31：apply 开始接收 `config`（此前一直丢着没接）—— 编辑弹窗的企微推送需要
//   `config.notifyWebhook`；不接的话引用就是 ReferenceError（0.5.6 首次真机就炸过）。
// ★ 2026-11-03「根治」：`config` 是 apply 的参数，而模块级的 listSchedules / createSchedule
//   也要用同一个数据根做会话归属判定 ⇒ 存一份只读引用（不复制，Foundation 注入后仍指向同一对象）。
let hostConfig = {};

export function apply(ctx, config = {}) {
	hostConfig = config;
	// ══ 引擎状态：**必须在任何调用之前声明完毕** ════════════════════════════════
	// ★ 2026-10-31 真机事故（根因）：`ctx.inject` 的回调在服务**已就绪**时会**同步**执行。
	//   原先把 `let engineInstalled` 与 `function installScheduleEngine` 写在这个 inject 调用
	//   **之后** ⇒ 回调里访问 `engineInstalled` 命中 TDZ：
	//   `Cannot access 'engineInstalled' before initialization` ⇒ apply 中断
	//   ⇒ **页面路由根本没注册** ⇒ 自绘工作台 fetch `/x/scheduler/api/*` 全是 400。
	//   `function` 声明会提升，但 `let` 不会 ⇒ 声明一律提到 apply 顶部。
	// `engine` 是**模块级**（见上方声明）—— 这里只留幂等开关。
	let engineInstalled = false;
	let ownsEngine = false;
	// ══ 到点投递的状态（★ 2026-11-03）══════════════════════════════════════════════
	// ⚠ 这三个声明**必须**在任何 `ctx.inject` 之前：回调在服务已就绪时是**同步**执行的，
	//   写到 inject 之后就命中 TDZ（0.5.6 那次 `engineInstalled` 事故同源）。
	let runsSvc = null;
	let deliveryOff = null;
	let logFn = (...args) => console.log('[vssaros-scheduler]', ...args);

	/**
	 * 把「到点」接到 bridge 的 `vssarosRuns.run()` —— 与 `vssaros-loop` **同一条原语**。
	 *
	 * ★★ 为什么必须有它（2026-11-03 审计）：在此之前 `engine.onFire` **全仓没有任何消费者**，
	 *   任务到点只做「写一条投递历史 + emit」，prompt 从来没被投给任何会话。
	 *   表现是「任务建好了、历史里有记录、但会话里什么都没发生」——最难查的那种半成品。
	 *
	 * 取舍：
	 *   · 只投 `kind=prompt`（loop/action 型由各自通道负责，这里不抢）；
	 *   · 没绑会话 ⇒ 记日志跳过（不假装投递，也不猜一个会话）；
	 *   · 后台回合没人审批 ⇒ `approval.allow` 只放 `config.allowTools` 白名单（默认全拒，与 loop 一致）。
	 */
	function attachDelivery() {
		if (!ownsEngine || deliveryOff || !engine || !runsSvc || typeof runsSvc.run !== 'function') { return; }
		const allow = Array.isArray(config?.allowTools) ? config.allowTools.map(String).filter(Boolean) : [];
		// 捕获当前引擎实例：回调里只用 `svc`，避免"引擎被重建后写到新实例"这种幽灵问题。
		const svc = engine;
		deliveryOff = svc.onFire((payload) => {
			const task = payload?.task;
			if (!task) { return; }
			if (task.kind !== 'prompt') {
				logFn(`任务 ${task.id} 是 ${task.kind} 型 ⇒ 投递由对应通道负责（loop/action），此处跳过`);
				return;
			}
			const sessionId = String(task.sessionId ?? '').trim();
			// ★★ 2026-11-03「根治」：发起后台回合**之前**先校验会话归属。
			//   旧行为：直接 runs.run ⇒ bridge 抛一串 session id ⇒ 用户只看到被截断的「未投递」，无从下手。
			//   现在：未绑定 / 跨环境 / 会话被删 ⇒ 当场写一条可行动的历史，**不再发起注定失败的回合**。
			const binding = bindingOf(task, hostConfig);
			if (binding.state !== 'ok') {
				const message = binding.state === 'unbound'
					? '未绑定会话（不投递）'
					: `会话归属校验未通过：${binding.message}`;
				svc.markDelivery?.(task.id, payload.atMs, { ok: false, error: message });
				logFn(`任务 ${task.id} 跳过投递：${message}`);
				return;
			}
			const prompt = [`【定时任务】${task.title}`, String(task.prompt ?? '')].join('\n').trim();
			// 先标「投递中」：bridge 的回合可能跑很久，期间运行记录要能显示"已发起、还没回来"。
			svc.markDelivery?.(task.id, payload.atMs, { pending: true });
			const runOnce = (cwd) => runsSvc.run({
				sessionId,
				// ⚠ bridge 的 `runs.run` 要求 cwd（真机报错 `session.run: cwd required`）⇒ 必须给。
				cwd,
				prompt,
				timeoutMs: Number(config?.itemTimeoutMs) > 0 ? Number(config.itemTimeoutMs) : 30 * 60_000,
				approval: { allow },
			});
			// ★★ 2026-11-03 真因（17:15 那条 #8 的完整错误）：
			//   `session "X" belongs to "G:\SarosWorkspace\sarosis-agents-client", not "C:\Users\qiuzijian"`
			//   —— 会话**存在**，是 `cwd` 给错了：process.cwd() 是 Host 进程的工作目录（用户主目录），
			//   而会话属于**打开它时的工作区**；bridge 按 cwd 归属校验 ⇒ 直接拒绝。
			//   修法：先用任务缓存的 sessionCwd；不符就从报错解析出真实工作区**重试一次**，
			//   成功后写回任务（以后不再白失败一次）。
			const guessCwd = String(task.sessionCwd ?? '').trim()
				|| (typeof config?.cwd === 'string' && config.cwd.trim() ? config.cwd.trim() : '')
				|| process.cwd();
			Promise.resolve()
				.then(() => runOnce(guessCwd))
				.catch((error) => {
					const hint = /belongs to\s+"([^"]+)"/i.exec(String(error?.message ?? error));
					const realCwd = hint?.[1]?.trim();
					if (!realCwd || realCwd === guessCwd) { throw error; }
					logFn(`任务 ${task.id} 的 cwd=${guessCwd} 与会话工作区不符 ⇒ 用 ${realCwd} 重试`);
					return runOnce(realCwd).then((result) => {
						// 缓存正确 cwd（update 不带 sessionId ⇒ 不会重盖会话归属）。
						try { svc.update?.(task.id, { sessionCwd: realCwd }); } catch { /* 缓存失败不影响本次投递 */ }
						return result;
					});
				})
				.then((result) => {
					svc.markDelivery?.(task.id, payload.atMs, { ok: true });
					logFn(`任务 ${task.id} 已投递到会话 ${sessionId}（stop=${result?.stopReason ?? '—'}）`);
				})
				.catch((error) => {
					const raw = String(error?.message ?? error);
					// 2026-11-03：bridge 的会话类错误分两种，都翻译成可行动的一句话，原文保留在括号里。
					//   ① 会话真的找不到；② cwd 与会话工作区不符（上面已按真实工作区重试过一次）。
					//   ⚠ 别再误判成"跨环境/会话不存在" —— 17:15 那条的完整错误是
					//     `session "X" belongs to "G:\…", not "C:\Users\…"`，会话其实好好地在盘上。
					const sessionGone = /session/i.test(raw)
						&& /not found|不存在|未找到|unknown|invalid|cannot|无法|打不开|does not exist/i.test(raw);
					const cwdMismatch = /belongs to\s+"[^"]+"/i.test(raw);
					const message = sessionGone
						? `会话已失效（当前 Host 找不到 ${sessionId}）⇒ 请打开这条任务、点「用当前会话」重新绑定并保存。原错误：${raw}`
						: (cwdMismatch
							? `cwd 与会话工作区不符，自动重试仍失败 ⇒ 请把任务重新绑定到当前会话，或检查该工作区是否可访问。原错误：${raw}`
							: raw);
					svc.markDelivery?.(task.id, payload.atMs, { ok: false, error: message });
					logFn(`任务 ${task.id} 投递失败：${message}`);
				});
		});
		logFn('[scheduler] 到点投递已接线（vssarosRuns ⇒ 独立后台回合）');
	}

	// runs 服务（bridge）；没装 ⇒ 到点只记历史（attachDelivery 里会跳过，不报错）。
	ctx.inject(['vssarosRuns'], (scope) => {
		try { runsSvc = scope.vssarosRuns ?? null; } catch { runsSvc = null; }
		attachDelivery();
		return () => {
			runsSvc = null;
			try { deliveryOff?.(); } catch { /* 已释放 */ }
			deliveryOff = null;
		};
	});

	/**
	 * 自建调度只提供 vssarosScheduler，与官方 schedule 服务及其工具互不接管。
	 * 双 plane 已有自建服务则复用；必须等 foundation 就绪再读原任务库。
	 */
	function installScheduleEngine() {
		if (engineInstalled) { return; }
		const verdict = shouldProvideSchedule(ctx);
		if (!verdict.ok) {
			engine = verdict.service;
			engineInstalled = true;
			return;
		}
		engineInstalled = true;
		/**
		 * ⚠ `ctx.logger(name)` 返回的是**对象**（`{ info, warn, error }`），不是函数
		 * （kanban / media 都按对象用）。原先把 `log` 直接当函数调用：`log: line => log(line)`
		 * —— 只有引擎真写日志时才炸，所以一直潜伏着（真机没触发过）。
		 * ⇒ 这里统一包一层：两种形态都能用。
		 */
		const logger = typeof ctx.logger === 'function' ? ctx.logger('vssaros-scheduler') : null;
		const log = (...args) => {
			if (typeof logger === 'function') { logger(...args); return; }
			if (logger && typeof logger.info === 'function') { logger.info(String(args[0])); return; }
			console.log('[vssaros-scheduler]', ...args);
		};
		engine = createScheduleEngine({
			config: {},
			log: line => log(line),
			setIntervalFn: (fn, ms) => setInterval(fn, ms),
			clearIntervalFn: handle => clearInterval(handle),
			// ★ 2026-10-31：企微推送 webhook（插件 config.notifyWebhook；没配 ⇒ 推送只记日志）。
			notifyWebhook: typeof config?.notifyWebhook === 'string' ? config.notifyWebhook.trim() : '',
		});
		// ★ 2026-11-21：preset plane 会再 apply 一次；紧邻 provide 再探一次同名服务，
		// 避免 `service "vssarosScheduler" has been registered` 把整个 preset 判 invalid。
		let existingScheduler;
		try {
			existingScheduler = ctx.reflect && typeof ctx.reflect.get === 'function'
				? ctx.reflect.get('vssarosScheduler', false)
				: undefined;
		} catch { existingScheduler = undefined; }
		if (existingScheduler) {
			engine = existingScheduler;
			engineInstalled = true;
			return;
		}
		ctx.provide('vssarosScheduler', engine);
		ownsEngine = true;
		const installedEngine = engine;
		installedEngine.start();
		ctx.effect?.(() => () => installedEngine.stop());
		// ── 写类工具的审批闸（2026-11-02）─────────────────────────────────────
		//   与 kb / kanban / workflow / marketplace / loop 同一把：`tools/pre-execute`（waterfall），
		//   返回 `{ kind: 'ask' }` ⇒ 只有审批回 `allowed-once` 才执行；无审批能力的部署 degrade 成 deny。
		//   闸 create / update / delete（都改任务文件 `<数据根>/scheduler/tasks.json`）；
		//   list / history 纯只读 ⇒ 放行。
		ctx.effect?.(() => ctx.on('tools/pre-execute', (exec, next) => {
			const toolName = exec && typeof exec.name === 'string' ? exec.name : '';
			if (toolName !== 'vssaros_schedule_create' && toolName !== 'vssaros_schedule_update' && toolName !== 'vssaros_schedule_delete') {
				return next();
			}
			const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
			const target = String(args.name ?? args.id ?? args.taskId ?? '').trim() || '(未命名)';
			const verb = toolName === 'vssaros_schedule_create' ? '新建' : (toolName === 'vssaros_schedule_update' ? '修改' : '删除');
			return {
				kind: 'ask',
				reason: `${toolName} 会${verb}自动化任务「${target}」（写 <数据根>/scheduler/tasks.json）`,
				displayReason: { zh: `允许${verb}自动化任务「${target}」？`, en: `Allow ${toolName} on "${target}"?` },
			};
		}));
		// 自建模型工具使用独立名称，不接管官方 schedule_*。
		registerScheduleTools(ctx, { getEngine: () => installedEngine });
		logFn = log;
		// ★ 2026-11-03：引擎一建好就把「到点 ⇒ 真的投递」接上（runs 可能还没就绪 ⇒ attachDelivery 幂等，晚到再补）。
		attachDelivery();
		log('自建调度引擎已就绪：vssarosScheduler 服务，配 5 个独立工具，到点投递已接线');
	}

	// 委托层绑定（foundation 服务；页面壳的真源）。可选注入：缺了页面如实报错而不是 pending。
	{
		let ready = null;
		try { ready = ctx.get?.('vssarosFoundation') ?? ctx.vssarosFoundation ?? null; } catch { /* 探针假 ctx */ }
		if (ready) {
			bindFoundation(ready);
			installScheduleEngine();
		}
		ctx.inject(['vssarosFoundation'], child => {
			let svc = null;
			try { svc = child.vssarosFoundation ?? null; } catch { /* 探针假 ctx */ }
			if (svc) { bindFoundation(svc); }
			installScheduleEngine();
		});
	}

	// 页面路由（可选注入 webServer + connection：缺了就不开页面，不阻塞启动）。
	ctx.inject(['webServer', 'connection'], webCtx => webCtx.effect(() => registerPageRouteOnce(webCtx, {
		kind: 'prefix',
		path: ROUTE_PREFIX,
		// ★ 2026-10-31（真机：`/x/scheduler/` 前缀下的路径一律 400 + 空 body）：
		//   ⚠ 别在注释里写"路径 + 星号"：包内自检的 strip() 会把 `/*` 当成块注释起点，
		//      一直吃到下一个 `*/` ⇒ 中间的真实代码被当成注释删掉 ⇒ 断言集体假红。
		//   `dsh-host-webserver` 的兜底是 `handle(...).catch(err => { logger.warn(err); res.writeHead(400); res.end(); })`
		//   ⇒ handler 里**任何**异常都会变成"400 空响应"，前端 `res.json()` 只能报
		//   "Unexpected end of JSON input"，真实原因完全看不见。
		//   ⇒ 这里自己兜住：一律回 500 + JSON 错误（前端已容错 ⇒ 页面显示真实堆栈）。
		auth: 'required',
		handler: async (req, res, peer) => {
			try {
			const rejected = typeof webCtx.connection.requestRejection === 'function'
				? webCtx.connection.requestRejection(req)
				: peer?.principal?.kind === 'owner' ? undefined : peer ? 403 : 401;
			if (rejected) {
				res.writeHead(rejected, { 'content-type': 'text/plain' });
				res.end(String(rejected));
				return;
			}
			const url = new URL(req.url ?? '/', 'http://localhost');
			const json = (status, body) => {
				res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
				res.end(JSON.stringify(body));
			};
			if (url.pathname === `${ROUTE_PREFIX}/api/delete` && req.method === 'POST') {
				try {
					const body = JSON.parse(await readBody(req));
					const out = await deleteSchedule(ctx, body);
					json(out.ok ? 200 : 500, out);
				} catch (e) {
					json(500, { ok: false, error: String(e?.message ?? e) });
				}
				return;
			}
			// ★ 2026-10-31（用户：「点击新建自动化任务错误」——点了只开一个空白会话）：
			//   官方 `schedule` 服务只把 list/catalog/history/delete/update 标了 `@Remote`，
			//   **create 没标** ⇒ 客户端 `remote.schedule.create` 根本不存在，工作台表单创建不了。
			//   ⇒ 工作台由 Host 接口中转到自建 `engine.create(task)`，不调用官方服务。
			if (url.pathname === `${ROUTE_PREFIX}/api/create` && req.method === 'POST') {
				try {
					const body = JSON.parse(await readBody(req));
					const out = await createSchedule(ctx, body);
					json(out.ok ? 200 : 400, out);
				} catch (e) {
					json(500, { ok: false, error: String(e?.message ?? e) });
				}
				return;
			}
			// 自建引擎新增：改任务（暂停/恢复/改规则）与投递历史。官方的 update 虽然标了 @Remote，
			// 但那是官方服务的方法；这里统一走我们自己的引擎，避免两套语义。
			if (url.pathname === `${ROUTE_PREFIX}/api/update` && req.method === 'POST') {
				try {
					const body = JSON.parse(await readBody(req));
					const out = await updateSchedule(body);
					json(out.ok ? 200 : 400, out);
				} catch (e) {
					json(400, { ok: false, error: String(e?.message ?? e) });
				}
				return;
			}
			// ★ 2026-10-31（卡片 hover 的「▶ 立即运行一次」）：引擎本来就有 `fireNow`
			//   （派发一次、写历史、并把下次时间推进一格），只是没暴露成路由 ⇒ 这里开一个。
			//   ⚠ 它是**真派发**（会按任务内容触发一次）⇒ 只允许手动点击调用，不放进引擎 tick。
			if (url.pathname === `${ROUTE_PREFIX}/api/run` && req.method === 'POST') {
				try {
					const body = JSON.parse(await readBody(req));
					const id = typeof body?.id === 'string' ? body.id.trim() : '';
					if (!id) { json(400, { ok: false, error: '需要 id' }); return; }
					if (!engine) { json(400, { ok: false, error: '调度引擎未就绪' }); return; }
					const fired = engine.fireNow(id);
					json(fired ? 200 : 400, { ok: fired === true, ...(fired ? {} : { error: '找不到这条任务（或已结束）' }) });
				} catch (e) {
					json(400, { ok: false, error: String(e?.message ?? e) });
				}
				return;
			}
			if (url.pathname === `${ROUTE_PREFIX}/api/history` && req.method === 'GET') {
				const id = url.searchParams.get('id') ?? '';
				json(200, { ok: true, records: engine ? engine.history({ id, limit: 50 }) : [] });
				return;
			}
			if (url.pathname === `${ROUTE_PREFIX}/api/migrate` && req.method === 'POST') {
				try {
					json(200, await migrateLegacySchedules(ctx));
				} catch (e) {
					json(500, { ok: false, error: String(e?.message ?? e) });
				}
				return;
			}
			// ★ 2026-10-22（工作台重构 P1，方案 §5 步骤 1）：业务数据接口 —— React 工作台（lib/client.js）与
			//   SSR 页同源取数。`available=false` = 官方调度 bundle 没装上（与 SSR 页同口径，不报 500）。
			if (url.pathname === `${ROUTE_PREFIX}/api/list` && req.method === 'GET') {
				const out = await listSchedules(ctx);
				res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
				res.end(JSON.stringify(out));
				return;
			}
			// 页面本体
			const { entries, available } = await listSchedules(ctx);
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
			res.end(renderPage(entries, available, ''));
			} catch (e) {
				if (res.headersSent) { try { res.end(); } catch { /* 已发送就到此为止 */ } return; }
				try {
					res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
					res.end(JSON.stringify({ ok: false, available: false, entries: [], error: String(e?.stack ?? e?.message ?? e) }));
				} catch { /* 响应已经不可写 */ }
			}
		},
	})));
}

/**
 * 任务清单（SSR 页与 `/api/list` 共用）。
 * 数据源是**自建引擎**（不再是官方 `schedule.catalog()`）；引擎未就绪 ⇒ `available=false`
 * 并说清原因，绝不报 500（与从前同口径：调度缺席不影响其它功能）。
 */
async function listSchedules(ctx) {
	if (!engine) {
		return { ok: true, available: false, entries: [], error: '自建调度引擎未就绪（foundation 未注入）' };
	}
	try {
		// ★ 2026-11-03「根治」：把会话归属状态一并带给工作台（卡片徽标 / 编辑弹窗红字用）。
		return {
			ok: true, available: true,
			entries: engine.catalog({ limit: 200 }).map((t) => {
				const b = bindingOf(t, hostConfig);
				return { ...rowOf(t), sessionBinding: b.state, sessionBindingMessage: b.message };
			}),
		};
	} catch (e) {
		const error = String(e?.message ?? e);
		ctx.logger('vssaros-scheduler').warn(`任务清单读取失败：${error}`);
		return { ok: true, available: false, entries: [], error };
	}
}

/**
 * 改一条任务（暂停/恢复/改名称/改规则）。规则若给的是官方形状 ⇒ 同样经 `officialToSelfRule` 转换。
 */
async function updateSchedule(body) {
	if (!engine) { return { ok: false, error: '调度引擎未就绪' }; }
	const id = typeof body?.id === 'string' ? body.id.trim() : '';
	if (!id) { return { ok: false, error: '需要 id' }; }
	const patch = {};
	if (body.status) { patch.status = String(body.status); }
	if (body.title) { patch.title = String(body.title); }
	// ★ 2026-10-31：编辑弹窗会改任务内容（prompt）—— `/api/list` 也把它带出去给卡片显示。
	if (typeof body?.prompt === 'string') { patch.prompt = body.prompt.trim(); }
	// ★ 编辑弹窗的「有效期 / 消息推送」：expiresAt 传空串 = 清掉（回到长期有效）。
	if (typeof body?.expiresAt === 'string') { patch.expiresAt = body.expiresAt.trim(); }
	if (typeof body?.notify === 'boolean') { patch.notify = body.notify; }
	// ★ 2026-11-03：编辑弹窗可以改投递目标（也能传空串解绑）—— 此前这条更新路径**不收 sessionId**
	//   ⇒ 在弹窗里点「用当前会话」再保存等于没点（用户报「按钮未接线」的真因之一）。
	//   `normalizeTask` 对空串会写成 `''`（`payload.sessionId = str(...)`）⇒ 解绑立即生效。
	if (typeof body?.sessionId === 'string') { patch.sessionId = body.sessionId.trim(); }
	if (body.rule) { patch.rule = body.rule.kind ? body.rule : (officialToSelfRule(body.rule) ?? body.rule); }
	try {
		const task = engine.update(id, patch);
		return task ? { ok: true, id: task.id, status: task.status } : { ok: false, error: `找不到任务：${id}` };
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
}

// `officialToSelfRule` 已移到 `core/task.js`（index.js 与 migrate.js 共用，避免两处各写一份）。

// 创建任务统一走本模块的 createSchedule → engine.create(task)。
// 工作台通过同源 Host API 操作原任务库，不读取官方 schedule 服务。

/**
 * 表单的规则部分 → 官方 `ScheduleCreateRequest` 的规则字段（六种择一）。
 * @returns `{ request }` 或 `{ error }`。
 */
export function buildCreateRule(body) {
	const zone = typeof body?.timeZone === 'string' && body.timeZone.trim() ? body.timeZone.trim() : 'UTC';
	const kind = String(body?.kind ?? 'daily');
	if (kind === 'daily' || kind === 'weekly') {
		const time = normalizeClock(body?.time);
		if (!time) { return { error: '需要时间（HH:mm）' }; }
		if (kind === 'daily') { return { request: { daily: { time, time_zone: zone } } }; }
		const weekdays = normalizeWeekdays(body?.weekdays);
		if (!weekdays.length) { return { error: '每周任务至少要选择一个星期' }; }
		return { request: { weekly: { time, time_zone: zone, weekdays } } };
	}
	if (kind === 'every') {
		const seconds = Number(body?.everySeconds);
		if (!Number.isFinite(seconds) || seconds < 60) { return { error: '间隔至少 60 秒' }; }
		return { request: { every_seconds: Math.floor(seconds) } };
	}
	if (kind === 'once') {
		const date = String(body?.date ?? '').trim();
		const time = normalizeClock(body?.time);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { return { error: '需要日期（YYYY-MM-DD）' }; }
		if (!time) { return { error: '需要时间（HH:mm）' }; }
		return { request: { at: { date, time, time_zone: zone } } };
	}
	if (kind === 'cron') {
		const expression = String(body?.expression ?? '').trim();
		if (!expression) { return { error: '需要 cron 表达式' }; }
		return { request: { cron: { expression, time_zone: zone } } };
	}
	return { error: `不支持的规则类型：${kind}` };
}

/** `HH:mm` / `HH:mm:ss` → 官方要的 `HH:mm:ss`；认不出来返回空串。 */
function normalizeClock(value) {
	const raw = String(value ?? '').trim();
	if (!/^\d{2}:\d{2}(:\d{2})?$/.test(raw)) { return ''; }
	return raw.length === 5 ? `${raw}:00` : raw;
}

/** 去重排序的 ISO 星期集合（周一 1 … 周日 7），越界值丢弃。 */
function normalizeWeekdays(value) {
	const list = Array.isArray(value) ? value : [];
	const set = new Set();
	for (const item of list) {
		const day = Number(item);
		if (Number.isInteger(day) && day >= 1 && day <= 7) { set.add(day); }
	}
	return Array.from(set).sort((a, b) => a - b);
}

/**
 * 删除一条任务（自建引擎：**不需要** sessionId —— 任务不寄生会话，这是与官方的关键差别）。
 * @returns `{ ok, deleted }` —— 没找到也给 `ok:true, deleted:0`（幂等，页面按"已不在列表里"处理）。
 */
async function deleteSchedule(ctx, body) {
	if (!engine) { return { ok: false, error: '调度引擎未就绪' }; }
	const id = typeof body?.id === 'string' ? body.id.trim() : '';
	if (!id) { return { ok: false, error: '需要 id' }; }
	const deleted = engine.remove(id);
	return { ok: true, deleted: deleted ? 1 : 0 };
}

/**
 * 创建一条任务。
 *
 * ⚠ 兼容两种入参形状：
 *   ① 新 UI/工具直接给 `rule`（自建形状）⇒ 透传；
 *   ② 旧表单给扁平字段（`kind/time/weekdays/...`，见 `buildCreateRule`）⇒ 转成自建 rule。
 *   过渡期两套并存；UI 换成自建之后 ② 可删（连同 `buildCreateRule` 一起）。
 */
async function createSchedule(ctx, body) {
	if (!engine) { return { ok: false, error: '自建调度引擎未就绪（foundation 未注入）' }; }
	try {
		const request = body?.rule
			? { rule: body.rule }
			: (() => {
				const built = buildCreateRule(body);
				return built.error ? { error: built.error } : { rule: officialToSelfRule(built.request) };
			})();
		if (request.error) { return { ok: false, error: request.error }; }
		if (!request.rule) { return { ok: false, error: '规则无法识别' }; }
		const task = engine.create({
			id: `t-${randomUUID().slice(0, 8)}`,
			title: typeof body?.title === 'string' ? body.title.trim() || '未命名任务' : '未命名任务',
			kind: typeof body?.kind === 'string' && ['prompt', 'action'].includes(body.kind) ? body.kind : 'prompt',
			...(request.rule ? { rule: request.rule } : {}),
			...(body?.prompt ? { prompt: String(body.prompt).trim() } : {}),
			...(body?.sessionId ? { sessionId: String(body.sessionId).trim() } : {}),
			...(body?.action ? { action: body.action } : {}),
			...(body?.workItem ? { workItem: body.workItem } : {}),
			// ★ 2026-10-31（编辑弹窗）：有效期与消息推送。
			...(typeof body?.expiresAt === 'string' && body.expiresAt.trim() ? { expiresAt: body.expiresAt.trim() } : {}),
			...(body?.notify === true ? { notify: true } : {}),
		});
		return { ok: true, id: task.id, title: task.title };
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
}

function readBody(req) {
	return new Promise((resolveBody, reject) => {
		let buf = '';
		req.on('data', c => { buf += c; if (buf.length > 64 * 1024) { req.destroy(); reject(new Error('body too large')); } });
		req.on('end', () => resolveBody(buf));
		req.on('error', reject);
	});
}
