import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const wsSource = readFileSync(new URL('../lib/client.workspaces.js', import.meta.url), 'utf8');
let wsDef;
new Function('window', wsSource)({ __ModuleLoader__: { load(value) { wsDef = value; } } });
const {
	SUPERVISOR_BOT_ID,
	isSupervisorBot,
	supervisorStatusText,
	sortBotsWithFlags,
	botMenuItems,
	botMenuAction,
	fetchBotsData,
	SIDEBAR_VIEW_KEY,
} = wsDef.factory(() => ({})).__test;

const boardSource = readFileSync(new URL('../lib/client.supervisorBoard.js', import.meta.url), 'utf8');
let boardDef;
new Function('window', boardSource)({ __ModuleLoader__: { load(value) { boardDef = value; } } });
const boardHelpers = boardDef.factory(() => ({})).__test;

const SAMPLE_PLANS = [
	{
		id: 'plan-1',
		title: '多 Bot 并行研发交付',
		goal: '完成接口与前端联调',
		status: 'running',
		summary: '后端已完成，前端联调进行中',
		tasks: [
			{
				id: 't1',
				title: '设计接口契约',
				botId: 'worker-api',
				botName: '接口 Bot',
				status: 'done',
				dependsOn: [],
				sessionId: 'sess-api-1',
				dispatchedAt: Date.now() - 120000,
				completedAt: Date.now() - 60000,
				result: 'OpenAPI 契约已落盘',
			},
			{
				id: 't2',
				title: '实现前端看板',
				botId: 'worker-ui',
				botName: '前端 Bot',
				status: 'running',
				dependsOn: ['t1'],
				sessionId: 'sess-ui-1',
				dispatchedAt: Date.now() - 30000,
			},
		],
	},
	{
		id: 'plan-2',
		title: '发布前安全巡检',
		goal: '复核权限与配置',
		status: 'planning',
		summary: '',
		tasks: [
			{
				id: 't3',
				title: '审查权限边界',
				botId: 'worker-sec',
				botName: '安全 Bot',
				status: 'failed',
				dependsOn: [],
				error: '缺少测试环境凭据',
				dispatchedAt: Date.now() - 90000,
			},
		],
	},
	{
		id: 'plan-3',
		title: '历史文档归档',
		goal: '整理上月报告',
		status: 'completed',
		summary: '归档完毕',
		tasks: [
			{
				id: 't4',
				title: '导出归档清单',
				botId: 'worker-api',
				botName: '接口 Bot',
				status: 'done',
				dependsOn: [],
				completedAt: Date.now() - 3600000,
			},
		],
	},
];

const SAMPLE_WORKERS = [
	{ id: 'worker-ui', name: '前端 Bot', role: 'UI 研发', delegatable: true, runningAssignments: 1 },
	{ id: 'worker-sec', name: '安全 Bot', role: '安全审计', delegatable: true, runningAssignments: 0 },
	{ id: 'worker-api', name: '接口 Bot', role: '后端研发', delegatable: true, runningAssignments: 0 },
];

test('主管 Bot 永久置顶排序，不可被普通已置顶 Bot 挤下', () => {
	const bots = [
		{ id: 'bot-a', name: '普通 Bot A' },
		{ id: 'bot-b', name: '普通 Bot B' },
		{ id: SUPERVISOR_BOT_ID, name: '主管 Bot', isSupervisor: true, pinned: true, protected: true },
		{ id: 'bot-c', name: '普通 Bot C' },
	];
	const flags = { 'bot-a': { pinned: true }, 'bot-b': { pinned: true } };
	const sorted = sortBotsWithFlags(bots, flags);
	assert.equal(sorted[0].id, SUPERVISOR_BOT_ID);
	assert.equal(sorted[1].id, 'bot-a');
	assert.equal(sorted[2].id, 'bot-b');
	assert.equal(sorted[3].id, 'bot-c');
	assert.equal(isSupervisorBot(sorted[0]), true);
	assert.equal(isSupervisorBot(sorted[1]), false);
});

test('主管 Bot 右键菜单提供「打开总管任务看板」并拦截取消置顶/隐藏/删除', () => {
	const sup = { id: SUPERVISOR_BOT_ID, name: '主管 Bot', isSupervisor: true };
	const supMenu = botMenuItems(sup, { pinned: true }, false);
	const supActs = supMenu.filter(x => !x.sep).map(x => x.act);
	assert.ok(supActs.includes('supervisorPanel'));
	assert.equal(supMenu.find(x => x.act === 'supervisorPanel').label, '打开总管任务看板');
	assert.equal(supActs.includes('pin'), false);
	assert.equal(supActs.includes('hide'), false);
	assert.equal(supActs.includes('delete'), false);

	const calls = [];
	const deps = {
		setFlag: (...a) => calls.push(['setFlag', ...a]),
		confirmDelete: (...a) => calls.push(['confirmDelete', ...a]),
		openSupervisorBoard: () => calls.push(['openSupervisorBoard']),
		say: (msg) => calls.push(['say', msg]),
	};
	botMenuAction('delete', sup, {}, false, deps);
	botMenuAction('hide', sup, {}, false, deps);
	botMenuAction('pin', sup, { pinned: true }, false, deps);
	botMenuAction('supervisorPanel', sup, {}, false, deps);
	assert.equal(calls.some(c => c[0] === 'confirmDelete'), false);
	assert.equal(calls.some(c => c[0] === 'setFlag'), false);
	assert.equal(calls.some(c => c[0] === 'openSupervisorBoard'), true);
});

test('supervisorStatusText 与 fetchBotsData 透传 supervisorOverview', async () => {
	assert.equal(supervisorStatusText(null, 3), '待命 · 可规划协调 3 个 Bot');
	assert.equal(supervisorStatusText({ activePlans: 2, runningTasks: 3, pendingTasks: 1 }, 3), '2 个活跃计划 · 3 个子任务执行中');
	assert.equal(supervisorStatusText({ activePlans: 1, runningTasks: 0, pendingTasks: 2 }, 3), '1 个活跃计划 · 2 个待派发');

	const res = await fetchBotsData((url) => Promise.resolve({
		ok: true,
		json: async () => url.includes('/api/home')
			? { agents: [{ id: SUPERVISOR_BOT_ID, isSupervisor: true, registered: true }], home: {}, supervisorOverview: { activePlans: 1, runningTasks: 2 } }
			: { rooms: [], bindings: [] },
	}));
	assert.equal(res.ok, true);
	assert.deepEqual(res.supervisorOverview, { activePlans: 1, runningTasks: 2 });
});

