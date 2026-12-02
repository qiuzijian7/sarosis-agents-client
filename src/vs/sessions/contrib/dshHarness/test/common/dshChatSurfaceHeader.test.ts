/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * chat-surface header 的三项增强 + 方案 B 布局定稿（2026-10-11 UI 对比评审）：
 *   ① `client.workspace.js` —— 工作区 chip（补齐原生侧有、dsh 侧没有的信息缺口）；
 *   ② `client.sessions.js`  —— 新建会话 / 历史会话提到 header（原先只藏在 ⚙ 菜单）；
 *   ③ `client.preset.js`    —— **放开**官方只读 preset label（`header.actions` / id=agent-preset）：
 *                             头部要显示"当前会话跑的是哪个 preset"的标签（2026-10-11 需求反转）；
 *                             我们自己那枚 header 切换 chip 仍是移除状态（切换入口在 hero）。
 *   ④ `client.skin.js`      —— 隐藏 dsh 头部的会话文本（面包屑 nav）；
 *   ⑤ 布局（方案 B）        —— **上下文在左**（工作区 chip 占 actions）/ **动作在右**（＋/🕘/⚙ 占 utilities）。
 * 外加页面桥新命令（`openSession` / `newChat` / `openAgentMarket` / `openAgentRoster`）的校验与 preload 面。
 *
 * 测法同 `dshChatSurfaceUsage.test.ts`：假 react 树真渲染 + 假 ctx 捕获注册，再叠源码级契约。
 */

import assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import { pathToFileURL } from 'node:url';
import { join } from '../../../../../base/common/path.js';
import { validatePageCommand } from '../../common/dshPageBridgeProtocol.js';

const LIB = 'dsh-plugins/vssaros-chat-surface/lib';
const ENTRY_REL = `${LIB}/client.js`;
const PRELOAD_REL = 'src/vs/sessions/contrib/dshHarness/electron-browser/preload-dshView.ts';

function read(rel: string): string {
	const abs = join(process.cwd(), rel);
	assert.ok(existsSync(abs), `源码不存在（路径基准变了？）：${abs}`);
	return readFileSync(abs, 'utf8');
}

/** 迷你 createElement：函数组件直接调用（= React 行为），否则记成普通对象。 */
function makeElement(type: unknown, props: unknown, ...children: unknown[]): any {
	const next = { ...(props ?? {}), children } as Record<string, unknown>;
	return typeof type === 'function' ? (type as (p: unknown) => unknown)(next) : { type, props: props ?? {}, children };
}

/** 页面里 `document` 恒存在（下拉注册全局监听要用）；Node 里给最小替身。 */
(globalThis as { document?: unknown }).document = (globalThis as { document?: unknown }).document ?? {
	addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => undefined,
};

/**
 * 假 react：hook 按调用序存值（`cursor` 每次渲染归零、`hooks` 跨渲染保留 ⇒ 可驱动开合状态）。
 * `useEffect` **立即执行一次**（= React 挂载后跑 effect）：历史菜单的行就是在 effect 里按 open 态读取的，
 * 不跑 effect 就永远看不到菜单内容。清理函数这里不调用（每个用例都是独立实例）。
 */
function makeReact(store: { hooks: unknown[]; cursor: number; dirty: boolean }): Record<string, any> {
	return {
		Fragment: 'Fragment',
		createElement: makeElement,
		useRef: () => ({ current: null }),
		useEffect: (fn: () => unknown) => {
			store.cursor++;
			try { fn(); } catch { /* 环境缺失（如无 document）时忽略，与真实 React 的报错无关 */ }
		},
		useState: (init: unknown) => {
			const at = store.cursor++;
			if (store.hooks.length <= at) {
				store.hooks[at] = typeof init === 'function' ? (init as () => unknown)() : init;
			}
			return [store.hooks[at], (next: unknown) => {
				store.hooks[at] = typeof next === 'function' ? (next as (p: unknown) => unknown)(store.hooks[at]) : next;
				store.dirty = true;
			}];
		},
	};
}

/** 装载 chunk 并**真的执行 install()**，返回导出、被注册的组件与每次注册的 spec。 */
function loadChunk(rel: string, ctx: Record<string, any>, state: Record<string, unknown>, extraWindow?: Record<string, unknown>) {
	let definition: any;
	const win: any = Object.assign({ __ModuleLoader__: { load: (d: any) => { definition = d; } } }, extraWindow || {});
	new Function('window', read(rel))(win);
	const store = { hooks: [] as unknown[], cursor: 0, dirty: false };
	const react = makeReact(store);
	const mod: Record<string, any> = definition.factory((id: string) => {
		if (id === 'react') { return react; }
		throw new Error(`unexpected require: ${id}`);
	});
	const registrations: { slot: string; spec: any; component: any }[] = [];
	let currentSlot = '';
	const fullCtx = {
		...ctx,
		slots: {
			inject: (slot: string, factory: () => unknown) => { currentSlot = slot; factory(); },
			register: (spec: any, component: any) => { registrations.push({ slot: currentSlot, spec, component }); return () => undefined; },
		},
	};
	mod.install(fullCtx, { state, bridge: ctx.__bridge, ...(ctx.__shell || {}) });
	/**
	 * 渲染 + **flush**：effect 里 setState 时重渲染（最多 3 轮）——
	 * 历史菜单的行就是"打开后 effect 读快照 → setState"这条链，不 flush 就只看到空菜单。
	 */
	const render = (slotIndex: number, props: Record<string, unknown> = {}) => {
		let tree: unknown = null;
		for (let pass = 0; pass < 3; pass++) {
			store.cursor = 0;
			store.dirty = false;
			tree = registrations[slotIndex].component({ useDisclosure: undefined, ...props });
			if (!store.dirty) { break; }
		}
		return tree;
	};
	// ⚠ factory 直接返回 `module.exports`（不是 `{ exports }` 包装）。
	return { exports: mod, registrations, render };
}

/**
 * 装载入口 chunk（`client.js`）拿它的导出 —— 它不 require 任何模块（`fitMenuSize` /
 * `createMenuCoordinator` 是 factory 作用域的纯函数，挂在 `exports.__test` 上）。
 */
function loadEntryExports(): Record<string, any> {
	let definition: any;
	new Function('window', read(ENTRY_REL))({ __ModuleLoader__: { load: (d: any) => { definition = d; } } });
	return definition.factory(() => { throw new Error('client.js 不应 require 任何模块'); });
}

/** 从假 react 树里按 `data-*` 属性找节点。 */
function findByAttr(node: any, attr: string, value?: string): any {
	if (!node || typeof node !== 'object') { return null; }
	const props = node.props || {};
	if (props[attr] !== undefined && (value === undefined || String(props[attr]) === value)) { return node; }
	for (const child of node.children ?? []) {
		const hit = findByAttr(child, attr, value);
		if (hit) { return hit; }
	}
	return null;
}
/** 收集树里所有含指定 `data-*` 的节点。 */
function findAll(node: any, attr: string, out: any[] = []): any[] {
	if (!node || typeof node !== 'object') { return out; }
	if ((node.props || {})[attr] !== undefined) { out.push(node); }
	for (const child of node.children ?? []) { findAll(child, attr, out); }
	return out;
}

/**
 * 官方 hero chip 的替身 + 页面那条 `mousedown` 监听（2026-10-20）。
 *
 * 为什么需要：hero 面板只认**从官方 chip 发起**的 open —— 2026-10-17 为修「点聊天框输入框会弹出
 * 工作区下拉框」加了抑制逻辑（`isOpenFromAnchor(anchor, lastPointerDownTarget)`）。假件若把
 * `addEventListener` 写成 noop、`anchorRef.current` 传 null ⇒ 抑制恒成立 ⇒ 面板渲染成 null
 * ⇒ hero 那几条用例全红（**假红**：代码对，假件少模拟了"点那枚 chip"这一步）。
 *
 * 提到模块级是因为两个 suite（`withDom` / `withRebindDom`）各有一套 document 桩，都要往里送监听。
 */
const heroChipEl: any = {};
heroChipEl.contains = (t: any) => t === heroChipEl;
let heroDocDownFns: ((e: any) => void)[] = [];
/** 模拟"点官方 chip"：先记落点，再渲染（面板在 open 的**上升沿**读它）。 */
const fireHeroChipDown = () => { for (const fn of heroDocDownFns) { fn({ target: heroChipEl }); } };

const WS = {
	items: [
		{ workspaceId: 'ws-1', path: 'g:\\SarosWorkspace\\sarosis-agents-client', title: 'sarosis-agents-client', sessionIds: ['s-a'] },
		{ workspaceId: 'ws-2', path: '/home/u/other-repo', title: 'other-repo', sessionIds: ['s-b'] },
	],
};
const SESSIONS = {
	byId: {
		's-a': { title: '会话 A', projectionValues: { agentPreset: 'standard' }, updatedAt: 300 },
		's-b': { title: '会话 B', projectionValues: { agentPreset: 'ptc' }, updatedAt: 100 },
		's-c': { title: '', updatedAt: 250 },
	},
	archivedSessionIds: ['s-b'],
};

