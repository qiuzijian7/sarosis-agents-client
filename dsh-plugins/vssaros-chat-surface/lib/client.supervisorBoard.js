// @vssaros/dsh-chat-surface — 右侧栏「总管任务看板」（复刻 Notion「总管任务看板」四大区块）
//
// 槽（对齐 client.conversationViews.js / client.rightbarBrowser.js 官方右栏两段式）：
//   · sidebarRightTabs.register —— 注册页签类型（带 guide，右栏「开始」页亦可直接打开）；
//   · sidebar.right.pane.tab（key = TAB_KIND）—— 页签主体组件 SupervisorBoardPane；
//   · window.__vssarosOpenRightSupervisorBoard / __vssarosCloseRightSupervisorBoard —— 供左侧栏主管 Bot Item 一键呼出/关闭。
window.__ModuleLoader__.load({
	id: "@vssaros/dsh-chat-surface",
	chunk: "client.supervisorBoard.js",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");

		const TAB_KIND = "vssaros-supervisor-board-right";
		const SLOT_RIGHT_TAB = "sidebar.right.pane.tab";
		const API_SUPERVISOR = "/x/agents/api/supervisor";
		const POLL_MS = 5000;
		const POLL_ACTIVE_MS = 2000;
		const API_SUPERVISOR_EVENTS = "/x/agents/api/supervisor/events";
		const API_SUPERVISOR_REPORT = "/x/agents/api/supervisor/report";
		const GUIDE_TITLE = "总管任务看板";
		const GUIDE_DESCRIPTION = "查看主管 Bot 规划任务、阶段进度与执行 Bot 状态矩阵";

		const VIEWS = [
			{ id: "table", label: "📊 全部任务表" },
			{ id: "kanban", label: "📌 状态看板" },
			{ id: "by_bot", label: "🤖 按主责 Bot 分组" },
			{ id: "active_review", label: "⚡ 进行中与待复核" },
		];

		const TASK_STATUS_META = {
			pending: { label: "待派发", color: "#8b5cf6", bg: "rgba(139, 92, 246, 0.14)" },
			running: { label: "执行中", color: "#d97706", bg: "rgba(245, 158, 11, 0.16)" },
			done: { label: "已完成", color: "#059669", bg: "rgba(16, 185, 129, 0.16)" },
			blocked: { label: "阻塞", color: "#dc2626", bg: "rgba(239, 68, 68, 0.16)" },
			failed: { label: "失败", color: "#dc2626", bg: "rgba(239, 68, 68, 0.16)" },
			cancelled: { label: "已取消", color: "#6b7280", bg: "rgba(128, 128, 128, 0.16)" },
		};

		const BOARD_STATUS_META = {
			in_progress: { label: "进行中", icon: "🚀", color: "#d97706", bg: "rgba(245, 158, 11, 0.16)" },
			review: { label: "待复核", icon: "🔍", color: "#7c3aed", bg: "rgba(139, 92, 246, 0.16)" },
			completed: { label: "已完成", icon: "✅", color: "#059669", bg: "rgba(16, 185, 129, 0.16)" },
			cancelled: { label: "已取消", icon: "⛔", color: "#6b7280", bg: "rgba(128, 128, 128, 0.16)" },
		};

		const WORKER_STATUS_META = {
			busy: { label: "执行中", color: "#d97706", bg: "rgba(245, 158, 11, 0.16)" },
			blocked: { label: "阻塞", color: "#dc2626", bg: "rgba(239, 68, 68, 0.16)" },
			idle: { label: "空闲", color: "#059669", bg: "rgba(16, 185, 129, 0.14)" },
		};

		function pad2(n) {
			return n < 10 ? "0" + n : String(n);
		}

		function formatClockTime(ts) {
			const n = Number(ts);
			if (!Number.isFinite(n) || n <= 0) { return "尚未同步"; }
			const d = new Date(n);
			return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
		}

		function formatRelativeTime(ts, now) {
			const n = Number(ts);
			if (!Number.isFinite(n) || n <= 0) { return "暂无记录"; }
			const base = Number.isFinite(now) ? now : Date.now();
			const diff = Math.max(0, base - n);
			if (diff < 60 * 1000) { return "刚刚"; }
			if (diff < 60 * 60 * 1000) { return Math.floor(diff / 60000) + " 分钟前"; }
			if (diff < 24 * 60 * 60 * 1000) { return Math.floor(diff / 3600000) + " 小时前"; }
			const d = new Date(n);
			return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
		}

		/**
		 * 将计划状态映射到 Notion 看板四态：
		 *   - completed → completed（✅ 已完成）
		 *   - cancelled → cancelled（⛔ 已取消）
		 *   - failed → review（🔍 待复核/需介入，badge 保留「失败」提示）
		 *   - running 或存在 running 子任务 → in_progress（🚀 进行中）
		 *   - 其余（planning / 仅 pending 子任务）→ review（🔍 待复核/待派发）
		 */
		function classifyPlanStatus(plan) {
			const st = String((plan && plan.status) || "planning").trim().toLowerCase();
			if (st === "completed") { return "completed"; }
			if (st === "cancelled") { return "cancelled"; }
			if (st === "failed") { return "review"; }
			const tasks = Array.isArray(plan && plan.tasks) ? plan.tasks : [];
			if (st === "running" || tasks.some((t) => t && t.status === "running")) {
				return "in_progress";
			}
			return "review";
		}

		function planBadgeOf(plan) {
			const raw = String((plan && plan.status) || "planning").trim().toLowerCase();
			if (raw === "failed") {
				return { label: "失败 · 待复核", color: "#dc2626", bg: "rgba(239, 68, 68, 0.16)" };
			}
			const bucket = classifyPlanStatus(plan);
			const meta = BOARD_STATUS_META[bucket] || BOARD_STATUS_META.review;
			if (bucket === "review" && raw === "planning") {
				return { label: "规划/待复核", color: meta.color, bg: meta.bg };
			}
			return { label: meta.label, color: meta.color, bg: meta.bg };
		}

		/** 子任务进度 0–100：done 恒为 100；其余取后端 progress（缺失按 0）。 */
		function taskProgressOf(t) {
			if (!t) { return 0; }
			if (t.status === "done") { return 100; }
			const n = Number(t.progress);
			if (Number.isFinite(n)) { return Math.max(0, Math.min(100, Math.round(n))); }
			return 0;
		}

		function taskHasReport(t) {
			return !!(t && t.reportReady === true);
		}

		function planHasActiveTasks(plan) {
			const tasks = Array.isArray(plan && plan.tasks) ? plan.tasks : [];
			return tasks.some((t) => t && (t.status === "running" || t.status === "blocked" || t.status === "pending"));
		}

		function planProgressOf(plan) {
			const tasks = Array.isArray(plan && plan.tasks) ? plan.tasks : [];
			let done = 0, running = 0, pending = 0, failed = 0, cancelled = 0, blocked = 0;
			let weighted = 0, counted = 0;
			for (const t of tasks) {
				if (!t) { continue; }
				if (t.status === "done") { done++; }
				else if (t.status === "running") { running++; }
				else if (t.status === "failed") { failed++; }
				else if (t.status === "cancelled") { cancelled++; }
				else if (t.status === "blocked") { blocked++; }
				else { pending++; }
				if (t.status !== "cancelled") { weighted += taskProgressOf(t); counted++; }
			}
			const total = tasks.length;
			let percent = 0;
			if (counted > 0) {
				// 按子任务 progress 加权：done=100，执行中取其实时 progress
				percent = Math.round(weighted / counted);
			} else if (total > 0) {
				percent = 0;
			} else if (plan && plan.status === "completed") {
				percent = 100;
			} else if (plan && plan.status === "running") {
				percent = 50;
			}
			return { done, total, percent, running, pending, failed, cancelled, blocked };
		}

		function primaryBotOf(plan, workers) {
			const workerMap = new Map();
			for (const w of Array.isArray(workers) ? workers : []) {
				if (w && w.id) { workerMap.set(String(w.id), String(w.name || w.id)); }
			}
			const tasks = Array.isArray(plan && plan.tasks) ? plan.tasks : [];
			const seen = [];
			const seenIds = new Set();
			const pushBot = (t) => {
				if (!t) { return; }
				const bid = t.botId ? String(t.botId) : "";
				const bname = t.botName ? String(t.botName) : (bid && workerMap.get(bid)) || bid;
				if (!bid && !bname) { return; }
				const key = bid || bname;
				if (seenIds.has(key)) { return; }
				seenIds.add(key);
				seen.push({ id: bid || key, name: bname || key });
			};
			// 优先取执行中/失败任务的主责 Bot，再取其余任务
			for (const t of tasks) { if (t && (t.status === "running" || t.status === "failed")) { pushBot(t); } }
			for (const t of tasks) { pushBot(t); }
			if (!seen.length) {
				return { id: "", name: "主管 Bot（待分派）", extraCount: 0, allBots: [] };
			}
			return {
				id: seen[0].id,
				name: seen[0].name,
				extraCount: Math.max(0, seen.length - 1),
				allBots: seen,
			};
		}

		function currentProgressTextOf(plan) {
			const tasks = Array.isArray(plan && plan.tasks) ? plan.tasks : [];
			const running = tasks.find((t) => t && t.status === "running");
			if (running) {
				const note = running.stageNote ? "（" + String(running.stageNote) + " · " + taskProgressOf(running) + "%）" : "";
				return "正在执行：" + String(running.title || running.id) + note;
			}
			const blocked = tasks.find((t) => t && t.status === "blocked");
			if (blocked) {
				return "阻塞：" + String(blocked.title || blocked.id) + (blocked.stageNote ? "（" + String(blocked.stageNote) + "）" : "");
			}
			const failed = tasks.find((t) => t && t.status === "failed");
			if (failed) {
				return "异常阻塞：" + String(failed.error || failed.title || failed.id);
			}
			if (plan && plan.summary) { return String(plan.summary); }
			const pending = tasks.find((t) => t && t.status === "pending");
			if (pending) {
				return "待派发：" + String(pending.title || pending.id);
			}
			if (plan && plan.goal) { return String(plan.goal); }
			const prog = planProgressOf(plan);
			if (prog.total > 0 && prog.done === prog.total) {
				return "全部 " + prog.total + " 条子任务已完成";
			}
			return "暂无进展记录";
		}

		function computeBoardKpis(plans) {
			const list = Array.isArray(plans) ? plans : [];
			let inProgress = 0, review = 0, completed = 0, cancelled = 0;
			let totalTasks = 0, runningTasks = 0, pendingTasks = 0, doneTasks = 0, failedTasks = 0;
			for (const p of list) {
				const bucket = classifyPlanStatus(p);
				if (bucket === "in_progress") { inProgress++; }
				else if (bucket === "completed") { completed++; }
				else if (bucket === "cancelled") { cancelled++; }
				else { review++; }
				const prog = planProgressOf(p);
				totalTasks += prog.total;
				runningTasks += prog.running;
				pendingTasks += prog.pending;
				doneTasks += prog.done;
				failedTasks += prog.failed;
			}
			return {
				total: list.length,
				inProgress,
				review,
				completed,
				cancelled,
				totalTasks,
				runningTasks,
				pendingTasks,
				doneTasks,
				failedTasks,
			};
		}

		function groupPlansByBot(plans, workers) {
			const groups = new Map();
			for (const p of Array.isArray(plans) ? plans : []) {
				const owner = primaryBotOf(p, workers);
				const key = owner.id || "__unassigned__";
				const label = owner.name;
				if (!groups.has(key)) {
					groups.set(key, { botKey: key, botName: label, plans: [] });
				}
				groups.get(key).plans.push(p);
			}
			return Array.from(groups.values());
		}

		function buildWorkerMatrix(workers, plans) {
			const map = new Map();
			for (const w of Array.isArray(workers) ? workers : []) {
				if (!w || !w.id) { continue; }
				const id = String(w.id);
				map.set(id, {
					id,
					name: String(w.name || id),
					role: String(w.role || ""),
					description: String(w.description || ""),
					delegatable: w.delegatable !== false,
					runningAssignments: Number(w.runningAssignments) || 0,
					runningTasks: [],
					failedTasks: [],
					pendingTasks: [],
					doneCount: 0,
					lastActiveAt: 0,
					raw: w,
				});
			}
			for (const p of Array.isArray(plans) ? plans : []) {
				const planActive = p && p.status !== "completed" && p.status !== "cancelled";
				for (const t of Array.isArray(p && p.tasks) ? p.tasks : []) {
					if (!t || !t.botId) { continue; }
					const id = String(t.botId);
					if (!map.has(id)) {
						map.set(id, {
							id,
							name: String(t.botName || id),
							role: "",
							description: "",
							delegatable: true,
							runningAssignments: 0,
							runningTasks: [],
							failedTasks: [],
							pendingTasks: [],
							doneCount: 0,
							lastActiveAt: 0,
							raw: { id, name: String(t.botName || id) },
						});
					}
					const entry = map.get(id);
					const ts = Math.max(Number(t.completedAt) || 0, Number(t.updatedAt) || 0, Number(t.dispatchedAt) || 0);
					if (ts > entry.lastActiveAt) { entry.lastActiveAt = ts; }
					const item = { task: t, planTitle: String((p && p.title) || "") };
					if (t.status === "running") { entry.runningTasks.push(item); }
					else if (t.status === "blocked" && planActive) { entry.failedTasks.push(item); entry.blockedTasks = (entry.blockedTasks || 0) + 1; }
					else if (t.status === "failed" && planActive) { entry.failedTasks.push(item); }
					else if (t.status === "pending" && planActive) { entry.pendingTasks.push(item); }
					else if (t.status === "done") { entry.doneCount++; }
				}
			}
			const rows = Array.from(map.values()).map((e) => {
				const isBusy = e.runningAssignments > 0 || e.runningTasks.length > 0;
				const isBlocked = !isBusy && e.failedTasks.length > 0;
				const status = isBusy ? "busy" : (isBlocked ? "blocked" : "idle");
				const meta = WORKER_STATUS_META[status];
				const focus = e.runningTasks[0] || e.failedTasks[0] || e.pendingTasks[0] || null;
				return {
					id: e.id,
					name: e.name,
					role: e.role,
					description: e.description,
					delegatable: e.delegatable,
					status,
					statusLabel: meta.label,
					statusColor: meta.color,
					statusBg: meta.bg,
					currentTaskTitle: focus ? String(focus.task.title || focus.task.id) : "待命",
					currentTaskSessionId: focus && focus.task.sessionId ? String(focus.task.sessionId) : "",
					activePlanTitle: focus ? focus.planTitle : "",
					lastActiveAt: e.lastActiveAt,
					runningCount: Math.max(e.runningAssignments, e.runningTasks.length),
					doneCount: e.doneCount,
					failedCount: e.failedTasks.length,
					raw: e.raw,
				};
			});
			const rank = { busy: 0, blocked: 1, idle: 2 };
			rows.sort((a, b) => (rank[a.status] - rank[b.status]) || a.name.localeCompare(b.name, "zh-CN"));
			return rows;
		}

		function BoardGuideIcon(props) {
			const size = (props && props.size) || 16;
			return react.createElement("svg", {
				width: size, height: size, viewBox: "0 0 24 24", fill: "none",
				stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round",
				className: props && props.className, "aria-hidden": "true",
			},
				react.createElement("rect", { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
				react.createElement("path", { d: "M9 4v16" }),
				react.createElement("path", { d: "M15 4v16" }),
				react.createElement("path", { d: "M3 10h18" }));
		}

		function getJson(url, timeoutMs, externalSignal) {
			if (typeof fetch !== "function") {
				return Promise.reject(new Error("fetch 不可用"));
			}
			let timer = null;
			const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
			let timedOut = false;
			if (ctrl && timeoutMs > 0) {
				timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch { /* noop */ } }, timeoutMs);
			}
			// L-1：外部（组件卸载 / 手动刷新抢占）中止信号联动到本次请求。
			let onExternalAbort = null;
			if (ctrl && externalSignal && typeof externalSignal.addEventListener === "function") {
				onExternalAbort = () => { try { ctrl.abort(); } catch { /* noop */ } };
				if (externalSignal.aborted) { onExternalAbort(); }
				else { externalSignal.addEventListener("abort", onExternalAbort); }
			}
			const detach = () => {
				if (timer) { clearTimeout(timer); timer = null; }
				if (onExternalAbort && externalSignal && typeof externalSignal.removeEventListener === "function") {
					try { externalSignal.removeEventListener("abort", onExternalAbort); } catch { /* noop */ }
					onExternalAbort = null;
				}
			};
			return fetch(url, {
				method: "GET",
				credentials: "same-origin",
				signal: ctrl ? ctrl.signal : undefined,
			}).then((r) => {
				detach();
				if (!r.ok) {
					return r.text().then((txt) => {
						throw new Error("HTTP " + r.status + (txt ? "：" + txt.slice(0, 120) : ""));
					});
				}
				return r.json();
			}, (err) => {
				detach();
				// 超时中止转成可读错误；外部主动中止保留 AbortError 供调用方忽略。
				if (timedOut) { throw new Error("请求超时（" + Math.round(timeoutMs / 1000) + "s）"); }
				throw err;
			});
		}

		function getText(url, timeoutMs, externalSignal) {
			if (typeof fetch !== "function") { return Promise.reject(new Error("fetch 不可用")); }
			const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
			let timer = null;
			if (ctrl && timeoutMs > 0) { timer = setTimeout(() => { try { ctrl.abort(); } catch { /* noop */ } }, timeoutMs); }
			let onAbort = null;
			if (ctrl && externalSignal && typeof externalSignal.addEventListener === "function") {
				onAbort = () => { try { ctrl.abort(); } catch { /* noop */ } };
				if (externalSignal.aborted) { onAbort(); } else { externalSignal.addEventListener("abort", onAbort); }
			}
			return fetch(url, { method: "GET", credentials: "same-origin", signal: ctrl ? ctrl.signal : undefined }).then((r) => r.text().then((txt) => {
				if (timer) { clearTimeout(timer); }
				if (onAbort && externalSignal) { try { externalSignal.removeEventListener("abort", onAbort); } catch { /* noop */ } }
				if (!r.ok) {
					let msg = txt;
					try { const j = JSON.parse(txt); if (j && j.error) { msg = String(j.error); } } catch { /* 非 JSON */ }
					throw new Error("HTTP " + r.status + (msg ? "：" + String(msg).slice(0, 160) : ""));
				}
				return txt;
			}));
		}

		function reportUrlOf(planId, taskId) {
			return API_SUPERVISOR_REPORT + "?planId=" + encodeURIComponent(String(planId || "")) + "&taskId=" + encodeURIComponent(String(taskId || ""));
		}

		function postJson(url, body, timeoutMs) {
			const f = typeof fetch === "function" ? fetch : null;
			if (!f) { return Promise.reject(new Error("fetch 不可用")); }
			const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
			const timer = setTimeout(() => { if (ctrl) { try { ctrl.abort(); } catch { /* noop */ } } }, timeoutMs || 10000);
			return Promise.resolve()
				.then(() => f(url, {
					method: "POST",
					headers: { "Content-Type": "application/json", Accept: "application/json" },
					body: JSON.stringify(body || {}),
					signal: ctrl ? ctrl.signal : undefined,
				}))
				.then((r) => r.json().catch(() => ({})).then((j) => {
					if (!r.ok) { throw new Error((j && j.error) || ("HTTP " + r.status)); }
					return j;
				}))
				.finally(() => { clearTimeout(timer); });
		}

		function install(ctx, shell) {
			const noteFail = (tag, err) => {
				try { console.warn("[vssaros] 总管任务看板注册失败（" + tag + "）：" + String((err && err.message) || err)); } catch { /* noop */ }
				return null;
			};

			const openSessionById = (sid) => {
				const id = String(sid || "").trim();
				if (!id) { return false; }
				try {
					const fn = typeof window !== "undefined" ? window.__vssarosOpenSessionById : null;
					if (typeof fn === "function" && fn(id) !== false) { return true; }
				} catch { /* fallback below */ }
				try {
					if (ctx && ctx.uiWorkspace && typeof ctx.uiWorkspace.openSession === "function") { void ctx.uiWorkspace.openSession(id); return true; }
				} catch { /* fallback below */ }
				try {
					const svc = ctx && ctx.sessions;
					if (svc && typeof svc.openSession === "function") { void svc.openSession(id); return true; }
				} catch { /* fallback below */ }
				try {
					if (shell && typeof shell.openSession === "function") { void shell.openSession(id); return true; }
				} catch { /* noop */ }
				return false;
			};

			const openBotSession = (worker) => {
				if (!worker) { return false; }
				try {
					const fn = typeof window !== "undefined" ? window.__vssarosOpenBotSession : null;
					if (typeof fn === "function" && fn(worker.raw || worker) !== false) { return true; }
				} catch { /* fallback below */ }
				if (worker.currentTaskSessionId) {
					return openSessionById(worker.currentTaskSessionId);
				}
				return false;
			};

			const openRight = () => {
				const sr = ctx && ctx.sidebarRight;
				if (!sr || typeof sr.openTab !== "function") { return false; }
				try { sr.openTab(TAB_KIND); } catch { return false; }
				const expand = typeof document !== "undefined" ? document.querySelector("[data-sidebar-right-expand]") : null;
				if (expand && typeof expand.click === "function") {
					try { expand.click(); } catch { /* noop */ }
				}
				return true;
			};

			const closeRight = () => {
				const sr = ctx && ctx.sidebarRight;
				if (!sr || typeof sr.close !== "function") { return false; }
				let tabId = "";
				try {
					const active = typeof sr.active === "function" ? sr.active() : null;
					tabId = active && active.id ? String(active.id) : "";
				} catch { /* noop */ }
				if (!tabId) { return false; }
				try { sr.close(tabId); return true; } catch { return false; }
			};

			function SupervisorBoardPane() {
				const [data, setData] = react.useState({
					status: "loading",
					plans: [],
					workers: [],
					overview: null,
					recentEvents: [],
					error: "",
					lastSyncedAt: 0,
				});
				const [refreshing, setRefreshing] = react.useState(false);
				const [view, setView] = react.useState("table");
				const [expandedIds, setExpandedIds] = react.useState({});
				const [notice, setNotice] = react.useState("");
				// P1-3 / P1-4：人工干预二次确认态与审计动态折叠态（顶层 Hooks，零 React #310）
				const [confirmAction, setConfirmAction] = react.useState(null);
				const [actionBusy, setActionBusy] = react.useState(false);
				const [eventsExpanded, setEventsExpanded] = react.useState(false);
				const mountedRef = react.useRef(true);
				// L-1 + M-3：并发保护 —— 在途期间若收到 SSE 事件置 pendingRefetchRef，待当前请求结束后立即补拉。
				const inFlightRef = react.useRef(null);
				const pendingRefetchRef = react.useRef(false);
				// 实时同步：活跃任务 2s 高频轮询 / 空闲 5s 兜底 + SSE 事件驱动即时刷新
				const [syncInfo, setSyncInfo] = react.useState({ hasActiveWork: false, revision: 0, live: false });
				const activeRef = react.useRef(false);
				const pollTimerRef = react.useRef(null);
				const fetchBoardRef = react.useRef(null);
				// 「📄 查看报告」受控预览弹窗
				const [reportPreview, setReportPreview] = react.useState(null);
				const reportAbortRef = react.useRef(null);

				const fetchBoard = react.useCallback((manual, fromEvent) => {
					const current = inFlightRef.current;
					if (current && !manual) {
						if (fromEvent) { pendingRefetchRef.current = true; }
						return Promise.resolve(false);
					}
					if (current && manual) { try { current.abort(); } catch { /* noop */ } }
					const ctrl = typeof AbortController !== "undefined" ? new AbortController() : { signal: undefined, abort: () => {} };
					inFlightRef.current = ctrl;
					if (manual) { setRefreshing(true); }
					const drainPending = () => {
						if (pendingRefetchRef.current && mountedRef.current && !inFlightRef.current) {
							pendingRefetchRef.current = false;
							const fn = fetchBoardRef.current;
							if (typeof fn === "function") { void fn(false, false); }
						}
					};
					return getJson(API_SUPERVISOR, 8000, ctrl.signal).then(
						(j) => {
							if (inFlightRef.current === ctrl) { inFlightRef.current = null; }
							if (!mountedRef.current || (ctrl.signal && ctrl.signal.aborted)) { return; }
							setData({
								status: "ready",
								plans: Array.isArray(j && j.plans) ? j.plans : [],
								workers: Array.isArray(j && j.workers) ? j.workers : [],
								overview: (j && j.overview) || null,
								recentEvents: Array.isArray(j && j.recentEvents) ? j.recentEvents : [],
								error: "",
								lastSyncedAt: Date.now(),
							});
							const plansArr = Array.isArray(j && j.plans) ? j.plans : [];
							const active = (j && typeof j.hasActiveWork === "boolean") ? j.hasActiveWork : plansArr.some((p) => planHasActiveTasks(p) && p && p.status !== "completed" && p.status !== "cancelled");
							activeRef.current = !!active;
							setSyncInfo((prev) => Object.assign({}, prev, { hasActiveWork: !!active, revision: Number(j && j.revision) || prev.revision }));
							if (manual) { setRefreshing(false); }
							drainPending();
						},
						(err) => {
							const aborted = !!(err && (err.name === "AbortError" || err.code === 20));
							if (inFlightRef.current === ctrl) { inFlightRef.current = null; }
							// 被抢占 / 卸载中止：忽略，不覆盖界面状态。
							if (aborted || !mountedRef.current) { return; }
							setData((prev) => Object.assign({}, prev, {
								status: prev.plans.length ? "ready" : "error",
								error: String((err && err.message) || err || "加载失败"),
							}));
							if (manual) { setRefreshing(false); }
							drainPending();
						},
					);
				}, []);

				fetchBoardRef.current = fetchBoard;

				react.useEffect(() => {
					mountedRef.current = true;
					const schedule = () => {
						if (!mountedRef.current) { return; }
						if (pollTimerRef.current) { clearTimeout(pollTimerRef.current); }
						pollTimerRef.current = setTimeout(() => {
							pollTimerRef.current = null;
							if (!mountedRef.current) { return; }
							Promise.resolve(fetchBoard(false)).then(schedule, schedule);
						}, activeRef.current ? POLL_ACTIVE_MS : POLL_MS);
					};
					Promise.resolve(fetchBoard(false)).then(schedule, schedule);
					// SSE：后端每次状态跃迁推送 supervisor-changed，立即拉取最新看板（失败/不支持时静默回落轮询）
					let es = null;
					const ES = typeof window !== "undefined" ? window.EventSource : (typeof EventSource !== "undefined" ? EventSource : null);
					if (typeof ES === "function") {
						try {
							es = new ES(API_SUPERVISOR_EVENTS);
							const onChanged = () => {
								if (!mountedRef.current) { return; }
								const fn = fetchBoardRef.current;
								if (typeof fn === "function") { void fn(false, true); }
							};
							if (typeof es.addEventListener === "function") {
								es.addEventListener("supervisor-changed", onChanged);
								es.addEventListener("ready", () => { if (mountedRef.current) { setSyncInfo((prev) => Object.assign({}, prev, { live: true })); } });
								es.addEventListener("error", () => { if (mountedRef.current) { setSyncInfo((prev) => (prev.live ? Object.assign({}, prev, { live: false }) : prev)); } });
							}
						} catch { es = null; }
					}
					return () => {
						mountedRef.current = false;
						if (pollTimerRef.current) { clearTimeout(pollTimerRef.current); pollTimerRef.current = null; }
						if (es) { try { es.close(); } catch { /* noop */ } }
						const pending = inFlightRef.current;
						inFlightRef.current = null;
						if (pending) { try { pending.abort(); } catch { /* noop */ } }
						const rp = reportAbortRef.current;
						reportAbortRef.current = null;
						if (rp) { try { rp.abort(); } catch { /* noop */ } }
					};
				}, [fetchBoard]);

				// M-4 / L-3：直接以受控端点 URL 加载 sandbox="" iframe，使服务端 CSP 响应头真实生效并阻断脚本与被动外链。
				const openReportPreview = (plan, task, e) => {
					if (e) { try { e.stopPropagation(); } catch { /* noop */ } }
					const url = reportUrlOf(plan.id, task.id);
					// N-3：保留 iframe src 指向受控端点（CSP 生效），打开前先 GET 预检状态；404/403 等失败时显示友好错误而非 JSON 错误体。
					const prevCtrl = reportAbortRef.current;
					reportAbortRef.current = null;
					if (prevCtrl) { try { prevCtrl.abort(); } catch { /* noop */ } }
					const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
					reportAbortRef.current = ctrl;
					const base = { planId: plan.id, taskId: task.id, title: String(task.title || task.id), reportPath: String(task.reportPath || ""), url, error: "", copied: false };
					setReportPreview(Object.assign({}, base, { status: "loading" }));
					if (typeof fetch !== "function") { setReportPreview(Object.assign({}, base, { status: "ready" })); return; }
					fetch(url, { method: "GET", credentials: "same-origin", cache: "no-store", signal: ctrl ? ctrl.signal : undefined }).then(
						(r) => {
							if (!mountedRef.current || reportAbortRef.current !== ctrl || (ctrl && ctrl.signal && ctrl.signal.aborted)) { return; }
							if (r && r.ok) { setReportPreview((cur) => (cur && cur.url === url ? Object.assign({}, cur, { status: "ready", error: "" }) : cur)); return; }
							const code = r ? Number(r.status) : 0;
							const msg = code === 404 ? "报告文件不存在或尚未生成（HTTP 404），可能已被移动或清理。"
								: code === 403 ? "报告访问被拒绝（HTTP 403），报告路径未通过受控目录安全校验。"
								: code === 400 ? "报告请求参数非法（HTTP 400）。"
								: "服务端返回 HTTP " + code + "。";
							setReportPreview((cur) => (cur && cur.url === url ? Object.assign({}, cur, { status: "error", error: msg }) : cur));
						},
						(err) => {
							if (!mountedRef.current || reportAbortRef.current !== ctrl || (err && err.name === "AbortError")) { return; }
							setReportPreview((cur) => (cur && cur.url === url ? Object.assign({}, cur, { status: "error", error: "无法连接报告服务：" + String((err && err.message) || err) }) : cur));
						},
					);
				};

				const requestConfirmAction = (kind, planId, taskId, label, e) => {
					if (e) { try { e.stopPropagation(); } catch { /* noop */ } }
					setConfirmAction({ kind, planId, taskId: taskId || null, label });
				};

				const executeConfirmAction = (e) => {
					if (e) { try { e.stopPropagation(); } catch { /* noop */ } }
					if (!confirmAction || actionBusy) { return; }
					const act = confirmAction;
					setActionBusy(true);
					const payload = { action: act.kind, planId: act.planId };
					if (act.taskId) { payload.taskId = act.taskId; }
					postJson(API_SUPERVISOR, payload, 10000).then(
						() => {
							if (!mountedRef.current) { return; }
							setConfirmAction(null);
							setActionBusy(false);
							setNotice("已执行：" + act.label);
							void fetchBoard(true);
						},
						(err) => {
							if (!mountedRef.current) { return; }
							setActionBusy(false);
							setNotice("操作失败：" + String((err && err.message) || err || "未知错误"));
						},
					);
				};

				const closeReportPreview = () => {
					const rp = reportAbortRef.current;
					reportAbortRef.current = null;
					if (rp) { try { rp.abort(); } catch { /* noop */ } }
					setReportPreview(null);
				};

				const copyReportPath = () => {
					const path = reportPreview && reportPreview.reportPath;
					if (!path) { return; }
					const done = () => { if (mountedRef.current) { setReportPreview((cur) => (cur ? Object.assign({}, cur, { copied: true }) : cur)); } };
					try {
						const nav = typeof navigator !== "undefined" ? navigator : null;
						if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") { nav.clipboard.writeText(path).then(done, () => {}); return; }
					} catch { /* noop */ }
				};

				const kpis = react.useMemo(() => computeBoardKpis(data.plans), [data.plans]);
				const workerRows = react.useMemo(() => buildWorkerMatrix(data.workers, data.plans), [data.workers, data.plans]);
				const groupedByBot = react.useMemo(() => groupPlansByBot(data.plans, data.workers), [data.plans, data.workers]);
				const activeReviewPlans = react.useMemo(() => (data.plans || []).filter((p) => {
					const b = classifyPlanStatus(p);
					return b === "in_progress" || b === "review";
				}), [data.plans]);

				const toggleExpand = (planId) => {
					setExpandedIds((prev) => Object.assign({}, prev, { [planId]: !prev[planId] }));
				};

				const handleJumpSession = (sid, e) => {
					if (e) { try { e.stopPropagation(); } catch { /* noop */ } }
					const ok = openSessionById(sid);
					if (!ok) { setNotice("暂无法跳转至会话 " + sid); }
				};

				const handleJumpWorker = (w) => {
					const ok = openBotSession(w);
					if (!ok) { setNotice("暂无法切换至 " + w.name + " 的会话，请先从左侧栏 Bots 页签打开"); }
					else { setNotice(""); }
				};

			function renderReportPreview() {
				const rp = reportPreview;
				const btnStyle = {
					padding: "3px 9px", borderRadius: "6px", fontSize: "11px", cursor: "pointer",
					border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))",
					background: "var(--dsw-alias-bg-module-platform, transparent)", color: "inherit",
				};
				return react.createElement("div", {
					"data-vssaros-supervisor-report-modal": rp.planId + "/" + rp.taskId,
					role: "dialog",
					"aria-modal": "true",
					"aria-label": "子任务完结报告预览",
					style: {
						position: "absolute", inset: 0, zIndex: 30, display: "flex", flexDirection: "column",
						background: "rgba(0, 0, 0, 0.45)", padding: "10px",
					},
					onClick: (e) => { if (e && e.target === e.currentTarget) { closeReportPreview(); } },
				}, react.createElement("div", {
					style: {
						flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column", borderRadius: "10px", overflow: "hidden",
						background: "var(--dsw-alias-bg-module-platform, Canvas)", color: "var(--dsw-alias-label-primary, inherit)",
						border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3))",
					},
				},
					react.createElement("div", {
						style: {
							display: "flex", alignItems: "center", gap: "6px", padding: "7px 10px", flex: "none", flexWrap: "wrap",
							borderBottom: "1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.25))",
						},
					},
						react.createElement("span", { style: { flex: "1 1 auto", fontWeight: 600, fontSize: "12.5px", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "📄 完结报告 · " + rp.title),
						react.createElement("button", {
							type: "button", "data-vssaros-supervisor-report-copy": "1", onClick: copyReportPath, style: btnStyle,
							title: rp.reportPath,
						}, rp.copied ? "已复制路径" : "复制报告路径"),
						react.createElement("a", {
							"data-vssaros-supervisor-report-newwin": "1", href: rp.url, target: "_blank", rel: "noopener noreferrer",
							style: Object.assign({}, btnStyle, { textDecoration: "none" }),
						}, "新窗口打开"),
						react.createElement("button", {
							type: "button", "data-vssaros-supervisor-report-close": "1", onClick: closeReportPreview,
							"aria-label": "关闭报告预览", style: btnStyle,
						}, "✕")),
					rp.reportPath ? react.createElement("div", {
						"data-vssaros-supervisor-report-path": "1",
						style: { padding: "4px 10px", fontSize: "10.5px", opacity: 0.75, flex: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
						title: rp.reportPath,
					}, rp.reportPath) : null,
					rp.status === "loading" ? react.createElement("div", { style: { padding: "16px", fontSize: "12px", textAlign: "center", opacity: 0.75 } }, "正在加载报告…") : null,
					rp.status === "error" ? react.createElement("div", {
						"data-vssaros-supervisor-report-error": "1", role: "alert",
						style: { margin: "10px", padding: "8px 10px", borderRadius: "6px", fontSize: "11.5px", background: "rgba(239, 68, 68, 0.14)", color: "#dc2626" },
					}, "报告加载失败：" + rp.error) : null,
					rp.status === "ready" ? react.createElement("iframe", {
						"data-vssaros-supervisor-report-frame": "1",
						title: "子任务完结报告",
						sandbox: "",
						referrerPolicy: "no-referrer",
						src: rp.url,
						style: { flex: "1 1 auto", minHeight: "240px", width: "100%", border: 0, background: "var(--dsw-alias-bg-module-platform, Canvas)" },
					}) : null));
			}


				const renderSubtasks = (plan) => {
					const tasks = Array.isArray(plan && plan.tasks) ? plan.tasks : [];
					return react.createElement("div", {
						"data-vssaros-supervisor-plan-details": plan.id,
						style: {
							marginTop: "8px",
							paddingTop: "8px",
							borderTop: "1px dashed var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3))",
							display: "flex",
							flexDirection: "column",
							gap: "6px",
						},
					},
						plan.goal ? react.createElement("div", {
							style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.85 },
						}, "目标：" + plan.goal) : null,
						plan.summary ? react.createElement("div", {
							style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.9 },
						}, "汇总：" + plan.summary) : null,
						!tasks.length ? react.createElement("div", {
							style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #81858c)" },
						}, "该计划尚未拆分子任务") : tasks.map((t) => {
							const tm = TASK_STATUS_META[t.status] || TASK_STATUS_META.pending;
							const deps = Array.isArray(t.dependsOn) ? t.dependsOn : [];
							return react.createElement("div", {
								key: t.id,
								"data-vssaros-supervisor-subtask": t.id,
								style: {
									padding: "6px 8px",
									borderRadius: "6px",
									border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22))",
									background: "var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.06))",
									display: "flex",
									flexDirection: "column",
									gap: "4px",
								},
							},
								react.createElement("div", {
									style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
								},
									react.createElement("span", {
										style: { fontSize: "12px", fontWeight: 500, flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
										title: t.title,
									}, t.title),
									react.createElement("span", {
										style: {
											fontSize: "10px", padding: "1px 6px", borderRadius: "999px", flex: "none",
											background: tm.bg, color: tm.color, fontWeight: 600,
										},
									}, tm.label),
									t.readyToDispatch ? react.createElement("span", {
										"data-vssaros-supervisor-subtask-ready": t.id,
										style: { fontSize: "10px", padding: "1px 6px", borderRadius: "999px", flex: "none", background: "rgba(16, 185, 129, 0.16)", color: "#059669", fontWeight: 600 },
									}, "可派发") : null,
									t.blockedByDependency ? react.createElement("span", {
										"data-vssaros-supervisor-subtask-blocked-dep": t.id,
										style: { fontSize: "10px", padding: "1px 6px", borderRadius: "999px", flex: "none", background: "rgba(239, 68, 68, 0.14)", color: "#dc2626", fontWeight: 600 },
									}, "前置阻塞") : null,
									t.stalled ? react.createElement("span", {
										"data-vssaros-supervisor-subtask-stalled": t.id,
										style: { fontSize: "10px", padding: "1px 6px", borderRadius: "999px", flex: "none", background: "rgba(245, 158, 11, 0.18)", color: "#d97706", fontWeight: 600 },
									}, "疑似停滞" + (t.stalledDurationMs > 0 ? " " + Math.max(1, Math.round(t.stalledDurationMs / 60000)) + "m" : "")) : null,
									t.sessionId ? react.createElement("button", {
										type: "button",
										"data-vssaros-supervisor-task-jump": t.sessionId,
										onClick: (e) => handleJumpSession(t.sessionId, e),
										style: {
											fontSize: "10px", padding: "1px 6px", borderRadius: "4px", flex: "none",
											border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))",
											background: "transparent", color: "inherit", cursor: "pointer",
										},
									}, "会话") : null),
								react.createElement("div", {
									style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #81858c)" },
								},
									react.createElement("span", null, "执行：" + (t.botName || t.botId || "未分配")),
									deps.length ? react.createElement("span", {
										"data-vssaros-supervisor-subtask-deps": deps.join(","),
									}, "依赖：" + deps.join(", ")) : null,
									react.createElement("span", {
										"data-vssaros-supervisor-subtask-progress": t.id,
										style: { fontVariantNumeric: "tabular-nums" },
									}, "进度 " + taskProgressOf(t) + "%"),
									taskHasReport(t) ? react.createElement("button", {
										type: "button",
										"data-vssaros-supervisor-report-open": plan.id + "/" + t.id,
										title: t.reportPath ? "查看离线完结报告：" + t.reportPath : "查看离线完结报告",
										onClick: (e) => openReportPreview(plan, t, e),
										style: {
											fontSize: "10.5px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer",
											border: "1px solid var(--dsw-alias-brand-primary, #3b82f6)",
											background: "rgba(59, 130, 246, 0.12)", color: "inherit",
										},
									}, "📄 查看报告") : (t.status === "done" ? react.createElement("span", {
										"data-vssaros-supervisor-report-pending": t.id,
									}, "报告生成中…") : null)),
								react.createElement("div", {
									"data-vssaros-supervisor-subtask-bar": t.id,
									style: { height: "3px", borderRadius: "999px", background: "rgba(128, 128, 128, 0.22)", overflow: "hidden" },
								}, react.createElement("div", {
									style: {
										width: taskProgressOf(t) + "%", height: "100%", borderRadius: "999px",
										background: t.status === "done" ? "#059669" : (t.status === "failed" || t.status === "blocked" ? "#dc2626" : "#3b82f6"),
									},
								})),
								t.stageNote ? react.createElement("div", {
									"data-vssaros-supervisor-subtask-stage": t.id,
									style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.9 },
								}, "阶段：" + String(t.stageNote)) : null,
								t.error ? react.createElement("div", {
									style: { fontSize: "11px", color: "#dc2626" },
								}, "错误：" + t.error) : null,
								!t.error && t.warning ? react.createElement("div", {
									style: { fontSize: "11px", color: "#d97706" },
								}, "提示：" + t.warning) : null,
								t.result ? react.createElement("div", {
									style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.85, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
									title: t.result,
								}, "结果：" + t.result) : null,
								(t.status === "running" || t.status === "pending" || t.status === "blocked" || t.status === "failed" || (t.retryCount || 0) > 0) ? react.createElement("div", {
									style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginTop: "2px" },
								},
									(t.retryCount || 0) > 0 ? react.createElement("span", {
										"data-vssaros-supervisor-subtask-retry-count": t.id,
										style: { fontSize: "10px", opacity: 0.75 },
									}, "重试 " + t.retryCount + "/" + (Number.isInteger(t.maxRetries) ? t.maxRetries : 2)) : null,
									(t.status === "failed" || t.status === "blocked") ? react.createElement("button", {
										type: "button",
										"data-vssaros-supervisor-task-retry": t.id,
										disabled: (t.retryCount || 0) >= (Number.isInteger(t.maxRetries) ? t.maxRetries : 2),
										onClick: (e) => requestConfirmAction("retry-task", plan.id, t.id, "重试子任务「" + t.title + "」", e),
										style: { fontSize: "10px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer", border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))", background: "transparent", color: "inherit" },
									}, "↻ 重试") : null,
									(t.status === "running" || t.status === "pending" || t.status === "blocked") ? react.createElement("button", {
										type: "button",
										"data-vssaros-supervisor-task-cancel": t.id,
										onClick: (e) => requestConfirmAction("cancel-task", plan.id, t.id, "取消子任务「" + t.title + "」", e),
										style: { fontSize: "10px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer", border: "1px solid rgba(239, 68, 68, 0.4)", background: "transparent", color: "#dc2626" },
									}, "取消任务") : null) : null,
								(confirmAction && confirmAction.planId === plan.id && confirmAction.taskId === t.id) ? react.createElement("div", {
									"data-vssaros-supervisor-confirm-bar": "1",
									style: { display: "flex", alignItems: "center", gap: "6px", padding: "4px 6px", borderRadius: "5px", background: "rgba(245, 158, 11, 0.14)", fontSize: "11px" },
								},
									react.createElement("span", { style: { flex: "1 1 auto" } }, "确认" + confirmAction.label + "？"),
									react.createElement("button", {
										type: "button", "data-vssaros-supervisor-confirm-yes": "1", disabled: actionBusy, onClick: executeConfirmAction,
										style: { fontSize: "10.5px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer", border: "1px solid rgba(239, 68, 68, 0.5)", background: "rgba(239, 68, 68, 0.15)", color: "#dc2626", fontWeight: 600 },
									}, actionBusy ? "处理中…" : "确认"),
									react.createElement("button", {
										type: "button", "data-vssaros-supervisor-confirm-no": "1", disabled: actionBusy, onClick: (e) => { if (e) { e.stopPropagation(); } setConfirmAction(null); },
										style: { fontSize: "10.5px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer", border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))", background: "transparent", color: "inherit" },
									}, "放弃")) : null);
						}),
						(plan.status === "planning" || plan.status === "running") ? react.createElement("div", {
							style: { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "6px", marginTop: "2px" },
						},
							react.createElement("button", {
								type: "button",
								"data-vssaros-supervisor-plan-cancel": plan.id,
								onClick: (e) => requestConfirmAction("cancel-plan", plan.id, null, "终止计划「" + plan.title + "」", e),
								style: { fontSize: "10.5px", padding: "2px 8px", borderRadius: "4px", cursor: "pointer", border: "1px solid rgba(239, 68, 68, 0.45)", background: "transparent", color: "#dc2626" },
							}, "终止计划")) : null,
						(confirmAction && confirmAction.planId === plan.id && !confirmAction.taskId) ? react.createElement("div", {
							"data-vssaros-supervisor-confirm-bar": "1",
							style: { display: "flex", alignItems: "center", gap: "6px", padding: "5px 7px", borderRadius: "5px", background: "rgba(245, 158, 11, 0.14)", fontSize: "11px" },
						},
							react.createElement("span", { style: { flex: "1 1 auto" } }, "确认" + confirmAction.label + "？"),
							react.createElement("button", {
								type: "button", "data-vssaros-supervisor-confirm-yes": "1", disabled: actionBusy, onClick: executeConfirmAction,
								style: { fontSize: "10.5px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer", border: "1px solid rgba(239, 68, 68, 0.5)", background: "rgba(239, 68, 68, 0.15)", color: "#dc2626", fontWeight: 600 },
							}, actionBusy ? "处理中…" : "确认"),
							react.createElement("button", {
								type: "button", "data-vssaros-supervisor-confirm-no": "1", disabled: actionBusy, onClick: (e) => { if (e) { e.stopPropagation(); } setConfirmAction(null); },
								style: { fontSize: "10.5px", padding: "1px 7px", borderRadius: "4px", cursor: "pointer", border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))", background: "transparent", color: "inherit" },
							}, "放弃")) : null);
				};

				const renderPlanCard = (plan, compact) => {
					const badge = planBadgeOf(plan);
					const prog = planProgressOf(plan);
					const owner = primaryBotOf(plan, data.workers);
					const progressText = currentProgressTextOf(plan);
					const expanded = !!expandedIds[plan.id];
					return react.createElement("div", {
						key: plan.id,
						"data-vssaros-supervisor-plan": plan.id,
						"data-vssaros-supervisor-plan-expanded": expanded ? "1" : "0",
						style: {
							padding: compact ? "8px 9px" : "9px 10px",
							borderRadius: "8px",
							border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))",
							background: "var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.06))",
						},
					},
						react.createElement("div", {
							role: "button",
							tabIndex: 0,
							"data-vssaros-supervisor-plan-toggle": plan.id,
							onClick: () => toggleExpand(plan.id),
							onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleExpand(plan.id); } },
							style: { cursor: "pointer", display: "flex", flexDirection: "column", gap: "6px" },
						},
							react.createElement("div", {
								style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
							},
								react.createElement("span", {
									style: { fontSize: "12.5px", fontWeight: 600, flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
									title: plan.title,
								}, (expanded ? "▾ " : "▸ ") + String(plan.title || plan.id)),
								react.createElement("span", {
									style: {
										fontSize: "10.5px", padding: "1px 7px", borderRadius: "999px", flex: "none",
										background: badge.bg, color: badge.color, fontWeight: 600,
									},
								}, badge.label)),
							react.createElement("div", {
								style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", fontSize: "11px", color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.85 },
							},
								react.createElement("span", {
									style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
								}, "🤖 " + owner.name + (owner.extraCount > 0 ? " 等 " + (owner.extraCount + 1) + " 个" : "")),
								react.createElement("span", { style: { flex: "none", fontVariantNumeric: "tabular-nums" } },
									prog.done + "/" + prog.total + " · " + prog.percent + "%")),
							react.createElement("div", {
								style: {
									height: "5px",
									borderRadius: "999px",
									background: "rgba(128, 128, 128, 0.22)",
									overflow: "hidden",
								},
							},
								react.createElement("div", {
									style: {
										width: Math.max(0, Math.min(100, prog.percent)) + "%",
										height: "100%",
										borderRadius: "999px",
										background: prog.failed > 0 ? "#dc2626" : (prog.percent >= 100 ? "#059669" : "#3b82f6"),
									},
								})),
							react.createElement("div", {
								style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #81858c)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
								title: progressText,
							}, progressText)),
						expanded ? renderSubtasks(plan) : null);
				};

				const renderTaskListBody = () => {
					const plans = data.plans || [];
					if (data.status === "loading" && !plans.length) {
						return react.createElement("div", {
							style: { padding: "14px 8px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #81858c)", textAlign: "center" },
						}, "正在同步总管任务数据…");
					}
					// L-2：首次拉取失败且尚无有效数据 ⇒ 明确错误态 + 重试，不误显示「暂无总管协调计划」。
					if (!plans.length && data.error && !data.lastSyncedAt) {
						return react.createElement("div", {
							"data-vssaros-supervisor-board-load-error": "1",
							role: "alert",
							style: {
								padding: "14px 10px", fontSize: "12px", borderRadius: "8px", textAlign: "center",
								border: "1px solid rgba(239, 68, 68, 0.45)", background: "rgba(239, 68, 68, 0.10)",
								display: "flex", flexDirection: "column", alignItems: "center", gap: "8px",
							},
						},
							react.createElement("div", { style: { color: "#dc2626", fontWeight: 600 } }, "总管任务数据加载失败"),
							react.createElement("div", { style: { color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.85 } }, String(data.error)),
							react.createElement("button", {
								type: "button",
								"data-vssaros-supervisor-board-retry": "1",
								disabled: refreshing,
								onClick: () => { void fetchBoard(true); },
								style: {
									padding: "3px 12px", borderRadius: "6px", fontSize: "11.5px", cursor: refreshing ? "wait" : "pointer",
									border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))",
									background: "var(--dsw-alias-bg-module-platform, transparent)", color: "inherit",
								},
							}, refreshing ? "重试中…" : "↻ 重试"));
					}
					if (!plans.length) {
						return react.createElement("div", {
							"data-vssaros-supervisor-empty": "1",
							style: {
								padding: "16px 10px", fontSize: "12px", borderRadius: "8px", textAlign: "center",
								border: "1px dashed var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.3))",
								color: "var(--dsw-alias-label-tertiary, #81858c)",
							},
						}, "暂无总管协调计划 —— 在主管 Bot 会话中提出复杂任务，主管将自动拆解并同步至此看板。");
					}
					if (view === "table") {
						return react.createElement("div", {
							"data-vssaros-supervisor-view": "table",
							style: { display: "flex", flexDirection: "column", gap: "8px" },
						}, plans.map((p) => renderPlanCard(p, false)));
					}
					if (view === "kanban") {
						const columns = [
							{ key: "in_progress", title: "🚀 进行中", items: plans.filter((p) => classifyPlanStatus(p) === "in_progress") },
							{ key: "review", title: "🔍 待复核", items: plans.filter((p) => classifyPlanStatus(p) === "review") },
							{ key: "completed", title: "✅ 已完成", items: plans.filter((p) => classifyPlanStatus(p) === "completed") },
						];
						const cancelledItems = plans.filter((p) => classifyPlanStatus(p) === "cancelled");
						if (cancelledItems.length) {
							columns.push({ key: "cancelled", title: "⛔ 已取消", items: cancelledItems });
						}
						return react.createElement("div", {
							"data-vssaros-supervisor-view": "kanban",
							style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "8px" },
						}, columns.map((col) => react.createElement("div", {
							key: col.key,
							"data-vssaros-supervisor-kanban-col": col.key,
							style: {
								padding: "8px",
								borderRadius: "8px",
								border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.22))",
								background: "var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.04))",
								display: "flex",
								flexDirection: "column",
								gap: "6px",
							},
						},
							react.createElement("div", {
								style: { display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11.5px", fontWeight: 600 },
							},
								react.createElement("span", null, col.title),
								react.createElement("span", { style: { opacity: 0.7 } }, String(col.items.length))),
							col.items.length
								? col.items.map((p) => renderPlanCard(p, true))
								: react.createElement("div", { style: { fontSize: "11px", opacity: 0.55, padding: "6px 2px" } }, "暂无任务"))));
					}
					if (view === "by_bot") {
						return react.createElement("div", {
							"data-vssaros-supervisor-view": "by_bot",
							style: { display: "flex", flexDirection: "column", gap: "10px" },
						}, groupedByBot.map((g) => react.createElement("div", {
							key: g.botKey,
							"data-vssaros-supervisor-bot-group": g.botKey,
							style: { display: "flex", flexDirection: "column", gap: "6px" },
						},
							react.createElement("div", {
								style: { display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11.5px", fontWeight: 600, padding: "2px 2px" },
							},
								react.createElement("span", null, "🤖 " + g.botName),
								react.createElement("span", { style: { opacity: 0.7 } }, g.plans.length + " 项")),
							g.plans.map((p) => renderPlanCard(p, true)))));
					}
					// active_review
					return react.createElement("div", {
						"data-vssaros-supervisor-view": "active_review",
						style: { display: "flex", flexDirection: "column", gap: "8px" },
					}, activeReviewPlans.length
						? activeReviewPlans.map((p) => renderPlanCard(p, false))
						: react.createElement("div", {
							style: { padding: "12px 8px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #81858c)", textAlign: "center" },
						}, "当前没有进行中或待复核的任务"));
				};

				const kpiCards = [
					{ key: "total", icon: "📋", label: "总任务数", value: kpis.total, bg: "rgba(59, 130, 246, 0.14)", border: "rgba(59, 130, 246, 0.34)", accent: "#2563eb" },
					{ key: "in_progress", icon: "🚀", label: "进行中", value: kpis.inProgress, bg: "rgba(245, 158, 11, 0.15)", border: "rgba(245, 158, 11, 0.38)", accent: "#d97706" },
					{ key: "review", icon: "🔍", label: "待复核", value: kpis.review, bg: "rgba(139, 92, 246, 0.15)", border: "rgba(139, 92, 246, 0.38)", accent: "#7c3aed" },
					{ key: "completed", icon: "✅", label: "已完成", value: kpis.completed, bg: "rgba(16, 185, 129, 0.15)", border: "rgba(16, 185, 129, 0.38)", accent: "#059669" },
				];

				const header = react.createElement("div", {
					"data-vssaros-supervisor-board-header": "1",
					style: {
						display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", flex: "none",
						borderBottom: "1px solid var(--dsw-alias-border-l1, rgba(128, 128, 128, 0.25))",
						background: "var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.08))",
					},
				},
					react.createElement("span", { style: { fontSize: "14px" } }, "📋"),
					react.createElement("span", { style: { flex: "1 1 auto", fontWeight: 600, fontSize: "13px" } }, "总管任务看板"),
					react.createElement("button", {
						type: "button",
						title: "关闭总管任务看板",
						"aria-label": "关闭总管任务看板",
						"data-vssaros-supervisor-board-close": "1",
						onClick: () => { closeRight(); },
						style: {
							border: 0, background: "transparent", cursor: "pointer",
							fontSize: "15px", lineHeight: "22px", padding: "0 6px", color: "inherit", opacity: 0.8,
						},
					}, "✕"));

				// 区块一：顶部 4 列 KPI 统计卡片
				const kpiGrid = react.createElement("div", {
					"data-vssaros-supervisor-kpi-grid": "1",
					style: {
						display: "grid",
						gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
						gap: "8px",
					},
				}, kpiCards.map((c) => react.createElement("div", {
					key: c.key,
					"data-vssaros-kpi": c.key,
					style: {
						padding: "8px 9px",
						borderRadius: "8px",
						background: c.bg,
						border: "1px solid " + c.border,
						display: "flex",
						flexDirection: "column",
						gap: "3px",
						minWidth: 0,
					},
				},
					react.createElement("div", {
						style: { fontSize: "11px", opacity: 0.9, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
					}, c.icon + " " + c.label),
					react.createElement("div", {
						"data-vssaros-kpi-value": c.key,
						style: { fontSize: "20px", fontWeight: 700, lineHeight: 1.15, color: c.accent, fontVariantNumeric: "tabular-nums" },
					}, String(c.value)))));

				// 区块二：实时同步提示横幅
				const syncBanner = react.createElement("div", {
					"data-vssaros-supervisor-sync-banner": "1",
					style: {
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: "8px",
						padding: "8px 10px",
						borderRadius: "8px",
						border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))",
						background: "var(--dsw-alias-bg-layer-1, rgba(128, 128, 128, 0.06))",
						fontSize: "11.5px",
						flexWrap: "wrap",
					},
				},
					react.createElement("div", {
						style: { display: "flex", flexDirection: "column", gap: "2px", flex: "1 1 180px", minWidth: 0 },
					},
						react.createElement("div", {
							style: { display: "flex", alignItems: "center", gap: "6px" },
						},
							react.createElement("span", {
								style: { width: "7px", height: "7px", borderRadius: "999px", background: data.error ? "#dc2626" : "#10b981", flex: "none" },
							}),
							react.createElement("span", {
								"data-vssaros-supervisor-last-sync": "1",
								style: { fontWeight: 600 },
							}, "最后同步：" + formatClockTime(data.lastSyncedAt)),
							react.createElement("span", {
								"data-vssaros-supervisor-sync-mode": syncInfo.live ? "live" : (syncInfo.hasActiveWork ? "active" : "idle"),
								style: { opacity: 0.65, fontSize: "10.5px" },
							}, (syncInfo.live ? "实时推送 · " : "") + (syncInfo.hasActiveWork ? "（执行中 · 每 2s 自动同步）" : "（每 5s 自动同步）"))),
						react.createElement("div", {
							style: { fontSize: "11px", color: "var(--dsw-alias-label-tertiary, #81858c)", display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
						},
							react.createElement("span", null, "共 " + kpis.total + " 项总管任务 · " + kpis.totalTasks + " 条子任务（执行中 " + kpis.runningTasks + " / 待派发 " + kpis.pendingTasks + " / 已完成 " + kpis.doneTasks + (kpis.failedTasks > 0 ? " / 失败 " + kpis.failedTasks : "") + "）"),
							((data.overview && data.overview.stalledTasksCount > 0) || (data.plans || []).some((p) => (p && p.tasks || []).some((t) => t && t.stalled))) ? react.createElement("span", {
								"data-vssaros-supervisor-stalled-alert": "1",
								style: { fontSize: "10.5px", padding: "1px 6px", borderRadius: "999px", background: "rgba(245, 158, 11, 0.18)", color: "#d97706", fontWeight: 600 },
							}, "⚠️ 疑似停滞 " + ((data.overview && data.overview.stalledTasksCount) || (data.plans || []).reduce((n, p) => n + ((p && p.tasks) || []).filter((t) => t && t.stalled).length, 0)) + " 项") : null)),
					react.createElement("button", {
						type: "button",
						"aria-busy": refreshing ? "true" : "false",
						"data-vssaros-supervisor-board-refresh": "1",
						onClick: () => { void fetchBoard(true); },
						style: {
							flex: "none",
							padding: "4px 10px",
							borderRadius: "6px",
							fontSize: "11.5px",
							cursor: refreshing ? "wait" : "pointer",
							border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))",
							background: "var(--dsw-alias-bg-module-platform, transparent)",
							color: "inherit",
						},
					}, refreshing ? "刷新中…" : "↻ 刷新"));

				// 区块三：总管任务列表（多视图切换）
				const taskListSection = react.createElement("div", {
					"data-vssaros-supervisor-task-list": "1",
					style: { display: "flex", flexDirection: "column", gap: "8px" },
				},
					react.createElement("div", {
						style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
					},
						react.createElement("span", { style: { fontSize: "13px", fontWeight: 700 } }, "📋 总管任务列表"),
						react.createElement("span", { style: { fontSize: "11px", opacity: 0.7 } }, "点击任务可展开子任务明细与依赖")),
					react.createElement("div", {
						"data-vssaros-supervisor-view-tabs": "1",
						role: "tablist",
						style: { display: "flex", gap: "4px", flexWrap: "wrap" },
					}, VIEWS.map((v) => {
						const active = view === v.id;
						return react.createElement("button", {
							key: v.id,
							type: "button",
							role: "tab",
							"aria-selected": active ? "true" : "false",
							"data-vssaros-supervisor-view-tab": v.id,
							"data-active": active ? "1" : "0",
							onClick: () => setView(v.id),
							style: {
								padding: "4px 9px",
								borderRadius: "6px",
								fontSize: "11.5px",
								fontWeight: active ? 600 : 400,
								cursor: "pointer",
								border: active
									? "1px solid var(--dsw-alias-brand-primary, #3b82f6)"
									: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28))",
								background: active ? "rgba(59, 130, 246, 0.14)" : "transparent",
								color: "inherit",
							},
						}, v.label);
					})),
					renderTaskListBody());

				// 区块四：执行 Bot 矩阵
				const botMatrixSection = react.createElement("div", {
					"data-vssaros-supervisor-bot-matrix": "1",
					style: { display: "flex", flexDirection: "column", gap: "8px" },
				},
					react.createElement("div", {
						style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" },
					},
						react.createElement("span", { style: { fontSize: "13px", fontWeight: 700 } }, "🤖 执行 Bot 矩阵"),
						react.createElement("span", { style: { fontSize: "11px", opacity: 0.7 } }, "共 " + workerRows.length + " 个可委派 Bot")),
					!workerRows.length
						? react.createElement("div", {
							style: { padding: "12px 8px", fontSize: "12px", color: "var(--dsw-alias-label-tertiary, #81858c)", textAlign: "center" },
						}, "暂无可委派执行 Bot")
						: react.createElement("div", {
							style: { display: "flex", flexDirection: "column", gap: "6px" },
						}, workerRows.map((w) => react.createElement("div", {
							key: w.id,
							"data-vssaros-supervisor-worker": w.id,
							"data-vssaros-supervisor-worker-status": w.status,
							style: {
								padding: "8px 10px",
								borderRadius: "8px",
								border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.24))",
								background: "var(--dsw-alias-bg-layer-2, rgba(128, 128, 128, 0.05))",
								display: "flex",
								alignItems: "center",
								justifyContent: "space-between",
								gap: "8px",
							},
						},
							react.createElement("div", {
								style: { flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", gap: "3px" },
							},
								react.createElement("div", {
									style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
								},
									react.createElement("span", { style: { fontSize: "12.5px", fontWeight: 600 } }, w.name),
									react.createElement("span", {
										style: {
											fontSize: "10.5px", padding: "1px 6px", borderRadius: "999px",
											background: w.statusBg, color: w.statusColor, fontWeight: 600,
										},
									}, w.statusLabel),
									w.role ? react.createElement("span", {
										style: { fontSize: "10.5px", opacity: 0.7 },
									}, w.role) : null),
								react.createElement("div", {
									style: { fontSize: "11px", color: "var(--dsw-alias-label-secondary, inherit)", opacity: 0.85, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
									title: w.currentTaskTitle,
								}, "当前任务：" + w.currentTaskTitle + (w.activePlanTitle ? "（" + w.activePlanTitle + "）" : "")),
								react.createElement("div", {
									style: { fontSize: "10.5px", color: "var(--dsw-alias-label-tertiary, #81858c)" },
								}, "最近活跃：" + formatRelativeTime(w.lastActiveAt) + " · 已完成 " + w.doneCount + " 项")),
							react.createElement("button", {
								type: "button",
								"data-vssaros-supervisor-worker-jump": w.id,
								onClick: () => handleJumpWorker(w),
								style: {
									flex: "none",
									padding: "4px 9px",
									borderRadius: "6px",
									fontSize: "11px",
									cursor: "pointer",
									border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.35))",
									background: "transparent",
									color: "inherit",
								},
							}, "进入会话")))));

				return react.createElement("div", {
					"data-vssaros-supervisor-board": TAB_KIND,
					style: {
						position: "relative",
						display: "flex",
						flexDirection: "column",
						height: "100%",
						minHeight: 0,
						background: "var(--dsw-alias-bg-module-platform, transparent)",
						color: "var(--dsw-alias-label-primary, inherit)",
					},
				},
					header,
					react.createElement("div", {
						style: {
							flex: "1 1 auto",
							minHeight: 0,
							overflowY: "auto",
							padding: "12px",
							display: "flex",
							flexDirection: "column",
							gap: "12px",
						},
					},
						kpiGrid,
						syncBanner,
						data.error ? react.createElement("div", {
							"data-vssaros-supervisor-board-error": "1",
							style: {
								padding: "7px 10px", borderRadius: "6px", fontSize: "11.5px",
								background: "rgba(239, 68, 68, 0.14)", color: "#dc2626",
							},
						}, "同步异常：" + data.error) : null,
						notice ? react.createElement("div", {
							"data-vssaros-supervisor-board-notice": "1",
							style: {
								padding: "6px 10px", borderRadius: "6px", fontSize: "11.5px",
								background: "rgba(59, 130, 246, 0.12)", color: "inherit",
							},
						}, notice) : null,
						taskListSection,
						botMatrixSection,
						Array.isArray(data.recentEvents) && data.recentEvents.length > 0 ? react.createElement("div", {
							"data-vssaros-supervisor-events-section": "1",
							style: { borderRadius: "8px", border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.25))", padding: "8px 10px", display: "flex", flexDirection: "column", gap: "6px" },
						},
							react.createElement("button", {
								type: "button",
								"data-vssaros-supervisor-events-toggle": "1",
								onClick: () => setEventsExpanded((v) => !v),
								style: { display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", border: 0, background: "transparent", color: "inherit", cursor: "pointer", padding: 0, fontSize: "12px", fontWeight: 600 },
							},
								react.createElement("span", null, (eventsExpanded ? "▾ " : "▸ ") + "📜 最近协调动态（" + data.recentEvents.length + "）"),
								react.createElement("span", { style: { fontSize: "10.5px", opacity: 0.65, fontWeight: 400 } }, eventsExpanded ? "收起" : "展开")),
							eventsExpanded ? react.createElement("div", {
								"data-vssaros-supervisor-events-list": "1",
								style: { display: "flex", flexDirection: "column", gap: "4px", maxHeight: "180px", overflowY: "auto" },
							}, data.recentEvents.slice(0, 15).map((ev, idx) => react.createElement("div", {
								key: String(ev.ts || 0) + "-" + idx,
								style: { fontSize: "11px", display: "flex", gap: "6px", alignItems: "baseline", color: "var(--dsw-alias-label-secondary, inherit)" },
							},
								react.createElement("span", { style: { opacity: 0.6, flex: "none", fontVariantNumeric: "tabular-nums" } }, formatClockTime(ev.ts)),
								react.createElement("span", { style: { opacity: 0.75, flex: "none", fontSize: "10px" } }, "[" + String(ev.type || "") + "]"),
								react.createElement("span", { style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: ev.summary || "" }, ev.summary || "")))) : null) : null),
					reportPreview ? renderReportPreview() : null);
			}

			exports.__test.SupervisorBoardPane = SupervisorBoardPane;
			exports.__test.openRight = openRight;
			exports.__test.closeRight = closeRight;

			// ① 注册官方右栏页签类型（带 guide，右栏「开始」页亦可点击打开）
			try {
				const registerType = () => {
					const tabs = ctx && ctx.sidebarRightTabs;
					if (tabs && typeof tabs.register === "function") {
						return tabs.register({
							id: TAB_KIND,
							kind: TAB_KIND,
							priority: "extension",
							title: () => GUIDE_TITLE,
							guide: [{
								id: "supervisor-board",
								order: 25,
								title: () => GUIDE_TITLE,
								description: () => GUIDE_DESCRIPTION,
								icon: BoardGuideIcon,
							}],
						});
					}
					return undefined;
				};
				if (ctx && typeof ctx.effect === "function") {
					ctx.effect(() => {
						const dispose = registerType();
						return typeof dispose === "function" ? dispose : undefined;
					}, "vssaros-supervisor-board-right:type");
				} else {
					registerType();
				}
			} catch (e) { noteFail("tabType", e); }

			// ② 注册右栏页签体（keyed 槽，key = TAB_KIND）
			try {
				ctx.slots.inject(SLOT_RIGHT_TAB, () => {
					try {
						return ctx.slots.register({ name: SLOT_RIGHT_TAB, key: TAB_KIND }, SupervisorBoardPane);
					} catch (e) { return noteFail("register", e); }
				});
			} catch (e) { noteFail("inject", e); }

			// ③ 暴露跨 chunk 的打开/关闭 API（供左侧栏主管 Bot Item 调用）
			try {
				const w = typeof window !== "undefined" ? window : null;
				if (w) {
					w.__vssarosOpenRightSupervisorBoard = openRight;
					w.__vssarosCloseRightSupervisorBoard = closeRight;
				}
			} catch { /* noop */ }
		}

		exports.install = install;
		exports.__test = {
			TAB_KIND,
			SLOT_RIGHT_TAB,
			API_SUPERVISOR,
			POLL_MS,
			POLL_ACTIVE_MS,
			API_SUPERVISOR_EVENTS,
			API_SUPERVISOR_REPORT,
			reportUrlOf,
			taskProgressOf,
			taskHasReport,
			VIEWS,
			GUIDE_TITLE,
			GUIDE_DESCRIPTION,
			classifyPlanStatus,
			planBadgeOf,
			planProgressOf,
			primaryBotOf,
			currentProgressTextOf,
			computeBoardKpis,
			groupPlansByBot,
			buildWorkerMatrix,
			formatClockTime,
			formatRelativeTime,
			SupervisorBoardPane: null,
			openRight: null,
			closeRight: null,
		};
		return module.exports;
	},
});