test('看板纯逻辑：KPI 汇总、进度百分比、按 Bot 分组与执行 Bot 状态矩阵', () => {
	const kpis = boardHelpers.computeBoardKpis(SAMPLE_PLANS);
	assert.equal(kpis.total, 3);
	assert.equal(kpis.inProgress, 1);
	assert.equal(kpis.review, 1);
	assert.equal(kpis.completed, 1);
	assert.equal(kpis.totalTasks, 4);
	assert.equal(kpis.runningTasks, 1);
	assert.equal(kpis.doneTasks, 2);
	assert.equal(kpis.failedTasks, 1);

	const prog = boardHelpers.planProgressOf(SAMPLE_PLANS[0]);
	assert.equal(prog.done, 1);
	assert.equal(prog.total, 2);
	assert.equal(prog.percent, 50);

	const groups = boardHelpers.groupPlansByBot(SAMPLE_PLANS, SAMPLE_WORKERS);
	assert.equal(groups.length, 3);

	const matrix = boardHelpers.buildWorkerMatrix(SAMPLE_WORKERS, SAMPLE_PLANS);
	const byId = new Map(matrix.map(w => [w.id, w]));
	assert.equal(byId.get('worker-ui').status, 'busy');
	assert.equal(byId.get('worker-ui').statusLabel, '执行中');
	assert.equal(byId.get('worker-sec').status, 'blocked');
	assert.equal(byId.get('worker-sec').statusLabel, '阻塞');
	assert.equal(byId.get('worker-api').status, 'idle');
	assert.equal(byId.get('worker-api').statusLabel, '空闲');
});

