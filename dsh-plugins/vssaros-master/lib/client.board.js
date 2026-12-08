window.__ModuleLoader__.load({
	id: "@vssaros/dsh-master",
	chunk: "client.board.js",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		// \0rolldown/runtime.js
		var __create = Object.create;
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __getProtoOf = Object.getPrototypeOf;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __copyProps = (to, from, except, desc) => {
			if (from && typeof from === "object" || typeof from === "function") for (var keys = __getOwnPropNames(from), i = 0, n = keys.length, key; i < n; i++) {
				key = keys[i];
				if (!__hasOwnProp.call(to, key) && key !== except) __defProp(to, key, {
					get: ((k) => from[k]).bind(null, key),
					enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
				});
			}
			return to;
		};
		var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", {
			value: mod,
			enumerable: true
		}) : target, mod));
		let react = require("react");
		react = __toESM(react, 1);
		// src/client/poller.ts
		/** Serialized, visibility-aware polling shared by every workbench view. */
		function createPoller(opts) {
			let disposed = false, running = false, queued = false;
			let timer;
			const request = async () => {
				if (disposed || !opts.visible()) return;
				if (running) {
					queued = true;
					return;
				}
				clearTimeout(timer);
				timer = void 0;
				running = true;
				queued = false;
				const visibleAtStart = opts.visible();
				try {
					const value = await opts.load();
					if (!disposed) opts.onData(value);
				} catch (error) {
					if (!disposed) opts.onError(error);
				} finally {
					running = false;
					if (!disposed && visibleAtStart && opts.visible()) {
						if (queued) {
							queued = false;
							request();
						} else if (opts.visible()) timer = setTimeout(() => {
							request();
						}, opts.interval ?? 3e3);
					}
				}
			};
			const offVisibility = opts.onVisibilityChange?.(() => {
				if (timer) {
					clearTimeout(timer);
					timer = void 0;
				}
				request();
			}) ?? void 0;
			request();
			return {
				request: () => {
					request();
				},
				dispose: () => {
					disposed = true;
					queued = false;
					clearTimeout(timer);
					offVisibility?.();
				}
			};
		}
		// src/paths.ts
		/**
		* 文字里的绝对路径（带扩展名），服务端（产物列表）和客户端（就地打开）共用。
		* G5-F ④：路径结束 = 空白、引号、反引号、全角标点（）：，。；、！？、半角 ) ] , ; :，以及句末的「.」。
		* 以前全角「（」「：」只在「不能出现在路径里」那边，没在「路径到这为止」那边 ⇒ `…/stats.md（601B，16 行）` 整条认不出。
		*/
		const END = "\\s`'\"（）：，。；、！？)\\]";
		/** Windows drive paths use either separator; POSIX paths keep backslashes as filename characters. */
		function normalizeWinPath(value) {
			return /^[A-Za-z]:[\\/]/.test(value) ? value.replace(/\\/g, "/") : value;
		}
		/** POSIX absolute paths, or Windows drive paths such as C:/project/out/report.md. */
		const PATH_RE = new RegExp(`(?:^|[\\s\`'"（(：:，,；、])((?:\\/(?:Users|tmp|private|var|opt|Volumes)\\/|[A-Za-z]:[\\\\/])[^${END}]+?\\.[A-Za-z0-9]{1,8})(?=$|[${END},;:]|\\.(?:\\s|$))`, "g");
		function findPaths(text, max = 8) {
			const out = /* @__PURE__ */ new Set();
			for (const m of text.matchAll(PATH_RE)) out.add(m[1]);
			return [...out].slice(0, max);
		}
		// src/board-groups.ts
		/**
		* 看板任务列表的分组（客户端用；纯函数，单测直接测）。
		* G7 ⑨：已结案（完成 / 取消）的任务下面还挂着没回答的等你定（3090 master-workspace：T101 先结案、再补问 Q1107-1）——
		* 以前三处都写成 `!closed && (等你定 || 要你处理的状态)`，它被分进「已结束」，「只看等我」显示 0。
		* 没回答的等你定一律算「等我」，不管任务是不是已结案；要你处理的任务状态（待验收 / 受阻…）只对没结案的算。
		*/
		const NEEDS_YOU = /* @__PURE__ */ new Set([
			"待验收",
			"受阻",
			"失败",
			"等用户",
			"等你定"
		]);
		const needsYou = (t) => t.openAsks > 0 || !t.closed && NEEDS_YOU.has(t.state);
		/**
		* G12：所属任务不在当前列表里的「等你定」——总管先问后派（任务还没建），或者任务被这个视图筛掉了。
		* 以前卡片只挂在任务下面渲染，这些问题看板上看不到、答不了，状态栏「等你定」却把它们算进去了（计数对不上）。
		* 看板把它们放在列表最前面单独一块「还没建任务的提问」。匹配规则和挂在任务下面完全一样（任务号精确相等），两边不会漏、不会重。
		*/
		function orphanAsks(asks, tasks) {
			const ids = new Set(tasks.map((t) => t.id));
			return asks.filter((a) => !ids.has(a.task));
		}
		/** 卡片上的状态标签：有没回答的等你定时写「等你定」；任务已结案就连结案状态一起写（「完成 · 等你定」），不让 Q 的状态顶掉任务状态。 */
		const stateLabel = (t) => t.openAsks ? t.closed ? `${t.state} · 等你定` : "等你定" : t.state;
		const dayNo = (ymd) => {
			const [y, m, d] = ymd.split("-").map(Number);
			return Math.round(Date.UTC(y, m - 1, d) / 864e5);
		};
		function listGroups(tasks, opts) {
			const g = (key, name, list, collapsedByDefault = false) => ({
				key,
				name,
				list,
				collapsedByDefault
			});
			if (opts.archived) return [g("archived", "已归档（结束超过 7 天）", tasks)];
			if (opts.mine) return [g("need", "等你处理", tasks.filter(needsYou))];
			const focus = tasks.filter((t) => t.focus);
			const rest = tasks.filter((t) => !t.focus);
			const need = rest.filter(needsYou);
			const others = rest.filter((t) => !needsYou(t));
			const today = dayNo(opts.today);
			const days = /* @__PURE__ */ new Map();
			const older = [];
			for (const t of others) {
				const ymd = t.updated.slice(0, 10);
				const ago = today - dayNo(ymd);
				if (ago >= 0 && ago < 5) {
					const l = days.get(ymd) ?? [];
					l.push(t);
					days.set(ymd, l);
				} else older.push(t);
			}
			const label = (ymd) => {
				const ago = today - dayNo(ymd);
				return `${ymd.slice(5)}${ago === 0 ? " 今天" : ago === 1 ? " 昨天" : ""}`;
			};
			return [
				g("focus", "★ Focus", focus),
				g("need", "等你处理", need),
				...[...days.keys()].sort().reverse().map((d) => g(`day:${d}`, label(d), days.get(d))),
				g("older", "更早", older, true)
			].filter((x) => x.list.length);
		}
		/** 全角转半角（NFKC）+ 不分大小写 */
		const normSearch = (s) => s.normalize("NFKC").toLowerCase();
		/** 多词都要中（可以中在不同字段）：编号、标题、叫法、负责、最后一句回报；再叠加状态 / 负责筛选。 */
		function matchTasks(tasks, q, f) {
			const words = normSearch(q).split(/\s+/).filter(Boolean);
			return tasks.filter((t) => {
				if (f.state && t.state !== f.state) return false;
				if (f.owner && t.owner !== f.owner) return false;
				if (!words.length) return true;
				const hay = normSearch([
					t.id,
					t.title,
					t.alias ?? "",
					t.owner,
					t.lastLine ?? ""
				].join("\n"));
				return words.every((w) => hay.includes(w));
			});
		}
		/** 下拉选项按实际出现的值生成 */
		function filterOptions(tasks) {
			return {
				states: [...new Set(tasks.map((t) => t.state))].sort(),
				owners: [...new Set(tasks.map((t) => t.owner))].sort()
			};
		}
		// src/client/demo-data.ts
		/**
		* 演示数据唯一真源：产品「载入示例看板」与本地预览（scripts/dev-preview.mjs）共用。
		*
		* 以前夹具只存在于 dev-preview.mjs 的内联 state() 里，产品包首屏拿不到任何东西 ⇒ 装完打开是空态。
		* 现在它被 tsdown 打进 client.board.js 并由 index.ts 重导出；预览侧通过 board.demoState() 取同一份，
		* 避免「预览说 5 个任务、产品说 0 个」。
		*
		* ⚠ 只读：产品侧只把返回值喂给渲染，不写状态库、不发 action；示例态一律禁用所有动作。
		*/
		const DEMO_NOW = "2026-11-27 1600";
		const BASE_TASKS = [
			{
				id: "T001",
				title: "工作台总览与原生助手集成",
				state: "进行中",
				owner: "alpha.frontend",
				kind: "heavy",
				gate: "G2",
				focus: true,
				created: "2026-11-26 1030",
				updated: "2026-11-27 1500",
				lastLine: "完成共享主题和工作台注册，正在验证助手会话停靠。"
			},
			{
				id: "T002",
				title: "并行任务调度与状态持久化",
				state: "待验收",
				owner: "alpha.runtime",
				kind: "heavy",
				gate: "G3",
				created: "2026-11-26 1140",
				updated: "2026-11-27 1530",
				lastLine: "隔离重启验证通过，9 条消息各送达一次。"
			},
			{
				id: "T003",
				title: "修复 Windows 命令兼容",
				state: "受阻",
				owner: "alpha.runtime",
				kind: "light",
				created: "2026-11-27 0900",
				updated: "2026-11-27 1420",
				lastLine: "等待确认测试环境 PowerShell 版本。",
				openAsks: 1
			},
			{
				id: "T004",
				title: "保留开源来源与 MIT 许可",
				state: "完成",
				owner: "alpha.docs",
				kind: "light",
				closed: true,
				created: "2026-11-25 1200",
				updated: "2026-11-27 1200",
				lastLine: "保留上游历史和版权，已补充来源文档。"
			},
			{
				id: "T005",
				title: "可视化移动端布局",
				state: "进行中",
				owner: "alpha.frontend",
				kind: "heavy",
				gate: "G1",
				created: "2026-11-27 1100",
				updated: "2026-11-27 1510",
				lastLine: "准备检查 320 / 520 / 760 像素容器。"
			}
		];
		const DEMO_SPEC = {
			title: "工作台总览与原生助手集成",
			expected: "1 小时",
			output: "C:/fixture/alpha/out/T001",
			resume: "读任务书后接着做",
			criteria: "明暗主题、320/520/760 像素容器和原生助手都通过验收。"
		};
		/** 返回全新的可变副本（预览侧可模拟 action，不会污染产品侧的只读常量）。 */
		function makeDemoData() {
			return {
				tasks: BASE_TASKS.map((t) => ({ ...t })),
				asks: [{
					id: 1,
					code: "Q1127-1",
					task: "T003",
					question: "是否使用系统 PowerShell 5.1 作为兼容性基线？",
					options: ["使用系统版本", "使用 PowerShell 7"],
					at: "2026-11-27 1300"
				}]
			};
		}
		/** 与 /api/vssaros-master/state?view=all 同形的只读示例（产品首屏用）。 */
		function demoState() {
			const { tasks, asks } = makeDemoData();
			const members = [
				"frontend",
				"runtime",
				"docs"
			].map((n, i) => ({
				id: "alpha." + n,
				title: [
					"前端面板",
					"调度与运行时",
					"文档与交付"
				][i],
				live: i === 2 ? "idle" : "running",
				tasks: tasks.filter((t) => t.owner === "alpha." + n && !t.closed).map((t) => ({
					id: t.id,
					state: t.state,
					gate: t.gate,
					title: t.title
				}))
			}));
			return {
				now: DEMO_NOW,
				master: "alpha-master",
				project: {
					id: "alpha",
					root: "C:/fixture/alpha"
				},
				tasks,
				asks,
				waiting: [{
					session: "alpha.runtime",
					kind: "approval",
					label: "执行构建验证",
					since: "2026-11-27 1540"
				}],
				sessions: [{
					id: "alpha-master",
					cwd: "C:/fixture/alpha",
					role: "master",
					title: "总管",
					status: "active",
					live: "running",
					open: [],
					lastReport: null
				}, ...members.map((m) => ({
					...m,
					cwd: "C:/fixture/alpha",
					role: "exec",
					status: "active",
					open: m.tasks,
					lastReport: null
				}))],
				gateIndex: { T001: {
					title: tasks[0].title,
					spec: null,
					gates: {
						G1: {
							title: "注册",
							produces: "",
							status: "未验收",
							outputs: []
						},
						G2: {
							title: "联调",
							produces: "",
							status: "进行中",
							outputs: []
						}
					}
				} },
				askIndex: { "Q1127-1": {
					task: "T003",
					question: "是否使用系统 PowerShell 5.1 作为兼容性基线？",
					state: "open",
					answer: null,
					at: "2026-11-27 1300"
				} },
				unenrolled: [],
				docsRoot: "C:/fixture/alpha/.vssaros-master/docs",
				statusBar: {
					master: {
						id: "alpha-master",
						live: "running",
						doing: "master_dispatch · 可视化验证",
						doingAt: "2026-11-27 1555"
					},
					nextSchedule: "2026-11-27 1630",
					nextReminder: {
						at: "2026-11-27 1700",
						text: "提交面板验收记录"
					},
					counts: {
						asks: asks.length,
						waiting: 1,
						blocked: 1,
						asksOverdue: 0,
						asksOldestMin: 20
					},
					members
				},
				view: "all",
				hiddenCount: 0
			};
		}
		/** 项目列表（产品示例态只给一个示例项目，避免切换时落到没有数据的空壳）。 */
		function demoProjects() {
			return {
				projects: [{
					id: "alpha",
					root: "C:/fixture/alpha",
					master: "alpha-master"
				}],
				legacyMaster: null
			};
		}
		/** 任务书 ## 计划 段的示例声明（真实依赖 / 分层 / 预算 / 验收命令）。 */
		const DEMO_PLAN = {
			T004: {
				depends_on: [],
				layer: "L0",
				budget: "0.5d",
				oracle: "git log + LICENSE 校对"
			},
			T001: {
				depends_on: ["T004"],
				layer: "L1",
				budget: "2d",
				oracle: "typecheck + contract"
			},
			T002: {
				depends_on: ["T004"],
				layer: "L1",
				budget: "1.5d",
				oracle: "vitest g6-3"
			},
			T005: {
				depends_on: ["T001"],
				layer: "L2",
				budget: "1d",
				oracle: "320/520/760 容器截图"
			},
			T003: {
				depends_on: ["T002"],
				layer: "L2",
				budget: "0.5d",
				oracle: "pwsh -Command echo ok"
			}
		};
		const D = (day, hh, mm) => Date.UTC(2026, 10, day, hh, mm);
		/** 与 /api/vssaros-master/blueprint 同形的只读示例（项目整体 DAG，source='spec'）。 */
		function demoBlueprint() {
			const { tasks } = makeDemoData();
			const taskOf = (id) => tasks.find((t) => t.id === id) ?? {
				id,
				title: id,
				owner: "—",
				state: "进行中",
				created: "",
				updated: "",
				gate: void 0,
				closed: false
			};
			const mark = (state, closed) => closed || state === "完成" || state === "取消" ? "done" : state === "受阻" || state === "失败" ? "blocked" : state === "进行中" || state === "打回" ? "running" : "open";
			const lane = (state, closed) => closed || state === "完成" || state === "取消" ? "closed" : state === "受阻" || state === "失败" ? "blocked" : [
				"待验收",
				"等你定",
				"等你看",
				"等待"
			].includes(state) ? "waiting" : "running";
			const nodes = Object.keys(DEMO_PLAN).map((id) => {
				const t = taskOf(id);
				const p = DEMO_PLAN[id];
				return {
					id,
					title: t.title,
					owner: t.owner,
					state: t.state,
					lane: lane(t.state, t.closed),
					mark: mark(t.state, t.closed),
					gate: t.gate ?? null,
					layer: p.layer,
					created: t.created,
					updated: t.updated,
					depends: p.depends_on,
					declaredLayer: p.layer,
					budget: p.budget,
					oracle: p.oracle
				};
			});
			const edges = nodes.flatMap((n) => n.depends.map((from) => ({
				from,
				to: n.id,
				missing: false
			})));
			return {
				now: DEMO_NOW,
				project: {
					id: "alpha",
					root: "C:/fixture/alpha"
				},
				source: "spec",
				nodes,
				edges,
				layers: [
					"L0",
					"L1",
					"L2"
				],
				topo: [
					"T004",
					"T001",
					"T002",
					"T005",
					"T003"
				],
				criticalPath: [
					"T004",
					"T001",
					"T005"
				],
				warnings: [{
					kind: "no-spec",
					message: "示例：真实依赖来自各任务书 ## 计划 段（depends_on / layer / budget / oracle）。"
				}],
				nodeCap: 200,
				total: nodes.length
			};
		}
		/** 与 /api/vssaros-master/gantt?task= 同形的只读示例（单任务闸门 / 事件沿时间轴）。 */
		function demoGantt(task) {
			const axisStart = D(26, 10, 0), axisEnd = D(27, 18, 0), nowMs = D(27, 16, 0);
			const bars = [
				{
					key: "G1",
					title: "注册",
					start: D(26, 10, 30),
					end: D(26, 14, 0),
					state: "passed",
					ord: 0,
					hasEvents: true
				},
				{
					key: "G2",
					title: "联调",
					start: D(26, 14, 0),
					end: D(27, 16, 0),
					state: "current",
					ord: 1,
					hasEvents: true
				},
				{
					key: "G3",
					title: "验收",
					start: D(27, 16, 0),
					end: D(27, 16, 0),
					state: "seen",
					ord: 2,
					hasEvents: false
				}
			];
			const milestones = [
				{
					key: "spec",
					at: D(26, 10, 30),
					label: "任务书",
					state: "passed"
				},
				{
					key: "dispatch",
					at: D(26, 11, 0),
					label: "派出",
					state: "passed"
				},
				{
					key: "report",
					at: D(27, 15, 0),
					label: "回报",
					state: "current"
				}
			];
			return {
				now: DEMO_NOW,
				nowMs,
				task,
				axisStart,
				axisEnd,
				bars,
				milestones,
				spec: {
					expected: DEMO_SPEC.expected,
					criteria: DEMO_SPEC.criteria,
					budget: "1 小时",
					oracle: "contract + 明暗截图"
				},
				forecast: {
					start: nowMs,
					end: nowMs + 36e5,
					label: "预计 · 1 小时"
				},
				empty: false,
				warnings: ["示例甘特：G3 尚无事件，故为虚线框；蓝色竖虚线是当前时刻。"]
			};
		}
		function demoPipeline() {
			const at = (s) => s;
			return [
				{
					id: "demo-p1",
					seq: 9005,
					at: at("2026-11-27 1555"),
					atMs: 0,
					stage: "exec",
					actorId: "alpha.frontend",
					actorRole: "exec",
					task: "T001",
					gate: "G2",
					summary: "pwsh · pnpm typecheck 与 contract 校验",
					detail: "",
					live: true
				},
				{
					id: "demo-p2",
					seq: 9004,
					at: at("2026-11-27 1550"),
					atMs: 0,
					stage: "dispatch",
					actorId: "alpha-master",
					actorRole: "master",
					task: "T005",
					gate: "G1",
					summary: "把 T005·G1 派给 alpha.frontend",
					detail: "",
					live: false
				},
				{
					id: "demo-p3",
					seq: 9003,
					at: at("2026-11-27 1540"),
					atMs: 0,
					stage: "report",
					actorId: "alpha.runtime",
					actorRole: "exec",
					task: "T002",
					gate: "G3",
					summary: "回报 G3：隔离重启验证通过，9 条消息各送达一次。",
					detail: "隔离重启验证通过，9 条消息各送达一次。",
					live: false
				},
				{
					id: "demo-p4",
					seq: 9002,
					at: at("2026-11-27 1530"),
					atMs: 0,
					stage: "guard",
					actorId: "system",
					actorRole: "system",
					task: "T003",
					gate: null,
					summary: "等你定 Q1127-1：是否使用系统 PowerShell 5.1 作为兼容性基线？",
					detail: "",
					live: false
				},
				{
					id: "demo-p5",
					seq: 9001,
					at: at("2026-11-27 1520"),
					atMs: 0,
					stage: "plan",
					actorId: "alpha-master",
					actorRole: "master",
					task: "T001",
					gate: null,
					summary: "改写任务书：声明 depends_on=T004、layer=L1",
					detail: "",
					live: false
				},
				{
					id: "demo-p6",
					seq: 9e3,
					at: at("2026-11-27 1500"),
					atMs: 0,
					stage: "review",
					actorId: "alpha-master",
					actorRole: "master",
					task: "T001",
					gate: "G1",
					summary: "G1 通过（oracle: typecheck + contract）",
					detail: "",
					live: false
				}
			];
		}
		/** 与 /api/vssaros-master/state 内嵌的 planRev 同形的示例指纹。 */
		function demoPlanRev() {
			return "demo:2026-11-27 1600:5";
		}
		// src/client/index.ts
		/**
		* vssaros-master 看板（浏览器端，G4c）：原生对话为主，看板退成右侧栏。
		* - 右侧栏标签「总管看板」：任务列表 / 任务时间线 / 会话；没有聊天输入框（说话一律回原生对话）。
		* - 只靠侧栏就能读完一件任务：时间线每条可就地展开全文（回报、验收、等你定、转交的消息、归到它的对话轮次）；
		*   顶部固定「产物」列表（宿主预览）和「打开执行会话 ↗」。
		* - @ 菜单多一组「任务」；发出的 @任务 在历史消息里显示成小标签；每轮末尾显示「归到 T005 · 依据」。
		* - 宿主提供 React 和 primitives（MarkdownText）；时间全用服务端给的北京时间。
		*/
		const h = react.createElement;
		const BOARD_KIND = "vssaros-master-board";
		const TAB_ID = "vssaros-master-board";
		/** 旧单元的总管 ID；项目单元的总管从 state 里来（BoardCtx）。只在拿不到上下文时兜底。 */
		const LEGACY_MASTER = "master";
		const BoardCtx = react.createContext({
			master: LEGACY_MASTER,
			gateIndex: {},
			askIndex: {}
		});
		const useBoard = () => react.useContext(BoardCtx);
		/** 看板接口都带上当前会话（服务端按它选单元：项目 / 旧单元）。 */
		const withSession = (url, sid) => sid ? `${url}${url.includes("?") ? "&" : "?"}session=${encodeURIComponent(sid)}` : url;
		/**
		* 面板响应的安全解析：宿主 connection.fetch 对没注册（或已卸载）的 /api/vssaros-master/* 路由
		* 会直接返回纯文本 404 `not found`，无条件 r.json() 会抛 `Unexpected token 'o', "not found" ...`。
		* 只读一次响应体，按 content-type / 响应体本身判定，失败时降级为可读的 HTTP 错误，绝不把
		* HTML、纯文本或空响应塞进 JSON.parse。
		*/
		const parsePanelResponse = async (r) => {
			const text = await r.text();
			const ct = (r.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
			const head = text.trimStart();
			let v = void 0;
			if (ct === "application/json" || ct.endsWith("+json") || head[0] === "{" || head[0] === "[") try {
				v = JSON.parse(text);
			} catch {
				v = void 0;
			}
			if (!r.ok) {
				const detail = (typeof v?.error === "string" ? v.error : typeof v?.message === "string" ? v.message : "") || (v === void 0 ? text.trim().slice(0, 200) : "");
				throw new Error(detail ? `${detail} (HTTP ${r.status})` : `HTTP ${r.status}`);
			}
			if (v === void 0) throw new Error(text ? `非 JSON 响应：HTTP ${r.status} ${text.trim().slice(0, 200)}` : `空响应：HTTP ${r.status}`);
			return v;
		};
		const getJson = async (p) => parsePanelResponse(await fetch(p, {
			credentials: "same-origin",
			headers: { accept: "application/json" }
		}));
		const postJson = async (p, body) => parsePanelResponse(await fetch(p, {
			method: "POST",
			credentials: "same-origin",
			headers: {
				"content-type": "application/json",
				"x-vssaros-master": "1"
			},
			body: JSON.stringify(body)
		}));
		/** 'YYYY-MM-DD HHMM'（北京时间）→ 'MM-DD HH:MM'；和 today 同一天的只留 'HH:MM' */
		const showTime = (s, today) => {
			if (!s || !/^\d{4}-\d\d-\d\d \d{4}$/.test(s)) return s ?? "";
			const hm = `${s.slice(11, 13)}:${s.slice(13, 15)}`;
			return today && s.slice(0, 10) === today.slice(0, 10) ? hm : `${s.slice(5, 10)} ${hm}`;
		};
		const stateTone = (st) => st === "完成" ? "ok" : st === "取消" ? "mute" : ["受阻", "失败"].includes(st) ? "bad" : NEEDS_YOU.has(st) ? "wait" : "run";
		const who = (id, master) => id === master ? "总管" : id === "user" ? "你" : id;
		const enc = (seg) => encodeURIComponent(seg).replace(/%3A/gi, ":");
		const winAbs = (p) => /^[A-Za-z]:\//.test(p);
		const winSlashes = (p) => p.replace(/\\/g, "/");
		/** Windows 不区分盘符大小写；POSIX 保持大小写敏感。 */
		const underRoot = (p, root) => {
			if (!root) return false;
			const a = winAbs(root) ? p.toLowerCase() : p;
			const b = winAbs(root) ? root.toLowerCase() : root;
			return a.startsWith(b + "/");
		};
		/** 产物文件名：Windows 反斜杠与正斜杠都当分隔符。 */
		const basename = (p) => normalizeWinPath(p).split("/").pop() ?? "";
		/** 照宿主 fileAddressFor：工作区内转相对路径；工作区外的绝对路径原样保留（含开头 /）。 */
		function fileAddress(sessionId, cwd, p) {
			const root = normalizeWinPath(cwd ?? "").replace(/\/+$/, "");
			const abs = normalizeWinPath(p);
			const rel = underRoot(abs, root) ? abs.slice(root.length + 1) : abs;
			return `dsh-resource://file/session/${enc(sessionId)}/${rel.split("/").map(enc).join("/")}`;
		}
		/** 显示时去掉插件消息头（库里的原文不动）。 */
		function stripHeader(text) {
			return text.replace(/^\[vssaros-master 消息 ·[^\]\n]*\]（消息键 [^）\n]*）\s*/, "");
		}
		/** 按代码段切开：奇数段是代码（``` 围栏或 `行内`），预处理只动非代码段。 */
		function splitCode(text) {
			return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/);
		}
		const mapProse = (text, f) => splitCode(text).map((seg, i) => i % 2 ? seg : f(seg)).join("");
		/**
		* 单星号：宿主 MarkdownText 把 `5*3*2` 渲染成「5 斜体3 2」（实测）。字母 / 数字中间的 * 先转义成 \*，
		* `*x*`（前后有空格或标点）照样是斜体；代码里的不动。
		*/
		function escapeIntrawordStars(text) {
			return mapProse(text, (seg) => seg.replace(/(?<=[0-9A-Za-z])\*(?=[0-9A-Za-z])/g, "\\*"));
		}
		/** 正文里的 #编号（属于当前时间线的）变成宿主能点的相对链接 dshm-item/编号；「等你定 #N」这类问题编号、代码里的不动。 */
		const NO_RE = /(?<![\w#/&\[(])(?<!等你定\s?)#(\d{1,9})(?![\w-])/g;
		function linkItemNos(text, nos) {
			return mapProse(text, (seg) => seg.replace(NO_RE, (m, d) => nos.has(Number(d)) ? `[#${d}](dshm-item/${d})` : m));
		}
		/** 一行摘要用：拆成文字片段和可点的编号片段。 */
		function inlineNoParts(text, nos) {
			const out = [];
			let last = 0;
			for (const m of text.matchAll(NO_RE)) {
				const n = Number(m[1]);
				if (!nos.has(n)) continue;
				if (m.index > last) out.push(text.slice(last, m.index));
				out.push({ no: n });
				last = m.index + m[0].length;
			}
			if (last < text.length) out.push(text.slice(last));
			return out;
		}
		/**
		* 宿主把 [文字](路径) 渲染成按钮，点了把原样路径交给 openFile（实测：相对、绝对、隐藏路径、../ 都会交过来）。
		* 这里决定能不能打开：只放行花名册会话工作目录和插件 docs 目录里面的文件；含 ..、含以 . 开头的段（相对根目录之后）、带协议的一律拒绝。
		* 相对路径按 base（消息作者的工作目录）解析。
		*/
		function checkPath(p, roots, base) {
			const raw = normalizeWinPath(p.trim());
			if (!raw) return {
				ok: false,
				why: "空路径"
			};
			if (/^(?![A-Za-z]:\/)[a-z][a-z0-9+.-]*:/i.test(raw)) return {
				ok: false,
				why: "不是文件路径"
			};
			if (raw.split("/").some((x) => x === "..")) return {
				ok: false,
				why: "含 .."
			};
			const baseAbs = normalizeWinPath(base ?? "").replace(/\/+$/, "");
			const tail = winAbs(baseAbs) ? winSlashes(raw) : raw;
			const abs = raw.startsWith("/") || winAbs(raw) ? raw : baseAbs ? `${baseAbs}/${tail.replace(/^\.\//, "")}` : "";
			if (!abs) return {
				ok: false,
				why: "相对路径找不到基准目录"
			};
			const clean = abs.replace(/\/\.\//g, "/").replace(/\/{2,}/g, "/");
			const root = roots.map((r) => normalizeWinPath(r).replace(/\/+$/, "")).filter(Boolean).sort((a, b) => b.length - a.length).find((r) => underRoot(clean, r));
			if (!root) return {
				ok: false,
				why: "不在允许的目录里（会话工作目录或插件 docs 目录）"
			};
			if (clean.slice(root.length + 1).split("/").some((x) => x.startsWith("."))) return {
				ok: false,
				why: "含隐藏目录或隐藏文件"
			};
			return {
				ok: true,
				abs: clean
			};
		}
		const GATE_SRC = String.raw`G\d+(?:[a-z]|-\d+)?`;
		const TASK_SRC = String.raw`T\d{3,}|L\d{4}-\d+`;
		/**
		* 认三种写法：跨任务 `T013·G14` / `T013 G14` / `T013-G14`、待定问题 `Q1105-2`、本任务里光写的 `G14`。
		* 前后都卡边界：前面不能是字母数字 . / * · -（文件名、路径、粗体、别的编号里的不认），后面不能是字母数字、*，也不能是 . 或 - 再接字母数字（G14.html、G5_report.md）。
		*/
		const REF_RE = new RegExp(String.raw`(?<![\w./*·-])(?:(${TASK_SRC})[·\s-](${GATE_SRC})|(Q\d{4}-\d{1,3})|(${GATE_SRC}))(?![\w*]|[.-][A-Za-z0-9])`, "g");
		/** 只认能在编号表里查到的；光写的 Gn 只在有「本任务」时认。返回文字片段和编号片段。 */
		function refParts(text, idx, curTask) {
			const out = [];
			let last = 0;
			for (const m of text.matchAll(REF_RE)) {
				let ref;
				if (m[1] && m[2] && idx.gateIndex[m[1]]?.gates?.[m[2]]) ref = {
					kind: "gate",
					task: m[1],
					gate: m[2]
				};
				else if (m[3] && idx.askIndex[m[3]]) ref = {
					kind: "q",
					code: m[3]
				};
				else if (m[4] && curTask && idx.gateIndex[curTask]?.gates?.[m[4]]) ref = {
					kind: "gate",
					task: curTask,
					gate: m[4]
				};
				if (!ref) continue;
				if (m.index > last) out.push(text.slice(last, m.index));
				out.push({
					ref,
					text: m[0]
				});
				last = m.index + m[0].length;
			}
			if (last < text.length) out.push(text.slice(last));
			return out;
		}
		/** 全文（Markdown）用：认出的编号变成宿主能点的相对链接 dshm-gate/<任务>/<闸门>、dshm-q/<编号>；代码里的不动。 */
		function linkRefs(text, idx, curTask) {
			return mapProse(text, (seg) => refParts(seg, idx, curTask).map((p) => typeof p === "string" ? p : p.ref.kind === "gate" ? `[${p.text}](dshm-gate/${p.ref.task}/${p.ref.gate})` : `[${p.text}](dshm-q/${p.ref.code})`).join(""));
		}
		function refTitle(ref, idx) {
			if (ref.kind === "gate") {
				const g = idx.gateIndex[ref.task]?.gates?.[ref.gate];
				return g ? `${ref.task}·${ref.gate} · ${g.title}（${g.status}）` : `${ref.task}·${ref.gate}`;
			}
			const a = idx.askIndex[ref.code];
			return a ? `${ref.code} · ${a.question}（${a.state === "answered" ? "已定" : "待定"}）` : ref.code;
		}
		/** 卡片位置：按被点的那个标签定位（键盘触发、脚本触发的点击没有鼠标坐标）。 */
		const at = (e) => {
			const r = e?.currentTarget?.getBoundingClientRect?.();
			return r ? {
				x: r.left + 8,
				y: r.bottom - 6
			} : {
				x: e?.clientX ?? 40,
				y: e?.clientY ?? 120
			};
		};
		/** 卡片（全局一张）：点了标签打开，Esc / 点外面 / 滚动 / 切换视图就关。 */
		let card = null;
		const cardSubs = /* @__PURE__ */ new Set();
		const setCard = (c) => {
			card = c;
			cardSubs.forEach((f) => f());
		};
		function useCard() {
			return react.useSyncExternalStore((cb) => {
				cardSubs.add(cb);
				return () => {
					cardSubs.delete(cb);
				};
			}, () => card);
		}
		/** 用户消息里的标签点了：打开看板（定位到那个任务）再弹卡片。 */
		function openRefCard(ref, x = 40, y = 120) {
			if (ref.kind === "gate") openBoard(ref.task);
			else openBoard();
			setCard({
				ref,
				x,
				y,
				at: Date.now()
			});
		}
		/** 一行文字里的 #编号和 G / Q 编号都变成按钮。每个按钮把自己的值存进自己的 const（别引用循环变量）。 */
		function RefText({ text, nos, onNo, curTask }) {
			const b = useBoard();
			return h(react.Fragment, null, ...refParts(text, b, curTask).flatMap((part, i) => {
				if (typeof part !== "string") {
					const ref = part.ref;
					return [h("button", {
						key: `ref-${i}`,
						className: "dshm-ref",
						"data-ref": ref.kind === "gate" ? `${ref.task}/${ref.gate}` : ref.code,
						title: refTitle(ref, b),
						onClick: (e) => {
							e.stopPropagation();
							setCard({
								ref,
								...at(e),
								at: Date.now()
							});
						}
					}, part.text)];
				}
				if (!nos || !onNo) return [part];
				return inlineNoParts(part, nos).map((q, j) => {
					if (typeof q === "string") return q;
					const n = q.no;
					return h("button", {
						key: `no-${i}-${j}-${n}`,
						className: "dshm-nolink",
						"data-jump-no": n,
						onClick: () => onNo(n),
						title: `跳到 #${n}`
					}, `#${n}`);
				});
			}));
		}
		function RefCard({ sessions }) {
			const c = useCard();
			const b = useBoard();
			react.useEffect(() => {
				if (!c) return;
				const close = () => setCard(null);
				const onKey = (e) => {
					if (e.key === "Escape") close();
				};
				const onDown = (e) => {
					if (!e.target?.closest?.("[data-testid=dshm-ref-card],.dshm-ref")) close();
				};
				document.addEventListener("keydown", onKey);
				document.addEventListener("mousedown", onDown, true);
				window.addEventListener("scroll", close, true);
				const offNav = (() => {
					const f = () => close();
					navSubs.add(f);
					return () => {
						navSubs.delete(f);
					};
				})();
				return () => {
					document.removeEventListener("keydown", onKey);
					document.removeEventListener("mousedown", onDown, true);
					window.removeEventListener("scroll", close, true);
					offNav();
				};
			}, [c?.at]);
			if (!c) return null;
			const vw = typeof window !== "undefined" ? window.innerWidth : 400;
			const style = {
				left: Math.max(8, Math.min(c.x - 20, vw - 308)),
				top: Math.max(8, c.y + 14)
			};
			if (c.ref.kind === "gate") {
				const ref = c.ref;
				const t = b.gateIndex[ref.task];
				const g = t?.gates?.[ref.gate];
				if (!g) return null;
				const spec = t.spec;
				return h("div", {
					className: "dshm-card",
					"data-testid": "dshm-ref-card",
					role: "dialog",
					style
				}, h("div", { className: "dshm-card-h" }, h("b", null, `${ref.task}·${ref.gate}`), " ", g.title), h("div", { className: "dshm-meta" }, `${t.title}`), h("div", { style: { margin: "4px 0" } }, h("span", { className: `dshm-chip ${g.status === "已验收" ? "ok" : g.status === "打回" ? "bad" : g.status === "进行中" ? "wait" : "mute"}` }, g.status)), h("div", { className: "dshm-meta" }, `产物：${g.produces || "（验收时补）"}`), (g.outputs ?? []).length > 0 && h("div", { className: "dshm-prod" }, ...g.outputs.map((p) => h("button", {
					key: p,
					className: "dshm-link",
					"data-open-path": p,
					title: p,
					onClick: () => openPath(p, sessions, void 0, b.master)
				}, `${basename(p)} ↗`))), spec && h("div", { style: { marginTop: 6 } }, h("button", {
					className: "dshm-link",
					"data-card-spec": "1",
					onClick: () => openPath(spec, sessions, b.master, b.master),
					title: "宿主的预览不支持跳到某一节（G6-1 实测），这里只打开任务书"
				}, "看任务书 ↗")));
			}
			const ref = c.ref;
			const a = b.askIndex[ref.code];
			if (!a) return null;
			return h("div", {
				className: "dshm-card",
				"data-testid": "dshm-ref-card",
				role: "dialog",
				style
			}, h("div", { className: "dshm-card-h" }, h("b", null, ref.code), " ", a.question), h("div", { className: "dshm-meta" }, `任务 ${a.task} · 提出于 ${showTime(a.at)}`), h("div", { style: { marginTop: 4 } }, a.state === "answered" ? h("span", null, h("span", { className: "dshm-chip ok" }, "已定"), ` ${a.answer ?? ""}`) : h("span", { className: "dshm-chip wait" }, "待定")), h("div", { style: { marginTop: 6 } }, h("button", {
				className: "dshm-link",
				onClick: () => {
					setCard(null);
					setNav({
						view: "task",
						task: a.task
					});
				}
			}, `看任务 ${a.task} ↗`)));
		}
		/** 第一次看到的一批只当基线、不通知；之后新出现的条目攒起来，距上次通知满 60 秒才发一条（合并）。 */
		var NotifyBatcher = class {
			windowMs;
			seen = /* @__PURE__ */ new Set();
			primed = false;
			pending = [];
			lastSent = -Infinity;
			constructor(windowMs = 6e4) {
				this.windowMs = windowMs;
			}
			feed(items, now) {
				for (const it of items) {
					if (this.seen.has(it.key)) continue;
					this.seen.add(it.key);
					if (this.primed) this.pending.push(it);
				}
				this.primed = true;
				return this.flush(now);
			}
			flush(now) {
				if (!this.pending.length || now - this.lastSent < this.windowMs) return void 0;
				const list = this.pending;
				this.pending = [];
				this.lastSent = now;
				const session = list.find((x) => x.session)?.session;
				return {
					title: list.length === 1 ? "总管看板" : `总管看板：${list.length} 件事`,
					body: list.slice(0, 5).map((x) => x.text).join("\n") + (list.length > 5 ? `\n……还有 ${list.length - 5} 件` : ""),
					...session ? { session } : {}
				};
			}
		};
		/** 从 state 里取出「需要你看一眼」的条目。 */
		function notifyItems(data) {
			const out = [];
			for (const a of data?.asks ?? []) out.push({
				key: `ask:${a.id}`,
				text: `等你定 ${a.code ?? `#${a.id}`}（${a.task}）：${a.question}`
			});
			for (const t of data?.tasks ?? []) if (!t.closed && NEEDS_YOU.has(t.state)) out.push({
				key: `task:${t.id}:${t.state}`,
				text: `${t.id} ${t.state}：${t.title}`
			});
			for (const w of data?.waiting ?? []) out.push({
				key: `wait:${w.session}:${w.since}`,
				text: `⏳ ${w.title} 等你${w.kind === "approval" ? "批准" : "回答"}：${w.label}`,
				session: w.session
			});
			return out;
		}
		let nav = { view: "list" };
		const navSubs = /* @__PURE__ */ new Set();
		const setNav = (n) => {
			nav = n;
			navSubs.forEach((f) => f());
		};
		function useNav() {
			return react.useSyncExternalStore((cb) => {
				navSubs.add(cb);
				return () => {
					navSubs.delete(cb);
				};
			}, () => nav);
		}
		let rootCtx;
		/** 打开右侧栏看板（可直接定位到某任务）。 */
		function openBoard(task) {
			if (task) setNav({
				view: "task",
				task
			});
			try {
				rootCtx?.sidebarRight?.openTab(BOARD_KIND);
			} catch (e) {
				console.warn("[vssaros-master] 打开看板失败", e);
			}
		}
		/** 打开某个会话，并（可选）往它的输入框末尾预填一段文字。 */
		function openSessionWith(sessionId, prompt) {
			const fill = () => {
				const binding = rootCtx?.sessions?.binding?.(sessionId);
				if (!binding) return false;
				try {
					rootCtx.get("conversation").input.requestDraftInitialization(binding, {
						prompt,
						whenDraftExists: "append"
					});
				} catch (e) {
					console.warn("[vssaros-master] 预填失败", e);
				}
				return true;
			};
			if (prompt && !fill()) setTimeout(fill, 800);
			try {
				rootCtx?.uiWorkspace?.openSession(sessionId);
			} catch (e) {
				console.warn("[vssaros-master] 打开会话失败", e);
			}
		}
		/** 看板里的一行提示（路径被拒等）；4 秒后消失。 */
		let notice = null;
		const noticeSubs = /* @__PURE__ */ new Set();
		const showNotice = (text) => {
			const at = Date.now();
			notice = {
				text,
				at
			};
			noticeSubs.forEach((f) => f());
			setTimeout(() => {
				if (notice?.at === at) {
					notice = null;
					noticeSubs.forEach((f) => f());
				}
			}, 4e3);
		};
		/** G14 ⑨：收起 / 归档后 5 秒内可撤销（只撤最近一次） */
		let undoBox = null;
		const undoSubs = /* @__PURE__ */ new Set();
		const showUndo = (text, undo, sid) => {
			const at = Date.now();
			undoBox = {
				text,
				undo,
				sid,
				at
			};
			undoSubs.forEach((f) => f());
			setTimeout(() => {
				if (undoBox?.at === at) {
					undoBox = null;
					undoSubs.forEach((f) => f());
				}
			}, 5e3);
		};
		const clearUndo = () => {
			undoBox = null;
			undoSubs.forEach((f) => f());
		};
		function useUndo() {
			return react.useSyncExternalStore((cb) => {
				undoSubs.add(cb);
				return () => {
					undoSubs.delete(cb);
				};
			}, () => undoBox);
		}
		const VIEW_ACT_TEXT = {
			hide: "已收起",
			unhide: "已取消收起",
			archive: "已归档",
			restore: "已恢复"
		};
		function useNotice() {
			return react.useSyncExternalStore((cb) => {
				noticeSubs.add(cb);
				return () => {
					noticeSubs.delete(cb);
				};
			}, () => notice);
		}
		let docsRoot = null;
		/** Markdown 里点了文件链接：先过白名单再打开。 */
		function openChecked(p, sessions, prefer, master = LEGACY_MASTER) {
			const base = (sessions.find((s) => s.id === prefer) ?? sessions.find((s) => s.id === master))?.cwd;
			const r = checkPath(p, [...sessions.map((s) => String(s.cwd ?? "")), ...docsRoot ? [docsRoot] : []], base);
			if (!r.ok) {
				showNotice(`没有打开「${p}」：${r.why}`);
				return;
			}
			openPath(r.abs, sessions, prefer, master);
		}
		function openPath(p, sessions, prefer, master = LEGACY_MASTER) {
			const abs = normalizeWinPath(p);
			const under = (s) => underRoot(abs, normalizeWinPath(String(s.cwd ?? "")).replace(/\/+$/, ""));
			const owner = sessions.find((s) => s.id === prefer && under(s)) ?? sessions.find(under) ?? sessions.find((s) => s.id === master);
			if (!owner) return;
			try {
				rootCtx.get("uiWorkspace")?.openSession(owner.id);
			} catch {}
			setTimeout(() => {
				try {
					rootCtx.get("sidebarRight")?.openResource(fileAddress(owner.id, owner.cwd, abs));
				} catch (e) {
					console.warn("[vssaros-master] 打开预览失败", e);
				}
			}, 700);
		}
		const CSS = `
.dshm{--dshm-run:var(--dsw-alias-brand-text);--dshm-wait:var(--dsw-alias-state-warn-primary);--dshm-ok:var(--dsw-alias-state-success-primary);--dshm-bad:var(--dsw-alias-state-error-primary);--dshm-line:var(--dsw-alias-border-l3,#8883);--dshm-mute:var(--dsw-alias-label-secondary,#8b8b93);
  height:100%;display:flex;flex-direction:column;box-sizing:border-box;color:var(--dsw-alias-label-primary,inherit);font-size:13px;line-height:1.5;min-width:0;overflow:hidden}
.dshm *{box-sizing:border-box}
.dshm-hd{padding:10px 14px 6px;border-bottom:1px solid var(--dshm-line)}
.dshm-hd h2{font-size:15px;margin:0;font-weight:650;overflow-wrap:anywhere}
.dshm-meta{font-size:11px;color:var(--dshm-mute)}
.dshm-tools{display:flex;flex-wrap:nowrap;gap:6px;padding:8px 14px;border-bottom:1px solid var(--dshm-line);overflow-x:auto;scrollbar-width:none}
.dshm-tools::-webkit-scrollbar{display:none}
.dshm-tools.wrap{flex-wrap:wrap;overflow-x:visible}
.dshm-btn{flex:none;font:inherit;font-size:12px;padding:3px 9px;min-height:28px;border:1px solid var(--dshm-line);border-radius:6px;background:transparent;color:inherit;cursor:pointer;white-space:nowrap}
.dshm-btn:hover{background:var(--dsw-alias-interactive-bg-hover,#8882)}
.dshm-btn[aria-pressed=true]{background:var(--dshm-run);border-color:var(--dshm-run);color:var(--dsw-alias-bg-base)}
.dshm-btn.go{background:var(--dshm-ok);border-color:var(--dshm-ok);color:var(--dsw-alias-bg-base)}
.dshm-btn.no{border-color:var(--dshm-bad);color:var(--dshm-bad)}
.dshm-btn.primary{border-color:var(--dshm-run);color:var(--dsw-alias-brand-text,#6ea8fe)}
.dshm-touch .dshm-btn{min-height:36px}
.dshm-body{flex:1;min-height:0;overflow:auto}
.dshm-grp{font-size:12px;font-weight:600;color:var(--dshm-mute);padding:10px 14px 4px}
.dshm-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 8px;padding:8px 14px 8px 11px;border-left:3px solid transparent;cursor:pointer;width:100%;text-align:left;background:transparent;border-top:0;border-right:0;border-bottom:0;color:inherit;font:inherit}
.dshm-row:hover{background:var(--dsw-alias-interactive-bg-hover,#8882)}
.dshm-row.need{border-left-color:var(--dshm-wait)}
.dshm-rowwrap{display:flex;align-items:stretch;flex-wrap:wrap}.dshm-rowact{border:0;background:none;color:var(--dshm-mute);cursor:pointer;padding:0 6px;font-size:12px;white-space:nowrap}.dshm-rowact:hover{color:inherit}.dshm-rowwrap>.dshm-row{flex:1;min-width:0}.dshm-focus{border:0;background:none;color:var(--dshm-mute);cursor:pointer;padding:0 12px;font-size:16px}.dshm-focus.on{color:var(--dshm-wait)}.dshm-grp-btn{display:block;width:100%;text-align:left;border:0;background:none;cursor:pointer;font:inherit;color:inherit}
.dshm-sb{padding:6px 14px 8px;border-bottom:1px solid var(--dshm-line);display:flex;flex-direction:column;gap:4px}.dshm-sb [data-live=running]{border-color:var(--dshm-run)}.dshm-sb .cnt-on{border-color:var(--dshm-wait);color:var(--dshm-wait)}.dshm-sb .cnt-bad{border-color:var(--dshm-bad);color:var(--dshm-bad)}
.dshm-rid{font-weight:700;white-space:nowrap}.dshm-rt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshm-rm{grid-column:2/4;font-size:11px;color:var(--dshm-mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dshm-chip{display:inline-block;padding:0 7px;border-radius:9px;font-size:11px;color:var(--dsw-alias-bg-base);white-space:nowrap;line-height:18px}
.dshm-chip.run{background:var(--dshm-run)}.dshm-chip.wait{background:var(--dshm-wait)}.dshm-chip.ok{background:var(--dshm-ok)}.dshm-chip.bad{background:var(--dshm-bad)}.dshm-chip.mute{background:var(--dsw-alias-label-tertiary)}
.dshm-gate{display:inline-block;font-size:10px;border:1px solid var(--dshm-line);border-radius:4px;padding:0 4px;margin-right:3px;color:var(--dshm-mute)}
.dshm-gate.passed{color:var(--dshm-ok);border-color:var(--dshm-ok)}.dshm-gate.current{color:var(--dshm-wait);border-color:var(--dshm-wait)}.dshm-gate.rejected{color:var(--dshm-bad);border-color:var(--dshm-bad)}
.dshm-prod{display:flex;flex-wrap:wrap;gap:4px 6px;margin-top:6px;align-items:center}
.dshm-prod .dshm-link{font-size:12px}
.dshm-ask{margin:6px 14px;border:1px dashed var(--dshm-wait);border-radius:8px;padding:8px 10px}
.dshm-acts{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
.dshm-ev{display:grid;grid-template-columns:44px minmax(0,1fr);gap:8px;padding:7px 14px;border-bottom:1px solid var(--dshm-line)}
.dshm-ev .t{color:var(--dshm-mute);font-size:11px;padding-top:1px}
.dshm-ev .k{font-size:11px;color:var(--dshm-mute);margin-right:6px}
.dshm-why{font-size:10px;color:var(--dshm-mute);border:1px solid var(--dshm-line);border-radius:4px;padding:0 4px;margin-right:6px;white-space:nowrap}
.dshm-link{color:var(--dsw-alias-brand-text,#6ea8fe);cursor:pointer;background:none;border:0;padding:0;font:inherit;font-size:11px;white-space:nowrap}
.dshm-txt{overflow-wrap:anywhere;min-width:0}
.dshm-no{color:var(--dshm-mute);font-size:11px;margin-left:4px}
.dshm-wait{padding:6px 14px;border-bottom:1px solid var(--dshm-line);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 18%,transparent)}
.dshm-wait-row{display:block;width:100%;text-align:left;background:none;border:0;color:inherit;font:inherit;font-size:12px;padding:3px 0;cursor:pointer;overflow-wrap:anywhere}
.dshm-nolink{color:var(--dsw-alias-brand-text,#6ea8fe);cursor:pointer;background:none;border:0;padding:0;font:inherit}
.dshm-ev.flash{animation:dshm-flash 1.6s ease-out}
@keyframes dshm-flash{0%{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,transparent)}100%{background:transparent}}
.dshm-full{margin-top:6px;border-left:2px solid var(--dshm-line);padding-left:10px;min-width:0;overflow-x:auto}
.dshm-part{margin:6px 0}
.dshm-part .who{font-size:11px;color:var(--dshm-mute)}
.dshm-foot{border-top:1px solid var(--dshm-line);padding:8px 14px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.dshm-err{color:var(--dshm-bad);font-size:12px;padding:4px 14px}
.dshm-pill{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--dsw-alias-label-secondary,#8b8b93);border:1px solid var(--dsw-alias-border-l3,#8883);border-radius:6px;padding:0 6px;margin-top:6px;cursor:pointer;background:transparent;font-family:inherit}
.dshm-pill b{color:var(--dsw-alias-brand-text,#6ea8fe);font-weight:600}
.dshm-taskref{display:inline-block;background:color-mix(in srgb,var(--dsw-alias-brand-text) 22%,transparent);color:var(--dsw-alias-brand-text,#6ea8fe);border-radius:6px;padding:0 5px;cursor:pointer}
.dshm-ref{color:var(--dsw-alias-brand-text,#6ea8fe);cursor:pointer;background:none;border:0;padding:0;font:inherit;text-decoration:underline dotted;text-underline-offset:2px}
button.dshm-gate.dshm-ref{text-decoration:none;font-size:11px;padding:1px 5px;margin-bottom:3px}
.dshm-card{position:fixed;z-index:50;width:300px;max-width:calc(100vw - 16px);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base));color:inherit;border:1px solid var(--dshm-line);border-radius:10px;padding:10px 12px;box-shadow:0 8px 24px var(--dsw-alias-border-l3);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.dshm-card-h{margin-bottom:2px}
.dshm-hbtn{font:inherit;font-size:12px;padding:1px 8px;min-height:24px;border:1px solid var(--dsw-alias-border-l3,#8883);border-radius:6px;background:transparent;color:inherit;cursor:pointer;white-space:nowrap}
`;
		function ensureStyle() {
			if (typeof document === "undefined" || document.getElementById("vssaros-master-panel-css")) return;
			const s = document.createElement("style");
			s.id = "vssaros-master-panel-css";
			s.textContent = CSS;
			document.head.appendChild(s);
		}
		const PollActive = react.createContext(true);
		function usePoll(fn, deps, ms = 3e3, enabled = true) {
			const active = react.useContext(PollActive);
			const root = react.useRef(null);
			const key = JSON.stringify(deps);
			const [snapshot, setSnapshot] = react.useState({ key });
			const fnRef = react.useRef(fn);
			fnRef.current = fn;
			const control = react.useRef(null);
			/** 后台页签和 display:none 的工作台都不取数；隐藏属性变化时立刻恢复可见的轮询。 */
			const visible = react.useCallback(() => {
				const node = root.current;
				if (document.visibilityState === "hidden" || !node) return document.visibilityState !== "hidden";
				for (let frame = node.closest("[data-vssaros-workbench]"); frame; frame = frame.parentElement?.closest("[data-vssaros-workbench]") ?? null) if (frame.hasAttribute("hidden")) return false;
				if (node.getClientRects().length > 0) return true;
				return false;
			}, []);
			const bindRoot = react.useCallback((node) => {
				root.current = node;
			}, []);
			react.useEffect(() => {
				if (!active || !enabled) return;
				const poller = createPoller({
					load: () => fnRef.current(),
					visible,
					interval: ms,
					onData: (data) => setSnapshot({
						key,
						data
					}),
					onError: (error) => setSnapshot((old) => ({
						key,
						data: old.key === key ? old.data : void 0,
						error: String(error?.message ?? error)
					})),
					onVisibilityChange(listen) {
						const frame = root.current?.closest("[data-vssaros-workbench]") ?? root.current;
						const onDocumentVisibility = () => listen();
						document.addEventListener("visibilitychange", onDocumentVisibility);
						const observer = frame ? new MutationObserver(() => listen()) : void 0;
						observer?.observe(frame, {
							attributes: true,
							attributeFilter: [
								"hidden",
								"style",
								"class"
							]
						});
						return () => {
							document.removeEventListener("visibilitychange", onDocumentVisibility);
							observer?.disconnect();
						};
					}
				});
				control.current = poller;
				return () => {
					poller.dispose();
					if (control.current === poller) control.current = null;
				};
			}, [
				key,
				active,
				ms,
				visible,
				enabled
			]);
			return {
				data: snapshot.key === key ? snapshot.data : void 0,
				error: snapshot.key === key ? snapshot.error : void 0,
				reload: () => control.current?.request(),
				root: bindRoot
			};
		}
		function Md({ text, sessions, prefer, nos, onNo, curTask }) {
			const b = useBoard();
			text = escapeIntrawordStars(linkRefs(nos?.size ? linkItemNos(text, nos) : text, b, curTask));
			let P;
			try {
				P = require("@deepseek-ai/dsh-client-ui-primitives");
			} catch {
				P = void 0;
			}
			if (!P?.MarkdownText) return h("div", { style: { whiteSpace: "pre-wrap" } }, text);
			const body = h(P.MarkdownText, { text });
			if (!P.MarkdownDelegateProvider) return body;
			return h(P.MarkdownDelegateProvider, {
				openFile: (x) => {
					const p = typeof x === "string" ? x : x?.path ?? x?.target;
					if (typeof p !== "string") return;
					const m = /^dshm-item\/(\d+)$/.exec(p);
					if (m) {
						const n = Number(m[1]);
						onNo?.(n);
						return;
					}
					const g = /^dshm-gate\/([^/]+)\/([^/]+)$/.exec(p);
					if (g) {
						const ref = {
							kind: "gate",
							task: g[1],
							gate: g[2]
						};
						setCard({
							ref,
							x: 60,
							y: 160,
							at: Date.now()
						});
						return;
					}
					const q = /^dshm-q\/(Q\d{4}-\d{1,3})$/.exec(p);
					if (q) {
						const ref = {
							kind: "q",
							code: q[1]
						};
						setCard({
							ref,
							x: 60,
							y: 160,
							at: Date.now()
						});
						return;
					}
					openChecked(p, sessions, prefer, b.master);
				},
				openExternalLink: (u) => {
					if (/^https:\/\//.test(u)) window.open(u, "_blank", "noopener,noreferrer");
					else showNotice(`只打开 https 链接：${u}`);
				},
				children: body
			});
		}
		const NOTIFY_PREF = "vssaros-master.notify";
		const readPref = () => {
			try {
				return localStorage.getItem(NOTIFY_PREF) === "1";
			} catch {
				return false;
			}
		};
		const writePref = (v) => {
			try {
				localStorage.setItem(NOTIFY_PREF, v ? "1" : "0");
			} catch {}
		};
		function useNotify(data) {
			const supported = typeof window !== "undefined" && "Notification" in window;
			const [on, setOn] = react.useState(() => supported && readPref() && window.Notification.permission === "granted");
			const batcher = react.useRef(new NotifyBatcher());
			const fire = (msg) => {
				if (!msg || !on) return;
				try {
					const n = new window.Notification(msg.title, {
						body: msg.body,
						tag: "vssaros-master"
					});
					const sid = msg.session;
					if (sid) n.onclick = () => {
						try {
							window.focus();
						} catch {}
						openSessionWith(sid);
						try {
							n.close();
						} catch {}
					};
				} catch {}
			};
			react.useEffect(() => {
				if (data) fire(batcher.current.feed(notifyItems(data), Date.now()));
			}, [data, on]);
			react.useEffect(() => {
				if (!on) return;
				const t = setInterval(() => fire(batcher.current.flush(Date.now())), 1e4);
				return () => clearInterval(t);
			}, [on]);
			const toggle = async () => {
				if (!supported) return;
				if (on) {
					setOn(false);
					writePref(false);
					return;
				}
				const ok = await window.Notification.requestPermission().catch(() => "denied") === "granted";
				setOn(ok);
				writePref(ok);
			};
			return {
				on,
				toggle,
				supported
			};
		}
		function Board({ sessionId }) {
			ensureStyle();
			const n = useNav();
			const [archived, setArchived] = react.useState(false);
			const [hiddenView, setHiddenView] = react.useState(false);
			const undo = useUndo();
			const [mine, setMine] = react.useState(false);
			const [q, setQ] = react.useState("");
			const [fState, setFState] = react.useState("");
			const [fOwner, setFOwner] = react.useState("");
			const viewName = archived ? "archived" : hiddenView ? "hidden" : "active";
			const st = usePoll(() => getJson(withSession(`/api/vssaros-master/state?view=${viewName}`, sessionId)), [viewName, sessionId]);
			const notify = useNotify(st.data);
			const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
			const sessions = st.data?.sessions ?? [];
			if (st.data?.docsRoot) docsRoot = st.data.docsRoot;
			const note = useNotice();
			const needCount = (st.data?.tasks ?? []).filter(needsYou).length;
			const [pauseErr, setPauseErr] = react.useState();
			const togglePause = async () => {
				setPauseErr(void 0);
				try {
					await postJson(withSession("/api/vssaros-master/action", sessionId), { action: st.data?.paused ? "resume" : "pause" });
					st.reload();
				} catch (e) {
					setPauseErr(e.message);
				}
			};
			const master = st.data?.master ?? LEGACY_MASTER;
			const bctx = react.useMemo(() => ({
				sid: sessionId,
				master,
				project: st.data?.project ?? null,
				gateIndex: st.data?.gateIndex ?? {},
				askIndex: st.data?.askIndex ?? {},
				readonly: !!st.data?.archived
			}), [sessionId, st.data]);
			if (st.data) lastRefs = {
				gateIndex: bctx.gateIndex,
				askIndex: bctx.askIndex
			};
			const unitKey = st.data ? st.data.project?.id ?? "" : void 0;
			react.useEffect(() => {
				if (unitKey === void 0) return;
				if (lastUnitKey !== void 0 && lastUnitKey !== unitKey) {
					setCard(null);
					if (nav.view === "task") setNav({ view: "list" });
				}
				lastUnitKey = unitKey;
			}, [unitKey]);
			return h(BoardCtx.Provider, { value: bctx }, h("div", {
				ref: st.root,
				className: `dshm${touch ? " dshm-touch" : ""}`,
				"data-testid": "vssaros-master-board",
				...st.data?.project ? { "data-project": st.data.project.id } : {}
			}, h(RefCard, { sessions }), st.data?.notOpened && h("div", {
				className: "dshm-wait",
				"data-testid": "dshm-not-opened"
			}, h("div", null, "这个工作区还没开张：在这个工作区新建会话，预设选「vssaros-master 总管」，就会开张成一个项目。下面是旧的看板。"), (st.data.projects ?? []).length > 0 && h("div", { style: { marginTop: 4 } }, "已开张的项目：", ...st.data.projects.map((p) => {
				const m = p.master;
				return h("button", {
					key: p.id,
					className: "dshm-link",
					style: { marginLeft: 6 },
					onClick: () => openSessionWith(m)
				}, `${p.id} ↗`);
			}))), st.data?.paused && h("div", {
				className: "dshm-wait",
				"data-testid": "dshm-paused",
				role: "status"
			}, `项目已暂停 · ${showTime(st.data.paused.at)}${st.data.paused.by === "user" ? "" : ` · ${st.data.paused.by} 暂停的`}${st.data.paused.reason ? ` · ${st.data.paused.reason}` : ""}：不跑定时巡检，成员一轮结束没回报也不提醒总管；你直接找总管照常干活。要恢复点上面的「恢复」。`), pauseErr && h("div", {
				className: "dshm-err",
				role: "alert"
			}, pauseErr), st.data?.archived && h("div", {
				className: "dshm-wait",
				"data-testid": "dshm-archived"
			}, `旧单元已存档（只读）${st.data.archived.at ? ` · ${showTime(st.data.archived.at)}` : ""}：这里的任务只能看，不再投递、不再提醒；新的工作在项目里做。`), note && h("div", {
				className: "dshm-err",
				"data-testid": "dshm-notice",
				role: "status"
			}, note.text), undo && h("div", {
				className: "dshm-wait",
				"data-testid": "dshm-undo",
				role: "status"
			}, `${undo.text} `, h("button", {
				className: "dshm-link",
				"data-testid": "dshm-undo-btn",
				onClick: async () => {
					const u = undo;
					clearUndo();
					try {
						await postJson(withSession("/api/vssaros-master/action", u.sid ?? sessionId), u.undo);
					} catch {}
					st.reload();
				}
			}, "撤销")), (st.data?.waiting ?? []).length > 0 && h("div", {
				className: "dshm-wait",
				"data-testid": "dshm-waiting",
				role: "status"
			}, ...st.data.waiting.map((w) => {
				const sid = w.session;
				return h("button", {
					key: `${sid}-${w.since}`,
					className: "dshm-wait-row",
					"data-wait-session": sid,
					onClick: () => openSessionWith(sid),
					title: "去那个会话里点"
				}, `⏳ ${w.title} 等你${w.kind === "approval" ? "批准" : "回答"} ${w.minutes} 分钟${w.label ? `：${w.label}` : ""} · 去处理 ↗`);
			})), n.view === "task" ? h(TaskView, {
				task: n.task,
				sessions,
				now: st.data?.now,
				onChanged: st.reload
			}) : h(react.Fragment, null, h("div", { className: "dshm-hd" }, h("h2", null, "总管看板"), h("div", {
				className: "dshm-meta",
				"data-testid": "dshm-board-meta"
			}, st.data ? `${st.data.project ? `项目 ${st.data.project.id} · ` : ""}总管 ${{
				running: "忙",
				idle: "空闲",
				cold: "未加载"
			}[sessions.find((s) => s.id === master)?.live] ?? "—"} · 北京时间 ${showTime(st.data.now)} · ${sessions.filter((s) => s.role === "exec" && s.status !== "closed").length} 个${st.data.project ? "成员" : "执行会话"}` : "加载中…")), st.data?.statusBar && h(StatusBar, {
				sb: st.data.statusBar,
				now: st.data.now,
				waiting: st.data.waiting ?? [],
				tasks: st.data.tasks ?? [],
				onAsks: () => setMine(true),
				onTask: (task) => setNav({
					view: "task",
					task
				})
			}), h("div", {
				className: "dshm-tools wrap",
				"data-testid": "dshm-board-tools",
				role: "toolbar"
			}, !bctx.readonly && h("button", {
				className: "dshm-btn go",
				onClick: () => openSessionWith(master, "新任务："),
				title: "打开总管会话并预填「新任务：」，标题由总管起"
			}, "＋ 新任务"), !bctx.readonly && st.data?.project && h("button", {
				className: "dshm-btn",
				"data-testid": "dshm-pause",
				"aria-pressed": !!st.data?.paused,
				onClick: togglePause,
				title: st.data?.paused ? "恢复：重建定时巡检保底，提醒照常" : "暂停：删掉定时巡检保底、成员一轮结束不提醒总管；总管的工具和派活照常"
			}, st.data?.paused ? "恢复" : "暂停总管"), h("button", {
				className: "dshm-btn",
				"aria-pressed": n.view === "list" && !archived && !hiddenView,
				onClick: () => {
					setArchived(false);
					setHiddenView(false);
					setNav({ view: "list" });
				}
			}, "近 7 天"), h("button", {
				className: "dshm-btn",
				"aria-pressed": mine,
				onClick: () => setMine((x) => !x)
			}, `只看等我（${needCount}）`), h("button", {
				className: "dshm-btn",
				"aria-pressed": archived,
				onClick: () => {
					setArchived((x) => !x);
					setHiddenView(false);
					setNav({ view: "list" });
				}
			}, "已归档"), h("button", {
				className: "dshm-btn",
				"data-testid": "dshm-view-hidden",
				"aria-pressed": hiddenView,
				onClick: () => {
					setHiddenView((x) => !x);
					setArchived(false);
					setNav({ view: "list" });
				}
			}, `已收起（${st.data?.hiddenCount ?? 0}）`), h("button", {
				className: "dshm-btn",
				"aria-pressed": n.view === "sessions",
				onClick: () => setNav(n.view === "sessions" ? { view: "list" } : { view: "sessions" })
			}, `会话（${sessions.length}）`), notify.supported && h("button", {
				className: "dshm-btn",
				"aria-pressed": notify.on,
				onClick: notify.toggle,
				title: "有等你定或需要你处理的任务时提醒（60 秒内合并成一条）"
			}, notify.on ? "通知：开" : "通知：关")), st.error && h("div", { className: "dshm-err" }, st.error), h("div", { className: "dshm-body" }, n.view === "sessions" ? h(SessionsList, {
				sessions,
				now: st.data?.now,
				unenrolled: st.data?.unenrolled ?? []
			}) : h(react.Fragment, null, h(SearchBar, {
				tasks: st.data?.tasks ?? [],
				q,
				setQ,
				fState,
				setFState,
				fOwner,
				setFOwner
			}), h(TaskList, {
				data: st.data && (q || fState || fOwner) ? {
					...st.data,
					tasks: matchTasks(st.data.tasks ?? [], q, {
						state: fState,
						owner: fOwner
					})
				} : st.data,
				mine,
				archived,
				view: viewName,
				onChanged: st.reload
			}), h(Unenrolled, {
				list: st.data?.unenrolled ?? [],
				now: st.data?.now
			}))))));
		}
		/** G14 ⑦：搜索框 + 状态 / 负责两个下拉（选项按当前列表里实际出现的值）；有条件时显示「显示 n / m 个 · 清除」。 */
		function SearchBar({ tasks, q, setQ, fState, setFState, fOwner, setFOwner }) {
			const opt = filterOptions(tasks);
			const shown = q || fState || fOwner ? matchTasks(tasks, q, {
				state: fState,
				owner: fOwner
			}).length : tasks.length;
			const sel = (testid, label, v, set, list) => h("select", {
				className: "dshm-btn",
				"data-testid": testid,
				"aria-label": label,
				value: v,
				onChange: (e) => set(e.target.value)
			}, h("option", { value: "" }, `${label}：全部`), ...list.map((x) => h("option", {
				key: x,
				value: x
			}, x)));
			return h("div", {
				className: "dshm-tools wrap",
				"data-testid": "dshm-search",
				role: "search"
			}, h("input", {
				className: "dshm-btn",
				"data-testid": "dshm-search-q",
				type: "search",
				placeholder: "搜索：编号 / 标题 / 负责 / 回报",
				value: q,
				style: {
					minWidth: 160,
					flex: "1 1 160px"
				},
				onChange: (e) => setQ(e.target.value),
				onKeyDown: (e) => {
					if (e.key === "Escape") setQ("");
				}
			}), sel("dshm-filter-state", "状态", fState, setFState, opt.states), sel("dshm-filter-owner", "负责", fOwner, setFOwner, opt.owners), (q || fState || fOwner) && h("span", {
				className: "dshm-meta",
				"data-testid": "dshm-search-count"
			}, `显示 ${shown} / ${tasks.length} 个 `, h("button", {
				className: "dshm-link",
				onClick: () => {
					setQ("");
					setFState("");
					setFOwner("");
				}
			}, "清除")));
		}
		/**
		* G11-2 总管状态栏。「正在」只有工具名 + 说明（服务端已裁好，见 status-bar.ts）；计数可点：
		* 等你定 ⇒ 只看等我；等你点 ⇒ 打开第一个在等你点的会话；受阻 ⇒ 打开第一件受阻的任务。成员块点了打开那个会话。
		*/
		function StatusBar({ sb, now, waiting, tasks, onAsks, onTask }) {
			const live = (x) => ({
				running: "忙",
				idle: "空闲",
				cold: "未加载"
			})[x] ?? "—";
			const blocked = tasks.find((t) => t.state === "受阻");
			const count = (key, label, n, onClick, bad = key === "blocked", title) => h("button", {
				key,
				className: `dshm-btn${n ? bad ? " cnt-bad" : " cnt-on" : ""}`,
				"data-count": key,
				"data-n": n,
				...bad && n ? { "data-overdue": "1" } : {},
				...title ? { title } : {},
				disabled: !n || !onClick,
				onClick
			}, `${label} ${n}`);
			return h("div", {
				className: "dshm-sb",
				"data-testid": "dshm-status-bar",
				role: "status"
			}, h("div", {
				className: "dshm-meta",
				"data-testid": "dshm-sb-master",
				"data-live": sb.master.live
			}, `总管 ${live(sb.master.live)}`, sb.master.doing ? ` · ${sb.master.live === "running" ? "正在" : "上一步"}：${sb.master.doing}${sb.master.doingAt ? `（${showTime(sb.master.doingAt, now)}）` : ""}` : "", h("span", { "data-testid": "dshm-sb-next" }, ` · 下次保底 ${sb.nextSchedule ? showTime(sb.nextSchedule, now) : "—"}`), sb.nextReminder ? h("span", {
				"data-testid": "dshm-sb-reminder",
				title: sb.nextReminder.text
			}, ` · 下次提醒 ${showTime(sb.nextReminder.at, now)}`) : null), h("div", {
				className: "dshm-tools wrap",
				"data-testid": "dshm-sb-counts"
			}, count("asks", "等你定", sb.counts.asks, onAsks, !!sb.counts.asksOverdue, sb.counts.asksOldestMin != null ? `最早一件已挂 ${sb.counts.asksOldestMin >= 120 ? `${Math.floor(sb.counts.asksOldestMin / 60)} 小时` : `${sb.counts.asksOldestMin} 分钟`}${sb.counts.asksOverdue ? "，超过 2 小时" : ""}` : void 0), count("waiting", "等你点", sb.counts.waiting, waiting[0] ? () => openSessionWith(waiting[0].session) : void 0), count("blocked", "受阻", sb.counts.blocked, blocked ? () => onTask(blocked.id) : void 0)), sb.members.length > 0 && h("div", {
				className: "dshm-tools wrap",
				"data-testid": "dshm-sb-members"
			}, ...sb.members.map((m) => h("button", {
				key: m.id,
				className: "dshm-btn",
				"data-member": m.id,
				"data-live": m.live,
				onClick: () => openSessionWith(m.id),
				title: m.title
			}, `${m.id} ${live(m.live)}${m.tasks.length ? ` · ${m.tasks.map((t) => `${t.id}${t.gate ? `/${t.gate}` : ""}${t.state === "受阻" ? "（受阻）" : ""}`).join("、")}` : " · 没活"}`))));
		}
		/** G6-3 未入编：项目工作区里用别的预设建的会话（看得到，但不归总管管）。 */
		function Unenrolled({ list, now }) {
			if (!list.length) return null;
			return h("div", { "data-testid": "dshm-unenrolled" }, h("div", { className: "dshm-grp" }, `未入编的会话 · ${list.length}`), ...list.map((u) => {
				const sid = u.session;
				return h("div", {
					key: sid,
					className: "dshm-ev",
					"data-unenrolled": sid,
					style: { gridTemplateColumns: "minmax(0,1fr) auto" }
				}, h("div", { className: "dshm-txt" }, h("b", null, sid), h("div", { className: "dshm-meta" }, `${showTime(u.at, now)} 在这个项目里新建 · 预设 ${u.preset ?? "—"} · 不归总管管（要它干活请总管用 master_spawn 建成员）`)), h("button", {
					className: "dshm-btn",
					onClick: () => openSessionWith(sid)
				}, "打开 ↗"));
			}));
		}
		/** 上一次看板显示的是哪个单元（项目 ID；旧单元是空串）。 */
		let lastUnitKey;
		/** 最近一次看板拉到的编号表（用户消息里的标签悬停时用；拿不到就只显示编号）。 */
		let lastRefs = {
			gateIndex: {},
			askIndex: {}
		};
		/** G11-3：组的折叠状态（只是显示偏好，存浏览器、每台设备各一份；Focus 本身存项目库）。读写失败就当没有。 */
		const COLLAPSE_KEY = "dshm.collapsed.v1";
		const loadCollapsed = () => {
			try {
				return JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? "{}") ?? {};
			} catch {
				return {};
			}
		};
		const saveCollapsed = (v) => {
			try {
				localStorage.setItem(COLLAPSE_KEY, JSON.stringify(v));
			} catch {}
		};
		function TaskList({ data, mine, archived, onChanged, view }) {
			const tasks = data?.tasks ?? [];
			const asks = data?.asks ?? [];
			const [collapsed, setCollapsed] = react.useState(loadCollapsed);
			const groups = listGroups(tasks, {
				mine,
				archived,
				today: String(data?.now ?? "").slice(0, 10)
			});
			const isClosed = (g) => collapsed[g.key] ?? g.collapsedByDefault;
			const toggle = (g) => setCollapsed((c) => {
				const v = {
					...c,
					[g.key]: !isClosed(g)
				};
				saveCollapsed(v);
				return v;
			});
			const orphans = archived ? [] : orphanAsks(asks, tasks);
			const og = {
				key: "orphan-asks",
				collapsedByDefault: false
			};
			return h(react.Fragment, null, ...orphans.length ? [h("button", {
				key: "grp-orphan-asks",
				className: "dshm-grp dshm-grp-btn",
				"data-group": og.key,
				"aria-expanded": !isClosed(og),
				onClick: () => toggle(og)
			}, `${isClosed(og) ? "▸" : "▾"} 还没建任务的提问 · ${orphans.length}`), ...isClosed(og) ? [] : orphans.map((a) => h(AskCard, {
				key: `ask-${a.id}`,
				a,
				onChanged
			}))] : [], ...groups.flatMap((g) => [h("button", {
				key: `grp-${g.key}`,
				className: "dshm-grp dshm-grp-btn",
				"data-group": g.key,
				"aria-expanded": !isClosed(g),
				onClick: () => toggle(g)
			}, `${isClosed(g) ? "▸" : "▾"} ${g.name} · ${g.list.length}`), ...isClosed(g) ? [] : g.list.flatMap((t) => [h(TaskRow, {
				key: t.id,
				t,
				now: data?.now,
				onChanged,
				view
			}), ...asks.filter((a) => a.task === t.id).map((a) => h(AskCard, {
				key: `ask-${a.id}`,
				a,
				onChanged
			}))])]), tasks.length === 0 && orphans.length === 0 && h("div", {
				className: "dshm-meta",
				style: { padding: "12px 14px" }
			}, view === "hidden" ? "没有收起的任务" : archived ? "没有已归档的任务" : "这个视图里没有任务"));
		}
		function TaskRow({ t, now, onChanged, view }) {
			const b = useBoard();
			const need = needsYou(t);
			const label = stateLabel(t);
			const [err, setErr] = react.useState();
			const [editing, setEditing] = react.useState(false);
			const [aliasDraft, setAliasDraft] = react.useState("");
			const focus = async () => {
				setErr(void 0);
				try {
					await postJson(withSession("/api/vssaros-master/action", b.sid), {
						action: "focus",
						task: t.id,
						on: !t.focus
					});
					onChanged?.();
				} catch (e) {
					setErr(e.message);
				}
			};
			return h("div", { className: "dshm-rowwrap" }, h("button", {
				className: `dshm-row${need ? " need" : ""}`,
				"data-task": t.id,
				onClick: () => setNav({
					view: "task",
					task: t.id
				})
			}, h("span", { className: "dshm-rid" }, t.id), h("span", {
				className: "dshm-rt",
				"data-alias": t.alias ?? ""
			}, t.alias ? h(react.Fragment, null, t.alias, h("span", {
				className: "dshm-meta",
				title: "原标题"
			}, ` · ${t.title}`)) : t.title), h("span", { className: `dshm-chip ${stateTone(t.openAsks ? "等你定" : t.state)}` }, label), h("span", { className: "dshm-rm" }, `${t.gate ? `${t.gate} · ` : ""}${t.owner} · ${showTime(t.updated, now)}${t.openAsks ? ` · 等你定 ${t.openAsks}` : ""}`)), !b.readonly && h("button", {
				className: `dshm-focus${t.focus ? " on" : ""}`,
				"data-focus-task": t.id,
				"aria-pressed": !!t.focus,
				onClick: focus,
				title: t.focus ? "取消置顶" : "置顶到 ★ Focus 区"
			}, t.focus ? "★" : "☆"), !b.readonly && (view === "archived" ? h("button", {
				className: "dshm-rowact",
				"data-view-act": "restore",
				"data-view-task": t.id,
				onClick: () => viewAct("restore"),
				title: "回到列表"
			}, "恢复") : h(react.Fragment, null, h("button", {
				className: "dshm-rowact",
				"data-view-act": t.hidden ? "unhide" : "hide",
				"data-view-task": t.id,
				onClick: () => viewAct(t.hidden ? "unhide" : "hide"),
				title: t.hidden ? "回到列表" : "只是列表里不显示，任务照常；有新回报或新的等你定会自动回来"
			}, t.hidden ? "取消收起" : "收起"), t.closed && !t.openAsks && h("button", {
				className: "dshm-rowact",
				"data-view-act": "archive",
				"data-view-task": t.id,
				onClick: () => viewAct("archive"),
				title: "马上进「已归档」，不等 7 天"
			}, "归档"))), !b.readonly && h("button", {
				className: "dshm-rowact",
				"data-alias-edit": t.id,
				onClick: () => {
					setAliasDraft(t.alias ?? "");
					setEditing((x) => !x);
				},
				title: "起一个你好记的叫法；总管和成员也会认"
			}, "叫法"), editing && h("div", {
				className: "dshm-tools wrap",
				"data-alias-form": t.id,
				style: { flexBasis: "100%" }
			}, h("input", {
				className: "dshm-btn",
				"data-alias-input": t.id,
				value: aliasDraft,
				placeholder: "4–20 个字，空 = 恢复原标题",
				onChange: (e) => setAliasDraft(e.target.value),
				style: { minWidth: 180 }
			}), h("button", {
				className: "dshm-btn go",
				"data-alias-save": t.id,
				onClick: saveAlias
			}, "保存"), h("button", {
				className: "dshm-btn",
				onClick: () => setEditing(false)
			}, "取消")), err && h("div", { className: "dshm-err" }, err));
			async function saveAlias() {
				setErr(void 0);
				try {
					const r = await postJson(withSession("/api/vssaros-master/action", b.sid), {
						action: "alias",
						task: t.id,
						alias: aliasDraft
					});
					setEditing(false);
					if (r?.undo) showUndo(r.alias ? `${t.id} 叫作「${r.alias}」` : `${t.id} 恢复原标题`, r.undo, b.sid);
					onChanged?.();
				} catch (e) {
					setErr(e.message);
				}
			}
			async function viewAct(action) {
				setErr(void 0);
				try {
					const r = await postJson(withSession("/api/vssaros-master/action", b.sid), {
						action,
						task: t.id
					});
					if (r?.undo) showUndo(`${VIEW_ACT_TEXT[action]} ${t.id}`, r.undo, b.sid);
					onChanged?.();
				} catch (e) {
					setErr(e.message);
				}
			}
		}
		function AskCard({ a, onChanged }) {
			const b = useBoard();
			const [err, setErr] = react.useState();
			const [busy, setBusy] = react.useState(false);
			const locked = react.useRef(false);
			const answer = async (x) => {
				if (locked.current) return;
				locked.current = true;
				setBusy(true);
				setErr(void 0);
				try {
					await postJson(withSession("/api/vssaros-master/action", b.sid), {
						action: "answer",
						ask: a.id,
						answer: x
					});
					onChanged();
				} catch (e) {
					setErr(e.message);
				} finally {
					locked.current = false;
					setBusy(false);
				}
			};
			return h("div", {
				className: "dshm-ask",
				"data-ask": a.id
			}, h("div", null, h("b", null, `等你定 ${a.code ?? `#${a.id}`}`), " ", a.question), !b.readonly && h("div", { className: "dshm-acts" }, ...(a.options ?? []).map((o) => h("button", {
				key: o,
				className: "dshm-btn",
				disabled: busy,
				onClick: () => answer(o)
			}, o)), h("button", {
				className: "dshm-btn",
				onClick: () => openSessionWith(b.master, `@${a.task} `),
				title: "打开总管会话，预填 @任务，在对话里回答"
			}, "在对话里回答 ↗")), err && h("div", {
				className: "dshm-err",
				style: { padding: "4px 0 0" }
			}, err));
		}
		const EVENT_TEXT = {
			"task/dispatched": (d, it) => `派给 ${it.session}${d?.gate ? `（${d.gate}）` : ""}`,
			"task/report": (d) => d?.line ?? "回报",
			"task/late-report": (d) => `迟到回报（不改状态）：${d?.line ?? ""}`,
			"task/reviewed": (d) => `${d?.gate ?? ""} ${d?.verdict ?? ""}${d?.final ? "（任务完成）" : ""}${d?.notes ? `：${d.notes}` : ""}`,
			"task/user-done": (d) => `你在看板标为完成${d?.note ? `：${d.note}` : ""}`,
			"task/user-cancel": (d) => `你在看板取消了${d?.note ? `：${d.note}` : ""}`,
			"spec/written": () => "写了任务书",
			"spec/rewritten": () => "改了任务书",
			"task/linked": (d) => `【关联 @${d?.with ?? ""}】${d?.why ?? ""}`,
			"claims/deny": (d, it) => `${it.session} 想改 ${d?.file ?? ""}，被拦下：在 ${d?.claimTask ?? ""}（${d?.claimOwner ?? ""}）认领的 ${d?.claimPath ?? ""} 里`,
			"claims/overlap": (d) => `认领重叠：${d?.task ?? ""} 的 ${d?.path ?? ""} 和 ${d?.with ?? ""} 的 ${d?.other ?? ""}${d?.reason ? `（理由：${d.reason}）` : ""}`,
			"fs/conflict": (d, it) => d?.kind === "stale" ? `${it.session} 改 ${d?.file ?? ""} 被宿主拦下：读过以后别人改过（乐观锁），要重读再改` : `${it.session} 改 ${d?.file ?? ""} 被宿主拦下：没读过就改，要先读`,
			"guard/git-deny": (d, it) => `${it.session} 想动 git，被拦下（成员不提交）：${d?.command ?? ""}`
		};
		const EVENT_KIND = {
			"task/dispatched": "派活",
			"task/report": "回报",
			"task/late-report": "回报",
			"task/reviewed": "验收",
			"task/user-done": "看板",
			"task/user-cancel": "看板",
			"spec/written": "任务书",
			"spec/rewritten": "任务书",
			"task/linked": "关联",
			"claims/deny": "认领",
			"claims/overlap": "认领",
			"fs/conflict": "冲突",
			"guard/git-deny": "守卫"
		};
		/** 事件展开后的全文（没有更多内容的返回 undefined，不显示「展开」）。 */
		function eventFull(it) {
			const d = it.data ?? {};
			if (it.type === "task/report" || it.type === "task/late-report") return [d.line, d.body].filter(Boolean).join("\n\n") || void 0;
			if (it.type === "task/reviewed") return d.notes ? `**${d.gate ?? ""} ${d.verdict ?? ""}${d.final ? "（任务完成）" : ""}**\n\n${d.notes}` : void 0;
		}
		function TaskView({ task, sessions, now, onChanged, onOpenDecisions }) {
			const b = useBoard();
			const th = usePoll(() => getJson(withSession(`/api/vssaros-master/thread?task=${encodeURIComponent(task)}`, b.sid)), [task, b.sid]);
			const [only, setOnly] = react.useState(false);
			const [msgs, setMsgs] = react.useState(false);
			const [confirm, setConfirm] = react.useState(null);
			const [err, setErr] = react.useState();
			const t = th.data?.task;
			const [busy, setBusy] = react.useState(false);
			const locked = react.useRef(false);
			const act = async (body) => {
				if (locked.current) return;
				locked.current = true;
				setBusy(true);
				setErr(void 0);
				try {
					await postJson(withSession("/api/vssaros-master/action", b.sid), body);
					th.reload();
					onChanged();
				} catch (e) {
					setErr(e.message);
				} finally {
					locked.current = false;
					setBusy(false);
				}
			};
			const items = (th.data?.items ?? []).filter((it) => it.kind !== "event" || EVENT_TEXT[it.type]).filter((it) => msgs || it.kind !== "message").filter((it) => !only || it.kind === "event" && [
				"task/report",
				"task/late-report",
				"task/reviewed"
			].includes(it.type));
			const products = t?.products ?? [];
			const all = th.data?.items ?? [];
			const nos = react.useMemo(() => new Set(all.map((x) => Number(x.no)).filter(Boolean)), [th.data]);
			const [jumpTo, setJumpTo] = react.useState(null);
			const onNo = react.useCallback((n) => {
				const target = all.find((x) => Number(x.no) === n);
				if (!target) return;
				if (target.kind === "message") setMsgs(true);
				if (!(target.kind === "event" && [
					"task/report",
					"task/late-report",
					"task/reviewed"
				].includes(target.type))) setOnly(false);
				setJumpTo({
					n,
					at: Date.now()
				});
			}, [th.data]);
			react.useEffect(() => {
				if (!jumpTo) return;
				const el = document.querySelector(`[data-testid=dshm-timeline] [data-item-no="${jumpTo.n}"]`);
				if (!el) return;
				el.scrollIntoView({
					block: "center",
					behavior: "smooth"
				});
				el.classList.remove("flash");
				el.offsetWidth;
				el.classList.add("flash");
				const tm = setTimeout(() => el.classList.remove("flash"), 1700);
				return () => clearTimeout(tm);
			}, [jumpTo, items.length]);
			return h("div", {
				ref: th.root,
				className: "dshm-taskview"
			}, h("div", { className: "dshm-hd" }, h("button", {
				className: "dshm-link",
				onClick: () => setNav({ view: "list" })
			}, "← 任务列表"), t ? h(react.Fragment, null, h("h2", { style: { marginTop: 2 } }, `${t.id} ${t.title}`), h("div", {
				className: "dshm-meta",
				style: {
					display: "flex",
					gap: 6,
					flexWrap: "wrap",
					alignItems: "center"
				}
			}, h("span", { className: `dshm-chip ${stateTone(t.openAsks ? "等你定" : t.state)}` }, stateLabel(t)), `负责 ${t.owner} · 派出 ${showTime(t.created)} · ${t.kind === "heavy" ? "重任务" : "轻任务"}`), (t.gates ?? []).length > 0 && h("div", {
				style: { marginTop: 6 },
				"data-testid": "dshm-gates"
			}, ...t.gates.map((g) => {
				const gate = g.gate;
				const def = b.gateIndex[t.id]?.gates?.[gate];
				if (!def) return h("span", {
					key: gate,
					className: `dshm-gate ${g.state}`
				}, gate);
				const ref = {
					kind: "gate",
					task: t.id,
					gate
				};
				return h("button", {
					key: gate,
					className: `dshm-gate ${g.state} dshm-ref`,
					"data-ref": `${t.id}/${gate}`,
					title: refTitle(ref, b),
					onClick: (e) => setCard({
						ref,
						...at(e),
						at: Date.now()
					})
				}, `${gate} ${def.title}`);
			})), t.claims && h("div", {
				className: "dshm-meta",
				"data-testid": "dshm-claims",
				style: { marginTop: 6 }
			}, `认领${t.claims.active ? "" : "（已失效）"}：`, ...t.claims.paths.map((p) => h("code", {
				key: p,
				style: { marginRight: 6 }
			}, p)), t.claims.reason ? ` · 重叠理由：${t.claims.reason}` : ""), (t.reminders ?? []).length > 0 && h("div", {
				className: "dshm-meta",
				"data-testid": "dshm-reminders",
				style: { marginTop: 6 }
			}, "到点提醒：", ...t.reminders.map((r) => h("span", {
				key: r.id,
				"data-reminder": r.id,
				style: { marginLeft: 6 }
			}, `${showTime(r.at)} ${r.text}`))), h("div", {
				className: "dshm-prod",
				"data-testid": "dshm-products"
			}, h("span", { className: "dshm-meta" }, "产物"), products.length ? products.map((p) => /\.[A-Za-z0-9]{1,8}$/.test(p) ? h("button", {
				key: p,
				className: "dshm-link",
				"data-open-path": p,
				title: p,
				onClick: () => openPath(p, sessions, t.owner, b.master)
			}, `${basename(p)} ↗`) : h("code", {
				key: p,
				className: "dshm-meta",
				title: "目录（宿主预览只开文件）"
			}, p)) : h("span", { className: "dshm-meta" }, "还没有"), t.specPath && h("button", {
				className: "dshm-link",
				onClick: () => openPath(t.specPath, sessions, b.master, b.master)
			}, "任务书 ↗"))) : h("h2", null, task)), h("div", {
				className: "dshm-tools wrap",
				role: "toolbar",
				"data-testid": "dshm-detail-tools"
			}, t && t.owner !== b.master && h("button", {
				className: "dshm-btn primary",
				"data-testid": "dshm-open-exec",
				onClick: () => openSessionWith(t.owner),
				title: "干活的过程（思考、工具调用）在执行会话里看"
			}, `打开执行会话 ${t.owner} ↗`), h("button", {
				className: "dshm-btn",
				"data-testid": "dshm-mention-task",
				"data-talk-to": t?.talkTo ?? b.master,
				onClick: () => openSessionWith(t?.talkTo ?? b.master, `@${task} `),
				title: t?.talkTo && t.talkTo !== b.master ? `直接跟负责的 ${t.talkTo} 说（不经总管）` : "在总管会话里说"
			}, `在对话里提到 ${task} ↗`), h("button", {
				className: "dshm-btn",
				"aria-pressed": !only,
				onClick: () => setOnly(false)
			}, "全部"), h("button", {
				className: "dshm-btn",
				"aria-pressed": only,
				onClick: () => setOnly(true)
			}, "只看回报 / 验收"), h("button", {
				className: "dshm-btn",
				"aria-pressed": msgs,
				"data-testid": "dshm-toggle-msgs",
				onClick: () => setMsgs((x) => !x),
				title: "插件在总管和执行会话之间转交的原文（派活、回报、提醒）；内容和对应的对话轮次、回报重复，默认收起"
			}, msgs ? "转交消息：开" : "转交消息：关")), (err || th.error) && h("div", { className: "dshm-err" }, err ?? th.error), h("div", {
				className: "dshm-body",
				"data-testid": "dshm-timeline"
			}, ...[...items].reverse().map((it) => h(TimelineItem, {
				key: `${it.kind}-${it.no ?? ""}-${it.atMs}-${it.type ?? it.id ?? it.turn ?? ""}-${it.session ?? ""}`,
				it,
				task,
				sessions,
				now,
				nos,
				onNo,
				onOpenDecisions,
				onConfirm: (x) => act({
					action: "confirm_tag",
					session: x.session,
					turn: x.turn,
					task
				})
			})), items.length === 0 && h("div", {
				className: "dshm-meta",
				style: { padding: "12px 14px" }
			}, "还没有记录")), t && !t.closed && !b.readonly && h("div", { className: "dshm-foot" }, confirm ? h(react.Fragment, null, h("span", null, `确认把 ${t.id} 标为「${confirm === "done" ? "完成" : "取消"}」？`), h("button", {
				className: `dshm-btn${confirm === "cancel" ? " no" : ""}`,
				disabled: busy,
				onClick: () => {
					act({
						action: confirm,
						task: t.id
					});
					setConfirm(null);
				}
			}, "确认"), h("button", {
				className: "dshm-btn",
				onClick: () => setConfirm(null)
			}, "算了")) : h(react.Fragment, null, h("button", {
				className: "dshm-btn",
				onClick: () => setConfirm("done")
			}, "标记完成"), h("button", {
				className: "dshm-btn no",
				onClick: () => setConfirm("cancel")
			}, "不做了"))));
		}
		/** 一轮对话的全文：展开时才从会话记录里读。 */
		function TurnFull({ session, turn, sessions, nos, onNo, task }) {
			const b = useBoard();
			const [v, setV] = react.useState();
			const [err, setErr] = react.useState();
			react.useEffect(() => {
				let alive = true;
				getJson(`/api/vssaros-master/turn?session=${encodeURIComponent(session)}&turn=${turn}`).then((x) => alive && setV(x)).catch((e) => alive && setErr(String(e.message ?? e)));
				return () => {
					alive = false;
				};
			}, [session, turn]);
			if (err) return h("div", {
				className: "dshm-err",
				style: { padding: 0 }
			}, err);
			if (!v) return h("div", { className: "dshm-meta" }, "读取中…");
			if (!v.parts?.length) return h("div", { className: "dshm-meta" }, "这一轮没有文字内容");
			return h(react.Fragment, null, ...v.parts.map((p, i) => h("div", {
				key: i,
				className: "dshm-part",
				"data-part": p.role
			}, h("div", { className: "who" }, p.role === "user" ? "你" : p.role === "relay" ? "插件转来" : who(session, b.master)), h(Md, {
				text: p.role === "relay" ? stripHeader(p.text) : p.text,
				sessions,
				prefer: session,
				nos,
				onNo,
				curTask: task
			}))), !v.ended && h("div", { className: "dshm-meta" }, "（这一轮还在进行）"));
		}
		function TimelineItem({ it, task, sessions, now, onConfirm, nos, onNo, onOpenDecisions }) {
			const b = useBoard();
			const [open, setOpen] = react.useState(false);
			const jump = (session) => h("button", {
				className: "dshm-link",
				onClick: () => openSessionWith(session),
				title: "需要看上下文时打开那个会话（宿主没有跳到某一轮的接口）"
			}, " · 原对话 ↗");
			const toggle = (has) => has ? h("button", {
				className: "dshm-link",
				"data-expand": "1",
				style: { marginLeft: 6 },
				onClick: () => setOpen((x) => !x)
			}, open ? "收起 ▴" : "展开 ▾") : null;
			const row = (kind, head, full, session) => h("div", {
				className: "dshm-ev",
				"data-kind": kind,
				...it.role ? { "data-role": it.role } : {},
				...it.no ? {
					"data-item-no": it.no,
					id: `dshm-item-${it.no}`
				} : {}
			}, h("span", { className: "t" }, showTime(it.at, now)), h("div", { className: "dshm-txt" }, head, it.no ? h("span", { className: "dshm-no" }, `· #${it.no}`) : null, toggle(!!full), session && jump(session), open && full && h("div", { className: "dshm-full" }, full)));
			const line = (t) => h(RefText, {
				text: t.length > 160 ? t.slice(0, 160) + "…" : t,
				nos,
				onNo,
				curTask: task
			});
			if (it.kind === "turn") return row("turn", h(react.Fragment, null, h("span", { className: "k" }, `${it.session === b.master ? "总管对话" : it.session} · 第 ${it.turn} 轮`), h("span", { className: "dshm-why" }, it.role === "primary" ? it.why : it.role === "also" ? `也提到 · ${it.why}` : "可能相关"), h(RefText, {
				text: String(it.excerpt ?? ""),
				nos,
				onNo,
				curTask: task
			}), it.role === "maybe" && h("button", {
				className: "dshm-link",
				style: { marginLeft: 8 },
				onClick: () => onConfirm(it)
			}, `确认归到 ${task}`)), h(TurnFull, {
				session: it.session,
				turn: it.turn,
				sessions,
				nos,
				onNo,
				task
			}), it.session);
			if (it.kind === "message") {
				const text = stripHeader(String(it.text));
				const one = text.replace(/\s+/g, " ");
				return row("message", h(react.Fragment, null, h("span", { className: "k" }, `${who(it.from, b.master)} → ${who(it.to, b.master)}`), line(one)), one.length > 160 || /\n/.test(text) ? h(Md, {
					text,
					sessions,
					prefer: it.from,
					nos,
					onNo,
					curTask: task
				}) : null, it.to === "user" ? b.master : it.to);
			}
			const answerEntry = it.kind === "ask" && it.state !== "answered" && onOpenDecisions && !b.readonly ? h("button", {
				className: "dshm-link",
				"data-testid": "dshm-answer-ask",
				"data-ask": it.id,
				style: { marginLeft: 8 },
				onClick: () => onOpenDecisions(it),
				title: "到决策中心回答这件等你定（那里有选项按钮）"
			}, "去决策中心回答 ↗") : null;
			if (it.kind === "ask") return row("ask", h(react.Fragment, null, h("span", { className: "k" }, `等你定 ${it.code ?? `#${it.id}`}`), it.question, it.state === "answered" ? ` → ${it.answer}` : "（未答）", answerEntry), h(Md, {
				text: [
					`**问题**：${it.question}`,
					(it.options ?? []).length ? `**选项**：${it.options.join(" / ")}` : "",
					it.state === "answered" ? `**回答**：${it.answer}` : "**还没回答**"
				].filter(Boolean).join("\n\n"),
				sessions,
				nos,
				onNo,
				curTask: task
			}));
			const f = EVENT_TEXT[it.type];
			if (!f) return null;
			const full = eventFull(it);
			const one = f(it.data ?? {}, it).replace(/\s+/g, " ");
			if (it.type === "task/linked") {
				const other = String(it.data?.with ?? "");
				return row("event", h(react.Fragment, null, h("span", { className: "k" }, "关联"), h("button", {
					className: "dshm-link",
					"data-link-task": other,
					onClick: () => setNav({
						view: "task",
						task: other
					})
				}, `@${other}`), " ", h(RefText, {
					text: String(it.data?.why ?? ""),
					nos,
					onNo,
					curTask: task
				})), null);
			}
			return row("event", h(react.Fragment, null, h("span", { className: "k" }, EVENT_KIND[it.type] ?? "事件"), line(one)), full ? h(Md, {
				text: full,
				sessions,
				prefer: it.session,
				nos,
				onNo,
				curTask: task
			}) : null, it.session ?? void 0);
		}
		/** 会话视图（G6-3 对照 Claude 看板的会话弹窗补齐）：顶部一行汇总；每张卡片：名字 · 负责什么 · 状态标签；手上未结的任务（可点）；最近回报（时间 + 状态）；工作区。 */
		function SessionsList({ sessions, now, unenrolled }) {
			const b = useBoard();
			const live = (s) => s.status === "closed" ? `已关闭${s.closedBy ? `（${s.closedBy}）` : ""}` : s.live === "running" ? "在线，忙" : s.live === "idle" ? "在线，空闲" : "未加载";
			const tone = (s) => s.status === "closed" ? "mute" : s.live === "running" ? "run" : s.live === "idle" ? "ok" : "mute";
			const home = (p) => p.replace(/^\/Users\/[^/]+/, "~");
			const m = sessions.find((s) => s.id === b.master);
			return h(react.Fragment, null, h("div", {
				className: "dshm-grp",
				"data-testid": "dshm-sessions-summary"
			}, `管辖的会话：${sessions.filter((s) => s.role === "exec").length} 个 · 总管 ${m ? live(m) : "—"} · 状态取自宿主，${showTime(now, now)}${unenrolled?.length ? ` · 未入编 ${unenrolled.length}` : ""}`), ...sessions.map((s) => h("div", {
				key: s.id,
				className: "dshm-ev",
				"data-session": s.id,
				style: { gridTemplateColumns: "minmax(0,1fr) auto" }
			}, h("div", { className: "dshm-txt" }, h("div", null, h("b", null, s.title), s.purpose ? h("span", { "data-purpose": "1" }, ` · ${s.purpose}`) : null, " ", h("span", {
				className: `dshm-chip ${tone(s)}`,
				"data-live": "1"
			}, live(s))), h("div", { className: "dshm-meta" }, `${s.id} · ${s.role === "master" ? "总管" : "成员"} · 工作区 ${home(String(s.cwd ?? ""))}`), h("div", {
				className: "dshm-meta",
				"data-open-tasks": "1"
			}, s.open.length ? h(react.Fragment, null, "手上未结：", ...s.open.map((t) => {
				const id = t.id;
				return h("button", {
					key: id,
					className: "dshm-link",
					"data-task-link": id,
					style: { marginRight: 8 },
					onClick: () => setNav({
						view: "task",
						task: id
					})
				}, `${id}（${t.state}）${t.title}`);
			})) : "没有未结的任务"), h("div", {
				className: "dshm-meta",
				"data-last-report": "1"
			}, s.lastReport ? `最近回报：${showTime(s.lastReport.at, now)} ${s.lastReport.state ?? ""}${s.lastReport.task ? ` · ${s.lastReport.task}` : ""}` : "最近回报：—")), h("button", {
				className: "dshm-btn",
				onClick: () => openSessionWith(s.id)
			}, "打开 ↗"))), h(Unenrolled, {
				list: unenrolled ?? [],
				now
			}));
		}
		/** 每轮末尾：「归到 T005 · 依据 ▸」。按会话缓存 /turns，碰到没见过的轮次最多 3 秒拉一次。 */
		const turnCache = /* @__PURE__ */ new Map();
		const turnSubs = /* @__PURE__ */ new Set();
		async function loadTurns(session) {
			const c = turnCache.get(session);
			if (c && Date.now() - c.at < 3e3) return;
			turnCache.set(session, {
				at: Date.now(),
				turns: c?.turns ?? /* @__PURE__ */ new Map()
			});
			try {
				const v = await getJson(`/api/vssaros-master/turns?session=${encodeURIComponent(session)}`);
				turnCache.set(session, {
					at: Date.now(),
					turns: new Map((v.turns ?? []).map((x) => [x.turn, x]))
				});
				turnSubs.forEach((f) => f());
			} catch {}
		}
		function TurnTag({ turn, sessionId }) {
			ensureStyle();
			const n = typeof turn === "object" ? Number(turn?.turn) : Number(turn);
			const [, force] = react.useReducer((x) => x + 1, 0);
			react.useEffect(() => {
				turnSubs.add(force);
				return () => {
					turnSubs.delete(force);
				};
			}, []);
			const info = turnCache.get(sessionId)?.turns.get(n);
			react.useEffect(() => {
				if (!info) loadTurns(sessionId);
				const t = setTimeout(() => void loadTurns(sessionId), 4e3);
				return () => clearTimeout(t);
			}, [
				sessionId,
				n,
				!!info
			]);
			if (!info || !info.primary && !info.maybe?.length) return null;
			const main = info.primary?.task ?? info.maybe[0];
			return h("button", {
				className: "dshm-pill",
				"data-testid": "dshm-turntag",
				"data-task": main,
				onClick: () => openBoard(main),
				title: "在右侧栏打开这个任务"
			}, info.primary ? h(react.Fragment, null, `第 ${n} 轮 · 归到 `, h("b", null, info.primary.task), ` · ${info.primary.why}${info.also?.length ? ` · 也提到 ${info.also.join("、")}` : ""} ▸`) : h(react.Fragment, null, `第 ${n} 轮 · 可能相关 `, h("b", null, info.maybe.join("、")), " ▸"));
		}
		const USER_REF = new RegExp(String.raw`(?<![\w./*·-])(?:(${TASK_SRC})[·\s-](${GATE_SRC})|(Q\d{4}-\d{1,3}))(?![\w*]|[.-][A-Za-z0-9])`, "g");
		/** 用户消息里的 G / Q 标签：悬停显示标题（用最近一次看板拉到的编号表），点了打开看板并弹卡片。 */
		function RefChip({ node }) {
			ensureStyle();
			const d = node?.data ?? {};
			const ref = d.kind === "gate" ? {
				kind: "gate",
				task: d.task,
				gate: d.gate
			} : {
				kind: "q",
				code: d.code
			};
			return h("span", {
				className: "dshm-taskref",
				"data-testid": "dshm-refchip",
				role: "button",
				tabIndex: 0,
				title: refTitle(ref, lastRefs),
				onClick: (e) => {
					const p = at(e);
					openRefCard(ref, p.x, p.y);
				}
			}, `◇ ${d.text}`);
		}
		function TaskRefChip({ node }) {
			ensureStyle();
			const task = node?.data?.task;
			const label = node?.data?.label ?? task;
			return h("span", {
				className: "dshm-taskref",
				"data-testid": "dshm-taskref",
				role: "button",
				tabIndex: 0,
				onClick: () => openBoard(task),
				title: "在右侧栏打开这个任务"
			}, `◆ ${label}`);
		}
		/** 会话标题栏的手动入口；自动打开独立于标题栏（空白会话也能切模式）。 */
		function HeaderButton() {
			return h("button", {
				className: "dshm-hbtn",
				"data-testid": "dshm-header-board",
				onClick: () => openBoard(),
				title: "在右侧栏打开总管看板"
			}, "总管看板");
		}
		/** 历史消息里的 @任务：引用块原文 `@[标签](vssaros-master-task:ID)`，或纯文字 `@ID`（手打的；插件在 pre-step 把引用块改写成这种，存进会话记录的就是它）。 */
		const TASK_LINK = /@\[([^\]\n]{1,160})\]\(vssaros-master-task:((?:T\d{3,}|L\d{4}-\d+))\)|(?<![\w@\[/])@((?:T\d{3,}|L\d{4}-\d+))(?![\w-])/g;
		const candCache = /* @__PURE__ */ new Map();
		async function loadCandidates(session) {
			const c = candCache.get(session);
			if (c && Date.now() - c.at < 5e3) return c.tasks;
			const v = await getJson(`/api/vssaros-master/candidates?session=${encodeURIComponent(session)}`);
			candCache.set(session, {
				at: Date.now(),
				tasks: v.tasks ?? []
			});
			return v.tasks ?? [];
		}
		function taskSource() {
			return {
				trigger: "@",
				name: "vssaros-master-tasks",
				order: -1,
				async candidates(session, { query }) {
					const q = String(query ?? "").toLowerCase();
					return (await loadCandidates(session.sessionId).catch(() => [])).filter((t) => !q || t.id.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)).slice(0, 20).map((t) => ({
						name: t.id,
						label: `${t.id} ${t.title}`,
						description: `${t.state} · ${t.owner}`,
						section: "任务",
						value: t.id
					}));
				},
				onPick({ candidate }) {
					return { insert: {
						source: "vssaros-master-tasks",
						ref: candidate.value,
						label: String(candidate.label ?? candidate.value).slice(0, 60),
						clipboardText: `@${candidate.value}`
					} };
				},
				warm(session) {
					loadCandidates(session.sessionId).catch(() => {});
				},
				lexicon(session) {
					return candCache.get(session.sessionId)?.tasks.map((t) => t.id);
				},
				openReference(_s, { ref }) {
					openBoard(ref);
					return true;
				},
				codec: {
					clipboardText: (ref) => `@${ref}`,
					serialize: (ref) => Promise.resolve(`@[${ref}](vssaros-master-task:${ref})`)
				}
			};
		}
		const MASTER_PRESET_ID = "vssaros-master-master";
		/** 订阅宿主会话预设，而不是依赖标题栏重新挂载。只为当前会话自动打开一次；手动关闭不会被轮询重新打开。 */
		function watchMasterMode(ctx) {
			const mounted = ctx.sidebarRight.mounted;
			const sessions = ctx.sessions.list;
			const opened = /* @__PURE__ */ new Set();
			const sync = () => {
				const sid = mounted.getSnapshot();
				if (!sid) return;
				if (!(sessions.getSnapshot().byId[sid]?.projectionValues?.agentPreset === "vssaros-master-master")) {
					opened.delete(sid);
					return;
				}
				if (opened.has(sid)) return;
				opened.add(sid);
				queueMicrotask(() => {
					if (disposed || mounted.getSnapshot() !== sid || !opened.has(sid)) {
						opened.delete(sid);
						return;
					}
					try {
						ctx.sidebarRight.openTab(BOARD_KIND);
					} catch (error) {
						opened.delete(sid);
						console.warn("[vssaros-master] 自动打开总管看板失败", error);
					}
				});
			};
			let disposed = false;
			const offSession = sessions.subscribe(sync);
			const offMounted = mounted.subscribe(sync);
			sync();
			return () => {
				disposed = true;
				offSession();
				offMounted();
			};
		}
		function registerSidebar(ctx, Panel) {
			ctx.effect(() => ctx.sidebarRightTabs.register({
				id: TAB_ID,
				kind: BOARD_KIND,
				priority: "extension",
				title: () => "总管看板",
				keepMounted: true,
				guide: [{
					id: TAB_ID,
					order: 70,
					title: () => "总管看板",
					description: () => "任务列表、时间线、会话"
				}]
			}));
			ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
				name: "sidebar.right.pane.tab",
				key: TAB_ID,
				inject: (sessionId) => ({ sessionId })
			}, (props) => {
				const { tab } = props.useTabInfo();
				return h(PollActive.Provider, { value: tab.visible }, h(Panel, props));
			}));
			ctx.effect(() => watchMasterMode(ctx), "vssaros-master: follow Master preset");
		}
		function configureConversation(ctx) {
			ctx.effect(() => ctx.inputTriggers.registerSource(taskSource()));
			ctx.uiConversation.userText.register({
				id: "vssaros-master-task",
				order: 20,
				match(text, from) {
					TASK_LINK.lastIndex = from;
					const m = TASK_LINK.exec(text);
					return m ? {
						id: "vssaros-master-task",
						start: m.index,
						end: m.index + m[0].length,
						data: {
							label: m[1] ?? m[3],
							task: m[2] ?? m[3]
						}
					} : void 0;
				}
			});
			ctx.slots.inject("conversation.user.text.node", () => ctx.slots.register({
				name: "conversation.user.text.node",
				key: "vssaros-master-task",
				priority: 100
			}, TaskRefChip));
			ctx.uiConversation.userText.register({
				id: "vssaros-master-ref",
				order: 21,
				match(text, from) {
					USER_REF.lastIndex = from;
					const m = USER_REF.exec(text);
					return m ? {
						id: "vssaros-master-ref",
						start: m.index,
						end: m.index + m[0].length,
						data: m[1] ? {
							kind: "gate",
							task: m[1],
							gate: m[2],
							text: m[0]
						} : {
							kind: "q",
							code: m[3],
							text: m[0]
						}
					} : void 0;
				}
			});
			ctx.slots.inject("conversation.user.text.node", () => ctx.slots.register({
				name: "conversation.user.text.node",
				key: "vssaros-master-ref",
				priority: 100
			}, RefChip));
			ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
				name: "conversation.chat.turnTail",
				id: "vssaros-master",
				inject: (sessionId) => ({ sessionId })
			}, TurnTag));
			ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
				name: "conversation.session.header.utilities",
				id: "vssaros-master-board",
				order: -4,
				inject: (sessionId) => ({ sessionId })
			}, HeaderButton));
		}
		function configureWorkbench(ctx) {
			rootCtx = ctx;
			ensureStyle();
		}
		function configureSnapshot(data) {
			if (data?.docsRoot) docsRoot = data.docsRoot;
			lastRefs = {
				gateIndex: data?.gateIndex ?? {},
				askIndex: data?.askIndex ?? {}
			};
		}
		exports.AskCard = AskCard;
		exports.BOARD_KIND = BOARD_KIND;
		exports.Board = Board;
		exports.BoardCtx = BoardCtx;
		exports.DEMO_NOW = DEMO_NOW;
		exports.DEMO_PLAN = DEMO_PLAN;
		exports.DEMO_SPEC = DEMO_SPEC;
		exports.MASTER_PRESET_ID = MASTER_PRESET_ID;
		exports.Md = Md;
		exports.NotifyBatcher = NotifyBatcher;
		exports.PollActive = PollActive;
		exports.REF_RE = REF_RE;
		exports.RefCard = RefCard;
		exports.SessionsList = SessionsList;
		exports.TaskList = TaskList;
		exports.TaskRow = TaskRow;
		exports.TaskView = TaskView;
		exports.TimelineItem = TimelineItem;
		exports.checkPath = checkPath;
		exports.configureConversation = configureConversation;
		exports.configureSnapshot = configureSnapshot;
		exports.configureWorkbench = configureWorkbench;
		exports.demoBlueprint = demoBlueprint;
		exports.demoGantt = demoGantt;
		exports.demoPipeline = demoPipeline;
		exports.demoPlanRev = demoPlanRev;
		exports.demoProjects = demoProjects;
		exports.demoState = demoState;
		exports.escapeIntrawordStars = escapeIntrawordStars;
		exports.fileAddress = fileAddress;
		exports.findPaths = findPaths;
		exports.getJson = getJson;
		exports.inlineNoParts = inlineNoParts;
		exports.linkItemNos = linkItemNos;
		exports.linkRefs = linkRefs;
		exports.makeDemoData = makeDemoData;
		exports.normalizeWinPath = normalizeWinPath;
		exports.notifyItems = notifyItems;
		exports.openBoard = openBoard;
		exports.openRefCard = openRefCard;
		exports.openSessionWith = openSessionWith;
		exports.parsePanelResponse = parsePanelResponse;
		exports.postJson = postJson;
		exports.refParts = refParts;
		exports.refTitle = refTitle;
		exports.registerSidebar = registerSidebar;
		exports.setNav = setNav;
		exports.showTime = showTime;
		exports.stripHeader = stripHeader;
		exports.taskSource = taskSource;
		exports.useNav = useNav;
		exports.usePoll = usePoll;
		exports.watchMasterMode = watchMasterMode;
		exports.withSession = withSession;
		return module.exports;
	}
});