suite('chat-surface header（①工作区 ②历史/新建 ③preset 去重）', () => {

	suite('① client.workspace.js 纯逻辑', () => {
		const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;

		test('baseName：posix / windows / 尾斜杠 / 非法输入', () => {
			assert.strictEqual(t.baseName('/home/u/repo'), 'repo');
			assert.strictEqual(t.baseName('g:\\SarosWorkspace\\sarosis-agents-client'), 'sarosis-agents-client');
			assert.strictEqual(t.baseName('/home/u/repo///'), 'repo');
			assert.strictEqual(t.baseName(''), null);
			assert.strictEqual(t.baseName(42), null);
		});

		test('workspaceIdOfSession：按 sessionIds 归属（与 alignWorkspace 同判据）', () => {
			assert.strictEqual(t.workspaceIdOfSession(WS, 's-a'), 'ws-1');
			assert.strictEqual(t.workspaceIdOfSession(WS, 's-b'), 'ws-2');
			assert.strictEqual(t.workspaceIdOfSession(WS, 'nope'), null);
			assert.strictEqual(t.workspaceIdOfSession(null, 's-a'), null);
		});

		test('workspaceLabel：title → 路径末段 → workspaceId（不猜别的）', () => {
			assert.strictEqual(t.workspaceLabel({ workspaceId: 'w', path: '/a/b', title: 'B 仓' }), 'B 仓');
			assert.strictEqual(t.workspaceLabel({ workspaceId: 'w', path: '/a/b', title: '   ' }), 'b');
			assert.strictEqual(t.workspaceLabel({ workspaceId: 'w', path: '' }), 'w');
			assert.strictEqual(t.workspaceLabel(null), null);
		});
	});

	suite('① 工作区 chip（渲染 + 切换）', () => {
		/**
		 * 两个记录器：`sent` = **经宿主**的切换（`bridge.switchWorktree(path)` ✓）；`pageSwitched` =
		 * 页面自己切（`ctx.uiWorkspace.openWorkspace(id)` ✗ —— 2026-10-14 起**不该有人调**，见下面那条）。
		 */
		function makeCtx(sent: string[], pageSwitched: string[], snapshot: unknown) {
			return {
				get: (name: string) => (name === 'workspaces' ? { list: { getSnapshot: () => snapshot, subscribe: () => () => undefined } } : undefined),
				uiWorkspace: { openWorkspace: (id: string) => { pageSwitched.push(id); return Promise.resolve(); } },
				__bridge: { switchWorktree: (path: string) => { sent.push(path); return Promise.resolve(); } },
			};
		}

		test('显示当前会话所属工作区；点另一个 → **经宿主** `bridge.switchWorktree(path)`（不页面自己切 ✗）', () => {
			const sent: string[] = [];
			const pageSwitched: string[] = [];
			const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(sent, pageSwitched, WS), {});
			// ★ 2026-10-15：工作区 + worktree 两枚 chip **已合并**为单枚入口
			//   （方案 C：单 chip + 扁平可搜索面板；mockup `doc/dsh-workspace-worktree-merge-mockup.html`）
			//   ⇒ actions 槽里只有**一条**注册（id `vssaros-context-entry`、order -27）。
			// ★ 2026-10-16（方案 A；mockup `doc/dsh-workspace-entry-single-mockup.html`）：本 chunk 多了**第二条**
			//   注册 —— hero 那行的**遮蔽注册**（`conversation.hero.workspace`，priority -10 换掉官方浮层）。
			//   为什么：hero 行三个位置由官方写死（`heroWorkspaceRow`），15 日合并后我们那枚与官方
			//   WorkspaceChip **并排重复**都在说"工作区" ✗ ⇒ 改成"hero 只出官方那枚 chip、面板挂它的浮层槽" ✓。
			assert.deepStrictEqual(h.registrations.map(r => r.slot),
				['conversation.session.header.actions', 'conversation.hero.workspace'],
				'actions 槽仍是单入口 ✓；hero 槽是**遮蔽**注册（不是又一枚 chip ⇒ 不再重复 ✓）');
			assert.strictEqual(h.registrations.length, 2);
			assert.strictEqual(h.registrations[0].spec.id, 'vssaros-context-entry',
				'header 那枚必须仍是本 chunk 的**第一条**注册（本文件与 Controls 都用 render(0) 取它 ✓）');
			assert.strictEqual(h.registrations[1].spec.priority, -10,
				'hero 的遮蔽注册必须用**负** priority（同槽同 id 按 priority 优先）—— 官方浮层正是靠它让位 ✓');
			const chip = h.render(0, { sessionId: 's-a' });
			const btn = findByAttr(chip, 'data-vssaros-context-chip');
			assert.ok(btn, '必须渲染合并入口');
			assert.ok(JSON.stringify(btn.children).includes('sarosis-agents-client'), 'chip 文案 = 当前工作区 title');
			// 点开面板 → 另一条工作区（行 key = `workspace:<workspaceId>` ✓，与 worktree 行同槽不同前缀 ✓）
			btn.props.onClick();
			const menu = h.render(0, { sessionId: 's-a' });
			const items = findAll(menu, 'data-vssaros-context-item')
				.filter((i: any) => String(i.props['data-vssaros-context-item']).indexOf('workspace:') === 0);
			assert.strictEqual(items.length, 2, '面板应列出全部工作区');
			items.find((i: any) => i.props['data-vssaros-context-item'] === 'workspace:ws-2').props.onClick();
			// ★ 2026-10-14 修：原来这里钉的是 `openWorkspace('ws-2')` —— 那正是**分叉**写法 ✗
			//   （页面换了选择、宿主 `slot.sessionId` 仍指着旧会话 ⇒ rename 推送 / preset 映射全错）。
			//   现在与 worktree 下拉**共用** `switchWorktree(path)`：宿主会在目标目录 `session.start`
			//   一个会话再 rebind 回来，两边一致 ✓。传的是**目录**（不是 workspaceId）。
			assert.deepStrictEqual(sent, ['/home/u/other-repo'],
				'必须经宿主切（宿主按 path 起/接管该目录的会话 → rebind 回推 ✓）');
			assert.deepStrictEqual(pageSwitched, [],
				'页面**不许**自己调 uiWorkspace.openWorkspace —— 那只会换页面选择，宿主仍绑着旧会话 ✗');
		});

		/**
		 * ★ 2026-12-02（用户裁决「彻底取消自动展开」）：真实客户端形态（有页面桥 window.vssarosDsh）
		 * 首次渲染**不许**自动展开下拉框；切换会话会让 header 组件重挂载 ⇒ 旧口径按「有页面桥就展开」
		 * 初始化时每次切会话都会自动弹出 ✗。这里用与真机同形的 window 桩钉住产品默认值，
		 * 并验证点 chip 仍可正常开合、显式预览 flag 仍保留（评审态 / CDP 取证用）。
		 */
		suite('工作区下拉默认开合（切换会话不自动弹出）', () => {
			/** chunk 读的是 loadChunk 传入的 window 形参 ⇒ 直接把桩传给装载器（不碰 globalThis ✓）。 */
			const mkWin = (extra: Record<string, unknown> = {}): Record<string, unknown> => Object.assign({
				location: { search: '' },
				sessionStorage: { getItem: () => null },
				vssarosDsh: { switchWorktree: () => Promise.resolve(true) },
			}, extra);
			const openOnFirstRender = (extra: Record<string, unknown> = {}): boolean => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], [], WS), {}, mkWin(extra));
				return !!findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-panel');
			};

			test('真实客户端形态（有页面桥、无预览 flag）⇒ 首次渲染面板关闭', () => {
				assert.strictEqual(openOnFirstRender(), false, '不许按页面桥存在与否默认展开');
			});

			test('切换会话（组件重挂载）⇒ 下拉框仍保持关闭', () => {
				// 假 react 的 hooks 跨 render 保留 ⇒ 真正的「重挂载」要用**新的 loadChunk 实例**（新 hook store）。
				const first = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], [], WS), {}, mkWin());
				const second = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], [], WS), {}, mkWin());
				assert.strictEqual(!!findByAttr(first.render(0, { sessionId: 's-a' }), 'data-vssaros-context-panel'), false);
				assert.strictEqual(!!findByAttr(second.render(0, { sessionId: 's-b' }), 'data-vssaros-context-panel'), false,
					'换绑到另一会话（组件重挂载）后不许自动弹出下拉框');
			});

			test('点 chip 仍能打开、再点可关闭（不被修复破坏）', () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], [], WS), {}, mkWin());
				const btn = findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip');
				assert.ok(btn, 'chip 必须渲染');
				assert.strictEqual(!!findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-panel'), false, '默认关闭');
				btn.props.onClick();
				assert.ok(findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-panel'), '点 chip ⇒ 打开');
				const btn2 = findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip');
				btn2.props.onClick();
				assert.strictEqual(!!findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-panel'), false, '再点 ⇒ 关闭');
			});

			test('三种显式预览 flag 仍可强制展开；显式关闭仍生效', () => {
				assert.strictEqual(openOnFirstRender({ __vssarosWsDefaultOpen: true }), true, 'window.__vssarosWsDefaultOpen=true');
				assert.strictEqual(openOnFirstRender({ location: { search: '?vssaros-ws-open=1' } }), true, '?vssaros-ws-open=1');
				assert.strictEqual(openOnFirstRender({ sessionStorage: { getItem: () => '1' } }), true, 'sessionStorage=1');
				assert.strictEqual(openOnFirstRender({ __vssarosWsDefaultOpen: false }), false, '显式关闭');
			});
		});

		test('读不到任何工作区 ⇒ 不渲染（不显示假名字）', () => {
			const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], [], { items: [] }), {});
			assert.strictEqual(h.render(0, { sessionId: 's-a' }), null);
		});
	});

	suite('① worktree chip（宿主推送 + 切换 worktree，方案 C）', () => {
		const PUSH = JSON.stringify([
			{ path: 'G:\\Repo', name: 'main', branch: 'main', isMain: true },
			{ path: 'G:\\Repo-wt\\feature-auth', name: 'feature-auth', branch: 'worktree/feature-auth', isMain: false },
		]);
		/** 最小 document 桩：chunk 在 Node 里没有 DOM（推送走 dataset + DOM 事件）。 */
		const withDocument = (pushed: string | undefined, run: () => void) => {
			const listeners = new Map<string, ((ev: any) => void)[]>();
			const doc: any = {
				documentElement: { dataset: pushed === undefined ? {} : { vssarosWorktrees: pushed } },
				addEventListener: (name: string, fn: any) => { listeners.set(name, [...(listeners.get(name) ?? []), fn]); },
				removeEventListener: (name: string, fn: any) => { listeners.set(name, (listeners.get(name) ?? []).filter(f => f !== fn)); },
			};
			const prev = (globalThis as any).document;
			(globalThis as any).document = doc;
			try { run(); } finally { (globalThis as any).document = prev; }
		};
		/** ctx：workspaces（空，避免工作区 chip 干涉）+ sessions（给 cwd）+ 页面桥的 switchWorktree。 */
		const makeCtx = (switches: string[], cwd: string | null) => ({
			get: (name: string) => {
				if (name === 'workspaces') { return { list: { getSnapshot: () => ({ items: [] }), subscribe: () => () => undefined } }; }
				if (name === 'sessions') { return { list: { getSnapshot: () => ({ byId: { 's-a': { cwd } } }), subscribe: () => () => undefined } }; }
				return undefined;
			},
			uiWorkspace: { openWorkspace: () => Promise.resolve() },
			__bridge: { switchWorktree: (path: string) => { switches.push(path); return Promise.resolve(); } },
		});

		test('纯逻辑：解析 / 路径比较 / 命名（与宿主同口径）', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			assert.strictEqual(t.parseWorktrees(PUSH).length, 2);
			assert.deepStrictEqual(t.parseWorktrees('not json'), [], '坏 JSON ⇒ 空（不猜）');
			assert.deepStrictEqual(t.parseWorktrees(JSON.stringify([{ nope: 1 }])), [], '缺 path 的条目丢掉');
			assert.deepStrictEqual(t.parseWorktrees(''), []);
			assert.ok(t.samePath('g:\\Repo\\', 'G:/Repo'), '分隔符 / 尾斜杠 / 大小写都不敏感');
			assert.ok(!t.samePath('G:\\Repo', 'G:\\Repo-wt'), '前缀相同不算同一目录');
			assert.strictEqual(t.worktreeLabel({ path: 'x', isMain: true }), '主工作区');
			assert.strictEqual(t.worktreeLabel({ path: '/a/b/feature-auth', name: 'feature-auth' }), 'feature-auth');
			assert.strictEqual(t.worktreeLabel(null), null);
		});

		test('渲染：chip 回落当前 worktree 名；面板为纯净列表（不渲染 worktree 行）', () => {
			withDocument(PUSH, () => {
				const switches: string[] = [];
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(switches, 'G:\\Repo-wt\\feature-auth'), {});
				// ★ 合并后只有一条注册 ⇒ 一切都从 render(0) 拿（旧版的 render(1) = worktree chip 已不存在 ✓）。
				// 本用例的 ctx **没有工作区** ⇒ chip 文案应回落到当前 worktree 名（合并入口的回落口径 ✓）。
				const chip = h.render(0, { sessionId: 's-a' });
				const btn = findByAttr(chip, 'data-vssaros-context-chip');
				assert.ok(btn, '必须渲染合并入口');
				assert.ok(JSON.stringify(btn.children).includes('feature-auth'),
					'chip 文案 = 当前 worktree 名（读当前会话的 cwd；无工作区时回落到它 ✓）');
				btn.props.onClick();
				const menu = h.render(0, { sessionId: 's-a' }) as any;   // render 返回 unknown（假树），断言用 any 取 children
				const items = findAll(menu, 'data-vssaros-context-item')
					.filter((i: any) => String(i.props['data-vssaros-context-item']).indexOf('worktree:') === 0);
			assert.strictEqual(items.length, 0, '下拉框不再渲染 worktree 行（11-14 用户裁决 + 纯净列表 ✓）');
			const panel = findByAttr(menu, 'data-vssaros-context-panel');
			assert.ok(panel, '面板渲染出来');
			assert.ok(!JSON.stringify(panel.children).includes('新建或接管会话'),
				'面板内不再写 worktree 切换语义长文案（chip tooltip 仍保留会话语义 ✓）');
			});
		});

		test('没有推送（dataset 空）+ 没有工作区 ⇒ 不渲染，不显示假名字', () => {
			withDocument(undefined, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], 'G:\\Repo'), {});
				// 合并口径：**两组长都空**才整体不渲染 ✓（任一有数据都要出入口 ✓）
				assert.strictEqual(h.render(0, { sessionId: 's-a' }), null);
			});
		});
	});

	/**
	 * ★ 多根工作区（2026-10-16；mockup `doc/dsh-workspace-multiroot-mockup.html` 稿 C）。
	 *
	 * 病根：dsh 的工作区模型**只能单目录**，宿主把 IDE 侧一个多根工作区的各根**摊平**成 N 条记录
	 * ⇒ 页面只看 `workspaces.list()` 时"同一个窗口的 3 个根"看起来就是 3 个互不相干的工作区 ✗。
	 * 修法：宿主新增 `DSH_PAGE_IPC_WORKSPACES`（IDE 记录，含各根）⇒ 页面按记录**分组 + 平铺各根**。
	 * ⚠ 本套最要紧的一条是**回落契约**：没有这条推送时，输出必须与从前**逐字相同**（旧宿主/未就绪 ✓）。
	 */
	suite('① 多根工作区（IDE 工作区记录推送 + 稿 C 平铺）', () => {
		/** 宿主**摊平**后的快照：一个 3 根工作区 = 3 条平级记录（病根的形态本身 ✓）。 */
		const FLATTENED = {
			items: [
				{ workspaceId: 'ws-a', path: '/repo/main', title: 'main', sessionIds: ['s-a'] },
				{ workspaceId: 'ws-b', path: '/repo/pkg-b', title: 'pkg-b', sessionIds: [] },
				{ workspaceId: 'ws-c', path: '/repo/pkg-c', title: 'pkg-c', sessionIds: [] },
			],
		};
		const RECORDS = JSON.stringify([{
			id: 'ide-1', name: 'multi',
			roots: [
				{ path: '/repo/main', name: 'main', isPrimary: true },
				{ path: '/repo/pkg-b', name: 'pkg-b', isPrimary: false },
				{ path: '/repo/pkg-c', name: 'pkg-c', isPrimary: false },
			],
			codeWorkspacePath: 'G:\\ws\\multi.code-workspace',
		}]);
		const WT = JSON.stringify([
			{ path: '/repo/main', name: 'main', branch: 'main', isMain: true },
			{ path: '/repo/main/.wt/feat', name: 'feat', branch: 'feat/x', isMain: false },
		]);
		/** document 桩：两个 dataset 都要能单独给（缺一个 = "那条推送没到" ✓）。 */
		const withDom = (datasets: { worktrees?: string; workspaces?: string }, run: () => void) => {
			const ds: Record<string, string> = {};
			if (datasets.workspaces !== undefined) { ds.vssarosWorkspaces = datasets.workspaces; }
			if (datasets.worktrees !== undefined) { ds.vssarosWorktrees = datasets.worktrees; }
			heroDocDownFns = [];
			const doc: any = {
				documentElement: { dataset: ds },
				// 收集（而不是丢弃）：页面在模块级用 `mousedown` 捕获阶段记录"这次 open 从哪来"
				addEventListener: (name: string, fn: (e: any) => void) => { if (name === 'mousedown') { heroDocDownFns.push(fn); } },
				removeEventListener: () => undefined, dispatchEvent: () => undefined,
			};
			const prev = (globalThis as any).document;
			(globalThis as any).document = doc;
			try { run(); } finally { (globalThis as any).document = prev; }
		};
		const makeCtx = (switches: string[], snapshot: unknown, cwd: string | null) => ({
			get: (name: string) => {
				if (name === 'workspaces') { return { list: { getSnapshot: () => snapshot, subscribe: () => () => undefined } }; }
				if (name === 'sessions') { return { list: { getSnapshot: () => ({ byId: { 's-a': { cwd } } }), subscribe: () => () => undefined } }; }
				return undefined;
			},
			uiWorkspace: { openWorkspace: () => Promise.resolve() },
			__bridge: { switchWorktree: (path: string) => { switches.push(path); return Promise.resolve(); } },
		});
		const rows = (menu: any, kind: string) => findAll(menu, 'data-vssaros-context-item')
			.filter((n: any) => String(n.props['data-vssaros-context-item']).indexOf(kind + ':') === 0);

		test('纯逻辑：parseWorkspaces —— 坏数据 / 缺 id / **一个根都没有** ⇒ 丢掉那一条（不编假根 ✗）', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			assert.strictEqual(t.parseWorkspaces(RECORDS).length, 1);
			assert.deepStrictEqual(t.parseWorkspaces('not json'), [], '坏 JSON ⇒ 空（不猜）');
			assert.deepStrictEqual(t.parseWorkspaces(''), [], '没推送 ⇒ 空');
			assert.deepStrictEqual(t.parseWorkspaces(JSON.stringify([{ name: '缺 id', roots: [{ path: '/a' }] }])), [],
				'缺 id ⇒ 丢掉（组 key 靠它兜底 ✓）');
			assert.deepStrictEqual(t.parseWorkspaces(JSON.stringify([{ id: 'x', roots: [] }])), [],
				'**一个根都没有** ⇒ 丢掉：编一条"没有根的工作区"只会让用户点不动 ✗');
			assert.deepStrictEqual(
				t.parseWorkspaces(JSON.stringify([{ id: 'good', roots: [{ path: '/g' }] }, { id: 'bad', roots: [] }])).map((x: any) => x.id),
				['good'],
				'⚠ 坏的只许带走它**自己**：整批丢掉会让一条脏记录把好工作区也藏起来 ✗（本用例专门钉这个）');
			const one = t.parseWorkspaces(JSON.stringify([{ id: 'x', roots: [{ path: '/a/b' }] }]))[0];
			assert.strictEqual(one.name, 'b', '没给名字 ⇒ 用主根末段（不编别的 ✓）');
			assert.strictEqual(one.roots[0].name, 'b');
			assert.strictEqual(one.codeWorkspacePath, null, '没给 .code-workspace ⇒ null（不许编 ✓）');
			assert.strictEqual(t.parseWorkspaces(RECORDS)[0].codeWorkspacePath, 'G:\\ws\\multi.code-workspace');
		});

		test('★ 回落契约：**没有记录**时 buildTree 与"只有快照"逐字相同（旧宿主 / 未就绪不得变样 ✗）', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			const tree = t.buildTree({ workspaces: FLATTENED.items, records: [], worktrees: [], query: '' });
			assert.strictEqual(tree.groups.length, 3, '一条快照一行（就是加这条推送之前的行为 ✓）');
			assert.deepStrictEqual(tree.groups.map((g: any) => g.key), ['ws-a', 'ws-b', 'ws-c'],
				'组 key 必须仍是 dsh 的 workspaceId（行锚点 `workspace:<id>` 与当前项判定都靠它 ✓）');
			assert.deepStrictEqual(tree.groups.map((g: any) => g.multi), [false, false, false],
				'没有记录 ⇒ 一律按单根渲染（不铺根行 ✓）');
			assert.deepStrictEqual(tree.groups.map((g: any) => g.roots.length), [1, 1, 1]);
			assert.deepStrictEqual(tree.groups.map((g: any) => g.ids), [['ws-a'], ['ws-b'], ['ws-c']]);
		});

		test('★ 分组：一条记录认领**摊平的 3 条** ⇒ 合成一组（不是 3 组）；未认领的条目各自成组', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			const records = t.parseWorkspaces(RECORDS);
			const items = [...FLATTENED.items, { workspaceId: 'ws-z', path: '/other', title: 'other', sessionIds: [] }];
			const tree = t.buildTree({ workspaces: items, records, worktrees: [], query: '' });
			assert.strictEqual(tree.groups.length, 2, '3 条摊平记录 + 1 条外来 ⇒ **两组**（这正是病根的修法 ✓）');
			const g = tree.groups[0];
			assert.strictEqual(g.multi, true);
			assert.strictEqual(g.key, 'ws-a', '组 key = **主根**对应的那条快照 id（hero 的 onPick 只认 dsh id ✓）');
			assert.deepStrictEqual(g.ids, ['ws-a', 'ws-b', 'ws-c'], '组内全部 id 都要留着 —— 当前项判定按"任一命中" ✓');
			assert.deepStrictEqual(g.roots.map((r: any) => r.path), ['/repo/main', '/repo/pkg-b', '/repo/pkg-c'],
				'各根顺序照记录（主根在前 ✓）');
			assert.strictEqual(g.codeWorkspacePath, 'G:\\ws\\multi.code-workspace', '.code-workspace 身份如实带上 ✓');
			assert.strictEqual(tree.groups[1].key, 'ws-z', '没被任何记录认领的条目**不许丢**（各自成组 ✓）');
			assert.strictEqual(tree.groups[1].multi, false);
		});

		test('只有 IDE 记录、dsh 一条都没登记 ⇒ 仍出一组，key 带 `ide:` 兜底（hero 里据此拒绝 ✓）', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			const records = t.parseWorkspaces(JSON.stringify([{
				id: 'ide-x', name: 'X', roots: [{ path: '/x/main', name: 'main', isPrimary: true }, { path: '/x/lib', name: 'lib' }],
			}]));
			const tree = t.buildTree({ workspaces: [], records, worktrees: [], query: '' });
			assert.strictEqual(tree.groups.length, 1);
			assert.strictEqual(tree.groups[0].key, 'ide:ide-x', '不带 ide: 前缀的话会与真的 dsh id 混在一起 ✗');
			assert.strictEqual(tree.groups[0].dshKnown, false);
			assert.deepStrictEqual(tree.groups[0].ids, []);
		});

		test('搜索：根名 / 根路径 / 分支都要能命中（多根后搜索面不覆盖根就等于搜不到 ✗）', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			const records = t.parseWorkspaces(RECORDS);
			const byRootName = t.buildTree({ workspaces: FLATTENED.items, records, worktrees: [], query: 'pkg-c' });
			assert.strictEqual(byRootName.groups.filter((g: any) => g.matched).length, 1, '按根名搜到该组 ✓');
			const byRootPath = t.buildTree({ workspaces: FLATTENED.items, records, worktrees: [], query: '/repo/pkg-b' });
			assert.strictEqual(byRootPath.groups.filter((g: any) => g.matched).length, 1, '按根路径也能搜到 ✓');
			const byBranch = t.buildTree({ workspaces: [], records: [], worktrees: t.parseWorktrees(WT), query: 'feat/x' });
			assert.strictEqual(byBranch.worktrees.filter((w: any) => w.matched).length, 1);
		});

		test('worktree 行带**归属根名**（多根之后"feat/x 属于哪个仓"会歧义 ⇒ 不许省 ✗）', () => {
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			const withRec = t.buildTree({ workspaces: FLATTENED.items, records: t.parseWorkspaces(RECORDS), worktrees: t.parseWorktrees(WT), query: '' });
			assert.strictEqual(withRec.worktrees[0].owner, 'multi', '归属用**记录名**（= 那个多根工作区 ✓）');
			const noRec = t.buildTree({ workspaces: FLATTENED.items, records: [], worktrees: t.parseWorktrees(WT), query: '' });
			assert.strictEqual(noRec.worktrees[0].owner, 'main', '没有记录时回落到 isMain 那条的路径末段（不编 ✗）');
		});

		test('渲染（纯净列表）：一行一个工作区 + 只读文件夹徽标 + 无 cwd / 根行 / tip', () => {
			withDom({ workspaces: RECORDS }, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], FLATTENED, '/repo/main'), {});
				const chip = findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip');
				assert.ok(chip, '入口照旧要出');
				chip.props.onClick();
				const menu = h.render(0, { sessionId: 's-a' }) as any;   // render 返回 unknown（假树），断言用 any 取 children
				assert.strictEqual(rows(menu, 'workspace').length, 1, '摊平的 3 条必须合成**一行**工作区');
				const groupRow = rows(menu, 'workspace')[0];
				const rowText = JSON.stringify(groupRow.children);
				assert.ok(rowText.includes('3 个文件夹'), '多文件夹工作区要带只读「N 个文件夹」徽标 ✓');
				assert.ok(rowText.includes('.code-workspace'), '身份如实标出（只读展示 ✓）');
				assert.ok(rowText.includes('main · pkg-b · pkg-c'), '路径摘要按平级源文件夹名给出 ✓');
				assert.strictEqual(rows(menu, 'root').length, 0, '下拉框不再平铺根行 ✓');
				assert.ok(!JSON.stringify(menu.children).includes('cwd = /repo/main'), '不再显示 cwd 常驻栏 ✓');
				assert.strictEqual(findAll(menu, 'data-vssaros-wt-tip').length, 0, 'tip 已整块删除 ✓');
				assert.strictEqual(findAll(menu, 'data-vssaros-context-detail-action').length, 0, '主命令按钮已删除 ✓');
			});
		});

		/**
		 * 稿 A 的**结构契约**（2026-10-17）：左栏只放目录（工作区 / worktree），右栏放"选中那条"的
		 * 根与主命令。为什么值得单独钉一条：真机截图上根平铺把 4 个工作区撑成 12+ 行，用户找不到
		 * "我在哪、点哪个会去哪" ✗ —— 这条用例就是那个结论的可执行版 ✓。
		 */
		test('纯净列表：添加置顶 + 双 pane 锚点 + 首屏无根行 / 无 tip / 无主命令', () => {
			withDom({ workspaces: RECORDS }, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx([], FLATTENED, '/repo/main'), {});
				findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip').props.onClick();
				const menu = h.render(0, { sessionId: 's-a' });
				// ① 「＋ 添加工作区」置顶在顶部工具行
				const top = findByAttr(menu, 'data-vssaros-context-top');
				assert.ok(top, '必须有顶部工具行');
				assert.ok(findByAttr(top, 'data-vssaros-context-add-top'), '添加按钮必须在顶部（不再钉底）');
				const panes = findAll(menu, 'data-vssaros-context-pane');
				const paneOf = (kind: string) => panes.filter((n: any) => n.props['data-vssaros-context-pane'] === kind)[0];
				const list = paneOf('list');
				const detail = paneOf('detail');
				assert.ok(list && detail, '两个 pane 锚点都要保留（IDE 侧行为网按它取节点 ✓）');
				const attrsIn = (pane: any, prefix: string) => findAll(pane, 'data-vssaros-context-item')
					.map((n: any) => String(n.props['data-vssaros-context-item']))
					.filter((a: string) => a.indexOf(prefix) === 0);
				// ② 首屏：只有工作区行；根行 / tip / 主命令都不存在（不是"收起"，是删除）
				assert.deepStrictEqual(attrsIn(list, 'workspace:'), ['workspace:ws-a'],
					'列表一行 = 一个工作区（摊平的 3 条合成一行 ✓）');
				assert.deepStrictEqual(attrsIn(list, 'root:'), [], '根行不再出现在列表里 ✓');
				assert.strictEqual(findAll(menu, 'data-vssaros-wt-tip').length, 0, 'tip 已整块删除 ✓');
				assert.strictEqual(findAll(menu, 'data-vssaros-context-detail-action').length, 0, '主命令已删除 ✓');
				// ③ 点整行的动作是直接 switchTo（不再有 onToggle 展开）
				const row = findAll(list, 'data-vssaros-context-item')
					.find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-a');
				assert.strictEqual(typeof row.props.onClick, 'function', '工作区行必须有可点的切换动作 ✓');
				assert.strictEqual(row.props.onToggle, undefined, '不许再有展开 tip 的 onToggle ✓');
			});
		});

		test('纯净列表：点非当前工作区行 ⇒ 直接 `bridge.switchWorktree(主根)`（无 tip / 无主命令）', async () => {
			// 当前会话挂在**另一个**工作区上 ⇒ 点 ws-a 是可切换的目标 ✓
			const snapshot = {
				items: [
					{ workspaceId: 'ws-a', path: '/repo/main', title: 'main', sessionIds: [] },
					{ workspaceId: 'ws-b', path: '/repo/pkg-b', title: 'pkg-b', sessionIds: [] },
					{ workspaceId: 'ws-c', path: '/repo/pkg-c', title: 'pkg-c', sessionIds: [] },
					{ workspaceId: 'ws-other', path: '/elsewhere', title: 'other', sessionIds: ['s-a'] },
				],
			};
			const switches: string[] = [];
			withDom({ workspaces: RECORDS }, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(switches, snapshot, '/elsewhere'), {});
				findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip').props.onClick();
				const menu = h.render(0, { sessionId: 's-a' });
				assert.strictEqual(findAll(menu, 'data-vssaros-wt-tip').length, 0, '面板里根本没有 tip ✓');
				const target = findAll(menu, 'data-vssaros-context-item')
					.find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-a');
				assert.ok(target, '目标工作区行存在 ✓');
				// 点**整行**就是切换（不再需要先展开 tip 再点「切换」/ 主命令）
				target.props.onClick();
			});
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(switches, ['/repo/main'],
				'点整行 ⇒ 直接在该工作区主根起/接管会话 ✓');
		});

		/**
		 * 带**事件序列**的 ctx（记 `ide:` / `sess:` 两个动作的先后）—— 用于钉"先切窗口、再起会话"的顺序 ✓。
		 * `withIde` = 桥支不支持 `switchWorkspace`（老宿主没有这条 ⇒ 走旧路径 ✓）。
		 */
		const makeCtxEvents = (events: string[], snapshot: unknown, cwd: string | null, withIde = true) => ({
			get: (name: string) => {
				if (name === 'workspaces') { return { list: { getSnapshot: () => snapshot, subscribe: () => () => undefined } }; }
				if (name === 'sessions') { return { list: { getSnapshot: () => ({ byId: { 's-a': { cwd } } }), subscribe: () => () => undefined } }; }
				return undefined;
			},
			uiWorkspace: { openWorkspace: () => Promise.resolve() },
			__bridge: Object.assign({
				switchWorktree: (path: string) => { events.push('sess:' + path); return Promise.resolve(); },
			}, withIde ? {
				switchWorkspace: (id: string) => { events.push('ide:' + id); return Promise.resolve(); },
				notify: (kind: string, text: string) => { events.push('notify:' + kind + ':' + text); return Promise.resolve(); },
			} : {}),
		});
		/** 当前会话挂在**别的**工作区上 ⇒ 目标组既不是"当前"、也没有根是当前 cwd（可点 ✓）。 */
		const AWAY = {
			items: [
				{ workspaceId: 'ws-a', path: '/repo/main', title: 'main', sessionIds: [] },
				{ workspaceId: 'ws-b', path: '/repo/pkg-b', title: 'pkg-b', sessionIds: [] },
				{ workspaceId: 'ws-c', path: '/repo/pkg-c', title: 'pkg-c', sessionIds: [] },
				{ workspaceId: 'ws-other', path: '/elsewhere', title: 'other', sessionIds: ['s-a'] },
			],
		};
		const clickRow = (h: any, attr: string) => {
			findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip').props.onClick();
			const menu = h.render(0, { sessionId: 's-a' });
			findAll(menu, 'data-vssaros-context-item')
				.find((n: any) => n.props['data-vssaros-context-item'] === attr).props.onClick();
		};

		test('★★ 点工作区行 = **只**在目标主根起会话；**绝不**动 IDE 的窗口工作区（2026-10-17 用户要求两侧独立）', async () => {
			const events: string[] = [];
			withDom({ workspaces: RECORDS }, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtxEvents(events, AWAY, '/elsewhere'), {});
				clickRow(h, 'workspace:ws-a');
			});
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(events, ['sess:/repo/main'],
				'只许发 `switchWorktree(主根)` —— 再调 `switchWorkspace` 就会把 IDE 的 ActivityBar / 文件夹树一起换掉（用户明确否决 ✗）');
			assert.ok(!events.some(e => e.startsWith('ide:')),
				'桥上有 `switchWorkspace` 也不许调（"能力还在" ≠ "这里该用"）');
		});

		test('★ 没有 IDE 记录（纯 dsh 条目）⇒ 只发 switchWorktree（不许编一个 ide: key 去切 ✗）', async () => {
			const events: string[] = [];
			withDom({}, () => {   // 没有工作区记录推送 ⇒ 全部走回落路径 ✓
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtxEvents(events, AWAY, '/elsewhere'), {});
				clickRow(h, 'workspace:ws-a');
			});
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(events, ['sess:/repo/main'], '回落契约的另一面：拿不到 IDE 记录就只起会话 ✓');
		});

		test('行尾文案**与桥无关**：不承诺窗口变化、不放切根/加文件夹入口', () => {
			for (const withIde of [false, true]) {
				withDom({ workspaces: RECORDS }, () => {
					const h = loadChunk(`${LIB}/client.workspace.js`, makeCtxEvents([], AWAY, '/elsewhere', withIde), {});
					findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip').props.onClick();
					const menu = h.render(0, { sessionId: 's-a' });
					const row = findAll(menu, 'data-vssaros-context-item')
						.find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-a');
					const text = JSON.stringify(row.children);
					for (const banned of ['切换工作区', '切换当前根', '＋ 文件夹', '＋ 添加文件夹', '主根', '当前根', 'cwd =']) {
						assert.ok(!text.includes(banned), `桥支持=${withIde}：行内不许出现「${banned}」✗`);
					}
				});
			}
		});

		test('★ 负对照：就算桥上的 `switchWorkspace` 会 reject，点击也只走会话那一条（不许被"顺手切一下窗口"带出来）', async () => {
			const events: string[] = [];
			const ctx = makeCtxEvents(events, AWAY, '/elsewhere');
			ctx.__bridge.switchWorkspace = (id: string) => { events.push('ide-fail:' + id); return Promise.reject(new Error('找不到工作区')); };
			withDom({ workspaces: RECORDS }, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, ctx, {});
				clickRow(h, 'workspace:ws-a');
			});
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(events, ['sess:/repo/main'],
				'只有起会话一条事件：本面板不碰窗口 ⇒ 窗口那边成功/失败/会不会弹通知，都与这里无关 ✓');
		});

		test('★ 两条记录指向同一个根 ⇒ 快照条目只被**一条**认领（不许两行都写"当前" ✗）', () => {
			// 用户截图里的实况：`sarosis-agents-client` 与 `workspace.json` 两条记录都含同一个根
			// ⇒ 从前两条都认领同一条 dsh 记录 ⇒ 面板上**两行都标"当前"**（看着像重复工作区 ✗）。
			const t = loadChunk(`${LIB}/client.workspace.js`, {}, {}).exports.__test;
			const records = t.parseWorkspaces(JSON.stringify([
				{ id: 'r1', name: 'A', roots: [{ path: '/repo/main', name: 'main', isPrimary: true }] },
				{ id: 'r2', name: 'B', roots: [{ path: '/repo/main', name: 'main', isPrimary: true }] },
			]));
			const tree = t.buildTree({
				workspaces: [{ workspaceId: 'ws-a', path: '/repo/main', title: 'main' }],
				records, worktrees: [], query: '',
			});
			assert.strictEqual(tree.groups.length, 2, '两条记录都要出行（IDE 里确实都注册过，不许吞 ✓）');
			assert.deepStrictEqual(tree.groups[0].ids, ['ws-a'], '第一条认领那条快照 ✓');
			assert.deepStrictEqual(tree.groups[1].ids, [], '第二条不许再认领同一条（否则"当前"出现两次 ✗）');
			assert.strictEqual(tree.groups[1].key, 'ide:r2', '没认领到 ⇒ key 带 `ide:` 兜底（一眼看出它不在 dsh 侧 ✓）');
		});

		test('★★ hero 点工作区行 ⇒ **真的起会话**，但**不动 IDE 的窗口工作区**（2026-10-17 用户要求两侧独立）', async () => {
			// 翻案史（别再来回改，先读）：
			//   · 2026-10-16：英雄屏那行改成"只切窗口 + 官方 `onPick`"，理由是保住官方"先选目录再写第一句"的体验；
			//   · 2026-10-17 上午：用户报"聊天框里仍然切不了工作区"，真机日志实证（README 5.149）：那屏正是 hero，
			//     用户连点 4 次、每次 IDE 窗口都切过去了（15ms）但聊天框**零变化**（`hero-pick`×4、`rebinds:0`）
			//     ⇒ "只切窗口"在用户那里就等于"切不了" ✗✗ ⇒ 改成"窗口 + 会话都切"；
			//   · **2026-10-17 下午（本次）**：用户明确"两侧保持独立" ⇒ 删掉切窗口那一跳，只留会话。
			//   ⚠ 唯一保留：**连主根都读不到**时才回落到官方 `onPick`（另一条用例 ✓）。
			const events: string[] = [];
			const picked: string[] = [];
			withDom({ workspaces: RECORDS }, () => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtxEvents(events, AWAY, null), {});
				fireHeroChipDown();
				const tree = h.render(1, {
					open: true, selectedId: 'ws-other', anchorRef: { current: heroChipEl },
					onPick: (id: string) => picked.push(id), onClose: () => undefined,
				});
				findAll(tree, 'data-vssaros-context-item')
					.find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-a').props.onClick();
			});
			await new Promise<void>(resolve => setTimeout(resolve, 0));
			assert.deepStrictEqual(events, ['sess:/repo/main'],
				'hero 里点工作区 = 只在它的主根起会话；**不许**再发 `switchWorkspace`（会把 IDE 的 ActivityBar 一起换掉 ✗）');
			assert.deepStrictEqual(picked, ['ws-a'],
				'★ 顺带把**官方选中**对齐（hero 屏那枚 chip 显示的就是它；不对齐就可能"UI 没刷新" ✗）'
				+ '—— 但官方选中**不是**替代品，切换本身仍走宿主 ✓');
		});

		test('★ hero 的组行**连主根都没有** ⇒ 才回落到官方 onPick（唯一保留点，且不静默）', () => {
			const records = JSON.stringify([{ id: 'ide-nopath', name: '没有根', roots: [{ path: '/x/noroot', name: 'noroot', isPrimary: true }] }]);
			withDom({ workspaces: records }, () => {
				const picked: string[] = [];
				const switches: string[] = [];
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(switches, { items: [{ workspaceId: 'ws-nopath', path: '', title: '空路径', sessionIds: ['s-a'] }] }, null), {});
				fireHeroChipDown();
				const tree = h.render(1, {
					open: true, selectedId: 'ws-other', anchorRef: { current: heroChipEl },
					onPick: (id: string) => picked.push(id), onClose: () => undefined,
				});
				const row = findAll(tree, 'data-vssaros-context-item').find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-nopath');
				assert.ok(row, '没有根的组行也要出（否则用户在这屏彻底看不到它 ✗）');
				row.props.onClick();
				assert.deepStrictEqual(switches, [], '没有目录 ⇒ 起不了会话（不许瞎发 path ✗）');
				assert.deepStrictEqual(picked, ['ws-nopath'], '这时才用官方 `onPick` 选中（该行在 dsh 有登记 ✓）');
			});
		});

		test('★ hero 里只有 IDE 记录（dsh 未登记）⇒ 现在也能切（按**路径**起会话，不需要 dsh 登记 ✓）', () => {
			// 2026-10-17 口径变更的顺带收益：从前这条分支只能"如实拒绝"（`onPick` 只认 dsh workspaceId ✗）；
			// 现在走的是**路径**（`switchWorktree(主根)`，与 worktree 行同一条命令）⇒ 只有 IDE 记录也能切过去 ✓。
			const records = JSON.stringify([{ id: 'ide-x', name: 'X', roots: [{ path: '/x/main', name: 'main', isPrimary: true }] }]);
			withDom({ workspaces: records }, () => {
				const picked: string[] = [];
				const switches: string[] = [];
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(switches, { items: [] }, null), {});
				fireHeroChipDown();
				const tree = h.render(1, {
					open: true, selectedId: 'ws-1', anchorRef: { current: heroChipEl },
					onPick: (id: string) => picked.push(id), onClose: () => undefined,
				});
				const row = rows(tree, 'workspace')[0];
				assert.ok(row, '只有 IDE 记录时**也要出面板**（否则这个窗口里根本点不到工作区 ✗）');
				row.props.onClick();
				assert.deepStrictEqual(switches, ['/x/main'], '按主根路径起会话 ⇒ dsh 那边没登记也能切 ✓');
				assert.deepStrictEqual(picked, [], '走的是宿主那条路，不需要（也不该）编一个 dsh id 传给官方 ✗');
			});
		});
	});

	/**
	 * ① 工作区 UI 的**刷新与取证**（2026-10-17；用户报「切工作区后聊天框里的工作区 UI 没刷新」）。
	 *
	 * 这条链有五跳：页面点击 → 桥 `switchWorktree` → 宿主 `session.start` → `rebindSession` → preload 派
	 * `vssaros-dsh-rebind` → 页面 `client.js` 写 `state.sessionId`（**裸字段**）→ 我们的入口按它算"当前工作区"。
	 * 本轮在页面侧补两件：
	 *   ① **入口自己订阅 rebind**：`client.js` 那条处理只改字段、**不触发任何 React 重渲** ✗
	 *      ⇒ 从前完全靠"框架为这次换绑重渲 header 槽"；那一步落空，chip 就会一直显示**换绑前**的工作区
	 *      （= 用户报障的形态）⇒ 自己做主，收到事件就逼一次重渲 ✓。
	 *   ② **诊断位 `state.workspaceUi` / `workspaceUiLog`**：宿主自证快照会把它带进 IDE 日志
	 *      （`dshViewHost.ts` 的 `PAGE_SURFACE_REPORT`）⇒ 下次报障一眼归因到"哪一跳没走" ✓。
	 * ⚠ 判据仍是**会话归属**（`workspaceIdOfSession`）：**IDE 活动工作区是另一个概念**，不许拿它当"当前" ✗
	 *   （拿了就是"切了窗口就谎报会话也过去了" —— 比不刷新更坏）。
	 */
	suite('① 工作区 UI 的刷新与取证（rebind / 诊断位；2026-10-17）', () => {
		const SNAP = {
			items: [
				{ workspaceId: 'ws-1', path: 'g:\\SarosWorkspace\\sarosis-agents-client', title: 'sarosis-agents-client', sessionIds: ['s-a'] },
				{ workspaceId: 'ws-2', path: '/home/u/other-repo', title: 'other-repo', sessionIds: ['s-b'] },
			],
		};
		const RECORDS_PUSH = JSON.stringify([
			{ id: 'ide-9', name: 'other', roots: [{ path: '/home/u/other-repo', name: 'other-repo', isPrimary: true }] },
		]);
		/** 至少让"推送没到"与"推送到了"两种态都能造（`readPushedWorkspaces` 读的是 dataset ✓）。 */
		const withRebindDom = (run: (fire: (type: string, detail: unknown) => void, listeners: string[]) => void) => {
			const listeners = new Map<string, ((ev: any) => void)[]>();
			const names: string[] = [];
			heroDocDownFns = [];
			const doc: any = {
				documentElement: { dataset: {} as Record<string, string> },
				addEventListener: (name: string, fn: any) => {
					names.push(name);
					listeners.set(name, [...(listeners.get(name) ?? []), fn]);
					// hero 面板按 mousedown 落点判断"这次 open 是不是从官方 chip 发起的"（见文件上方）
					if (name === 'mousedown') { heroDocDownFns.push(fn); }
				},
				removeEventListener: (name: string, fn: any) => { listeners.set(name, (listeners.get(name) ?? []).filter(f => f !== fn)); },
				dispatchEvent: (ev: any) => { for (const fn of listeners.get(ev && ev.type) ?? []) { fn(ev); } return true; },
			};
			const prev = (globalThis as any).document;
			(globalThis as any).document = doc;
			try {
				run((type, detail) => doc.dispatchEvent({ type, detail }), names);
			} finally {
				(globalThis as any).document = prev;
			}
		};
		const makeCtx = (bridgeOverride?: Record<string, unknown>) => ({
			get: (name: string) => (name === 'workspaces' ? { list: { getSnapshot: () => SNAP, subscribe: () => () => undefined } } : undefined),
			uiWorkspace: { openWorkspace: () => Promise.resolve() },
			__bridge: bridgeOverride ?? { switchWorktree: () => Promise.resolve() },
		});
		// ⚠ 必须 `JSON.stringify`（会**递归**进 children）—— `String(...)` 只对顶层字符串有效，
		//   而文案在嵌套的 span 里 ⇒ 会假红（本用例第一版就这么写，当场被自己抓到 ✓）。
		const chipText = (tree: unknown) => JSON.stringify(findByAttr(tree, 'data-vssaros-context-chip')?.children ?? null);
		const tick = () => new Promise<void>(r => setTimeout(r, 0));
		/** 打开面板 → 点某条工作区行（与既有用例同一手法：`data-vssaros-context-item = workspace:<id>` ✓）。 */
		const clickWorkspaceRow = (h: ReturnType<typeof loadChunk>, props: Record<string, unknown>, key: string) => {
			findByAttr(h.render(0, props), 'data-vssaros-context-chip').props.onClick();
			const row = findAll(h.render(0, props), 'data-vssaros-context-item')
				.find((n: any) => n.props['data-vssaros-context-item'] === key);
			assert.ok(row, `应有 ${key} 这一行`);
			row.props.onClick();
		};

		test('★ 入口自己订阅宿主换绑（vssaros-dsh-rebind）⇒ chip 立刻跟着**新会话**的工作区（不等框架重渲）', () => {
			withRebindDom((fire, listeners) => {
				const state: any = { sessionId: 's-a' };
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(), state);
				const first = h.render(0, {});
				assert.ok(chipText(first).includes('sarosis-agents-client'), '初始 = 会话 s-a 所属工作区 ws-1');
				assert.ok(listeners.indexOf('vssaros-dsh-rebind') >= 0,
					'★ 必须注册 rebind 监听：`client.js` 那条 rebind 只改 `state.sessionId`（**不触发重渲** ✗）'
					+ '——只靠"框架为这次换绑重渲 header 槽"会漏，漏了就是用户报的"切了工作区 UI 没刷新"');
				assert.strictEqual(state.workspaceUi.rebinds, undefined, '还没换绑过 ⇒ 计数不存在（不许编）');

				// 宿主换绑：**先** client.js 写裸字段（同一事件的另一个监听器），**再**派事件（顺序与真机一致 ✓）
				state.sessionId = 's-b';
				fire('vssaros-dsh-rebind', { sessionId: 's-b' });
				assert.strictEqual(state.workspaceUi.rebinds, 1, '换绑必须记进诊断位（取证用）');
				assert.strictEqual(state.workspaceUi.lastRebind.sid, 's-b');
				assert.strictEqual(state.workspaceUi.lastRebind.stateSid, 's-b', '入口 chunk 的监听器应看到 client.js 已写入的新值 ✓');

				const second = h.render(0, {});
				assert.ok(chipText(second).includes('other-repo'),
					'★ 换绑后 chip 必须显示**新会话**所属工作区（ws-2）—— 这就是"UI 刷新"本身');
				assert.strictEqual(state.workspaceUi.currentId, 'ws-2');
				assert.ok((state.workspaceUiLog ?? []).indexOf('rebind') >= 0, '事件环里要能看见 rebind（宿主日志里据此判"页面收到了" ✓）');
			});
		});

		test('★ 诊断位如实记录：sid 的来源（props 遮蔽 state）/ 当前工作区 / 三条数据源计数', () => {
			withRebindDom(() => {
				const state: any = { sessionId: 's-a' };
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(), state);
				h.render(0, { sessionId: 's-b' });
				assert.strictEqual(state.workspaceUi.sidFrom, 'props',
					'props 给了会话 id ⇒ 记 props：★ 它会**遮蔽** state.sessionId —— 换绑后仍显示旧工作区就是这么来的');
				assert.strictEqual(state.workspaceUi.currentId, 'ws-2');
				h.render(0, {});
				assert.strictEqual(state.workspaceUi.sidFrom, 'state', '没给 props ⇒ 回落 state.sessionId（换绑更新的是它 ✓）');
				assert.strictEqual(state.workspaceUi.currentId, 'ws-1');
				assert.strictEqual(state.workspaceUi.workspaces, 2, '快照条数要记（"一条都没有"是另一类故障 ✓）');
				assert.strictEqual(state.workspaceUi.records, 0);
				assert.strictEqual(state.workspaceUi.worktrees, 0);
				// ⚠ 诊断位里**故意没有**"每帧都变"的时间戳：宿主自证是"变了才写日志"，
				//   加一个 `at: Date.now()` 会让安静的页面每 15 秒都吐一行噪声 ✗（时间戳只在事件里 ✓）。
				assert.ok(!('at' in state.workspaceUi), '顶层不许有时间戳（时间戳归 lastRebind / lastSwitch ✓）');
				assert.strictEqual(typeof state.workspaceUi.currentLabel, 'string');
			});
		});

		test('★ IDE 工作区记录重推 ⇒ 计数刷新，但**不改**"当前工作区"（判据仍是会话归属 ✓）', () => {
			withRebindDom((fire) => {
				const state: any = { sessionId: 's-a' };
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx(), state);
				h.render(0, {});
				assert.strictEqual(state.workspaceUi.currentId, 'ws-1', '当前工作区 = **会话归属**（不是 IDE 活动工作区 ✓）');
				const before = state.workspaceUi.currentLabel;
				// 模拟"用户在 IDE 里切到另一个工作区" ⇒ 宿主重推记录（负载指向 ws-2）
				(globalThis as any).document.documentElement.dataset.vssarosWorkspaces = RECORDS_PUSH;
				fire('vssaros-dsh-workspaces', undefined);
				h.render(0, {});
				assert.strictEqual(state.workspaceUi.records, 1, '推送到了就要记（诊断位是"数据到没到页面"的证据 ✓）');
				assert.strictEqual(state.workspaceUi.currentId, 'ws-1',
					'★ 只认会话归属：IDE 切窗口不该让 chip 谎报"会话也过去了"（那比不刷新更坏 ✗）');
				assert.strictEqual(state.workspaceUi.currentLabel, before);
			});
		});

		test('★ 切换请求与结果进诊断位（sent → ok；失败时带原因）', async () => {
			const okState: any = { sessionId: 's-a' };
			withRebindDom(() => {
				const sent: string[] = [];
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx({ switchWorktree: (p: string) => { sent.push(p); return Promise.resolve(); } }), okState);
				clickWorkspaceRow(h, {}, 'workspace:ws-2');
				assert.strictEqual(okState.workspaceUi.lastSwitch.result, 'sent');
				assert.strictEqual(okState.workspaceUi.lastSwitch.fromSid, 's-a', '记下"从哪个会话切的"（后面 rebind 的对比基准 ✓）');
				assert.deepStrictEqual(sent, ['/home/u/other-repo'], '切的**必须**是 path（与既有用例同判据 ✓）');
			});
			await tick();
			assert.strictEqual(okState.workspaceUi.lastSwitch.result, 'ok', '成功与否只记服务真回来的那个信号 ✓');

			const failState: any = { sessionId: 's-a' };
			withRebindDom(() => {
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx({ switchWorktree: () => Promise.reject(new Error('宿主拒绝')) }), failState);
				clickWorkspaceRow(h, {}, 'workspace:ws-2');
			});
			await tick();
			assert.strictEqual(failState.workspaceUi.lastSwitch.result, 'failed');
			assert.strictEqual(failState.workspaceUi.lastSwitchError, '宿主拒绝',
				'★ 失败原因必须进诊断位（页面侧 fail() 只弹通知，日志里从前什么都没有 ✗）');
		});

		test('★ hero 点工作区行：只起会话，且诊断位记**全**目标（key/ids/path）', async () => {
			// 2026-10-17 真机报障（"聊天框里的 UI 切不了工作区"）复盘出两件事：
			//   ① **口径**：hero 的组行从前**只切窗口**（用户看到"切不了"并连点 4 次 ✗）⇒ 改成起会话；
			//      下午用户又要求"两侧保持独立" ⇒ **切窗口那一跳已删**，只剩会话；
			//   ② **取证缺口**：从前这条只记 `row.id` —— 而**组行没有 `id` 字段**（只有 `key`/`ids`）⇒ 永远记成
			//      `id: null`，等于没记 ✗（真机日志就是这样，白白烧了一轮排查）。
			const bridgeCalls: string[] = [];
			const picked: string[] = [];
			const state: any = { sessionId: 'vssaros-chat-default' };
			withRebindDom(() => {
				(globalThis as any).document.documentElement.dataset.vssarosWorkspaces = JSON.stringify([
					{ id: 'ide-1', name: 'other', roots: [{ path: '/home/u/other-repo', name: 'other-repo', isPrimary: true }] },
				]);
				const ctx = {
					get: (name: string) => (name === 'workspaces' ? { list: { getSnapshot: () => SNAP, subscribe: () => () => undefined } } : undefined),
					__bridge: {
						switchWorkspace: (id: string) => { bridgeCalls.push('WS:' + id); return Promise.resolve(); },
						switchWorktree: (p: string) => { bridgeCalls.push('WT:' + p); return Promise.resolve(); },
					},
				};
				const h = loadChunk(`${LIB}/client.workspace.js`, ctx, state);
				fireHeroChipDown();   // 模拟"点官方那枚 chip"（面板只认从它发起的 open）
				const props = {
					open: true, selectedId: 'ws-1', anchorRef: { current: heroChipEl },
					onPick: (id: string) => picked.push(id), onClose: () => undefined,
				};
				const tree = h.render(1, props);
				assert.strictEqual(state.workspaceUi.heroSelected, 'ws-1', '渲染时记下**官方给的**选中态（诊断位 ✓）');
				assert.strictEqual(state.workspaceUi.heroMounted, true);
				const row = findAll(tree, 'data-vssaros-context-item')
					.find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-2');
				assert.ok(row, 'hero 里应有 ws-2 那一行（快照 + IDE 记录都指向 /home/u/other-repo ✓）');
				row.props.onClick();
				assert.ok(!bridgeCalls.some(c => c.startsWith('WS:')),
					'同步那一半**不该有**：本面板不动 IDE 窗口 ⇒ 桥上有 `switchWorkspace` 也不许调 ✗');
				assert.strictEqual(state.workspaceUi.lastSwitch.result, 'sent');
				assert.strictEqual(state.workspaceUi.lastSwitch.id, 'ws-2',
					'★ 目标 id 必须记到：组行只有 `key` ⇒ 从前记成 null 等于没记 ✗（真机吃过这个亏）');
				assert.deepStrictEqual(state.workspaceUi.lastSwitch.targetIds, ['ws-2']);
				assert.deepStrictEqual(state.workspaceUi.lastSwitch.path, '/home/u/other-repo');
				assert.deepStrictEqual(picked, ['ws-2'],
					'★ hero 里**顺带对齐官方选中态**：切完仍停在 hero 屏时，屏上那枚官方 chip 显示的就是它 ⇒ '
					+ '不对齐就可能"切了但 UI 没刷新" ✗（真机实测：切完 `contextHeroEntry` 仍为 true ✓）');
			});
			await tick();
			assert.deepStrictEqual(bridgeCalls, ['WT:/home/u/other-repo'],
				'hero 里点工作区 = **只有**会话那一条（窗口那条已经删掉，两侧独立 ✓）');
			assert.strictEqual(state.workspaceUi.lastSwitch.result, 'ok', '会话那条成功也记 ✓');
		});

		test('★ 目标工作区在 dsh 侧还没登记（`ide:` 兜底）⇒ 面板仍标"当前"、chip 显示**会话 cwd 的目录名**', () => {
			// 真机现场（`logs/20261017T093033`）：最后一次点击是 **IDE-only** 工作区
			// （`lastSwitch.id = "ide:vssaros-pjdb-hglrw"`、`targetIds: []`、`rebinds: 2` ⇒ 切换本身成功 ✓），
			// 而 dsh 侧还没有它的条目 ⇒ ① 面板光比 workspaceId ⇒ **一个都不标"当前"**；
			// ② chip 的 `workspaceIdOfSession` 也读不到 ⇒ 继续显示**旧**工作区 ⇒ 用户看到"切了但 UI 没刷新" ✗✗。
			// 修法：两条判据都加**会话 cwd 兜底**（会话 cwd 是宿主持有的事实 ⇒ 与组的主根相等就是真话 ✓）。
			const CWD = 'f:\\PJDB_qiuzijian_main\\S1Game';
			// 快照里**没有**本会话所属的工作区（这正是真机那台的状态：宿主刚在新目录起了会话，dsh 还没登记）
			const SNAP_NO_SESSION = {
				items: [{ workspaceId: 'ws-other', path: '/elsewhere', title: '别处', sessionIds: [] }],
			};
			withRebindDom(() => {
				// ⚠ **两条记录共用同一个主根**（真机截图实况：`… · 4 根`、`… · 3 根`、单根那条都是同一目录）
				//   ⇒ 按"路径相等"逐行判会把多行都标成"当前" ✗✗（用户截图就是这么两行带 ✓ 的）。
				(globalThis as any).document.documentElement.dataset.vssarosWorkspaces = JSON.stringify([
					{ id: 'ide-9', name: 'pjdb', roots: [{ path: CWD, name: 'S1Game', isPrimary: true }] },
					{
						id: 'ide-10', name: 'pjdb-ws', roots: [
							{ path: CWD, name: 'S1Game', isPrimary: true },
							{ path: CWD + '\\UE5EA', name: 'UE5EA', isPrimary: false },
							{ path: CWD + '\\docs', name: 'docs', isPrimary: false },
						],
					},
				]);
				const ctx = {
					get: (name: string) => {
						if (name === 'workspaces') { return { list: { getSnapshot: () => SNAP_NO_SESSION, subscribe: () => () => undefined } }; }
						if (name === 'sessions') { return { list: { getSnapshot: () => ({ byId: { 's-a': { cwd: CWD } } }), subscribe: () => () => undefined } }; }
						return undefined;
					},
					__bridge: { switchWorktree: () => Promise.resolve() },
				};
				const state: any = { sessionId: 's-a' };
				const h = loadChunk(`${LIB}/client.workspace.js`, ctx, state);
				// ① header chip：dsh 未登记 ⇒ 名字回落**会话 cwd 的末段**（真话），不再显示旧工作区
				const chipTree = h.render(0, {});
				assert.ok(chipText(chipTree).includes('S1Game'),
					'★ dsh 未登记本会话的工作区时，chip 必须显示**会话实际所在的目录名**（cwd 末段 ✓）');
				assert.ok(!chipText(chipTree).includes('other-repo'), '不许继续显示任何**旧**工作区（那就是"没刷新" ✗）');
				assert.strictEqual(state.workspaceUi.currentId, null, '此刻 dsh 侧确实没有本会话的工作区（诊断位如实 ✓）');
				// ② 面板：IDE-only 那条组必须被标成"当前"（否则用户点完在界面上看不到任何变化 ✗）
				// ⚠ `selectedId: null` = **真机那一屏的实际形态**（`heroSelected: null`）⇒ 官方选中态没给东西时，
				//   "当前"只能靠**会话 cwd** 判（这正是本次修法要守住的那一条 ✓）。
				fireHeroChipDown();
				const panel = h.render(1, {
					open: true, selectedId: null, anchorRef: { current: heroChipEl },
					onPick: () => undefined, onClose: () => undefined,
				});
				const rowKeys = findAll(panel, 'data-vssaros-context-item').map((n: any) => String(n.props['data-vssaros-context-item']));
				// 行标记的构造是 `data-vssaros-context-item = "<kind>:<组 key>"` ⇒ IDE-only 那条就是
				// `workspace:ide:<记录id>`（只认这个前缀，不硬绑具体 id —— key 的拼法属 buildTree 细节 ✓）
				// ⚠ 断**行首那枚"当前"标记本身**（`flex: 0 0 14px` 那个 span 的 color），不要断背景色、
				//   也不要在整行 markup 里搜 `brand-primary`：两者都会被别的东西带上 ⇒ 写出来的是
				//   **没有判别力**的断言（本用例前两版都这么错过，靠反向突变才看出来 ✓）。
				const isMarked = (n: any) => {
					const m = (n.children ?? []).find((c: any) => c && c.props && c.props.style && c.props.style.flex === '0 0 14px');
					return !!m && String(m.props.style.color).includes('brand-primary');
				};
				const ideRows = findAll(panel, 'data-vssaros-context-item')
					.filter((n: any) => String(n.props['data-vssaros-context-item']).indexOf('workspace:ide:') === 0);
				assert.strictEqual(ideRows.length, 2, `两条 IDE-only 记录都要出行；实际行：${rowKeys.join(' | ')}`);
				assert.strictEqual(ideRows.filter(isMarked).length, 1,
					'★ 会话就跑在它们的主根上 ⇒ **恰有一行**被标"当前"（一个都不标 = 用户看到的"没刷新" ✗；多标 = 重复工作区 ✗）');
				// ★ 另一半同样重要：**旧**工作区（官方选中态还停在它上面）不许被标成"当前" ——
				//   真机现场就是"选中态滞后一拍 + 用选中态判当前" ⇒ 面板把旧的标成当前 ⇒ 用户说"没刷新" ✗✗。
				const stale = findAll(panel, 'data-vssaros-context-item')
					.find((n: any) => n.props['data-vssaros-context-item'] === 'workspace:ws-other');
				const staleMarker = (stale?.children ?? []).find((c: any) => c && c.props && c.props.style && c.props.style.flex === '0 0 14px');
				assert.ok(stale && staleMarker && !String(staleMarker.props.style.color).includes('brand-primary'),
					'★ 会话 cwd 不在 ws-other 上 ⇒ 它**不许**被标成当前（否则用户看到的还是旧工作区 ✗）');
				// ★ 只允许**一个**组标"当前"（同一个主根被多条记录共用时最容易冒出多个 ✓）：
				//   这里两条记录主根都是 CWD ⇒ 必须恰好一行带标记，且取"根更多"的那条（3 根 ✓）。
				const groupRows = findAll(panel, 'data-vssaros-context-item')
					.filter((n: any) => String(n.props['data-vssaros-context-item']).indexOf('workspace:') === 0);
				const marked = groupRows.filter((n: any) => {
					const m = (n.children ?? []).find((c: any) => c && c.props && c.props.style && c.props.style.flex === '0 0 14px');
					return !!m && String(m.props.style.color).includes('brand-primary');
				});
				assert.strictEqual(marked.length, 1,
					`★ 只能有**一个**组标"当前"（实际 ${marked.length} 个：${marked.map((n: any) => n.props['data-vssaros-context-item']).join(' | ')}）`);
				assert.strictEqual(marked[0].props['data-vssaros-context-item'], 'workspace:ide:ide-10',
					'多条记录指向同一个根时，取**根更多**的那条（与真机截图的"· 4 根"那条同口径 ✓）');
			});
		});

		test('★ 已经是当前项 ⇒ 什么也不发，但**记一笔 skip**（"点了没反应"最容易被误判的就是这一种）', () => {
			withRebindDom(() => {
				const sent: string[] = [];
				const state: any = { sessionId: 's-a' };
				const h = loadChunk(`${LIB}/client.workspace.js`, makeCtx({ switchWorktree: (p: string) => { sent.push(p); return Promise.resolve(); } }), state);
				clickWorkspaceRow(h, {}, 'workspace:ws-1');
				assert.deepStrictEqual(sent, [], '点当前项不许发请求（幂等 ✓）');
				assert.strictEqual(state.workspaceUi.lastSwitch.result, 'skip-current',
					'★ 但必须留下痕迹：用户报"点了没反应"时，这一条能让判据自己说话（本来就是当前项 ⇒ 不该有反应 ✓）');
			});
		});
	});

	/**
	 * ① 取证**接线**（源码级）：诊断位是本轮的交付物之一 —— "加了字段但没人读"就等于没加 ✗
	 * （页面侧写进 `state.workspaceUi`，宿主侧 `PAGE_SURFACE_REPORT` 必须读它并进日志 ✓）。
	 */
	suite('① 取证接线（源码级）', () => {
		test('宿主自证快照必须带上页面侧诊断位（workspaceUi / workspaceUiLog / rebinds）', () => {
			const src = read('src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts');
			assert.ok(/workspaceUi:\s*s\.workspaceUi/.test(src),
				'`PAGE_SURFACE_REPORT` 必须读页面 `state.workspaceUi`（否则那 15 秒一轮的自证日志里没有归因依据 ✗）');
			assert.ok(/workspaceUiLog:\s*s\.workspaceUiLog/.test(src), '最近事件环也要带（rebind / switch / switch-fail ✓）');
			assert.ok(/rebinds:\s*\(typeof s\.workspaceRebinds/.test(src), '换绑计数要带（"宿主到底换绑过没有"的唯一证据 ✓）');
		});

		test('宿主 switchWorktree 的幂等判据必须**同时**比目录（只看 id 会把"切了没反应"变成静默黑洞 ✗）', () => {
			// 真机（`logs/20261017T094943`）：`switchWorktree f:\PJDB_… 已在该目录的会话上（幂等，无动作）`，
			// 而上一条刚切到 `g:\SarosWorkspace\sarosis-agents-client` ⇒ 派生 id 撞了、目录完全不同 ⇒
			// 宿主不 startSession/不 rebind ⇒ 页面会话没换 ⇒ 用户看到"切了但 UI 不刷新" ✗✗。
			const host = read('src/vs/sessions/contrib/dshHarness/electron-browser/dshChatInstanceHost.ts');
			assert.ok(/_sameDir\(a: string, b: string\)/.test(host), '必须有个目录比较助手（与 `_isWorktreeDir` 同口径 ✓）');
			assert.ok(/target === this\._placeholder\.dataset\.sessionId && sameDir/.test(host),
				'★ 幂等早退必须**同时**要求目录相同（`&& sameDir`）—— 只看 id 就是这个 bug 的形状 ✗');
			assert.ok(/派生 id 与当前会话相同/.test(host), '撞 id 但目录不同要留一行 warn（否则下次还是靠猜 ✓）');
			// ★ 2026-10-17 真机（切 VsSaros_PJDB "无法切换"）：根源是 preset 映射表被 worktree 会话 id 污染
			//   ⇒ 主工作区分支的 `resolvePresetSessionId` 命中表、拿到别的目录的 `--wt-` id ⇒ 撞当前会话。
			assert.ok(/if \(!sessionId\.includes\('--wt-'\)\) \{\s*\n\s*this\._presetSessions\.set\(/.test(host),
				'★ `_recordSession` 必须**拒绝**把 worktree 会话 id 记进 preset 映射表（那张表只服务主工作区 ✓）');
			// ★ 再加一条：**离开当前绑定目录**时 id 必须按目录派生（主目录分支的 id 不含目录信息 ⇒ 会拿回
			//   cwd 在别处的旧会话）。记账口径也必须跟着 id 走，否则"同目录来回点"会乒乓换会话 ✗。
			assert.ok(/const leavingBoundDir = !!target && !!boundDir && !this\._sameDir\(boundDir, target\)/.test(host),
				'★ `_sessionIdFor` 必须在"离开当前绑定目录"时走按目录派生（`leavingBoundDir` ✓）');
			assert.ok(/this\._worktree = String\(target\)\.includes\('--wt-'\) \? worktreePath : undefined/.test(host),
				'★ `_worktree` 记账必须与 id 来源一致（`--wt-` ⇒ 记该目录；否则清空 ✓）');
		});

		test('事件名必须与 preload 派发的那一个**逐字**一致（写错一个字母 = 永远收不到 ✗）', () => {
			const chunk = read(`${LIB}/client.workspace.js`);
			const preload = read(PRELOAD_REL);
			assert.ok(/const REBIND_EVENT = "vssaros-dsh-rebind"/.test(chunk), '页面侧事件名');
			assert.ok(/const REBIND_EVENT = 'vssaros-dsh-rebind'/.test(preload), 'preload 侧事件名');
			assert.ok(/addEventListener\(REBIND_EVENT/.test(chunk), '页面侧必须真的注册这个监听（不是只定义常量 ✓）');
		});
	});

	suite('② client.sessions.js 纯逻辑', () => {
		const t = loadChunk(`${LIB}/client.sessions.js`, {}, {}).exports.__test;

		test('sessionRows：时间倒序、当前项标记、归档标记、limit', () => {
			const rows = t.sessionRows(SESSIONS, 's-a', 10);
			assert.deepStrictEqual(rows.map((r: any) => r.id), ['s-a', 's-c', 's-b']);
			assert.strictEqual(rows[0].isCurrent, true);
			assert.strictEqual(rows[0].preset, 'standard');
			assert.strictEqual(rows[2].archived, true);
			assert.strictEqual(rows[1].title, null, '空标题保持 null（由渲染层回落 id）');
			assert.strictEqual(t.sessionRows(SESSIONS, 's-a', 2).length, 2);
		});

		test('全都没有时间戳时保留快照键序（不强加假顺序）', () => {
			const snapshot = { byId: { z: {}, a: {}, m: {} } };
			assert.deepStrictEqual(t.sessionRows(snapshot, null, 10).map((r: any) => r.id), ['z', 'a', 'm']);
		});

		test('workspaceIdOfSession（本 chunk 内的副本，用于"新建会话落在当前工作区"）', () => {
			assert.strictEqual(t.workspaceIdOfSession(WS, 's-b'), 'ws-2');
		});
	});

	suite('② 新建 / 历史（渲染 + 两条通路都经宿主）', () => {
		function makeCtx(calls: string[], bridge: Record<string, unknown>) {
			return {
				__bridge: bridge,
				sessions: { list: { getSnapshot: () => SESSIONS } },
				get: (name: string) => (name === 'workspaces' ? { list: { getSnapshot: () => WS } } : undefined),
				uiWorkspace: { openWorkspace: () => Promise.resolve() },
				__calls: calls,
			};
		}

		test('★ 聊天框内「＋」已退役（2026-10-29 用户要求）；只保留 🕘 历史会话入口', () => {
			const calls: string[] = [];
			const h = loadChunk(`${LIB}/client.sessions.js`, makeCtx(calls, {
				newChat: () => { calls.push('newChat'); return Promise.resolve(); },
			}), {});
			assert.deepStrictEqual(h.registrations.map(r => r.slot), ['conversation.session.header.utilities']);
			const tree = h.render(0, { sessionId: 's-a' });
			assert.strictEqual(findByAttr(tree, 'data-vssaros-new-chat'), null, '本页签内的「＋」不许回来（与顶部新建会话语义重叠 ✗）');
			const hist = findByAttr(tree, 'data-vssaros-history-chip');
			assert.ok(hist, '历史会话 chip 仍在 ✓');
			hist.props.onClick();
			assert.ok(findAll(h.render(0, { sessionId: 's-a' }), 'data-vssaros-session-item').length > 0, '点开历史要能列出会话 ✓');
			assert.deepStrictEqual(calls, [], '退役的「＋」不许再调 bridge.newChat ✓');
		});

		test('🕘 → 列出会话，点非当前项 → bridge.openSession(id, preset)', () => {
			const calls: string[] = [];
			const h = loadChunk(`${LIB}/client.sessions.js`, makeCtx(calls, {
				openSession: (id: string, preset?: string) => { calls.push(`open:${id}:${preset}`); return Promise.resolve(); },
				newChat: () => Promise.resolve(),
			}), {});
			findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-history-chip').props.onClick();
			const rows = findAll(h.render(0, { sessionId: 's-a' }), 'data-vssaros-session-item');
			assert.strictEqual(rows.length, 3);
			rows.find((r: any) => r.props['data-vssaros-session-item'] === 's-c').props.onClick();
			assert.deepStrictEqual(calls, ['open:s-c:undefined']);
		});

		test('点"当前会话"不发请求（幂等，避免无谓 rebind）', () => {
			const calls: string[] = [];
			const h = loadChunk(`${LIB}/client.sessions.js`, makeCtx(calls, {
				openSession: (id: string) => { calls.push(id); return Promise.resolve(); },
				newChat: () => Promise.resolve(),
			}), {});
			findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-history-chip').props.onClick();
			const rows = findAll(h.render(0, { sessionId: 's-a' }), 'data-vssaros-session-item');
			rows.find((r: any) => r.props['data-vssaros-session-item'] === 's-a').props.onClick();
			assert.deepStrictEqual(calls, []);
		});

		test('旧桥（没有 newChat/openSession）⇒ 只记提示，不抛', () => {
			const state: Record<string, unknown> = {};
			const h = loadChunk(`${LIB}/client.sessions.js`, makeCtx([], {}), state);
			const tree = h.render(0, { sessionId: 's-a' });
			// ★ 2026-10-29：本页签「＋」已退役 ⇒ 老桥路径只走 🕘 历史菜单 ✓
			findByAttr(tree, 'data-vssaros-history-chip').props.onClick();
			const rows = findAll(h.render(0, { sessionId: 's-a' }), 'data-vssaros-session-item');
			rows[1].props.onClick();
			assert.strictEqual(state.newChats, undefined);
			assert.strictEqual(state.sessionOpens, undefined);
		});
	});

	suite('③ 官方 preset 标签：头部显示（不再遮蔽）；header 里仍无我们的切换 chip', () => {
		test('★ 自绘的 hero 模式 chip 已整块交回官方（我们既不遮蔽官方 label，也不再有自己的切换 chip）', () => {
			// 2026-10-11 需求反转：先前遮蔽官方只读 label（"头部别冒出 standard 文本"），
			// 现在要求"选不同 preset 时头部显示对应标签" ⇒ 放开官方那枚，不自绘。
			// 官方实现：`dsh-client-ui-agent-preset/lib/client.js:355-375` 的 `AgentPresetLabel` 读会话投影
			// `projectionValues.agentPreset`（无值渲染 null），名称取花名册的 name ⇒ 切换 preset 自动跟着变 ✓。
			// ⚠ 谁要是把 `id: "agent-preset"` + `priority: -1` 的遮蔽项加回来，头部就再没有 preset 标签了 ✗。
			//
			// ★ 2026-10-21 第四轮：hero 模式槽**由我们接管**（client.preset.js 存在）—— 官方 seat 的
			//   菜单 = roster 全量 ⇒ agent 必然与模式并排 ⇒ 违背「agent 不作为 preset 呈现」；
			//   代价是我们要自己保证切换能用 ⇒ 走官方 remote API（不依赖宿主桥）✓。
			assert.ok(existsSync(join(process.cwd(), LIB, 'client.preset.js')),
				'hero 模式槽由我们接管（只列模式；agent/Bot 不许以 preset 呈现）');
		});
	});

	suite('⑤ header 布局（方案 B）：上下文左 / 动作右', () => {
		test('槽位与顺序契约：合并入口→actions(-27)；＋/🕘→utilities(-3)；⚙→utilities(-2)', () => {
			const ws = read(`${LIB}/client.workspace.js`);
			assert.ok(/const SLOT = "conversation\.session\.header\.actions";/.test(ws),
				'工作区 chip（上下文）必须注册在左侧 actions 槽');
			// ★ 2026-10-15：两枚 chip（workspace-chip -30 / worktree-chip -20）已**合并**为单枚
			//   `vssaros-context-entry`（order -27；方案 C，见 client.workspace.js 头注释 —— 顺带
			//   消掉了原 workspace-chip 与官方 subagent-catalog 在 order -30 的历史 tie ✓）。
			//   旧断言还在认那两枚旧 id ⇒ 一直红 ✗ —— 改认新契约。
			assert.ok(/id: "vssaros-context-entry", order: -27/.test(ws), '合并入口在左侧首项（官方 preset 标签 -10 之左）');
			// ⚠ 否定断言要按**注册形态**写：旧 id 在注释里被提及是合法的（L19 在讲那笔历史 tie ✓），
			//   第一版直接全文否定 ⇒ 把自己弄红 ✗。
			assert.ok(!/id: "vssaros-workspace-chip"|id: "vssaros-worktree-chip"/.test(ws),
				'旧的两枚 chip 不应再有**注册**（注释里提到旧 id 是允许的 ✓）');
			// 顺序契约不变：list 槽按 order 升序 = 从左到右，官方 preset 标签是 -10 且改不了 ⇒ 我们必须更小。
			assert.ok(-27 < -10,
				'顺序契约：合并入口(-27) < 官方 preset 标签(-10) ⇒ 视觉上 standard mode 仍在最右 ✓');

			const sessions = read(`${LIB}/client.sessions.js`);
			assert.ok(/const SLOT = "conversation\.session\.header\.utilities";/.test(sessions),
				'＋/🕘（动作）必须注册在右侧 utilities 槽');
			assert.ok(/id: "vssaros-sessions", order: -3/.test(sessions));

			const settings = read(`${LIB}/client.settings.js`);
			assert.ok(/const UTILITIES_SLOT = "conversation\.session\.header\.utilities";/.test(settings),
				'⚙（动作）必须注册在右侧 utilities 槽');
			assert.ok(/id: "vssaros-settings", order: -2/.test(settings),
				'⚙ 排在 ＋/🕘（order -3）之后 ⇒ 右侧顺序为 [＋][🕘][⚙]');

			// 官方 `session-log-download`（那枚 `…`，`dsh-session-log-export/lib/client.js:291`）没传 order
			// ⇒ 默认 0。我们**必须取负值**才会排在它左边，于是它落到右侧最外（用户要求"三个点移到最右侧"）。
			// 这条断言把"负值"这个决策钉住：谁把它改成非负，谁就会把官方 `…` 又挪回中间。
			for (const src of [sessions, settings]) {
				assert.ok(/id: "vssaros-(sessions|settings)", order: -\d/.test(src),
					'我们的 utilities chip 必须用负 order（否则官方的默认 0 会排到我们左边）');
			}

			// 布局前提（官方 CSS，`dsh-client-ui-conversation/lib/client.js:15811-15827`）：
			// `.titleCluster{flex:1}` 里先是 crumbs（已被皮肤层隐藏）再是 actions，
			// `.headerUtilities{margin-left:20px}` 靠 titleCluster 的 flex:1 被推到最右
			// ⇒ **换槽即换位**，本次改动不需要（也不该有）任何定位 CSS。
		});
	});

	suite('⑥ Agents（「+」菜单新增行 + 选择面板 + 输入框 chip）', () => {
		const chunk = `${LIB}/client.agents.js`;

		/** 造 ctx：`commandUi` 捕获贡献行、remote 给 roster、sessions 给当前 preset、bridge 记账。 */
		const DEFAULT_ROSTER = [
			{ id: 'standard', name: 'standard', isDefault: true },
			{ id: 'ptc', name: 'ptc' },
			{ id: 'vssaros-dev-expert', name: 'VsSaros开发专家', description: '专用于开发 VsSaros' },
		];
		/**
		 * 造 ctx。`__shell.fetch` 是**假 fetch**（人格路由 `/x/agents/api/persona`）：
		 * GET 返回 `__persona.current`，POST 记账并按 body 更新它（`clear:true` ⇒ 置空）。
		 * 人格状态必须能注入 —— 那枚 chip 的可见性由它驱动（真实现走同源 fetch ✓）。
		 */
		const ctxWith = (contributions: any[], switches: string[], preset: string, opened: string[] = [], presets: any[] = DEFAULT_ROSTER, persona: any = null, fetchMode: 'ok' | 'transient' | 'unauthorized' = 'ok') => {
			const personaState: { current: any; calls: string[] } = { current: persona, calls: [] };
			/** 通知**全文**（`opened` 只留前 12 字，断言真实原因时不够 ✓）。 */
			const notifies: string[] = [];
			const fetchImpl = (url: string, init?: any) => {
				const method = (init && init.method) || 'GET';
				personaState.calls.push(`${method} ${url}` + (init && init.body ? ` ${init.body}` : ''));
				// 失败模式（2026-10-13 加）：'transient' = 会话还没跑起来（时序 ✓）；'unauthorized' = 真未授权 ✗
				if (fetchMode !== 'ok') {
					const transient = fetchMode === 'transient';
					return Promise.resolve({
						ok: false, status: transient ? 400 : 401,
						text: () => Promise.resolve(transient ? '会话不在运行：s-a' : 'unauthorized'),
						json: () => Promise.reject(new Error('no body')),
					});
				}
				let body: any = {};
				try { body = init && init.body ? JSON.parse(String(init.body)) : {}; } catch { body = {}; }
				if (method === 'POST') {
					personaState.current = body.clear ? null : { personaId: body.presetId, name: body.presetId };
				}
				return Promise.resolve({
					ok: true, status: 200,
					json: () => Promise.resolve(personaState.current ? { sessionId: 's-a', ...personaState.current } : { sessionId: 's-a', personaId: null }),
				});
			};
			return {
				effect: (fn: () => unknown) => fn(),
				// ⚠ 正门是 `commandUi`（贡献行），**不是** `inputTriggers`：加号菜单是 `toggleSource("command")`，
				//   第三方 trigger 源进去看不到（chunk 文件头 ①的错路警示 + 用户实测截图）。
				get: (name: string) => (name === 'commandUi'
					? { register: (c: any) => { contributions.push(c); return () => undefined; } }
					: undefined),
				remote: {
					agentPresets: {
						list: () => Promise.resolve({ ok: true, value: { presets } }),
					},
				},
				sessions: {
					list: {
						// `vssaros-persona` = agents 模块注册的人格投影（chip 的**首选**来源 ✓）；
						// 给 persona 的用例因此走投影路径，没给的走路由兜底路径 —— 两条都被覆盖 ✓。
						getSnapshot: () => ({
							byId: {
								's-a': {
									projectionValues: Object.assign(
										{ agentPreset: preset },
										persona ? { 'vssaros-persona': { personaId: persona.personaId, name: persona.name, atSeq: 1 } } : {},
									),
								},
							},
						}),
						subscribe: () => () => undefined,
					},
				},
				// `personaRetryMs: 0` ⇒ 重试不必等真定时器（生产默认 1.5s，见 chunk 里的常量 ✓）
				__shell: { fetch: fetchImpl, personaRetryMs: 0 },
				__persona: personaState,
				__notifies: notifies,
				__bridge: {
					switchPreset: (id: string) => { switches.push(id); return Promise.resolve(); },
					openAgentMarket: () => { opened.push('market'); return Promise.resolve(); },
					openAgentRoster: () => { opened.push('roster'); return Promise.resolve(); },
					// notify 也记账（空态提示行的行为要验：只解释、不切会话）—— 全文另存一份 ✓
					notify: (_kind: string, text: string) => { notifies.push(text); opened.push('notify:' + text.slice(0, 12)); },
					// 「切换 preset = 新建一个会话」：只认 presetId（命令名相同是刻意的 —— 与 header 的
					// 「新建会话」按钮同一通路，只多带一个 preset）。
					newChat: (presetId?: string) => { opened.push('newChat:' + (presetId || '(none)')); return Promise.resolve(); },
				},
			} as Record<string, any>;
		};

		test('贡献行：**两条**（Agent = 仅换人格 / Preset = 新建会话）+ options/onSelect', async () => {
			const contributions: any[] = [];
			const switches: string[] = [];
			loadChunk(chunk, ctxWith(contributions, switches, 'vssaros-dev-expert'), { sessionId: 's-a' });
			// 2026-10-11 用户要求：Commands 里两行 —— preset（新建会话）与 agent（仅换人格）。
			assert.strictEqual(contributions.length, 2, '必须注册两条贡献行（Agent + Preset）');
			const c = contributions[0];
			// 行名不得与 host 命令重名：官方文档"重名会在候选合成时 fail loud" ⇒ 用带前缀的唯一名。
			assert.strictEqual(c.name, 'vssaros-agents');
			// ★ 2026-10-21（用户指令「把 agent 定位成一个 Bot（PersonaBot）」）：这一行对外叫 **Bots**
			//   —— agent 在 dsh 内部仍以 preset 形式存在，但用户可见身份是"Bot"（对标 DeepSeekBot 的
			//   PersonaBot：bot 是"谁"，preset 是"怎么干"）⇒ 模式入口只列模式，agent 一律不进 ✓。
			assert.strictEqual(c.label(), 'Bots', '本行 = Bots（Bot/PersonaBot，仅切换人格）');
			assert.ok(c.description().includes('人格'), '描述要说明"仅切换人格、会话继续"');
			// 图标必须是**组件**：官方字符串 kind 只认代码文件类型表（没有 "agent" 这类取值）。
			assert.strictEqual(typeof c.icon, 'function', '图标要传 React 组件，不能传字符串 kind');
			assert.ok(c.icon({ size: 14 }), '图标组件必须能渲染');
			assert.strictEqual(c.available({ sessionId: 's-a' }), true);
			// 列表用官方 popup：自带搜索框 + 分组标题 + 当前项高亮（不必自绘）。
			assert.strictEqual(c.ui.kind, 'popupSelect');
			assert.strictEqual(c.ui.searchLabels().placeholder, '搜索 Bot');
			const rows = await c.ui.options({ sessionId: 's-a' }, new AbortController().signal);
			// ★ 只列 VsSaros agent：内置 preset（standard / ptc / minimal / cordis）不得出现（2026-10-11 用户要求）。
			assert.deepStrictEqual(rows.map((r: any) => r.id), ['vssaros-dev-expert']);
			assert.deepStrictEqual(rows.map((r: any) => r.group.name), ['mine'], '只剩「我的 Agent」分组');
			assert.ok(!rows.some((r: any) => ['standard', 'ptc', 'minimal', 'cordis'].includes(r.id)),
				'内置 preset 不得出现在选项里（收窄成本弹层的语义：选一个 VsSaros Agent）');
			assert.strictEqual(rows.find((r: any) => r.id === 'vssaros-dev-expert').active, true, '当前 preset 那一行必须 active');
			assert.strictEqual(rows.find((r: any) => r.id === 'vssaros-dev-expert').badge, '我的');
			assert.ok(rows.find((r: any) => r.id === 'vssaros-dev-expert').detail.includes('VsSaros'), '描述进 detail（副文本）');
			// ★ 选 Agent = **仅换人格**（会话内继续）：不得再走 switchPreset（那会换绑到别的会话）。
			c.ui.onSelect({ id: 'vssaros-dev-expert' }, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			assert.deepStrictEqual(switches, [], 'onSelect 不得再 switchPreset（换人格不换会话）');
			const t2 = loadChunk(chunk, ctxWith([], [], 'standard'), {}).exports.__test;
			assert.deepStrictEqual(t2.personaRequest('s-a', 'vssaros-dev-expert'),
				{ sessionId: 's-a', presetId: 'vssaros-dev-expert' },
				'人格切换请求体：sessionId + presetId（agent id 的反查放宿主侧）');
		});

		test('★ Preset 行：只列 dsh 自带 preset；选中 = **新建一个会话**（bridge.newChat(presetId)）', async () => {
			const contributions: any[] = [];
			const switches: string[] = [];
			const opened: string[] = [];
			loadChunk(chunk, ctxWith(contributions, switches, 'standard', opened), { sessionId: 's-a' });
			const p = contributions.find((x: any) => x.name === 'vssaros-presets');
			assert.ok(p, '必须注册 Preset 行（Commands 里 preset / agent 两行）');
			assert.strictEqual(p.label(), 'Preset');
			assert.ok(p.description().includes('新建'), '描述要说明"切换 preset = 新建一个会话"');
			const rows = await p.ui.options({ sessionId: 's-a' }, new AbortController().signal);
			assert.deepStrictEqual(rows.map((r: any) => r.id), ['standard', 'ptc'],
				'只列 dsh 自带 preset（VsSaros agent 归 Agent 行）');
			assert.strictEqual(rows.some((r: any) => r.id === 'vssaros-dev-expert'), false,
				'VsSaros agent 不得出现在 Preset 行里');
			assert.strictEqual(rows.find((r: any) => r.id === 'standard').active, true, '当前 preset 要高亮');
			p.ui.onSelect({ id: 'ptc' }, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			assert.deepStrictEqual(opened, ['newChat:ptc'], '选 preset → bridge.newChat(presetId)（新建一个会话）');
			assert.deepStrictEqual(switches, [], '不得走 switchPreset（那是换绑当前视图，不是新建会话）');
		});

		test('★ 花名册缺 VsSaros agent 时给空态提示行；broken 的 preset 不静默丢弃', async () => {
			// ① 一个 VsSaros agent 都没有 —— 这正是实测现场（`@vssaros/dsh-agents` 未装进 profile）。
			const onlyBuiltin = [
				{ id: 'standard', name: 'standard', isDefault: true },
				{ id: 'ptc', name: 'ptc' },
				{ id: 'minimal', name: 'minimal' },
				{ id: 'cordis', name: 'cordis' },
			];
			const contributions: any[] = [];
			const switches: string[] = [];
			const opened: string[] = [];
			loadChunk(chunk, ctxWith(contributions, switches, 'standard', opened, onlyBuiltin), { sessionId: 's-a' });
			const rows = await contributions[0].ui.options({ sessionId: 's-a' }, new AbortController().signal);
			const hint = rows.find((r: any) => r.id === '__vssaros-agents-hint__');
			assert.ok(hint, '没有 VsSaros agent 时必须给空态提示行（否则用户以为 UI 漏了）');
			assert.strictEqual(hint.group.name, 'mine', '提示行归在「我的 Agent」组下');
			assert.strictEqual(hint.badge, undefined,
				'提示行不给徽标（官方 badge 是上标小字，与长 detail 挤在一行会互相咬）');
			assert.ok(hint.detail.includes('插件中心') && hint.detail.includes('agents'),
				'提示必须给出可照做的下一步（插件中心 → 随包插件 → agents）');
			assert.deepStrictEqual(rows.filter((r: any) => r.id !== '__vssaros-agents-hint__').map((r: any) => r.id), [],
				'内置 preset 一个都不该出现在选项里（弹层只列 VsSaros agent）');
			contributions[0].ui.onSelect(hint, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			assert.deepStrictEqual(switches, [], '选中提示行不得切 preset（切不存在的 preset 只会报错）');
			assert.ok(opened.some(o => o.startsWith('notify:')), '提示行要说清原因');

			// ② 加载失败的 preset 照实列出（dsh 花名册会留"带诊断的失败行"，上一版被 filter 掉 ⇒ 用户全无线索）
			const withBroken = [
				{ id: 'standard', name: 'standard', isDefault: true },
				{ id: 'vssaros-broken', name: '坏掉的 Agent', broken: true },
			];
			const c2: any[] = [];
			loadChunk(chunk, ctxWith(c2, [], 'standard', [], withBroken), { sessionId: 's-a' });
			const rows2 = await c2[0].ui.options({ sessionId: 's-a' }, new AbortController().signal);
			const brokenRow = rows2.find((r: any) => r.id === 'vssaros-broken');
			assert.ok(brokenRow, 'broken 的 preset 必须照实列出');
			assert.strictEqual(brokenRow.badge, '不可用');
			assert.ok(brokenRow.detail.includes('加载失败'));
			assert.strictEqual(rows2.some((r: any) => r.id === 'standard'), false,
				'内置 preset 不得出现（即使它正是当前 preset）');
			assert.strictEqual(rows2.some((r: any) => r.id === '__vssaros-agents-hint__'), false,
				'已有 VsSaros agent（哪怕 broken）时不再显示空态提示');
		});

		test('槽位契约：chip 在 input.left；面板在 input.overlay；标签在 session.header.actions', () => {
			const h = loadChunk(chunk, ctxWith([], [], 'standard'), {});
			assert.deepStrictEqual(h.registrations.map(r => r.slot),
				['conversation.input.left', 'conversation.input.overlay', 'conversation.session.header.actions']);
			// 官方工具行 DOM 顺序：`[permission][plan]` → `input.left` ⇒ 本槽就在 permission 右侧。
			assert.strictEqual(h.exports.__test.SLOT_CHIP, 'conversation.input.left');
			assert.strictEqual(h.exports.__test.SLOT_PANEL, 'conversation.input.overlay');
			assert.strictEqual(h.exports.__test.SLOT_HEADER, 'conversation.session.header.actions');
			// 不得去占 permission 槽（它是 single，并列会冲突）
			assert.ok(!h.registrations.some(r => r.slot === 'conversation.input.permission'), 'permission 是 single 槽，不能并列注册');
		});

		test('★ 头部 preset 标签：dsh 内置 preset 显示；**模式 preset（我们的副本）也显示**；跑真 agent 时不显示', async () => {
			// 2026-10-11 用户要求：用 `+` 菜单选中一个 VsSaros agent 后，头部那枚标签不要变成该 agent 的名字。
			// 做法：同 id（`agent-preset`）+ 更低 priority **接管**官方那枚只读标签（机制同 client.hideBridgePing.js），
			// 组件内条件渲染 —— 与输入框那枚 AgentChip **互补**（chip 报 agent，本标签只报 dsh preset）。
			const caseOf = async (preset: any) => {
				const h = loadChunk(chunk, ctxWith([], [], preset), { sessionId: 's-a' });
				h.render(2, { sessionId: 's-a' });                 // 第 3 个注册 = 头部标签（chip / 面板 / 标签）
				await new Promise(r => setTimeout(r, 0));          // roster 是异步的，等一拍
				return h.render(2, { sessionId: 's-a' }) as any;
			};
			const label = await caseOf('standard');
			assert.ok(label, '跑内置 preset 时头部标签必须渲染');
			assert.strictEqual(label.props['data-vssaros-preset-label'], '1');
			assert.ok(JSON.stringify(label.children).includes('standard'), '标签显示当前 preset 名');
			assert.ok(typeof label.props.title === 'string' && label.props.title.length > 0, '要有 title（同官方：描述 / hint）');

			// ★ 2026-10-13（用户报"header ui 中缺少 standard mode ui"）：**模式 preset** 必须显示 ——
			//   它是"当前模式"，没有别的地方报它 ✗（旧规则对任何 `vssaros-` 前缀都藏 ⇒ 头部一片空白 ✗✗）。
			const mode = await caseOf('vssaros-standard');
			assert.ok(mode, '模式 preset（vssaros-standard）必须在头部报出"当前模式" ✗ 否则头部空白');
			assert.ok(JSON.stringify(mode.children).includes('standard'), '文案要有 `standard`');
			assert.ok(!JSON.stringify(mode.children).includes('vssaros-'),
				'**不许**露出内部 id `vssaros-standard`（生成器已给 `name: standard` ✓；兜底也会去前缀 ✓）');

			assert.strictEqual(await caseOf('vssaros-dev-expert'), null,
				'跑 VsSaros **agent** 时头部标签不得显示该 agent 名（名字归 composer 那枚 chip ✓）');
			assert.strictEqual(await caseOf(undefined), null, '会话没有 preset 投影 ⇒ 与官方同口径，不渲染');
		});

		test('★ 官方 preset 标签：类名**现读** + 按需隐藏（standard 走官方形态；我们的 agent 时藏掉）', () => {
			// 2026-10-12 用户要求（截图红线那枚）：`standard` 要用**官方插件**渲染（官方形态 + hover 提示）。
			// 官方 `AgentPresetLabel`（`dsh-client-ui-agent-preset:355-375`）对**所有** preset 都渲染
			// （只有 `preset === undefined` 才返回 null），且名字取花名册 name ⇒ 对 VsSaros agent 就是 agent 名
			// ⇒ 不能"接着接管"，只能**官方渲染 + 按需隐藏**（body 标记 + 我们注入的一条 CSS）。
			// 上面那条用例（render(2)）现在覆盖的是**退回路径**（Node 里没有 document ⇒ 读不到官方类名 ⇒ 自绘）。
			const t = loadChunk(chunk, {}, {}).exports.__test;
			const fakeDoc = (tags: any[]) => ({ querySelectorAll: () => tags });
			const officialStyle = {
				dataset: { pluginCss: '@deepseek-ai/dsh-client-ui-agent-preset/AgentPresetLabel.module.css' },
				textContent: '.SVAs4q_label{border-radius:var(--dsw-radius-xs);max-width:180px} .SVAs4q_icon{opacity:.8}',
			};
			assert.strictEqual(t.findOfficialPresetLabelClass(fakeDoc([officialStyle])), 'SVAs4q_label',
				'从官方 style 标签的 CSS 文本里认出标签类名');
			assert.strictEqual(t.findOfficialPresetLabelClass(fakeDoc([
				{ dataset: { pluginCss: '@deepseek-ai/dsh-client-ui-other/x.css' }, textContent: '.other_label{}' },
			])), null, '别的插件的样式不得误认');
			assert.strictEqual(t.findOfficialPresetLabelClass(fakeDoc([
				{ dataset: {}, textContent: '.SVAs4q_label{}' },
			])), null, '没有 data-plugin-css 的不认（认错了会把别人的东西藏掉 ✗）');
			assert.strictEqual(t.findOfficialPresetLabelClass(fakeDoc([
				{ dataset: { pluginCss: 'x/AgentPresetLabel.module.css' }, textContent: 'no class here' },
			])), null, 'CSS 里取不到 `_label` 类名 ⇒ 退回自绘');
			assert.strictEqual(t.findOfficialPresetLabelClass(null), null);
			assert.strictEqual(t.presetLabelHideCss('SVAs4q_label'),
				'body[data-vssaros-agent-preset="1"] .SVAs4q_label{display:none!important}');
			// 源码级契约：必须"官方优先、读不到才退回自绘"，且退回时仍注册自绘标签（否则 agent 名会漏出来）
			const code = read(chunk);
			assert.ok(/findOfficialPresetLabelClass\(document\)/.test(code), '必须现读官方类名（不能硬编码哈希）');
			assert.ok(/data-vssaros-agent-preset/.test(code), '要靠 body 标记切换"藏 / 不藏"');
			assert.ok(/state\.officialPresetLabel = false;/.test(code) && /id: "agent-preset", order: -10, priority: -1/.test(code),
				'读不到官方类名时必须退回自绘标签（宁可少 hover 提示，也不漏 agent 名）');
			// ★ 2026-10-13（用户报"header 缺 standard mode ui"）：隐藏标记必须**排除模式 preset** ✗ ——
			//   生产路径走的是"官方标签渲染 + 按需隐藏"，标记对任何 `vssaros-` 前缀都生效时，
			//   `vssaros-standard` 的官方标签也被藏 ⇒ 头部一片空白 ✗✗（用户看到的就是这个）。
			assert.ok(/const mine = !!id && sourceOf\(\{ id \}\) === "mine" && !isModePreset\(id\);/.test(code),
				'隐藏标记必须排除模式 preset（否则 vssaros-standard 的"当前模式"标签被一起藏掉 ✗）');
			// ★ 2026-11-21：模式清单改为运行时下发后，判据收敛成 `BOT_MODE_PRESET_IDS` 白名单
			//   （与 botIdentity 的逐字副本同源）⇒ 仍不许写死单个 id ✓
			assert.ok(/const isModePreset = \(presetId\) => !!presetId && BOT_MODE_PRESET_IDS\.indexOf\(String\(presetId\)\) >= 0/.test(code),
				'模式判据要由 BOT_MODE_PRESET_IDS 白名单推导（写死单个 id ⇒ 将来同步别的官方预设时漏掉 ✗）');
		});

		test('★ 模式判据与生成器同源（`BUILTIN_PRESETS` + 前缀 == `preset-sync.mjs` 的 OUR_PRESET_ID / NAME）', async () => {
			// 为什么要跨文件钉：chunk 用"`vssaros-` + 官方预设名"判"这是模式不是 agent"，
			// 而 preset 的 id/name 由 `dsh-plugins/preset-sync.mjs` 生成 ⇒ 两边漂了就又会把模式当 agent 报 ✗
			// （2026-10-13 用户报的两处 UI 问题正是这个漂移的表现 ✓）。
			const gen = await import(pathToFileURL(join(process.cwd(), 'dsh-plugins/preset-sync.mjs')).href) as any;
			assert.strictEqual('vssaros-' + 'standard', gen.OUR_PRESET_ID,
				'生成器的 OUR_PRESET_ID 变了 ⇒ chunk 的模式判据要跟着改（否则模式又被当 agent 报 ✗）');
			// ★ 2026-10-21：显示名从 'standard' 改成自解释的档名（官方 seat 菜单会把**全部** roster 并排列出，
			//   我们的档与官方「标准模式」并排 ⇒ 顶着内部 id 会被当成重复项 ✗）。
			//   断言写成**语义**（不等于 id / 带 VsSaros 标记）而不是写死中文 ⇒ 改名时不必再改测试 ✓。
			assert.notStrictEqual(gen.OUR_PRESET_NAME, gen.OUR_PRESET_ID,
				'显示名不得等于内部 id（官方 seat 菜单里会与官方同名模式并排 ⇒ 看着像重复项 ✗）');
			assert.ok(/VsSaros/.test(gen.OUR_PRESET_NAME),
				'显示名要带 VsSaros 标记（让用户分得清"官方模式"与"我们的档"）');
		});

		test('chip：**没人格时不显示**（入口归「+」菜单）；有人格时显示名字；✕ → 清除人格（会话继续）', async () => {
			// ★ 2026-10-11 用户要求"选完 agent 在 permission 右侧看到它" —— chip 由**人格状态**驱动
			// （不再是"会话 preset 是 vssaros-*"，那个条件在换人格模型下永远不成立 ⇒ 选完没反应 ✗）。
			// ★★ 同日最终口径（用户原话："移除输入框中的「选择 agent」按钮"）：**没人格就什么都不显示**。
			// 中间曾短暂改成无条件渲染虚线「选择 Agent」——那是排查期为了拿到一个"不依赖页面桥/IPC/通知"
			// 的自证物（当时连"槽有没有渲染"都测不出来），使命已完成 ⇒ 撤回，别再改回去。
			// 选 Agent 的入口仍是「+」菜单的 Commands →「Agent」行（同一功能）。
			const emptyOpened: string[] = [];
			const empty = loadChunk(chunk, ctxWith([], [], 'standard', emptyOpened, DEFAULT_ROSTER, null), { sessionId: 's-a' });
			empty.render(0, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			assert.strictEqual(empty.render(0, { sessionId: 's-a' }), null,
				'会话跑的是 dsh 自带 preset（不是我们的 agent）⇒ 不渲染 chip ✓（判据是"跑的是不是我们的 agent" ✓；'
				+ '用户要求移除的是那个**邀请你去选的占位按钮** ✗，不是"隐藏当前 agent" ✗）');

			// 连会话 id 都拿不到时：不渲染，但**必须自报** —— 这条正是"什么通知都没有"的对照面。
			const noSidOpened: string[] = [];
			const noSid = loadChunk(chunk, ctxWith([], [], 'standard', noSidOpened, DEFAULT_ROSTER, null), {});
			noSid.render(0, {});
			await new Promise(r => setTimeout(r, 0));
			assert.strictEqual(noSid.render(0, {}), null, '拿不到会话 id ⇒ 渲染不出来');
			assert.ok(noSidOpened.some(o => o.startsWith('notify:')),
				'拿不到会话 id 必须发一条通知（否则又是"什么都没有"，无法区分是哪一层的问题）');

			const switches: string[] = [];
			const ctx = ctxWith([], switches, 'standard', [], DEFAULT_ROSTER, { personaId: 'vssaros-dev-expert', name: 'VsSaros开发专家' });
			const h = loadChunk(chunk, ctx, { sessionId: 's-a' });
			h.render(0, { sessionId: 's-a' });                       // 首帧触发人格读取 + 订阅
			await new Promise(r => setTimeout(r, 0));
			const chip = h.render(0, { sessionId: 's-a' }) as any;   // render 返回 unknown（假树），断言用 any 取 props
			assert.ok(chip, '有人格时必须有 chip（permission 下拉框右侧那枚）');
			assert.strictEqual(chip.props['data-vssaros-agent-chip'], '1');
			assert.ok(JSON.stringify(chip.children).includes('VsSaros开发专家'), 'chip 显示人格名');
			const x = findByAttr(chip, 'data-vssaros-agent-chip-remove');
			assert.ok(x, '必须有一枚可点的 ✕（用户要求可删除）');
			x.props.onClick();
			await new Promise(r => setTimeout(r, 0));
			assert.ok(ctx.__persona.calls.some((c: string) => c.startsWith('POST /x/agents/api/persona') && c.includes('"clear":true')),
				'✕ 必须 POST {clear:true}（清除人格；不再 switchPreset 换会话）');
			assert.deepStrictEqual(switches, [], '✕ 不得 switchPreset（那会换绑到别的会话）');
		});

		test('★ chip 可见性：会话跑的是我们的 agent 就必须显示它（不需要先手动选一次）', async () => {
			// 2026-10-13 两轮：先修"跑我们的 agent 却没有 chip"（判据从"切换过人格"改回"跑我们的 agent" ✓），
			// 再修那次修复的**过度应用** ✗ —— `vssaros-standard` 是**官方 standard 的逐字副本**（见
			// `dsh-plugins/vssaros-agents/cordis.presets.yml` ✓）：它是**模式**，不是"某个 agent" ✗，
			// 被当 agent 报就会让 composer 冒出内部 id `vssaros-standard`（用户报"输入框不该显示它" ✗✗）。
			// 分工定死：**模式归头部**（官方标签，见下一条用例 ✓）、**agent 归 composer** ✓。
			const mode = ctxWith([], [], 'vssaros-standard', [], DEFAULT_ROSTER, null);
			const hm = loadChunk(chunk, mode, { sessionId: 's-a' });
			hm.render(0, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			assert.strictEqual(hm.render(0, { sessionId: 's-a' }), null,
				'模式 preset（vssaros-standard）**不得**出 chip：否则用户看到的是内部 id ✗');

			const c = ctxWith([], [], 'vssaros-dev-expert', [], DEFAULT_ROSTER, null);
			const h = loadChunk(chunk, c, { sessionId: 's-a' });
			h.render(0, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			const chip = h.render(0, { sessionId: 's-a' }) as any;
			assert.ok(chip, '跑我们的 **agent** 却没有 chip ⇒ 用户看不到当前 agent（2026-10-13 报障现场 ✗）');
			assert.strictEqual(chip.props['data-vssaros-agent-chip'], '1');
			assert.ok(JSON.stringify(chip.children).includes('VsSaros开发专家'), 'chip 用花名册里的显示名');
			assert.strictEqual(findByAttr(chip, 'data-vssaros-agent-chip-remove'), null,
				'没切换过人格时**不给 ✕**：它无处可清 ⇒ 那就成了用户明确要求移除的"占位按钮" ✗');
			// 花名册里有的 agent ⇒ 用花名册的**显示名**（不是 id）
			const c2 = ctxWith([], [], 'vssaros-dev-expert', [], DEFAULT_ROSTER, null);
			const h2 = loadChunk(chunk, c2, { sessionId: 's-a' });
			h2.render(0, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			const chip2 = h2.render(0, { sessionId: 's-a' }) as any;
			assert.ok(chip2 && JSON.stringify(chip2.children).includes('VsSaros开发专家'),
				'花名册里有该 agent 时必须用显示名（与选择面板同一份花名册 ✓）');
		});

		test('★★ 人格读取失败：时序性失败要**重试且报真原因**，真未授权才照实报', async () => {
			// 2026-10-13 用户贴的旧文案：「Agent 人格读取失败（/x/agents/api/persona 不可达或未授权）—— chip 只在
			// 选中过 agent 后才显示」✗ —— 真原因是"页面挂载早于 agent 注册" ⇒ 路由回 400「会话不在运行」
			// （一直躺在 `state.personaProbeError` 里），却被写成"不可达或未授权"，且**只试一次不重试** ✗。
			// ⚠ 用**真 agent**（不是模式 preset）：模式 preset 本来就不出 chip（见上一条用例 ✓）
			const c1 = ctxWith([], [], 'vssaros-dev-expert', [], DEFAULT_ROSTER, null, 'transient');
			const h1 = loadChunk(chunk, c1, { sessionId: 's-a' });
			h1.render(0, { sessionId: 's-a' });
			for (let i = 0; i < 14; i++) { await new Promise(r => setTimeout(r, 0)); }   // retryMs=0 ⇒ 把额度跑完
			assert.ok(c1.__persona.calls.length > 4, '时序性失败必须**重试**（旧版只试一次 ✗）');
			const msgs1 = c1.__notifies as string[];
			assert.strictEqual(msgs1.length, 1, '额度用尽后只照实报**一次**（不许刷屏 ✗）');
			assert.ok(/会话不在运行/.test(msgs1[0]), '通知必须带**真实原因**（不是笼统的"不可达/未授权" ✗）');
			assert.ok(!/不可达或未授权/.test(msgs1[0]), '旧文案不得复活（它正是本次报障的误导源 ✗）');
			assert.ok(h1.render(0, { sessionId: 's-a' }),
				'读取失败也不影响 chip：会话跑的是我们的 agent ⇒ 照常显示 ✓（读取只影响人设名 ✓）');

			const c2 = ctxWith([], [], 'vssaros-dev-expert', [], DEFAULT_ROSTER, null, 'unauthorized');
			const h2 = loadChunk(chunk, c2, { sessionId: 's-a' });
			h2.render(0, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			await new Promise(r => setTimeout(r, 0));
			const msgs2 = c2.__notifies as string[];
			assert.strictEqual(msgs2.length, 1, '真未授权：立刻报一次');
			assert.ok(/HTTP 401/.test(msgs2[0]), '真未授权要报出状态码与正文（HTTP 401 ✓）');
			assert.strictEqual(c2.__persona.calls.length, 2, '非时序性失败**不重试**（只试"带 token / 不带 token"两次 ✓）');
		});

		test('★ 人格切换失败：错误里必须带上路由的**原因正文**（不是干巴巴的 HTTP 400）', async () => {
			// 2026-10-11 实测现场：用户看到「切换人格失败：HTTP 400」，而那条 400 的正文里写着原因原话
			// （`会话不在运行，无法热切换：…` / `未知 preset：…` / `需要 sessionId` —— 模块路由的 catch
			// 就是 `res.end(String(e.message))`）。上一版把正文丢了 ⇒ 零信息错误、只能再猜一轮 ✗。
			const contributions: any[] = [];
			const opened: string[] = [];
			const ctx = ctxWith(contributions, [], 'standard', opened, DEFAULT_ROSTER, null);
			// 换掉假 fetch：模拟路由 400 + 纯文本原因（与真实现同形）。
			ctx.__shell.fetch = () => Promise.resolve({
				ok: false, status: 400, text: () => Promise.resolve('未知 preset：vssaros-nope'),
			} as any);
			const state: Record<string, any> = { sessionId: 's-a' };
			loadChunk(chunk, ctx, state);
			contributions[0].ui.onSelect({ id: 'vssaros-nope' }, { sessionId: 's-a' });
			await new Promise(r => setTimeout(r, 0));
			const err = String(state.agentsError || '');
			assert.ok(err.includes('HTTP 400'), '状态码要保留（便于区分 401 未授权 / 400 请求不合法）：' + err);
			assert.ok(err.includes('未知 preset'), '必须带上路由正文里的原因（否则等于没信息）：' + err);
			assert.ok(opened.some(o => o.startsWith('notify:')), '失败必须说出来');
		});

		test('面板（chip 点击路径）：**只列 dsh 自带 preset**（不含 VsSaros agent），选中 → switchPreset(id)，搜索可过滤', async () => {
			const contributions: any[] = [];
			const switches: string[] = [];
			// 面板走 chip 点击那条路（菜单路径现在是官方 popup）；这里直接用 state 上的把手打开，
			// 因为假 React 会把 chip 与面板的 hook 槽共享 ⇒ 同 harness 渲染两个组件会相互污染。
			const state: Record<string, any> = { sessionId: 's-a' };
			const h = loadChunk(chunk, ctxWith(contributions, switches, 'vssaros-dev-expert'), state);
			state.agentsPanelStore.setOpen(true);
			h.render(1, { sessionId: 's-a' });                             // 面板首帧（触发 roster 加载）
			await new Promise(r => setTimeout(r, 0));
			const panel = h.render(1, { sessionId: 's-a' }) as any;
			assert.ok(panel, '面板必须渲染');
			assert.strictEqual(panel.props['data-vssaros-agents-panel'], '1');
			// 文案：本面板是 **Agent 选择器** —— 占位符/空态都必须说 Agent。
			// 上一版照抄了 preset 行的占位符（"搜索 preset（dsh 自带）"）⇒ 面板里明明是「我的 Agent」，
			// 却让用户去搜 preset（2026-10-11 用户截图实测 ✗）。
			const search = findByAttr(panel, 'data-vssaros-agents-search') as any;
			assert.ok(search, '搜索框要带 `data-vssaros-agents-search` 标记（便于断言文案）');
			assert.strictEqual(search.props.placeholder, '搜索 Bot');
			const items = findAll(panel, 'data-vssaros-agent-item') as any[];
			// ★ 本面板是 **Agent 选择器**（composer 那枚 chip 打开）⇒ 只列 VsSaros agent；
			// dsh 自带 preset 的选择在 hero 那枚 preset chip 的下拉里（那边只列内置 preset）。
			assert.deepStrictEqual(items.map((n: any) => n.props['data-vssaros-agent-item']),
				['vssaros-dev-expert'], '面板只列 VsSaros agent');
			// 选中 = **仅换人格**（POST 人格路由），不得 switchPreset（那会换绑会话）
			items.find((n: any) => n.props['data-vssaros-agent-item'] === 'vssaros-dev-expert').props.onClick();
			assert.deepStrictEqual(switches, [], '选 agent 不得 switchPreset');
			// 搜索过滤（面板内搜索框是自绘面板相对官方原语的主要收益）
			const box = findAll(panel, 'placeholder')[0] as any;
			box.props.onChange({ target: { value: 'VsSaros' } });
			const filtered = findAll(h.render(1, { sessionId: 's-a' }), 'data-vssaros-agent-item');
			assert.deepStrictEqual(filtered.map((n: any) => n.props['data-vssaros-agent-item']), ['vssaros-dev-expert']);
			// 空态文案同口径（也说 Agent）：搜不中时给"没有匹配的 Agent"
			box.props.onChange({ target: { value: 'zzz-nope' } });
			const none = h.render(1, { sessionId: 's-a' }) as any;
			assert.ok(JSON.stringify(none.children).includes('没有匹配的 Agent'), '空态文案必须说 Agent');
		});

		test('底部动作：打开 Agent 商城 / 管理 Agent → 都走宿主桥命令（页面开不了编辑器）', async () => {
			const contributions: any[] = [];
			const opened: string[] = [];
			const state: Record<string, any> = { sessionId: 's-a' };
			const h = loadChunk(chunk, ctxWith(contributions, [], 'vssaros-dev-expert', opened), state);
			state.agentsPanelStore.setOpen(true);
			h.render(1, { sessionId: 's-a' });                             // 面板首帧（触发 roster 加载）
			await new Promise(r => setTimeout(r, 0));
			const panel = h.render(1, { sessionId: 's-a' });
			const actions = findAll(panel, 'data-vssaros-agents-action') as any[];
			assert.deepStrictEqual(actions.map((n: any) => n.props['data-vssaros-agents-action']), ['shop', 'manage']);
			actions[0].props.onClick();
			actions[1].props.onClick();
			assert.deepStrictEqual(opened, ['market', 'roster'], '两个动作必须分别调 openAgentMarket / openAgentRoster');
		});

		test('纯逻辑：分组判定（vssaros- 前缀 → 我的；内置 4 个 → 内置）/ 当前 preset / 过滤', () => {
			const t = loadChunk(chunk, ctxWith([], [], 'standard'), {}).exports.__test;
			assert.strictEqual(t.sourceOf({ id: 'standard' }), 'builtin');
			assert.strictEqual(t.sourceOf({ id: 'cordis' }), 'builtin');
			assert.strictEqual(t.sourceOf({ id: 'vssaros-dev-expert' }), 'mine');
			assert.deepStrictEqual(t.BUILTIN_PRESETS, ['standard', 'ptc', 'minimal', 'cordis']);
			assert.strictEqual(t.currentPreset({ projectionValues: { agentPreset: 'ptc' } }), 'ptc');
			assert.strictEqual(t.currentPreset({}), undefined);
			assert.strictEqual(t.matches({ id: 'a', name: 'PPT专家' }, 'ppt'), true);
			assert.strictEqual(t.matches({ id: 'a', name: 'PPT专家' }, 'zzz'), false);
			assert.strictEqual(t.matches({ id: 'a' }, ''), true, '空查询不过滤');
			// store：订阅式开合（触发菜单的 pick 与浮层之间就靠它）
			const store = t.createStore();
			let hits = 0;
			const off = store.subscribe(() => { hits++; });
			store.setOpen(true);
			store.setOpen(true);   // 同值不重复通知
			assert.strictEqual(store.isOpen(), true);
			assert.strictEqual(hits, 1);
			off();
			store.setOpen(false);
			assert.strictEqual(hits, 1, '退订后不再通知');
		});
	});

	suite('菜单视口适配与互斥（WebContentsView 裁切）', () => {
		const entry = loadEntryExports().__test;

		test('fitMenuSize：留边计算，且**永不超出视口**（聊天框很窄时以视口为准）', () => {
			assert.deepStrictEqual(entry.fitMenuSize({ width: 300, height: 200 }),
				{ overflowY: 'auto', overflowX: 'hidden', maxWidth: '276px', minWidth: '220px', maxHeight: '128px' });
			// 退化：视口比"留边后的下限"还小 ⇒ 夹到视口本身（宁贴边不溢出 ⇒ 不会被裁）；
			// minWidth 必须一起降到视口，否则窄框里 min > max 会让菜单反而被裁。
			assert.deepStrictEqual(entry.fitMenuSize({ width: 90, height: 50 }),
				{ overflowY: 'auto', overflowX: 'hidden', maxWidth: '90px', minWidth: '90px', maxHeight: '50px' });
			// 拿不到视口（非浏览器环境）⇒ 不下尺寸限制，只给滚动
			assert.deepStrictEqual(entry.fitMenuSize(null), { overflowY: 'auto', overflowX: 'hidden' });
			assert.ok(parseInt(entry.fitMenuSize({ width: 1000, height: 800 }).maxWidth) < 1000, '正常情况留边');
		});

		test('★★ fitMenuSize 的**锚点**口径：向下按"到视口底部的距离"、向上按"到顶部的距离"', () => {
			// 2026-10-16 用户报障：「下拉框显示不全…无法操作下面的按钮」。
			// 病根：只按"整页高 − 72"算 ⇒ 菜单锚点在页面中部时，算出的高度**大于**锚点到底部的距离
			// ⇒ 下半截落到视口外，而菜单自身又是滚动容器 ⇒ 既看不到也滚不到 ✗。
			// ⚠ 这条必须钉**绝对期望值**（不是"两次调用相等"这类会恒真的比较 ✓）：
			//   向下 = 视口高 − 锚点底边 − 间隙4 − 留边12；向上 = 锚点顶边 − 间隙4 − 留边12。
			assert.strictEqual(entry.fitMenuSize({ width: 1000, height: 800 }, { bottom: 500 }).maxHeight, '284px',
				'向下展开：800 − 500 − 4 − 12 = 284（锚点以下的可用空间 ✓）');
			assert.strictEqual(entry.fitMenuSize({ width: 1000, height: 800 }, { up: true, top: 600 }).maxHeight, '584px',
				'向上展开：600 − 4 − 12 = 584（锚点以上的可用空间 ✓）');
			// 锚点贴近底部 ⇒ 夹到 96 的下限（贴着视口走，与 maxWidth 同口径 ✓）；绝不超出视口
			assert.strictEqual(entry.fitMenuSize({ width: 1000, height: 800 }, { bottom: 790 }).maxHeight, '96px');
			assert.ok(parseInt(entry.fitMenuSize({ width: 1000, height: 800 }, { bottom: 100 }).maxHeight) <= 800,
				'任何锚点下都不得超出视口（超了就会被 WebContentsView 裁掉 ✓）');
			// 不给锚点（老调用点 / 拿不到 rect）⇒ 与从前**逐字相同**（整页 − 72）
			assert.strictEqual(entry.fitMenuSize({ width: 1000, height: 800 }).maxHeight,
				entry.fitMenuSize({ width: 1000, height: 800 }, null).maxHeight, '不传锚点 = 既有口径 ✓');
		});

		test('★ 菜单有最小宽度（否则被 `width:100%` 条目挤成每行 1–2 个字）', () => {
			assert.ok(parseInt(entry.fitMenuSize({ width: 900, height: 600 }).minWidth) >= 200,
				'正常视口下最小宽度必须够放一个菜单条目');
			assert.ok(parseInt(entry.fitMenuSize({ width: 260, height: 600 }).minWidth) <= 260,
				'最小宽度不得大于视口（否则窄框里仍被 WebContentsView 裁掉）');
		});

		test('createMenuCoordinator：开新菜单关掉其它；注销后不再被关', () => {
			const menus = entry.createMenuCoordinator();
			const closed: string[] = [];
			menus.register('a', () => closed.push('a'));
			menus.register('b', () => closed.push('b'));
			assert.strictEqual(menus.openedCount(), 2);
			menus.closeOthers('b');
			assert.deepStrictEqual(closed, ['a'], '只关别人，不关自己');
			assert.strictEqual(menus.openedCount(), 2, 'closeOthers 只负责"关"，注销由调用方做');
			menus.register('a', null);
			assert.strictEqual(menus.openedCount(), 1, '传 null ⇒ 注销');
			menus.closeOthers('b');
			assert.deepStrictEqual(closed, ['a'], '已注销的菜单不会再被关');
		});

		test('chunk 把 fitMenu 结果并进菜单 style，并在打开时登记互斥', () => {
			const closedOthers: string[] = [];
			const h = loadChunk(`${LIB}/client.workspace.js`, {
				...{
					get: (name: string) => (name === 'workspaces' ? { list: { getSnapshot: () => WS, subscribe: () => () => undefined } } : undefined),
					uiWorkspace: { openWorkspace: () => Promise.resolve() },
				},
				__shell: {
					fitMenu: () => ({ maxWidth: '123px', maxHeight: '45px', overflowY: 'auto' }),
					menus: { closeOthers: (id: string) => closedOthers.push(id), register: () => () => undefined },
				},
			}, {});
			findByAttr(h.render(0, { sessionId: 's-a' }), 'data-vssaros-context-chip').props.onClick();
			const menu = findAll(h.render(0, { sessionId: 's-a' }), 'role').find((n: any) => n.props.role === 'menu');
			assert.ok(menu, '菜单必须渲染');
			assert.strictEqual(menu.props.style.maxWidth, '123px', '菜单宽度必须夹到视口（否则被 WebContentsView 裁掉）');
			assert.strictEqual(menu.props.style.maxHeight, '45px');
			assert.strictEqual(menu.props.style.overflowY, 'auto');
			// ★ 2026-10-19（用户报「工作区下拉框弹出 UI 层级错误」）：定位从 absolute 改成 **fixed**。
			//   病根：`position: absolute` + `left: 0` 挂在 chip 的 relative 容器里，`zIndex: 1000` 只在
			//   **该层叠上下文内**比较 —— dsh header 自己是带 z-index 的定位容器，页面里的浮层/侧栏
			//   完全压在它上面 ⇒ 菜单被盖住一半（同一时期另一处症状是 layer 主题色半透明导致"透底"）。
			//   ⇒ 契约变了：**必须 fixed**，水平坐标由 `headerMenuBox()` 按锚点实算并夹在视口内；
			//   没有锚点（单测无 DOM / 未挂载）时**不写死 left**（猜 0 坐标 = 菜单跑到左上角 ✗）。
			assert.strictEqual(menu.props.style.position, 'fixed',
				'工作区菜单必须 position: fixed（absolute + zIndex 会被祖先层叠上下文压住）');
			assert.strictEqual(menu.props.style.right, undefined, '不得写 right（那正是向左溢出的原因）');
			assert.strictEqual(menu.props.style.left, undefined,
				'无锚点时不许写死 left（坐标必须来自 headerMenuBox 的实算结果）');
			// 源码级契约：实算函数存在，且确实做了视口夹取（否则"向右展开"就没保证）
			const wsCode = read(`${LIB}/client.workspace.js`);
			assert.match(wsCode, /function headerMenuBox\(ref\) \{[\s\S]{0,900}?Math\.min\(r\.left, vw - panelW - 8\)/,
				'headerMenuBox 必须把菜单左边夹在视口内（vw - panelW - 8）');
			// ★ 2026-10-15：菜单互斥的 id 就是合并入口自己（`MENU_ID = "vssaros-context-entry"`，
			//   client.workspace.js L167/L261）—— 旧断言还认合并前的 'vssaros-workspace' ✗。
			assert.deepStrictEqual(closedOthers, ['vssaros-context-entry'], '打开前必须关掉其它菜单（菜单 id = 合并入口 ✓）');
		});

		test('★ 我们不再自绘 preset 菜单（hero 那枚已交回官方 `AgentPresetSeat`）', () => {
			// 2026-10-11：自绘菜单写 `right: 0` ⇒ 从 hero chip 向左展开、越过聊天视图左边缘被裁（截图只剩尾巴 ✗），
			//   当时靠"必须 left: 0"这条源码契约钉住。
			// ★ 2026-10-21 第四轮：这一格**由我们接管**（官方 seat 会把 agent 一并列出来 ✗）⇒ 展开方向
			//   与视口夹取仍由我们负责 ⇒ 这条源码契约**继续有效** ✓。
			const presetCode2 = read(`${LIB}/client.preset.js`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
			// ★ 2026-10-28 / 11-19 口径：菜单改为 `position: fixed` + `menuPositionStyle(box, fit)` 夹视口；
			//   旧「absolute + left:0」会盖掉 fixed 的视口坐标（菜单飞到最左缘）⇒ 现在是缺陷，不是契约 ✓
			assert.ok(/position: "fixed"/.test(presetCode2), '模式菜单必须 position: fixed（absolute 会被祖先层叠上下文压住 ✗）');
			assert.ok(/menuPositionStyle\(box, fitMenu\(/.test(presetCode2),
				'位置必须由 menuPositionStyle 用锚点矩形夹视口（不许写死 left:0 ✗）');
			assert.ok(!/position: "absolute", top: "100%", left: 0/.test(presetCode2),
				'旧的 absolute + left:0 写法不许回来 ✗');
		});

		test('★ 官方 preset 菜单就是纯条目列表（我们不再自绘 ⇒ 无需再管形态）', () => {
			// 官方那个 preset 菜单（AgentPresetSeat 的 Menu）就是**纯条目**：名称 + 一行描述。
			// ★ 2026-10-21 第四轮：hero 模式槽**由我们接管**（官方 seat 的菜单 = roster 全量 ⇒ agent 必然
			//   与模式并排 ⇒ 违背「agent 不作为 preset 呈现」）⇒ 但切换必须走**官方 remote API**。
			const presetCode = read(`${LIB}/client.preset.js`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
			assert.ok(/remote\.agentPresets\.select/.test(presetCode),
				'模式切换必须走官方 remote API（ctx.remote.agentPresets.select）—— 依赖宿主桥会在无桥环境点了没反应 ✗');
			assert.ok(!/bridge\.switchPreset/.test(presetCode),
				'不得再走宿主页面桥 switchPreset（无桥环境点了没反应 ✗）');
			assert.ok(!/createElement\(worktreeChip/.test(presetCode), 'hero 装配里不许再渲染 worktree chip ✗');
		});

		test('★ 源码契约：菜单夹视口时**必须交出锚点**（只按整页高算 ⇒ 面板底部溢出且滚不到）', () => {
			// 2026-10-16 用户报障：「下拉框显示不全，当有大量工作区时，无法操作下面的按钮」。
			// 根因：`fitMenuSize` 从前只按"**整页高 − 72**"算，而菜单锚点在页面中部（聊天 header / 输入框）
			// ⇒ 算出来的高度大于"锚点到视口底部"的距离 ⇒ 下半截（含「＋ 添加工作区…」）落到视口外；
			// 而面板自身又是滚动容器（`overflowY:auto`）⇒ 那一截**既看不到也滚不到** ✗（截图实证）。
			// ⇒ 向下展开的菜单必须把**触发器矩形**交出去（`shell.fitMenu(<rect>)`）——
			//   本断言是它的永久守卫（删掉参数即红 ✓）。
			for (const rel of ['client.workspace.js', 'client.sessions.js', 'client.preset.js', 'client.settings.js']) {
				const code = read(`${LIB}/${rel}`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
				// 两种合法形态都接受：① 宿主给的 `shell.fitMenu ? shell.fitMenu(x) : {}`（有桥环境）
				//   ② 我们自带的兜底 `fitMenu(rect)`（**无桥环境**，dsh desktop / dsh 全窗 ⇒ 必须能夹视口 ✓）
				const handsAnchor = /fitMenu\([\s\S]{0,200}?getBoundingClientRect\(\)/.test(code)
					|| /shell\.fitMenu \? shell\.fitMenu\(.+\) : \{\}/.test(code);
				assert.ok(handsAnchor,
					`${rel} 必须把**锚点矩形**交给 fitMenu（只按整页高算 ⇒ 面板底部溢出、按钮点不到 ✗）`);
				// ⚠ **负向**那一半同样必须钉住：上面那条只看"文件里至少有一处交了锚点" ⇒
				//   一个文件里两处菜单、只改一处也能过（反向突变 M1 就是这么假绿的 ✗）⇒ 一律不许留裸调用。
				assert.ok(!/fitMenu\(\s*\)/.test(code),
					`${rel} 里**不许**有"不交锚点"的 fitMenu 调用（同一文件另一处漏了照样会溢出 ✗）`);
				assert.ok(code.includes('getBoundingClientRect()'),
					`${rel} 交出去的必须是**真实 rect**（读触发器自己的 ✓；不许拿 0 坐标硬凑）`);
				assert.ok(code.includes('shell.menus.closeOthers('), `${rel} 打开菜单时必须登记互斥`);
			}
			// 向上展开的那两个（`bottom:100%`）："整页 − 72"这个口径**对它们不成立**（锚点靠近页面底部、
			// 菜单往上长）⇒ 必须**自带确定上限**，且排在 fitMenu **之后**（从前写在前 ⇒ 被 fit 顶掉，
			// 等于白写 ✗ —— 2026-10-16 一并修）。
			for (const rel of ['client.agents.js', 'client.persona.js']) {
				const code = read(`${LIB}/${rel}`).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
				assert.ok(code.includes('shell.fitMenu ? shell.fitMenu() : {}, { maxHeight:')
					|| code.includes('shell.fitMenu(), { maxHeight:'),
					`${rel} 向上展开 ⇒ 必须自带确定上限，且排在 fitMenu **之后**（被 fit 顶掉就等于没写 ✗）`);
			}
		});
	});

	suite('④ 隐藏 dsh 头部的会话标题（皮肤层）', () => {
		test('★ 面包屑 nav 被隐藏，且锚点是标题行唯一稳定的 data 钩子', () => {
			const skin = read(`${LIB}/client.skin.js`);
			assert.ok(
				/div:has\(> \[data-conversation-header-corner\]\) > div > nav\s*\{\s*display: none !important;/.test(skin),
				'皮肤层必须有"隐藏面包屑 nav"的规则（[data-conversation-header-corner] 是标题行里唯一的稳定 data 钩子）');
			assert.ok(!/ConversationRoot_module_css|_crumbs\b/.test(skin),
				'不得依赖 hash 化类名（dsh 改版会静默失效）—— 与皮肤层既有约定一致');
			assert.ok(skin.includes('> div > nav'),
				'必须收窄到 titleCluster > nav（保留同行里的动作位/工具位，别把别的 nav 一起藏了）');
		});

		test('★ 皮肤层必须保持"不改写官方已有节点形状"（用户/助手/过程/工具四类都无边框）', () => {
			// 2026-10-12 用户要求（对照官方截图）：**LLM 的回复不应有边框**。
			// 原规则是 2026-10-10 "批次①对齐原生"加的：
			//   `[data-chat-flow-kind="assistant-step"]{border:1px solid …!important;border-radius:10px 10px 10px 4px!important}`
			// 它把回复套成通栏描边卡片（实测截图就是这个框）⇒ 已删除。这条守卫防止再被加回来。
			// 同一个教训此前在**用户气泡**上已发生过一次（2026-10-10 撤掉对面 `data-chat-flow-kind="user"`
			// 的 background/border 覆写），所以这里把两类**消息本体**一起钉住。
			const code = read(`${LIB}/client.skin.js`)
				.replace(/\/\*[\s\S]*?\*\//g, '')   // 注释里就写着这两条被撤掉的规则，不剥会把守卫误判成违反 ✗
				.replace(/\/\/[^\n]*/g, '');
			assert.ok(!/assistant-step[\s\S]{0,60}border/.test(code),
				'助手消息（assistant-step）不得再有 border（用户 2026-10-12 对照官方截图要求去掉）');
			assert.ok(!/chat-flow-kind=\\?"user\\?"\][^}]{0,120}(background|border)/.test(code),
				'用户气泡同样不得被覆写（2026-10-10 已撤掉：官方那只右对齐紧凑气泡保持原样）');
			// ★ 2026-10-12 追加（用户"进行"）：过程组 / 工具卡也一并回到官方形状（无边框）。
			// 四类官方已有节点（user / assistant-step / turn-process / tool-call）现在**同一原则**：
			// 本层只读不改形状 ⇒ 官方改版时不会出现"我们和它对冲"。
			assert.ok(!/turn-process[\s\S]{0,80}border/.test(code), '过程组不得再有左边线（回归官方形状）');
			assert.ok(!/tool-call[\s\S]{0,80}border/.test(code), '工具卡不得再有描边（回归官方形状）');
			// 但"官方没有的层次"仍归本层 —— 别连着"不要边框"把增量一起删掉：
			assert.ok(/data-approval-key\]\{[^}]*border-left/.test(code), '审批卡的警示左边线仍归本层（官方没有这层）');
		});
	});

	suite('页面桥新命令（openSession / newChat）', () => {
		test('validatePageCommand：接受合法形状、拒绝越界/怪异值', () => {
			assert.deepStrictEqual(validatePageCommand({ method: 'newChat' }), { method: 'newChat' });
			assert.deepStrictEqual(validatePageCommand({ method: 'openSession', sessionId: 'vssaros-chat-x' }),
				{ method: 'openSession', sessionId: 'vssaros-chat-x' });
			assert.deepStrictEqual(validatePageCommand({ method: 'openSession', sessionId: 's-1', agentPreset: 'ptc' }),
				{ method: 'openSession', sessionId: 's-1', agentPreset: 'ptc' });
			// ★ 2026-10-19（用户报「双击会话 item 后打不开对应的聊天框」）：`cwd` 是**可选**的新字段
			//   —— 宿主拿它先 `session.start` 幂等接管历史会话（否则换绑后页面永远停在「正在打开会话…」）。
			assert.deepStrictEqual(validatePageCommand({ method: 'openSession', sessionId: 's-1', cwd: 'G:\\SarosWorkspace\\proj' }),
				{ method: 'openSession', sessionId: 's-1', cwd: 'G:\\SarosWorkspace\\proj' });
			assert.deepStrictEqual(validatePageCommand({ method: 'openSession', sessionId: 's-1', cwd: '/home/u/proj' }),
				{ method: 'openSession', sessionId: 's-1', cwd: '/home/u/proj' });
			for (const bad of [
				{ method: 'openSession' },
				{ method: 'openSession', sessionId: '' },
				{ method: 'openSession', sessionId: '../evil' },
				{ method: 'openSession', sessionId: 'a'.repeat(201) },
				{ method: 'openSession', sessionId: 'ok', agentPreset: 'a b' },
				{ method: 'openSession', sessionId: 'ok', agentPreset: 42 },
				// cwd：只收**绝对路径**形状（相对路径 / URI / 带控制字符一律拒）
				{ method: 'openSession', sessionId: 'ok', cwd: 'relative/proj' },
				{ method: 'openSession', sessionId: 'ok', cwd: 'file:///tmp/x' },
				{ method: 'openSession', sessionId: 'ok', cwd: 'G:\\x\u0000y' },
				{ method: 'openSession', sessionId: 'ok', cwd: 42 },
			]) {
				assert.strictEqual(validatePageCommand(bad), undefined, JSON.stringify(bad));
			}
			// ★ 2026-10-19（桥 13 → 14）：`renameSession`（会话历史页右键重命名）。
			//   title 是**用户输入** ⇒ 去首尾空白后仍非空、上限 120、拒控制字符；cwd/preset 与 openSession 同源。
			assert.deepStrictEqual(validatePageCommand({ method: 'renameSession', sessionId: 's-1', title: '  新名字  ' }),
				{ method: 'renameSession', sessionId: 's-1', title: '新名字' });
			assert.deepStrictEqual(validatePageCommand({ method: 'renameSession', sessionId: 's-1', title: '名字', cwd: '/w/proj', agentPreset: 'ptc' }),
				{ method: 'renameSession', sessionId: 's-1', title: '名字', cwd: '/w/proj', agentPreset: 'ptc' });
			for (const bad of [
				{ method: 'renameSession', sessionId: 's-1' },
				{ method: 'renameSession', sessionId: 's-1', title: '   ' },
				{ method: 'renameSession', sessionId: 's-1', title: 42 },
				{ method: 'renameSession', sessionId: 's-1', title: 'a'.repeat(121) },
				{ method: 'renameSession', sessionId: 's-1', title: 'a\u0000b' },
				{ method: 'renameSession', sessionId: '', title: 'x' },
				{ method: 'renameSession', sessionId: 's-1', title: 'x', cwd: 'relative' },
			]) {
				assert.strictEqual(validatePageCommand(bad), undefined, JSON.stringify(bad));
			}
			// ★ 2026-10-15（计划审阅进 IDE）：openMarkdown —— 内存态 markdown 的桥命令。
			//   页面是外部输入面 ⇒ text 必须非空 string + 上限；title 超形就丢（不为标题拒整份 ✗）。
			assert.deepStrictEqual(validatePageCommand({ method: 'openMarkdown', text: '# 计划\n内容' }),
				{ method: 'openMarkdown', text: '# 计划\n内容', title: undefined });
			assert.deepStrictEqual(validatePageCommand({ method: 'openMarkdown', text: 'x', title: 't' }),
				{ method: 'openMarkdown', text: 'x', title: 't' });
			for (const bad of [
				{ method: 'openMarkdown' },
				{ method: 'openMarkdown', text: '' },
				{ method: 'openMarkdown', text: 42 },
				{ method: 'openMarkdown', text: 'x'.repeat(513 * 1024) },
			]) {
				assert.strictEqual(validatePageCommand(bad), undefined, JSON.stringify(bad).slice(0, 60));
			}
		});

		test('preload 暴露 openSession/newChat（页面侧才能调）', () => {
			const preload = read(PRELOAD_REL);
			assert.ok(preload.includes("method: 'openSession'"), 'preload 必须暴露 openSession');
			assert.ok(preload.includes("method: 'newChat'"), 'preload 必须暴露 newChat');
			assert.ok(preload.includes("method: 'openMarkdown'"), 'preload 必须暴露 openMarkdown（计划审阅投编辑器 ✓，2026-10-15）');
		});

		test('★★ 在终端打开：先把 panel 展开（终端就落在编辑区下方的 panel）+ 失败保底不静默', () => {
		// 2026-10-13 用户三次纠正后定稿：终端**该落在文件编辑器区域下方的 panel** ✓。
		// **2026-10-14 第二次修正（有运行日志实证）**：判"面板能不能看见"**不许**用
		// `isVisible(Parts.PANEL_PART)` ✗ —— 它读 `PANEL_HIDDEN` 运行时状态（`layout.ts:1359-1360`），
		// 而 agents 布局隐藏 panel 只用 inline `display:none`（`agentLayoutWorkbench.ts:859-860`）⇒
		// 该状态从未置位 ⇒ **恒为 true** ⇒ 上一版的 `if (!before)` 永不触发（日志：`panel=已可见 location=panel`，
		// 用户连点两次 ⇒ `instanceId=1`、`2` 两个**看不见的终端** ✗✗）。
		const host = read('src/vs/sessions/contrib/dshHarness/electron-browser/dshHarness.contribution.ts');
		// ⚠ 只禁"**用 isVisible 当可见性判据**"这个用法（老写法 `const before = …isVisible(…)` ✗）；
		//   `isVisible` 仍可以出现在"对齐状态"的兜底里（那里要的就是状态本身 ✓）。
		assert.ok(!host.includes('const before = this._layoutService.isVisible(Parts.PANEL_PART);'),
			'不许用 `isVisible(PANEL_PART)` 判面板可见性 ✗ —— 本布局下它**恒为 true**（状态从未置位，2026-10-14 日志实证）');
		assert.match(host, /getContainer\(mainWindow, Parts\.PANEL_PART\)/,
			'必须按 **DOM 真相**判（拿 panel 元素看 display / offsetHeight ✓）');
		assert.match(host, /el\.style\.display !== 'none' && el\.offsetHeight > 0/,
			'DOM 判据要同时认 inline `display:none` 与零高度 ✓（两者都 = 用户看不见）');
		assert.match(host, /document\.dispatchEvent\(new CustomEvent\('agent-studio:toggle-panel'\)\)/,
			'展开 panel 的唯一公开入口 = 标题栏那个按钮用的 DOM 事件（两个布局各有监听器，补齐了"可见性 + 高度 + 打开容器 + 清 display" ✓）');
		// ⚠ 那个事件是**切换**语义：状态与 DOM 不一致时第一次会走"隐藏"分支 ⇒ 必须**收敛**（最多两次，每次复核）
		assert.match(host, /for \(let attempt = 0; !panelShown && attempt < 2; attempt\+\+\)/,
			'必须收敛式派发（最多两次）—— 只派发一次在"状态谎报可见"时落到隐藏分支 ⇒ 面板不出 ✗✗');
		assert.match(host, /await firePanelToggle\(attempt > 0\)/,
			'第 2 轮要带"先由我们自己对齐状态"的兜底（布局侧回归时本路径仍能自愈 ✓）');
		assert.match(host, /if \(this\._layoutService\.isVisible\(Parts\.PANEL_PART\)\) \{[\s\S]{0,200}?setPartHidden\(true, Parts\.PANEL_PART\)/,
			'兜底对齐要在状态"谎报可见"时把它置为隐藏（否则那条切换事件永远走隐藏分支 ✗）');
		const fireAt = host.indexOf("agent-studio:toggle-panel'");
		const locAt = host.indexOf('const location = panelShown ?');
		assert.ok(locAt > fireAt,
			'位置要在**展开尝试之后**再定（先判后展开 ⇒ 读到旧状态，仍会误退到编辑区 ✗）');
		assert.match(host, /const location = panelShown \? TerminalLocation\.Panel : TerminalLocation\.Editor;/,
			'默认位置必须是 Panel（= 用户要的"编辑区下方" ✓）；只有面板**真的出不来**才退到编辑区');
		assert.ok(!/setPartHidden\(false, Parts\.PANEL_PART\)/.test(host),
			'展开**不许**用 `setPartHidden` ✗ —— 标准 Layout 那条路径不恢复高度/不打开容器 ⇒ "网格可见但高度 0"，正是真机症状 ✓');
		assert.match(host, /createTerminal\(\{\s*location,/, '创建终端要把 location 传下去（算了不用 = 白改 ✗）');
		assert.match(host, /if \(panelShown\) \{[\s\S]{0,400}?workbench\.action\.terminal\.focus/,
			'面板路径下要把焦点落到新终端（编辑区那份由创建动作自己打开 ✓）');
		assert.match(host, /打开终端失败：\{0\}（命令已复制到剪贴板/,
			'真失败必须给用户可行动作（剪贴板 + 提示），不许"点了没反应" ✗');
		// 聊天宿主那条 if/else-if 链的兜底：未处理的方法必须留痕（否则又是"零日志只能猜" ✗）
		const chat = read('src/vs/sessions/contrib/dshHarness/electron-browser/dshChatInstanceHost.ts');
		assert.match(chat, /chat page command not handled by this host/,
			'链尾兜底必须留痕 —— 贡献点没加载时未处理的命令会静默消失 ✗');
	});

	test('★★ 看改动：diff 必须开在**文件编辑区**（不许落进点击时所在的聊天列）', () => {
		// 2026-10-14 用户要求「在文件编辑器窗口中显示 diff editor pane」。
		// 病根：扩展的 `openUncommittedDiff` 用 `vscode.diff` ⇒ 落**当前活动分组**，而用户是在聊天列
		// 里点的按钮 ⇒ diff 被开进那条窄的聊天列（真机截图：代码被换行挤成一列 ✗✗）。
		// 修法 = 分工：扩展新命令只**算**两条资源 URI（字符串 ✓ 可跨宿主边界 ✓），工作台显式落
		// `mainPart.activeGroup`（与本文件 `_open()`、「查看文件」跳转同一口径 ✓）。
		const host = read('src/vs/sessions/contrib/dshHarness/electron-browser/dshHarness.contribution.ts');
		assert.match(host, /agentStudio\.getUncommittedDiff/,
			'必须走"扩展只算 URI"的新命令（否则只能落活动分组 ⇒ 开进聊天列 ✗）');
		assert.match(host, /original: \{ resource: URI\.parse\(found\.original\) \}[\s\S]{0,200}?modified: \{ resource: URI\.parse\(found\.modified\) \}/,
			'diff 两侧要用扩展返回的 URI 字符串（`URI.parse` ✓，不许自己拼 file:// ✗）');
		assert.match(host, /\}, this\._editorGroups\.mainPart\.activeGroup\);/,
			'diff 必须显式开在**文件编辑区**（`mainPart.activeGroup`）—— 不指定分组就会开进聊天列 ✗✗');
		assert.match(host, /agentStudio\.openUncommittedDiff/,
			'旧命令要留作兜底（扩展产物没重编译时至少开得出来 ✓）');
		assert.match(host, /page showUncommittedDiff: .*⇒ /,
			'这条链路从前零日志 ✗ ⇒ 必须留痕（否则"点了没反应"又只能猜 ✓）');
		// 扩展侧：新命令存在 + 返回的是可跨边界的字符串（不是 vscode.Uri 对象 ✗）
		const ext = read('extensions/agent-studio/src/extension.ts');
		assert.match(ext, /registerCommand\('agentStudio\.getUncommittedDiff'/,
			'扩展必须注册 `agentStudio.getUncommittedDiff`（删了它 ⇒ 工作台那条新路径永远 catch ✗）');
		assert.match(ext, /original: change\.originalUri\.toString\(\)[\s\S]{0,200}?modified: change\.uri\.toString\(\)/,
			'必须返回 `toString()` 字符串 —— 返回 `vscode.Uri` 对象跨扩展宿主边界不可靠 ✗');
		assert.match(ext, /vscode\.Uri\.parse\(found\.original\)/,
			'旧命令仍要自己开一次 diff（它内部只能落活动分组，注释里已写明这条限制 ✓）');
	});

	test('★ Agents 入口命令：形状校验 + preload 暴露 + 宿主消费（源码契约）', () => {
			assert.deepStrictEqual(validatePageCommand({ method: 'openAgentMarket' }), { method: 'openAgentMarket' });
			assert.deepStrictEqual(validatePageCommand({ method: 'openAgentRoster' }), { method: 'openAgentRoster' });
			assert.strictEqual(validatePageCommand({ method: 'openAgentMkt' }), undefined, '拼错的 method 必须被拒');
			const preload = read(PRELOAD_REL);
			assert.ok(preload.includes("method: 'openAgentMarket'"), 'preload 必须暴露 openAgentMarket');
			assert.ok(preload.includes("method: 'openAgentRoster'"), 'preload 必须暴露 openAgentRoster');
			// 宿主消费：商城 = 既有编辑器页命令；花名册 = 原生 Agent 列表视图（带资源管理页回落）。
			const host = read('src/vs/sessions/contrib/dshHarness/electron-browser/dshHarness.contribution.ts');
			assert.ok(host.includes("executeCommand('agentStudio.openMarket')"), '商城必须走既有命令 agentStudio.openMarket');
			assert.ok(host.includes("executeCommand('agentStudio.presetAgent.focus')"), '花名册优先显原生 Agent 列表视图');
			assert.ok(host.includes("executeCommand('agentStudio.openResourceManager')"), '列表视图不存在时回落资源管理页');
		});

		test('两个新 chunk 都在入口的 PART_CHUNKS 里（否则根本不装载）', () => {
			const entry = read(ENTRY_REL);
			assert.ok(entry.includes('./client.workspace.js'), 'PART_CHUNKS 缺少 workspace chunk');
			assert.ok(entry.includes('./client.sessions.js'), 'PART_CHUNKS 缺少 sessions chunk');
		});
	});

	/**
	 * 装载门（新会话首屏）。
	 *
	 * 2026-10-17 用户报"与 mockup 不一致"：**hero 屏**（还没选工作区 ⇒ 宿主创建视图时 `cwdAtBind` 为空 ⇒
	 * `--vssaros-dsh-session=` 里没有会话 id ⇒ `window.vssarosDsh.sessionId` 是空串）看到的是
	 * **官方那条英文扁平根列表** + 「Add workspace…」。真因：入口 apply 的门写成
	 * `if (!bridge || bridge.surface !== 'chat' || !bridge.sessionId) return;` ⇒ 新会话首屏
	 * **一个皮肤部件都不装** ⇒ 没人去顶掉官方 `conversation.hero.workspace` 浮层。
	 *
	 * 守卫口径：空白会话必须装"不依赖会话"的部件（工作区面板是必须的），且**不能**装那些
	 * 要吃会话事实的（sessions/agents/… 等真会话 id 到齐再补装）。
	 */
	suite('chat-surface 装载门（新会话首屏也要装工作区面板）', () => {
		const WS_PART = './client.workspace.js';
		const SESSION_DEPENDENT = './client.sessions.js';

		/** 跑一遍入口 apply，返回被 `require.async` 请求的 chunk 清单。 */
		const runApply = async (bridge: Record<string, unknown>): Promise<string[]> => {
			let definition: any;
			const requested: string[] = [];
			const pageHandlers: Record<string, (() => void)[]> = {};
			const windowStub: any = {
				__ModuleLoader__: { load: (d: any) => { definition = d; } },
				vssarosDsh: bridge,
				addEventListener: (name: string, fn: () => void) => { (pageHandlers[name] = pageHandlers[name] || []).push(fn); },
				innerWidth: 420, innerHeight: 760,
			};
			const docHandlers: Record<string, ((e: unknown) => void)[]> = {};
			const docStub: any = {
				body: { dataset: {} as Record<string, string> },
				addEventListener: (name: string, fn: (e: unknown) => void) => { (docHandlers[name] = docHandlers[name] || []).push(fn); },
				removeEventListener: () => undefined,
				dispatchEvent: () => true,
				querySelector: () => null,
			};
			const anyGlobal = globalThis as any;
			const prevDoc = anyGlobal.document;
			anyGlobal.document = docStub;
			try {
				new Function('window', read(ENTRY_REL))(windowStub);
				const asyncRequire: any = () => { throw new Error('client.js 不应 require 任何模块'); };
				asyncRequire.async = (file: string) => { requested.push(file); return Promise.resolve({ install: () => undefined }); };
				const entry = definition.factory(asyncRequire);
				entry.apply({
					get: () => undefined,
					uiWorkspace: { openSession: () => Promise.resolve(), openWorkspace: () => Promise.resolve() },
				});
				// PART_CHUNKS 是并行 `require.async` + Promise.all ⇒ 冲几轮微任务让请求都发出来。
				for (let i = 0; i < 6; i++) { await Promise.resolve(); }
			} finally {
				// apply 里那个 500ms 轮询会吊住事件循环 ⇒ 走它自己的 pagehide 收尾（= 真实关页路径）。
				for (const fn of pageHandlers.pagehide || []) { fn(); }
				anyGlobal.document = prevDoc;
			}
			return requested;
		};

		test('★ 空白会话（sessionId 为空）⇒ 必须请求工作区面板，且不请求吃会话事实的部件', async () => {
			const requested = await runApply({ surface: 'chat', sessionId: '' });
			assert.ok(requested.includes(WS_PART),
				'新会话首屏必须装工作区面板 —— 否则 hero 上露出的就是官方那条扁平根列表（用户看到的"与 mockup 不一致"）');
			assert.ok(!requested.includes(SESSION_DEPENDENT),
				'没有会话 id 时不该装吃会话事实的部件（等首次重绑补装 ✓）');
			assert.ok(requested.length > 0 && requested.length < 23,
				`空白会话只装少量部件（实际请求 ${requested.length} 个）`);
		});

		test('对照：有会话 id ⇒ 全部部件都请求（装载门不能把正常聊天挡掉）', async () => {
			const requested = await runApply({ surface: 'chat', sessionId: 's-a' });
			assert.ok(requested.includes(WS_PART), '正常聊天当然要装工作区面板');
			assert.ok(requested.includes(SESSION_DEPENDENT), '有会话 id ⇒ 会话列表等部件照旧装');
			assert.ok(requested.length >= 20, `正常聊天应请求全部部件（实际 ${requested.length} 个）`);
		});
	});
});

/**
 * ★ 人格事实的「**先报后绑**」时序（2026-10-19 日志现场）：
 * `WARN [dshHarness] persona fact dropped: chat chat-… 还没有 (agentId, sessionId) 身份（新页签未绑会话）`
 *
 * 现场：新页签的**页面先挂载先上报**，而壳侧身份由 `NativeChatEditorInput.setAgentInfo()` 稍后才填。
 * 旧实现直接**丢弃**这条事实 ⇒ 那条会话在历史侧栏**永远没有人格标记**（`personaBySession` 缺键），
 * 而且什么错都不报 —— 典型的"静默少一个功能" ✗。
 *
 * 修法（不变量）：身份不全 ⇒ **暂存**；等下一次 `_updateVisibility()`（布局 / 可见性 / 工作区同步唯一的
 * 汇合点）补落表。理由：落表键是壳侧的 `agentId::sessionId`（页面只知道 dsh 会话 id）⇒ 身份不全时
 * **不许猜键**，但也**不许丢**（`_input` 就是那个 input 实例、`agentId/sessionId` 是 getter ⇒ 绑定后立刻可读 ✓）。
 */
suite('dshHarness / 人格事实：新页签"先报后绑"必须补落表（不许丢）', () => {
	const HOST = 'src/vs/sessions/contrib/dshHarness/electron-browser/dshChatInstanceHost.ts';

	test('★ 身份不全 ⇒ 暂存（deferred）+ info 留痕；不许再 warn 后丢弃', () => {
		const src = read(HOST);
		assert.ok(src.includes('this._pendingPersonaFact = command;'),
			'身份不全时必须暂存这条事实（丢掉 = 侧栏那一行永远没有人格标记 ✗）');
		// 只钉"丢弃"这一种说法：`persona fact not persisted` 是另一条（存储不可用）的 warn，必须留着 ✓
		assert.ok(!/_log\.warn\([^)]*persona fact dropped/.test(src),
			'不许再用 warn 报"丢弃"（这是新页签的**正常过渡态**，warn 会让人以为坏了 ✗）');
		assert.match(src, /persona fact deferred/, '暂存要留一行可查的痕（info 级）');
	});

	test('★ 补落表走 `_updateVisibility()`，且自己判"身份齐了没"（不猜键）', () => {
		const src = read(HOST);
		assert.match(src, /private _flushPendingPersonaFact\(\): void \{[\s\S]{0,500}?if \(!pending \|\| !this\._input\.agentId \|\| !this\._input\.sessionId\) \{\s*return;/,
			'补落表必须先判身份是否齐了（否则落一个永远匹配不上的键 ✗）');
		assert.match(src, /private _updateVisibility\(\): void \{[\s\S]{0,200}?this\._flushPendingPersonaFact\(\);/,
			'`_updateVisibility()` 必须调它 —— 它是本宿主唯一"一定会被反复调用"的汇合点（挂载/布局/可见性/工作区同步）✓');
		assert.match(src, /this\._pendingPersonaFact = undefined;[^\n]*\n\s*try \{/,
			'有身份时以最新这条为准（先清暂存再落表）');
	});

/**
 * ★ 2026-10-22（真机：页面永远「正在重新连接 Host… 已等待 101 秒」）：
 *   Host 重启会换 token —— 实测 dsh web 的校验：当前 token ⇒ 303 + dsh-auth-* cookie；
 *   **旧 token / 无 token ⇒ 401**。而页面（client.js）里连 401 这个词都没有 ⇒
 *   拿旧 token/cookie 重连被拒后**完全无感知**，只能一直显示"正在重新连接"，点「重试」也只重置退避 ⇒ 死路。
 *
 * 不变量（三条缺一不可）：
 *   ① 必须能**识别 401**（包一层 fetch 观察 status，不改语义）；
 *   ② 状态条必须在"重新连接"**之前**说真话（这不是慢，是 token 失效）；
 *   ③ 「重试」在 401 时必须**真重载**（location.reload）—— 只重置退避对 token 失效无效。
 */
suite('chat-surface / Host 重启后 401 必须被识别（否则永远停在「正在重新连接」）', () => {
	const SRC = 'dsh-plugins/vssaros-chat-surface/lib/client.js';

	test('★ 必须识别 401（观察 fetch 的 status）', () => {
		const src = read(SRC);
		assert.ok(src.includes('__vssarosFetchPatched'), '必须包一层 window.fetch 观察响应状态');
		assert.match(src, /res\.status === 401/, '必须认 401（Host 换 token 后唯一的表现就是它）');
		assert.ok(src.includes('state.authFailed = true'), '401 必须落到 state.authFailed（供状态条与重试使用）');
	});

	test('★ 状态条必须先说 token 失效，再说重新连接', () => {
		const src = read(SRC);
		const authAt = src.indexOf('if (state.authFailed) { return ');
		const retryAt = src.indexOf('if (!rpcReadyEarly()) {');
		assert.ok(authAt > 0, '状态条必须有 401 分支（否则只会说正在重新连接，用户与排查者都被误导）');
		assert.ok(retryAt > 0, '找不到原分支（守卫不能空跑）');
		assert.ok(authAt < retryAt, '401 分支必须**先于**重新连接分支（否则永远走不到）');
	});

	test('★ 「重试」在 401 时必须真重载（只重置退避 = 死路）', () => {
		const src = read(SRC);
		const at = src.indexOf('const retryNow = () => {');
		assert.ok(at > 0, '找不到 retryNow（守卫不能空跑）');
		const body = src.slice(at, src.indexOf('const statusText', at));
		assert.ok(body.includes('state.authFailed'), '重试必须区分 401 情形');
		assert.ok(body.includes('location.reload()'), '401 时重试必须重载页面（重新换 token）');
	});
});

/**
 * ★★ 2026-10-22（用户报「操作工作台过程中，突然切换到了会话页面」）：
 *   会话绑定的轮询把"已打开"判成 **DOM 标记**（`[data-sidebar-right-session="<sid>"]`）——
 *   用户切到**工作台页**（`/x/<module>/`）或**另一条会话**时标记自然不在 DOM ⇒ 循环判定
 *   "我的会话没打开" ⇒ 退避后 `uiWorkspace.openSession(sid)` ⇒ **把人拽回会话页**（而且"永不放弃"，
 *   降频后每 30s 还抢一次 ⇒ 用户感觉是**突然**被切走）。
 *
 * 不变量：**只有页面真的空白（还停在 hero）时才抢**；别的路由 / 已有会话在渲染 ⇒ 一律不抢。
 */
suite('chat-surface / 不许抢用户的导航（工作台页被切回会话页）', () => {
	const SRC = 'dsh-plugins/vssaros-chat-surface/lib/client.js';

	test('★ tick 里必须有"不抢导航"闸门（含"中栏是我们的面板"），且**早于** openSession', () => {
		const src = read(SRC);
		const gate = 'if (onOtherRoute() || workbenchPanelActive() || !looksBlankPage()) {';
		const gateAt = src.indexOf(gate);
		const openAt = src.indexOf('ctx.uiWorkspace.openSession(sid)');
		assert.ok(gateAt > 0, '缺少"不抢导航"闸门（或没算进"中栏是我们的工作台面板"）⇒ 切到工作台/主页会被拽回会话页 ✗✗');
		assert.ok(openAt > 0, '找不到 openSession（守卫不能空跑）');
		assert.ok(gateAt < openAt, '闸门必须**早于** openSession（晚于它就还是抢）✗');
	});

	// ★ 2026-10-23（用户报「主页显示过程中，page 突然被切换成了聊天输入框」）：
	//   中栏被我们的工作台面板占着时，聊天 DOM **天然不在** ⇒ `looksBlankPage()` 为真 ⇒
	//   救援轮询 `openSession` ⇒ 官方 `replaceMain(…,'reveal')` 里的 `selectPanel(null)` 把主页换回聊天 ✗。
	//   ⇒ 判据必须多一条"中栏是我们的面板"（用面板根标记，只在被显示时才挂载）。
	test('★ 中栏是我们的工作台面板时不算空白（主页被切回聊天的那个洞）', () => {
		const src = read(SRC);
		const at = src.indexOf('const workbenchPanelActive =');
		assert.ok(at > 0, '缺少 workbenchPanelActive 判据 ⇒ 主页显示时会被救援抢回聊天 ✗');
		const body = src.slice(at, src.indexOf('};', at));
		assert.ok(body.includes('[data-vssaros-wb-tabs]'), '判据必须看页签面板的根标记 [data-vssaros-wb-tabs] ✗');
		assert.ok(body.includes('[data-vssaros-wb-full]'), '判据必须看整页面板的根标记 [data-vssaros-wb-full] ✗');
	});

	test('★ 判据必须覆盖"别的工作台路由"与"已有会话在渲染"', () => {
		const src = read(SRC);
		assert.ok(src.includes('const onOtherRoute ='), '缺少路由判据（/x/<module>/ 是工作台页）✗');
		assert.match(src, /p !== "\/" || p !== ""/, '根路径以外一律算别的路由 ✗');
		const blankAt = src.indexOf('const looksBlankPage =');
		assert.ok(blankAt > 0, '缺少空白页判据 ✗');
		const blankBody = src.slice(blankAt, src.indexOf('};', blankAt));
		for (const marker of ['[data-sidebar-right-session]', '[data-chat-flow]', '[data-chat-anchor-key]', '[data-composer-card]']) {
			assert.ok(blankBody.includes(marker), '空白判据必须看 ' + marker + '（否则"已经在看别的会话"会被当成空白 ⇒ 抢）✗');
		}
	});
});
});