test('左侧栏 DOM 测试：不再渲染内联协调面板、点击「看板」呼出右侧看板、railOnly 切换零 React #310', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevLS = globalThis.localStorage;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	const prevErr = console.error;
	let root = null;
	const errors = [];
	let openBoardCalls = 0;
	let openedSessions = [];

	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.localStorage = dom.window.localStorage;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		dom.window.localStorage.setItem(SIDEBAR_VIEW_KEY, 'bots');
		dom.window.__vssarosOpenRightSupervisorBoard = () => { openBoardCalls++; return true; };
		console.error = (...args) => { errors.push(args.map(String).join(' ')); };

		globalThis.fetch = async (url) => {
			const u = String(url);
			if (u.includes('/api/home')) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						agents: [
							{ id: SUPERVISOR_BOT_ID, name: '主管 Bot', isSupervisor: true, pinned: true, protected: true, registered: true, description: '统筹规划' },
							{ id: 'worker-ui', name: '前端 Bot', registered: true, description: '前端研发' },
						],
						home: { 'vssaros-worker-ui': { latestSessionId: 'sess-ui-1' } },
						supervisorOverview: { activePlans: 1, runningTasks: 1, pendingTasks: 0 },
					}),
				};
			}
			if (u.includes('/api/rooms')) {
				return { ok: true, status: 200, json: async () => ({ rooms: [], bindings: [] }) };
			}
			return { ok: true, status: 200, json: async () => ({}) };
		};

		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;

		let RegisteredComp = null;
		const workspacesSnap = { items: [{ id: 'ws-1', name: 'demo', path: '/demo', sessionIds: ['sess-ui-1'] }] };
		const ctx = {
			get(name) {
				if (name === 'workspaces') { return { list: { getSnapshot: () => workspacesSnap, subscribe: () => () => {} } }; }
				if (name === 'sessions') { return { openSession: async (sid) => { openedSessions.push(sid); } }; }
				return undefined;
			},
			uiWorkspace: { openSession: async (sid) => { openedSessions.push(sid); } },
			sessions: { openSession: async (sid) => { openedSessions.push(sid); } },
			slots: {
				inject(_slot, fn) { fn(); },
				register(opts, comp) { if (opts && opts.name === "sidebar.workspaces") { RegisteredComp = comp; } return () => {}; },
			},
			effect(fn) { fn(); return () => {}; },
		};
		let testWsDef; dom.window.__ModuleLoader__ = { load(v) { testWsDef = v; } }; new Function("window", wsSource)(dom.window); const mod = testWsDef.factory((id) => (id === 'react' ? React : {}));
		mod.install(ctx, { state: {}, bridge: {} });
		assert.ok(RegisteredComp, 'sidebar.workspaces 组件应注册成功');

		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		const render = async (wide) => {
			await act(async () => {
				root.render(React.createElement(RegisteredComp, { wide, sessions: [], currentSessionId: '' }));
			});
			await act(async () => { await new Promise(r => setTimeout(r, 40)); });
		};

		await render(true);
		assert.ok(container.querySelector('[data-vssaros-supervisor-section="1"]'), '展开态应渲染置顶主管专区');
		assert.equal(container.querySelector('[data-vssaros-supervisor-panel="1"]'), null, '左侧栏不得再渲染内联协调面板');
		assert.equal(container.querySelector('[data-vssaros-supervisor-panel-toggle="1"]'), null, '左侧栏不得再有内联展开/收起按钮');

		const openBtn = container.querySelector('[data-vssaros-supervisor-board-open="1"]');
		assert.ok(openBtn, '主管 Bot Item 应提供「看板」打开入口');
		await act(async () => {
			openBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.equal(openBoardCalls, 1, '点击「看板」按钮应呼出右侧栏总管任务看板');

		// 桥接函数注册验收
		assert.equal(typeof dom.window.__vssarosOpenSessionById, 'function');
		assert.equal(typeof dom.window.__vssarosOpenBotSession, 'function');
		dom.window.__vssarosOpenSessionById('sess-ui-1');
		assert.ok(openedSessions.includes('sess-ui-1'), '通过桥接应能打开目标会话');

		// railOnly 宽/窄切换 3 轮，零 React #310
		for (let i = 0; i < 3; i++) {
			await render(false);
			assert.equal(container.querySelector('[data-vssaros-supervisor-section="1"]'), null, '窄轨态不渲染主管专区');
			await render(true);
			assert.ok(container.querySelector('[data-vssaros-supervisor-section="1"]'), '切回展开态应正常渲染主管专区');
		}
		const hookErrors = errors.filter(e => /#310|Rendered more hooks|Rendered fewer hooks|change in the order of Hooks/i.test(e));
		assert.deepEqual(hookErrors, [], 'wide/railOnly 切换不得触发 React #310');
		assert.equal(errors.some(e => /crashed|Cannot access/i.test(e)), false, '切换过程不应有崩溃：' + errors.join(' | '));
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		console.error = prevErr;
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.localStorage = prevLS;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});

test('右侧栏「总管任务看板」DOM 验收：4 大区块、4 视图切换、子任务依赖展开、Bot 矩阵跳转与刷新', async () => {
	const dom = new JSDOM('<!doctype html><html><body><button data-sidebar-right-expand="1"></button><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	const prevErr = console.error;
	let root = null;
	const errors = [];

	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		console.error = (...args) => { errors.push(args.map(String).join(' ')); };

		let fetchCount = 0;
		globalThis.fetch = async (url) => {
			if (String(url).includes('/x/agents/api/supervisor')) {
				fetchCount++;
				return {
					ok: true,
					status: 200,
					json: async () => ({
						ok: true,
						supervisorBotId: SUPERVISOR_BOT_ID,
						overview: { activePlans: 2, totalPlans: 3, runningTasks: 1, pendingTasks: 0, doneTasks: 2, failedTasks: 1, activeWorkers: 1 },
						workers: SAMPLE_WORKERS,
						plans: SAMPLE_PLANS,
					}),
				};
			}
			return { ok: true, status: 200, json: async () => ({}) };
		};

		const jumpedSessions = [];
		const jumpedBots = [];
		dom.window.__vssarosOpenSessionById = (sid) => { jumpedSessions.push(sid); };
		dom.window.__vssarosOpenBotSession = (bot) => { jumpedBots.push(bot.id || bot); };

		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;

		let registeredTabType = null;
		let registeredPane = null;
		let openedTabKind = '';
		let closedTabId = '';
		let expandClicks = 0;
		dom.window.document.querySelector('[data-sidebar-right-expand]').addEventListener('click', () => { expandClicks++; });

		const ctx = {
			sidebarRightTabs: {
				register(def) { registeredTabType = def; return () => {}; },
			},
			sidebarRight: {
				openTab(kind) { openedTabKind = kind; },
				active() { return { id: 'tab-sup-1', kind: openedTabKind }; },
				close(id) { closedTabId = id; },
			},
			slots: {
				inject(_slot, fn) { fn(); },
				register(_opts, comp) { registeredPane = comp; return () => {}; },
			},
			effect(fn) { fn(); return () => {}; },
		};

		let testBoardDef; dom.window.__ModuleLoader__ = { load(v) { testBoardDef = v; } }; new Function("window", boardSource)(dom.window); const mod = testBoardDef.factory((id) => (id === 'react' ? React : {}));
		mod.install(ctx, {});
		assert.equal(registeredTabType.id, boardHelpers.TAB_KIND);
		assert.ok(registeredPane, 'sidebar.right.pane.tab 应注册 SupervisorBoardPane');
		assert.equal(typeof dom.window.__vssarosOpenRightSupervisorBoard, 'function');

		// 打开右栏页签（同步 openTab + 展开兜底）
		assert.equal(dom.window.__vssarosOpenRightSupervisorBoard(), true);
		assert.equal(openedTabKind, boardHelpers.TAB_KIND);
		assert.equal(expandClicks, 1);

		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		await act(async () => {
			root.render(React.createElement(registeredPane));
		});
		await act(async () => { await new Promise(r => setTimeout(r, 40)); });

		// 区块一：4 列 KPI 统计卡片
		assert.ok(container.querySelector('[data-vssaros-supervisor-kpi-grid="1"]'), '应渲染顶部 4 列 KPI 网格');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="total"]').textContent, '3');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="in_progress"]').textContent, '1');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="review"]').textContent, '1');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="completed"]').textContent, '1');

		// 区块二：实时同步提示横幅 + 手动刷新
		assert.ok(container.querySelector('[data-vssaros-supervisor-sync-banner="1"]'), '应渲染实时同步横幅');
		assert.match(container.querySelector('[data-vssaros-supervisor-last-sync="1"]').textContent, /最后同步：\d{2}:\d{2}:\d{2}/);
		const beforeRefresh = fetchCount;
		const refreshBtn = container.querySelector('[data-vssaros-supervisor-board-refresh="1"]');
		await act(async () => {
			refreshBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
			await new Promise(r => setTimeout(r, 30));
		});
		assert.ok(fetchCount > beforeRefresh, '手动点击刷新应重新拉取 supervisor API');

		// 区块三：总管任务列表 & 4 个视图切换
		assert.ok(container.querySelector('[data-vssaros-supervisor-task-list="1"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-view="table"]'), '默认应为全部任务表视图');

		// 展开 plan-1 子任务明细与依赖关系，并点击会话跳转
		const planToggle = container.querySelector('[data-vssaros-supervisor-plan-toggle="plan-1"]');
		await act(async () => {
			planToggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.ok(container.querySelector('[data-vssaros-supervisor-plan-details="plan-1"]'), '点击计划应展开子任务明细');
		assert.equal(container.querySelector('[data-vssaros-supervisor-subtask-deps="t1"]').textContent, '依赖：t1');
		const taskJump = container.querySelector('[data-vssaros-supervisor-task-jump="sess-ui-1"]');
		await act(async () => {
			taskJump.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.deepEqual(jumpedSessions, ['sess-ui-1']);

		// 切换至 📌 状态看板
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-view-tab="kanban"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.ok(container.querySelector('[data-vssaros-supervisor-view="kanban"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-kanban-col="in_progress"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-kanban-col="review"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-kanban-col="completed"]'));

		// 切换至 🤖 按主责 Bot 分组
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-view-tab="by_bot"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.ok(container.querySelector('[data-vssaros-supervisor-view="by_bot"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-bot-group="worker-ui"]'));

		// 切换至 ⚡ 进行中与待复核（仅保留 plan-1 与 plan-2，不含 completed 的 plan-3）
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-view-tab="active_review"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.ok(container.querySelector('[data-vssaros-supervisor-view="active_review"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-plan="plan-1"]'));
		assert.ok(container.querySelector('[data-vssaros-supervisor-plan="plan-2"]'));
		assert.equal(container.querySelector('[data-vssaros-supervisor-plan="plan-3"]'), null);

		// 区块四：执行 Bot 矩阵 & 点击切换会话
		assert.ok(container.querySelector('[data-vssaros-supervisor-bot-matrix="1"]'));
		assert.equal(container.querySelector('[data-vssaros-supervisor-worker="worker-ui"]').getAttribute('data-vssaros-supervisor-worker-status'), 'busy');
		assert.equal(container.querySelector('[data-vssaros-supervisor-worker="worker-sec"]').getAttribute('data-vssaros-supervisor-worker-status'), 'blocked');
		assert.equal(container.querySelector('[data-vssaros-supervisor-worker="worker-api"]').getAttribute('data-vssaros-supervisor-worker-status'), 'idle');
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-worker-jump="worker-ui"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.deepEqual(jumpedBots, ['worker-ui']);

		// 关闭按钮验收
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-board-close="1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
		});
		assert.equal(closedTabId, 'tab-sup-1');

		assert.deepEqual(errors.filter(e => /#310|crashed|Rendered more hooks/i.test(e)), [], '右侧栏看板不得触发 React 错误');
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		console.error = prevErr;
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});

test('M-2 窄轨模式挂载：__vssarosOpenSessionById / __vssarosOpenBotSession 返回 true 并真实触发跳转', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevLS = globalThis.localStorage;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	let root = null;
	const openedSessions = [];
	const sessionPosts = [];
	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.localStorage = dom.window.localStorage;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		dom.window.localStorage.setItem(SIDEBAR_VIEW_KEY, 'bots');
		globalThis.fetch = async (url, init) => {
			const u = String(url);
			if (u.includes('/api/home')) {
				return { ok: true, status: 200, json: async () => ({
					agents: [
						{ id: SUPERVISOR_BOT_ID, name: '主管 Bot', isSupervisor: true, pinned: true, protected: true, registered: true },
						{ id: 'worker-ui', name: '前端 Bot', registered: true },
					],
					home: { 'worker-ui': { sessions: [{ id: 'sess-ui-1' }] } },
					supervisorOverview: null,
				}) };
			}
			if (u.includes('/api/session') && init && init.method === 'POST') {
				sessionPosts.push(String(init.body || ''));
				return { ok: true, status: 200, json: async () => ({ ok: true, sessionId: 'sess-new-1' }) };
			}
			if (u.includes('/api/rooms')) { return { ok: true, status: 200, json: async () => ({ rooms: [], bindings: [] }) }; }
			return { ok: true, status: 200, json: async () => ({}) };
		};
		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;
		let RegisteredComp = null;
		const workspacesSnap = { items: [{ id: 'ws-1', workspaceId: 'ws-1', name: 'demo', path: '/demo', sessionIds: ['sess-ui-1'] }] };
		const ctx = {
			get(name) {
				if (name === 'workspaces') { return { list: { getSnapshot: () => workspacesSnap, subscribe: () => () => {} } }; }
				return undefined;
			},
			uiWorkspace: { openSession: async (sid) => { openedSessions.push(sid); } },
			sessions: { openSession: async (sid) => { openedSessions.push(sid); } },
			slots: {
				inject(_slot, fn) { fn(); },
				register(opts, comp) { if (opts && opts.name === 'sidebar.workspaces') { RegisteredComp = comp; } return () => {}; },
			},
			effect(fn) { fn(); return () => {}; },
		};
		let testWsDef; dom.window.__ModuleLoader__ = { load(v) { testWsDef = v; } }; new Function('window', wsSource)(dom.window);
		const mod = testWsDef.factory((id) => (id === 'react' ? React : {}));
		mod.install(ctx, { state: {}, bridge: {} });
		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		// 直接以窄轨（railOnly）形态挂载
		await act(async () => { root.render(React.createElement(RegisteredComp, { wide: false, sessions: [], currentSessionId: '' })); });
		await act(async () => { await new Promise(r => setTimeout(r, 60)); });

		assert.equal(typeof dom.window.__vssarosOpenSessionById, 'function');
		assert.equal(typeof dom.window.__vssarosOpenBotSession, 'function');
		let r1;
		await act(async () => { r1 = dom.window.__vssarosOpenSessionById('sess-ui-1'); await new Promise(r => setTimeout(r, 30)); });
		assert.equal(r1, true, '窄轨模式下按会话 ID 跳转应返回 true');
		assert.ok(openedSessions.includes('sess-ui-1'), '窄轨模式下应真实打开目标会话');

		let r2;
		await act(async () => { r2 = dom.window.__vssarosOpenBotSession({ id: 'worker-ui', name: '前端 Bot' }); await new Promise(r => setTimeout(r, 60)); });
		assert.equal(r2, true, '窄轨模式下按 Bot 跳转应返回 true');
		assert.ok(openedSessions.filter(s => s === 'sess-ui-1').length >= 2 || sessionPosts.length > 0, '窄轨模式下按 Bot 跳转应打开该 Bot 会话或为其新建会话');

		let r3;
		await act(async () => { r3 = dom.window.__vssarosOpenSessionById(''); });
		assert.equal(r3, false, '空会话 ID 应返回 false，让看板走兜底');
		let r4;
		await act(async () => { r4 = dom.window.__vssarosOpenBotSession(null); });
		assert.equal(r4, false, '空 Bot 应返回 false，让看板走兜底');
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.localStorage = prevLS;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});

test('L-1/L-2 看板：首拉失败显示错误态与重试、轮询不并发重叠、卸载中止在途请求', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	let root = null;
	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		let calls = 0;
		let mode = 'fail';
		const signals = [];
		let abortedCount = 0;
		globalThis.fetch = (url, init) => {
			if (!String(url).includes('/x/agents/api/supervisor')) { return Promise.resolve({ ok: true, status: 200, json: async () => ({}) }); }
			calls++;
			const signal = init && init.signal;
			if (signal) { signals.push(signal); signal.addEventListener('abort', () => { abortedCount++; }); }
			if (mode === 'fail') { return Promise.resolve({ ok: false, status: 503, text: async () => 'supervisor unavailable' }); }
			if (mode === 'hang') {
				return new Promise((_resolve, reject) => {
					if (signal) { signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }); }
				});
			}
			return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, plans: [], workers: [], overview: null }) });
		};
		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;
		let pane = null;
		const ctx = {
			sidebarRightTabs: { register() { return () => {}; } },
			sidebarRight: { openTab() {}, active() { return null; }, close() {} },
			slots: { inject(_s, fn) { fn(); }, register(_o, comp) { pane = comp; return () => {}; } },
			effect(fn) { fn(); return () => {}; },
		};
		let def; dom.window.__ModuleLoader__ = { load(v) { def = v; } }; new Function('window', boardSource)(dom.window);
		def.factory((id) => (id === 'react' ? React : {})).install(ctx, {});
		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		await act(async () => { root.render(React.createElement(pane)); });
		await act(async () => { await new Promise(r => setTimeout(r, 40)); });

		// L-2
		assert.ok(container.querySelector('[data-vssaros-supervisor-board-load-error="1"]'), '首拉失败应显示错误提示态');
		assert.equal(container.querySelector('[data-vssaros-supervisor-empty="1"]'), null, '首拉失败不得误显示「暂无总管协调计划」');
		assert.match(container.querySelector('[data-vssaros-supervisor-board-load-error="1"]').textContent, /503/);
		mode = 'ok';
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-board-retry="1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
			await new Promise(r => setTimeout(r, 40));
		});
		assert.equal(container.querySelector('[data-vssaros-supervisor-board-load-error="1"]'), null, '重试成功后错误态消失');
		assert.ok(container.querySelector('[data-vssaros-supervisor-empty="1"]'), '重试成功且无计划时显示空态');

		// L-1：手动刷新挂起期间，再次手动刷新会中止前一次；卸载会中止在途请求
		mode = 'hang';
		const refresh = container.querySelector('[data-vssaros-supervisor-board-refresh="1"]');
		await act(async () => { refresh.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 20)); });
		const before = abortedCount;
		await act(async () => { refresh.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 20)); });
		assert.ok(abortedCount > before, '新的手动刷新应中止上一个在途请求');
		assert.equal(container.querySelector('[data-vssaros-supervisor-board-error="1"]'), null, '被中止的请求不得显示为同步异常');
		const beforeUnmount = abortedCount;
		await act(async () => { root.unmount(); });
		root = null;
		assert.ok(abortedCount > beforeUnmount, '卸载应中止在途请求');
		assert.ok(calls >= 3);
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});


test('看板实时刷新与报告入口：活跃任务 2s 高频轮询、状态跃迁自动更新 KPI/进度/Bot 矩阵、子任务 stageNote 与「📄 查看报告」安全预览、零 React #310', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	const prevErr = console.error;
	let root = null;
	const errors = [];
	const esInstances = [];
	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		console.error = (...args) => { errors.push(args.map(String).join(' ')); };
		dom.window.EventSource = class FakeES {
			constructor(url) { this.url = url; this.handlers = {}; this.closed = false; esInstances.push(this); }
			addEventListener(name, fn) { (this.handlers[name] ||= []).push(fn); }
			emit(name) { for (const fn of this.handlers[name] || []) { fn({ data: '{}' }); } }
			close() { this.closed = true; }
		};

		const clone = (o) => JSON.parse(JSON.stringify(o));
		let phase = 'running';
		let boardCalls = 0;
		const reportCalls = [];
		const mkPlans = () => {
			const plans = clone(SAMPLE_PLANS);
			const t2 = plans[0].tasks[1];
			if (phase === 'running') {
				t2.status = 'running'; t2.progress = 40; t2.stageNote = '正在联调看板组件';
				plans[0].tasks[0].reportReady = true;
				plans[0].tasks[0].reportPath = 'C:\\data\\supervisor-reports\\plan-1\\t1\\report.html';
			} else {
				t2.status = 'done'; t2.progress = 100; t2.stageNote = '联调完成';
				t2.reportReady = true; t2.reportPath = 'C:\\data\\supervisor-reports\\plan-1\\t2\\report.html';
				plans[0].status = 'completed';
				plans[0].tasks[0].reportReady = true;
				plans[0].tasks[0].reportPath = 'C:\\data\\supervisor-reports\\plan-1\\t1\\report.html';
			}
			return plans;
		};
		globalThis.fetch = async (url) => {
			const u = String(url);
			if (u.includes('/x/agents/api/supervisor/report')) {
				reportCalls.push(u);
				return { ok: true, status: 200, text: async () => '<!doctype html><html><body><svg></svg>报告正文</body></html>' };
			}
			if (u.includes('/x/agents/api/supervisor')) {
				boardCalls++;
				return { ok: true, status: 200, json: async () => ({ ok: true, revision: boardCalls, hasActiveWork: phase === 'running', workers: SAMPLE_WORKERS, plans: mkPlans(), overview: null }) };
			}
			return { ok: true, status: 200, json: async () => ({}) };
		};

		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;
		let pane = null;
		const ctx = {
			sidebarRightTabs: { register() { return () => {}; } },
			sidebarRight: { openTab() {}, active() { return null; }, close() {} },
			slots: { inject(_s, fn) { fn(); }, register(_o, comp) { pane = comp; return () => {}; } },
			effect(fn) { fn(); return () => {}; },
		};
		let def; dom.window.__ModuleLoader__ = { load(v) { def = v; } }; new Function('window', boardSource)(dom.window);
		def.factory((id) => (id === 'react' ? React : {})).install(ctx, {});
		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		await act(async () => { root.render(React.createElement(pane)); });
		await act(async () => { await new Promise(r => setTimeout(r, 40)); });

		assert.equal(esInstances.length, 1, '看板挂载应订阅 SSE 事件流');
		assert.equal(esInstances[0].url, boardHelpers.API_SUPERVISOR_EVENTS);
		assert.equal(container.querySelector('[data-vssaros-supervisor-sync-mode]').getAttribute('data-vssaros-supervisor-sync-mode'), 'active', '有活跃任务时应标记为高频同步');

		// 展开 plan-1：子任务显示进度与 stageNote，已完成且有报告的子任务显示「📄 查看报告」
		await act(async () => { container.querySelector('[data-vssaros-supervisor-plan-toggle="plan-1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		assert.equal(container.querySelector('[data-vssaros-supervisor-subtask-progress="t2"]').textContent, '进度 40%');
		assert.equal(container.querySelector('[data-vssaros-supervisor-subtask-stage="t2"]').textContent, '阶段：正在联调看板组件');
		assert.ok(container.querySelector('[data-vssaros-supervisor-report-open="plan-1/t1"]'), 'reportReady 子任务应显示查看报告按钮');
		assert.equal(container.querySelector('[data-vssaros-supervisor-report-open="plan-1/t2"]'), null, '未生成报告的执行中子任务不显示查看报告');
		const plan1Text = container.querySelector('[data-vssaros-supervisor-plan="plan-1"]').textContent;
		assert.match(plan1Text, /70%/, '计划进度应按子任务 progress 加权（100 + 40）/ 2 = 70%');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="in_progress"]').textContent, '1');
		assert.equal(container.querySelector('[data-vssaros-supervisor-worker="worker-ui"]').getAttribute('data-vssaros-supervisor-worker-status'), 'busy');

		// 活跃期 2s 高频轮询：2.3s 内应至少再拉取一次（5s 周期则不会）
		const beforeActivePoll = boardCalls;
		await act(async () => { await new Promise(r => setTimeout(r, 2300)); });
		assert.ok(boardCalls > beforeActivePoll, '有活跃任务时应按 2s 高频轮询');

		// 状态跃迁：SSE 推送 → 立即刷新，无需人工点击
		phase = 'done';
		const beforeEvent = boardCalls;
		await act(async () => { esInstances[0].emit('supervisor-changed'); await new Promise(r => setTimeout(r, 40)); });
		assert.ok(boardCalls > beforeEvent, 'SSE supervisor-changed 应触发即时刷新');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="in_progress"]').textContent, '0');
		assert.equal(container.querySelector('[data-vssaros-kpi-value="completed"]').textContent, '2');
		assert.equal(container.querySelector('[data-vssaros-supervisor-subtask-progress="t2"]').textContent, '进度 100%');
		assert.equal(container.querySelector('[data-vssaros-supervisor-subtask-stage="t2"]').textContent, '阶段：联调完成');
		assert.ok(container.querySelector('[data-vssaros-supervisor-report-open="plan-1/t2"]'), '完成后生成报告应出现查看报告按钮');
		assert.equal(container.querySelector('[data-vssaros-supervisor-worker="worker-api"]').getAttribute('data-vssaros-supervisor-worker-status'), 'idle', '任务完成后 Bot 矩阵应回到空闲');
		assert.match(container.querySelector('[data-vssaros-supervisor-worker="worker-ui"]').textContent, /当前任务：待命/, '前端 Bot 的子任务完成后不再显示为当前任务');
		assert.equal(container.querySelector('[data-vssaros-supervisor-sync-mode]').getAttribute('data-vssaros-supervisor-sync-mode'), 'idle');

		// 打开报告预览：受控 URL（planId + taskId），iframe 直接 src 指向受控端点 + sandbox=""（M-4 / L-3）
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-report-open="plan-1/t2"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
			await new Promise(r => setTimeout(r, 40));
		});
		const modal = container.querySelector('[data-vssaros-supervisor-report-modal="plan-1/t2"]');
		assert.ok(modal, '点击查看报告应打开预览弹窗');
		const frame = modal.querySelector('[data-vssaros-supervisor-report-frame="1"]');
		assert.ok(frame, '报告应通过 iframe 预览');
		assert.equal(frame.getAttribute('sandbox'), '', 'iframe 必须使用空 sandbox，禁用脚本与同源权限');
		assert.equal(frame.getAttribute('src'), '/x/agents/api/supervisor/report?planId=plan-1&taskId=t2', 'iframe 应直接加载受控报告端点，使服务端 CSP 生效');
		assert.equal(frame.getAttribute('srcdoc'), null, '不再使用 srcDoc 注入报告正文');
		assert.equal(reportCalls.length, 1, '预览仅对受控端点做一次状态预检（N-3），不注入报告正文');
		assert.equal(modal.querySelector('[data-vssaros-supervisor-report-newwin="1"]').getAttribute('href'), '/x/agents/api/supervisor/report?planId=plan-1&taskId=t2');
		assert.match(modal.querySelector('[data-vssaros-supervisor-report-path="1"]').textContent, /report\.html$/);
		// 关闭弹窗，并确认开关过程零 React #310
		await act(async () => { modal.querySelector('[data-vssaros-supervisor-report-close="1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		assert.equal(container.querySelector('[data-vssaros-supervisor-report-modal]'), null, '关闭后弹窗消失');
		await act(async () => {
			container.querySelector('[data-vssaros-supervisor-report-open="plan-1/t1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
			await new Promise(r => setTimeout(r, 30));
		});
		assert.ok(container.querySelector('[data-vssaros-supervisor-report-modal="plan-1/t1"]'));

		await act(async () => { root.unmount(); });
		root = null;
		assert.equal(esInstances[0].closed, true, '卸载应关闭 SSE 连接');
		assert.deepEqual(errors.filter(e => /#310|Rendered more hooks|Rendered fewer hooks|crashed/i.test(e)), [], '报告预览开关不得触发 React 错误：' + errors.join(' | '));
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		console.error = prevErr;
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});

test('M-3 SSE 在途补拉 + 看板「可派发」「疑似停滞」标识 + 最近协调动态 + 零 React #310', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	const prevErr = console.error;
	let root = null;
	const errors = [];
	const esInstances = [];
	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		console.error = (...args) => { errors.push(args.map(String).join(' ')); };
		dom.window.EventSource = class FakeES {
			constructor(url) { this.url = url; this.handlers = {}; esInstances.push(this); }
			addEventListener(name, fn) { (this.handlers[name] ||= []).push(fn); }
			emit(name) { for (const fn of this.handlers[name] || []) { fn({ data: '{}' }); } }
			close() {}
		};
		const plans = JSON.parse(JSON.stringify(SAMPLE_PLANS));
		plans[0].tasks.push({ id: 't5', title: '编写验收文档', botId: 'worker-sec', botName: '安全 Bot', status: 'pending', dependsOn: ['t1'], readyToDispatch: true, waitingOn: [] });
		plans[0].tasks.push({ id: 't6', title: '等待前置的任务', status: 'pending', dependsOn: ['t2'], readyToDispatch: false, waitingOn: ['t2'] });
		plans[0].tasks[1].stalled = true;
		plans[0].tasks[1].stalledDurationMs = 7 * 60000;
		let boardCalls = 0;
		let release = null;
		let hold = false;
		globalThis.fetch = (url) => {
			const u = String(url);
			if (u.includes('/x/agents/api/supervisor') && !u.includes('/report')) {
				boardCalls++;
				const payload = { ok: true, revision: boardCalls, hasActiveWork: true, workers: SAMPLE_WORKERS, plans, overview: { stalledTasksCount: 1 }, recentEvents: [{ ts: Date.now(), type: 'task_dispatched', summary: '派发子任务「实现前端看板」' }] };
				if (hold) {
					hold = false;
					return new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: async () => payload }); });
				}
				return Promise.resolve({ ok: true, status: 200, json: async () => payload });
			}
			return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
		};
		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;
		let pane = null;
		const ctx = {
			sidebarRightTabs: { register() { return () => {}; } },
			sidebarRight: { openTab() {}, active() { return null; }, close() {} },
			slots: { inject(_s, fn) { fn(); }, register(_o, comp) { pane = comp; return () => {}; } },
			effect(fn) { fn(); return () => {}; },
		};
		let def; dom.window.__ModuleLoader__ = { load(v) { def = v; } }; new Function('window', boardSource)(dom.window);
		def.factory((id) => (id === 'react' ? React : {})).install(ctx, {});
		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		await act(async () => { root.render(React.createElement(pane)); });
		await act(async () => { await new Promise(r => setTimeout(r, 40)); });

		await act(async () => { container.querySelector('[data-vssaros-supervisor-plan-toggle="plan-1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		assert.ok(container.querySelector('[data-vssaros-supervisor-subtask-ready="t5"]'), '依赖就绪的 pending 子任务显示「可派发」');
		assert.match(container.querySelector('[data-vssaros-supervisor-subtask-ready="t5"]').textContent, /可派发/);
		assert.equal(container.querySelector('[data-vssaros-supervisor-subtask-ready="t6"]'), null, '仍在等待依赖的子任务不显示可派发');
		assert.ok(container.querySelector('[data-vssaros-supervisor-subtask-stalled="t2"]'), '停滞子任务显示「疑似停滞」');
		assert.match(container.querySelector('[data-vssaros-supervisor-subtask-stalled="t2"]').textContent, /疑似停滞 7m/);
		assert.ok(container.querySelector('[data-vssaros-supervisor-stalled-alert="1"]'), '横幅显示停滞告警');
		const evToggle = container.querySelector('[data-vssaros-supervisor-events-toggle="1"]');
		assert.ok(evToggle, '有审计记录时显示最近协调动态入口');
		await act(async () => { evToggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		assert.match(container.querySelector('[data-vssaros-supervisor-events-list="1"]').textContent, /task_dispatched/);

		// M-3：在途请求期间收到 SSE 事件，不应丢弃；请求结束后补拉一次
		hold = true;
		await act(async () => { container.querySelector('[data-vssaros-supervisor-board-refresh="1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		assert.equal(typeof release, 'function', '手动刷新应产生在途请求');
		const inFlightCalls = boardCalls;
		await act(async () => { esInstances[0].emit('supervisor-changed'); await new Promise(r => setTimeout(r, 20)); });
		assert.equal(boardCalls, inFlightCalls, '在途期间不并发发起新请求');
		await act(async () => { release(); await new Promise(r => setTimeout(r, 40)); });
		assert.equal(boardCalls, inFlightCalls + 1, '在途请求结束后应立即补拉一次（pendingRefetch）');

		await act(async () => { root.unmount(); });
		root = null;
		assert.deepEqual(errors.filter(e => /#310|Rendered more hooks|Rendered fewer hooks|crashed/i.test(e)), [], errors.join(' | '));
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		console.error = prevErr;
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});

test('P1-3 看板人工干预：取消任务 / 重试 / 终止计划均需内置二次确认，确认后 POST 并立即刷新，零 React #310', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	const prevErr = console.error;
	let root = null;
	const errors = [];
	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		console.error = (...args) => { errors.push(args.map(String).join(' ')); };
		let boardCalls = 0;
		const posts = [];
		globalThis.fetch = async (url, init) => {
			const u = String(url);
			if (init && init.method === 'POST') {
				posts.push(JSON.parse(init.body));
				return { ok: true, status: 200, json: async () => ({ ok: true }) };
			}
			if (u.includes('/x/agents/api/supervisor')) {
				boardCalls++;
				return { ok: true, status: 200, json: async () => ({ ok: true, workers: SAMPLE_WORKERS, plans: SAMPLE_PLANS, overview: null }) };
			}
			return { ok: true, status: 200, json: async () => ({}) };
		};
		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;
		let pane = null;
		const ctx = {
			sidebarRightTabs: { register() { return () => {}; } },
			sidebarRight: { openTab() {}, active() { return null; }, close() {} },
			slots: { inject(_s, fn) { fn(); }, register(_o, comp) { pane = comp; return () => {}; } },
			effect(fn) { fn(); return () => {}; },
		};
		let def; dom.window.__ModuleLoader__ = { load(v) { def = v; } }; new Function('window', boardSource)(dom.window);
		def.factory((id) => (id === 'react' ? React : {})).install(ctx, {});
		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		await act(async () => { root.render(React.createElement(pane)); });
		await act(async () => { await new Promise(r => setTimeout(r, 40)); });
		const click = async (sel) => { await act(async () => { container.querySelector(sel).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); await new Promise(r => setTimeout(r, 30)); }); };
		await click('[data-vssaros-supervisor-plan-toggle="plan-1"]');
		await click('[data-vssaros-supervisor-plan-toggle="plan-2"]');

		// 取消任务：先出现确认条，未确认不发请求；放弃后不发请求
		await click('[data-vssaros-supervisor-task-cancel="t2"]');
		assert.ok(container.querySelector('[data-vssaros-supervisor-confirm-bar="1"]'), '点击取消任务应先显示二次确认');
		assert.equal(posts.length, 0);
		await click('[data-vssaros-supervisor-confirm-no="1"]');
		assert.equal(container.querySelector('[data-vssaros-supervisor-confirm-bar="1"]'), null);
		assert.equal(posts.length, 0, '放弃后不应发送请求');
		let before = boardCalls;
		await click('[data-vssaros-supervisor-task-cancel="t2"]');
		await click('[data-vssaros-supervisor-confirm-yes="1"]');
		assert.deepEqual(posts.at(-1), { action: 'cancel-task', planId: 'plan-1', taskId: 't2' });
		assert.ok(boardCalls > before, '操作后立即刷新看板');

		// 重试失败任务
		before = boardCalls;
		await click('[data-vssaros-supervisor-task-retry="t3"]');
		assert.equal(posts.length, 1, '重试同样需要二次确认');
		await click('[data-vssaros-supervisor-confirm-yes="1"]');
		assert.deepEqual(posts.at(-1), { action: 'retry-task', planId: 'plan-2', taskId: 't3' });
		assert.ok(boardCalls > before);

		// 终止计划
		before = boardCalls;
		await click('[data-vssaros-supervisor-plan-cancel="plan-1"]');
		assert.ok(container.querySelector('[data-vssaros-supervisor-confirm-bar="1"]'));
		await click('[data-vssaros-supervisor-confirm-yes="1"]');
		assert.deepEqual(posts.at(-1), { action: 'cancel-plan', planId: 'plan-1' });
		assert.ok(boardCalls > before);
		assert.equal(posts.length, 3);

		await act(async () => { root.unmount(); });
		root = null;
		assert.deepEqual(errors.filter(e => /#310|Rendered more hooks|Rendered fewer hooks|crashed/i.test(e)), [], errors.join(' | '));
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		console.error = prevErr;
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});

test('N-3 报告预览 404/403：受控端点失败时显示友好错误提示，不渲染 iframe；成功时仍为 sandbox="" 的 src iframe，零 React #310', async () => {
	const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
	const prevWin = globalThis.window;
	const prevDoc = globalThis.document;
	const prevFetch = globalThis.fetch;
	const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	const prevErr = console.error;
	let root = null;
	const errors = [];
	try {
		globalThis.window = dom.window;
		globalThis.document = dom.window.document;
		globalThis.IS_REACT_ACT_ENVIRONMENT = true;
		console.error = (...args) => { errors.push(args.map(String).join(' ')); };
		const plans = JSON.parse(JSON.stringify(SAMPLE_PLANS));
		plans[0].tasks[0].reportReady = true;
		plans[0].tasks[0].reportPath = 'C:/data/supervisor-reports/plan-1/t1/report.html';
		let reportStatus = 404;
		globalThis.fetch = async (url) => {
			const u = String(url);
			if (u.includes('/x/agents/api/supervisor/report')) {
				return { ok: reportStatus === 200, status: reportStatus, text: async () => '{"ok":false,"error":"not found"}' };
			}
			if (u.includes('/x/agents/api/supervisor')) {
				return { ok: true, status: 200, json: async () => ({ ok: true, revision: 1, hasActiveWork: false, workers: SAMPLE_WORKERS, plans, overview: null }) };
			}
			return { ok: true, status: 200, json: async () => ({}) };
		};
		const React = (await import('react')).default;
		const { createRoot } = await import('react-dom/client');
		const act = React.act ?? (await import('react-dom/test-utils')).act;
		let pane = null;
		const ctx = {
			sidebarRightTabs: { register() { return () => {}; } },
			sidebarRight: { openTab() {}, active() { return null; }, close() {} },
			slots: { inject(_s, fn) { fn(); }, register(_o, comp) { pane = comp; return () => {}; } },
			effect(fn) { fn(); return () => {}; },
		};
		let def; dom.window.__ModuleLoader__ = { load(v) { def = v; } }; new Function('window', boardSource)(dom.window);
		def.factory((id) => (id === 'react' ? React : {})).install(ctx, {});
		const container = dom.window.document.getElementById('root');
		root = createRoot(container);
		await act(async () => { root.render(React.createElement(pane)); });
		await act(async () => { await new Promise(r => setTimeout(r, 40)); });
		await act(async () => { container.querySelector('[data-vssaros-supervisor-plan-toggle="plan-1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
		const open = async () => {
			await act(async () => {
				container.querySelector('[data-vssaros-supervisor-report-open="plan-1/t1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
				await new Promise(r => setTimeout(r, 40));
			});
			return container.querySelector('[data-vssaros-supervisor-report-modal="plan-1/t1"]');
		};
		const close = async (modal) => { await act(async () => { modal.querySelector('[data-vssaros-supervisor-report-close="1"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); };

		let modal = await open();
		assert.ok(modal);
		assert.equal(modal.querySelector('[data-vssaros-supervisor-report-frame="1"]'), null, '404 时不应渲染 iframe（避免显示 JSON 错误体）');
		assert.match(modal.querySelector('[data-vssaros-supervisor-report-error="1"]').textContent, /报告加载失败：.*HTTP 404/);
		await close(modal);

		reportStatus = 403;
		modal = await open();
		assert.equal(modal.querySelector('[data-vssaros-supervisor-report-frame="1"]'), null);
		assert.match(modal.querySelector('[data-vssaros-supervisor-report-error="1"]').textContent, /报告加载失败：.*HTTP 403/);
		await close(modal);

		reportStatus = 200;
		modal = await open();
		const frame = modal.querySelector('[data-vssaros-supervisor-report-frame="1"]');
		assert.ok(frame, '预检成功后应渲染 iframe');
		assert.equal(frame.getAttribute('sandbox'), '');
		assert.equal(frame.getAttribute('src'), '/x/agents/api/supervisor/report?planId=plan-1&taskId=t1');
		assert.equal(frame.getAttribute('srcdoc'), null);
		assert.equal(modal.querySelector('[data-vssaros-supervisor-report-error="1"]'), null);
		await close(modal);
		await act(async () => { root.unmount(); });
		root = null;
		assert.deepEqual(errors.filter(e => /#310|Rendered more hooks|Rendered fewer hooks|crashed/i.test(e)), [], '报告预览错误态切换不得触发 React 错误：' + errors.join(' | '));
	} finally {
		if (root) {
			const React = (await import('react')).default;
			const act = React.act ?? (await import('react-dom/test-utils')).act;
			await act(async () => { root.unmount(); });
		}
		console.error = prevErr;
		globalThis.window = prevWin;
		globalThis.document = prevDoc;
		globalThis.fetch = prevFetch;
		globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
		dom.window.close();
	}
});
