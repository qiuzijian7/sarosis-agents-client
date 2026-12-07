/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * dsh 回合页脚（chat-surface 的 `client.usage.js`）的**纯逻辑**与链路契约。
 *
 * 为什么这么测：这个 chunk 是 dsh 客户端模块（`window.__ModuleLoader__.load`），只能在页面里
 * 装载，仓库里没有它的运行时 harness ⇒ 两段：
 *  ① 用假 `window.__ModuleLoader__` 取出 factory 并直接跑它导出的 `__test` 纯函数（数值口径）；
 *  ② 源码级断言链路契约（DOM 事件名必须与协议常量一致、浮层六行/三段条/图例齐全）——
 *     与 `agentChatPanel.footerPills.test.ts` 读源码断言的既有做法同法。
 */

import assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import { join } from '../../../../../base/common/path.js';
import { DSH_PAGE_CREDIT_EVENT, DSH_PAGE_IPC_CREDIT } from '../../common/dshPageBridgeProtocol.js';

const USAGE_REL = 'dsh-plugins/vssaros-chat-surface/lib/client.usage.js';
const PRELOAD_REL = 'src/vs/sessions/contrib/dshHarness/electron-browser/preload-dshView.ts';

/** 读仓库内文件（测试从仓库根跑 ⇒ 路径相对 cwd ✓，与 footerPills / wsSwitchDiag 同法 ✓）。 */
function read(rel: string): string {
	const abs = join(process.cwd(), rel);
	assert.ok(existsSync(abs), `源码不存在（路径基准变了？）：${abs}`);
	return readFileSync(abs, 'utf8');
}

/** 取出 chunk 的模块导出（只读 `__test`，不调用 install ⇒ 不需要真 react / ctx）。 */
function loadChunkExports(source: string): Record<string, any> {
	let definition: any;
	const fakeWindow = { __ModuleLoader__: { load: (d: any) => { definition = d; } } };
	// 该 chunk 是 IIFE 风格脚本，只写 `window.__ModuleLoader__.load({...})`。
	new Function('window', source)(fakeWindow);
	assert.ok(definition && typeof definition.factory === 'function', 'chunk 必须经 window.__ModuleLoader__.load 注册 factory');
	const reactStub = { createElement: () => null, useState: () => [null, () => undefined], useEffect: () => undefined, Fragment: {} };
	return definition.factory((id: string) => {
		if (id === 'react') {
			return reactStub;
		}
		throw new Error(`unexpected require: ${id}`);
	});
}

/** 装载 chunk 并真的执行 `install()`，拿回注册进 slot 的组件与纯逻辑辅助。 */
function makeHarness(): { exports: Record<string, any>; render: (props: Record<string, unknown>) => any; renderLive: (props: Record<string, unknown>) => any; setReactHooks: (r: Record<string, any>) => void } {
	let definition: any;
	const fakeWindow = { __ModuleLoader__: { load: (d: any) => { definition = d; } } };
	new Function('window', read(USAGE_REL))(fakeWindow);
	const reactRef: { current: Record<string, any> } = { current: {} };
	const reactStub: Record<string, any> = {
		Fragment: 'Fragment',
		createElement: makeElement,
		useState: () => [null, () => undefined],
		useEffect: () => undefined,
	};
	reactRef.current = reactStub;
	// 转发式 react 替身：chunk 在 factory 期就 `require("react")` 一次，所以必须让**方法调用**
	// 转发到当下那份实现（`setReactHooks` 换掉后才生效）——快照式返回会让替换无效。
	const reactProxy: Record<string, any> = {
		get Fragment() { return reactRef.current.Fragment; },
		createElement: (...args: unknown[]) => reactRef.current.createElement(...args),
		useState: (...args: unknown[]) => reactRef.current.useState(...args),
		useEffect: (...args: unknown[]) => reactRef.current.useEffect(...args),
	};
	const chunkExports: Record<string, any> = definition.factory((id: string) => {
		if (id === 'react') { return reactProxy; }
		throw new Error(`unexpected require: ${id}`);
	});
	let component: any;
	// ★ 2026-10-20：用量部件现在注册**两个**槽 —— `conversation.chat.turnTail`（回合末尾）与
	//   `conversation.composer.dock`（liveOnly：只在流式进行中渲染）。按槽名取 turnTail 那份，
	//   否则后注册的 liveOnly 版会覆盖它（回合已结束 ⇒ 返回 null ⇒ 渲染断言全空）。
	const registered: Record<string, any> = {};
	const ctx = {
		slots: {
			inject: (_slot: string, factory: () => unknown) => { factory(); },
			register: (spec: { name?: string }, comp: any) => {
				const name = spec && typeof spec.name === 'string' ? spec.name : '';
				registered[name] = comp;
				if (name === 'conversation.chat.turnTail' || component === undefined) { component = comp; }
				return () => undefined;
			},
		},
	};
	// 页面里 `document` 恒存在（install 要挂积分事件的 DOM 监听），Node 里给一个最小替身。
	const g = globalThis as { document?: unknown };
	g.document = g.document ?? {
		addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => undefined,
	};
	const shellState: { error?: string } = {};
	chunkExports.install(ctx, { state: shellState });
	assert.strictEqual(shellState.error, undefined, `install 不应报错：${shellState.error}`);
	assert.ok(typeof component === 'function', 'install 必须把回合页脚注册进 turnTail 槽');
	return {
		exports: chunkExports,
		setReactHooks: (r: Record<string, any>) => { reactRef.current = r; },
		render: (props: Record<string, unknown>) => component(props),
		/** composer dock 那份（liveOnly：只在流式进行中渲染，自己从 store 找当前回合）。 */
		renderLive: (props: Record<string, unknown>) => {
			const live = registered['conversation.composer.dock'];
			assert.ok(typeof live === 'function', 'install 必须把实时页脚注册进 conversation.composer.dock');
			return live(props);
		},
	};
}

/**
 * 迷你 `createElement`：元素型 type 记成普通对象；**函数组件直接调用**（= React 的行为，
 * 否则浮层组件的内容根本不会出现在树里，断言只能测到"节点存在"）。
 */
function makeElement(type: unknown, props: unknown, ...children: unknown[]): any {
	const next = { ...(props ?? {}), children } as Record<string, unknown>;
	return typeof type === 'function' ? (type as (p: unknown) => unknown)(next) : { type, props: props ?? {}, children };
}

/**
 * 带「按 hook 调用序存值」的假 react（驱动 useState 状态迁移 ⇒ 能模拟 hover）。
 * `cursor` 每次渲染前归零，但 `hooks` **跨渲染保留**（= React 的 state 槽语义）。
 */
function statefulReact(store: { hooks: unknown[]; cursor: number }): Record<string, any> {
	return {
		Fragment: 'Fragment',
		createElement: makeElement,
		useEffect: () => { store.cursor++; },
		useState: (init: unknown) => {
			const at = store.cursor++;
			if (store.hooks.length <= at) {
				store.hooks[at] = typeof init === 'function' ? (init as () => unknown)() : init;
			}
			return [store.hooks[at], (next: unknown) => {
				store.hooks[at] = typeof next === 'function' ? (next as (p: unknown) => unknown)(store.hooks[at]) : next;
			}];
		},
	};
}

/** 从假 react 树里找页脚 chips（返回 `[{ text, props }]`）。 */
function pillsOf(tree: any): { text: string; props: any }[] {
	const out: { text: string; props: any }[] = [];
	const visit = (node: any): void => {
		if (!node || typeof node !== 'object') { return; }
		if (node.props && node.props['data-vssaros-turn-usage']) {
			for (const child of node.children ?? []) {
				if (child && child.props) {
					out.push({ text: String(child.children?.[1] ?? ''), props: child.props });
				}
			}
		}
		for (const child of node.children ?? []) { visit(child); }
	};
	visit(tree);
	return out;
}

/** 用户截图（2026-10-11）里的真实一回合读数。 */
const SAMPLE_USAGE = {
	inputTokens: 8_078_234, uncachedInputTokens: 38_938, cacheReadTokens: 8_039_296,
	cacheWriteTokens: 0, reasoningTokens: 29_481, outputTokens: 48_277, totalTokens: 8_126_511,
};

suite('chat-surface 回合用量（缓存命中率与积分归属）', () => {
	const t = loadChunkExports(read(USAGE_REL)).__test;

	test('summarizeTurnUsage：字段归整 + 回复内容 = 输出 − 思考过程', () => {
		const u = t.summarizeTurnUsage(SAMPLE_USAGE);
		assert.strictEqual(u.prompt, 8_078_234);
		assert.strictEqual(u.cacheRead, 8_039_296);
		assert.strictEqual(u.uncached, 38_938);
		assert.strictEqual(u.cacheWrite, 0);
		assert.strictEqual(u.output, 48_277);
		assert.strictEqual(u.reasoning, 29_481);
		assert.strictEqual(u.total, 8_126_511);
		assert.strictEqual(u.content, 18_796, '回复内容必须是输出减去思考过程');
	});

	test('缺字段与零值必须区分（`—` vs `0`；不产出 `name: undefined` 之外的假读数）', () => {
		const u = t.summarizeTurnUsage({ totalTokens: 10 });
		assert.strictEqual(u.cacheRead, null, '没上报缓存字段 ⇒ null（显示 —）');
		assert.strictEqual(u.cacheWrite, null);
		assert.strictEqual(u.output, null);
		assert.strictEqual(u.content, null);
		assert.strictEqual(t.formatTokenValue(u.cacheRead), '—');
		assert.strictEqual(t.formatTokenValue(0), '0', '0 是真实读数，不能显示成 —');
		assert.strictEqual(t.summarizeTurnUsage(undefined), null);
	});

	test('没有 inputTokens 时输入总量由 命中+写入+未命中 派生（与官方三项求和同式）', () => {
		const u = t.summarizeTurnUsage({ cacheReadTokens: 5, cacheWriteTokens: 2, uncachedInputTokens: 3 });
		assert.strictEqual(u.prompt, 10);
	});

	test('缓存命中率：命中 / 输入总量，1 位小数（与截图 99.5% 一致）', () => {
		assert.strictEqual(t.cacheHitRateText(8_039_296, 8_078_234), '99.5%');
		assert.strictEqual(t.cacheHitRateText(10, 10), '100%', '全命中给 100%');
		assert.strictEqual(t.cacheHitRateText(0, 100), '0.0%', '一次都没命中是有效读数');
	});

	test('★★ 部分命中绝不四舍五入成 100%（官方 formatCacheHitPercent 的同一条诚实性）', () => {
		const text = t.cacheHitRateText(9_999, 10_000);
		assert.notStrictEqual(text, '100.0%', '1 位小数会给出 100.0% ⇒ 必须提高精度');
		assert.strictEqual(text, '99.99%');
	});

	test('输入量缺失/为零 ⇒ 命中率 null（显示 —，不是 0%）', () => {
		assert.strictEqual(t.cacheHitRateText(null, 100), null);
		assert.strictEqual(t.cacheHitRateText(5, null), null);
		assert.strictEqual(t.cacheHitRateText(0, 0), null);
	});

	test('三段条宽度：命中 + 写入 + 未命中 = 100%', () => {
		const seg = t.hitRateSegments({ prompt: 100, cacheRead: 80, cacheWrite: 5 });
		assert.deepStrictEqual(seg, { read: 80, write: 5, miss: 15 });
		assert.strictEqual(t.hitRateSegments({ prompt: 0, cacheRead: 0 }), null, '没有输入量 ⇒ 不出条');
	});

	suite('积分样本按回合时间窗归属（creditInWindow）', () => {
		const s = (at: number, credit?: number, extra: Record<string, unknown> = {}) => ({
			route: 'vssaros-codebuddy', model: 'hy4-preview-ioa', at,
			...(credit === undefined ? {} : { credit }), ...extra,
		});
		const win = (over: Record<string, unknown> = {}) => ({ start: 100, end: 250, provider: null, model: null, ...over });

		test('窗口内求和、窗口外不计', () => {
			assert.deepStrictEqual(t.creditInWindow([s(100, 1), s(200, 2), s(300, 4)], win()), { credit: 3, responses: 2 });
		});

		test('有响应但都没有 credit 字段 ⇒ credit 仍为 null（与"积分 0"必须区分）', () => {
			assert.deepStrictEqual(t.creditInWindow([s(120)], win()), { credit: null, responses: 1 });
		});

		test('显式 credit 0 计入（0 是真读数）', () => {
			assert.deepStrictEqual(t.creditInWindow([s(120, 0)], win()), { credit: 0, responses: 1 });
		});

		test('provider/model 不符的其它会话请求被排除（主进程只能广播）', () => {
			const w = win({ model: 'hy4-preview-ioa', provider: 'vssaros-codebuddy' });
			assert.deepStrictEqual(t.creditInWindow([s(120, 5, { model: 'other-model' })], w), { credit: null, responses: 0 });
			assert.deepStrictEqual(t.creditInWindow([s(120, 5, { route: 'vssaros-ollama' })], w), { credit: null, responses: 0 });
			assert.deepStrictEqual(t.creditInWindow([s(120, 5)], w), { credit: 5, responses: 1 });
		});

		test('回合未结束（end=null）时后续样本都算在内', () => {
			assert.deepStrictEqual(t.creditInWindow([s(100, 1), s(9_999, 2)], win({ end: null })), { credit: 3, responses: 2 });
		});

		test('脏样本被忽略', () => {
			assert.deepStrictEqual(t.creditInWindow([null, {}, { route: 'x' }, s(150, 1)] as any, win()), { credit: 1, responses: 1 });
		});

		test('normalizeCreditSample：缺 route/at 一律拒绝（脏数据不进样本池）', () => {
			assert.deepStrictEqual(t.normalizeCreditSample({ route: 'vssaros-codebuddy', at: 7 }),
				{ route: 'vssaros-codebuddy', model: null, credit: null, at: 7 });
			assert.strictEqual(t.normalizeCreditSample({ route: 'vssaros-codebuddy' }), null);
			assert.strictEqual(t.normalizeCreditSample({ at: 7 }), null);
			assert.strictEqual(t.normalizeCreditSample(null), null);
		});
	});

	suite('链路契约（源码级）', () => {
		const source = read(USAGE_REL);
		const preload = read(PRELOAD_REL);

		test('页面监听的 DOM 事件名与协议常量一致（改一处必红）', () => {
			assert.ok(source.includes(`"${DSH_PAGE_CREDIT_EVENT}"`),
				`client.usage.js 必须监听 ${DSH_PAGE_CREDIT_EVENT}（常量改了这里也要改）`);
			assert.ok(source.includes('document.addEventListener'),
				'必须真的注册监听（否则主进程推来的样本没人接）');
		});

		test('preload 的通道/事件字面量与协议常量一致（preload 不能 import 本模块）', () => {
			assert.ok(preload.includes(`'${DSH_PAGE_IPC_CREDIT}'`), `preload 必须转发 ${DSH_PAGE_IPC_CREDIT}`);
			assert.ok(preload.includes(`'${DSH_PAGE_CREDIT_EVENT}'`), `preload 必须派发 ${DSH_PAGE_CREDIT_EVENT}`);
		});

		test('浮层六行 + 命中率条 + 图例齐全（与原生 tokenPopup 同口径）', () => {
			for (const label of ['Token 消耗明细', '缓存命中', '缓存未命中', '缓存写入', '思考过程', '回复内容', '缓存命中率']) {
				assert.ok(source.includes(label), `浮层缺少「${label}」行`);
			}
			for (const label of ['命中', '写入', '未命中']) {
				assert.ok(source.includes(label), `图例缺少「${label}」`);
			}
			assert.ok(source.includes('hitRateSegments'), '命中率条必须按三段宽度绘制');
		});
	});

	suite('页面渲染（假 react 树驱动一次真实渲染）', () => {
		const TURN = { turn: 1, start: { time: 1_000 }, end: { time: 13_000 } };
		const makeState = (routes?: { provider: string; model: string }) => ({
			nodes: {
				values: () => [{
					kind: 'turn-tail',
					data: { turn: 1, tokenUsage: routes ? { ...SAMPLE_USAGE, routes: [routes] } : { ...SAMPLE_USAGE } },
				}],
			},
			legacy: {},
		});
		const render = (harness: any, state: unknown) => harness.render({ turn: TURN, useChat: (sel: any) => sel(state) });
		const CB = { provider: 'vssaros-codebuddy', model: 'hy4-preview-ioa' };

		test('四个 chip：耗时 / tokens / 缓存命中率 / 积分（命中率与截图一致 99.5%）', () => {
			const h = makeHarness();
			h.exports.__test.pushCreditSample({ route: 'vssaros-codebuddy', model: 'hy4-preview-ioa', credit: 1.25, at: 5_000 });
			const texts = pillsOf(render(h, makeState(CB))).map(p => p.text);
			assert.deepStrictEqual(texts, ['12s', '8126.5k', '99.5%', '积分 1.25']);
		});

		test('积分归属：窗口外 / 其它 provider 模型的样本都不计入', () => {
			const h = makeHarness();
			h.exports.__test.pushCreditSample({ route: 'vssaros-codebuddy', model: 'hy4-preview-ioa', credit: 1.25, at: 5_000 });
			h.exports.__test.pushCreditSample({ route: 'vssaros-codebuddy', model: 'hy4-preview-ioa', credit: 9, at: 60_000 });
			h.exports.__test.pushCreditSample({ route: 'vssaros-ollama', model: 'qwen3:14b', credit: 7, at: 6_000 });
			const pills = pillsOf(render(h, makeState(CB)));
			assert.strictEqual(pills.find(p => p.text.startsWith('积分'))?.text, '积分 1.25');
		});

		test('网关积分为 0 或缺失时，页脚只显示耗时、tokens 与缓存命中率', () => {
			const h = makeHarness();
			h.exports.__test.pushCreditSample({ route: 'vssaros-codebuddy', model: 'hy4-preview-ioa', at: 5_000 });
			assert.deepStrictEqual(pillsOf(render(h, makeState(CB))).map(p => p.text), ['12s', '8126.5k', '99.5%']);
			h.exports.__test.pushCreditSample({ route: 'vssaros-codebuddy', model: 'hy4-preview-ioa', credit: 0, at: 6_000 });
			assert.deepStrictEqual(pillsOf(render(h, makeState(CB))).map(p => p.text), ['12s', '8126.5k', '99.5%']);
		});

		test('会话账本显示持久化积分，显式 0 不会被广播样本覆盖', () => {
			const h = makeHarness();
			h.exports.__test.pushCreditSample({ route: CB.provider, model: CB.model, credit: 9, at: 5_000 });
			const renderLedger = (credit: number) => pillsOf(h.render({
				turn: TURN,
				useChat: (select: (state: unknown) => unknown) => select(makeState(CB)),
				useProjection: () => ({ byTurn: { 1: { credit, responses: 2 } } }),
			})).map(p => p.text);
			assert.deepStrictEqual([renderLedger(1.25), renderLedger(0.001), renderLedger(0)], [
				['12s', '8126.5k', '99.5%', '积分 1.25'],
				['12s', '8126.5k', '99.5%', '积分 <0.01'],
				['12s', '8126.5k', '99.5%'],
			]);
		});

		test('hover 缓存命中率 chip 才出「Token 消耗明细」浮层（六行 + 命中率栏）', () => {
			const h = makeHarness();
			const store = { hooks: [] as unknown[], cursor: 0 };
			h.setReactHooks(statefulReact(store));
			const state = makeState(CB);
			const doRender = () => { store.cursor = 0; return render(h, state); };
			let tree = doRender();
			// 用浮层根节点的类名判定（"Token 消耗明细" 也出现在 chip 的 title 里，不能当标记）。
			assert.ok(!JSON.stringify(tree).includes('vssaros-token-popup'), '未 hover 时不得渲染浮层');
			const cachePill = pillsOf(tree).find(p => p.text === '99.5%');
			assert.ok(cachePill?.props.onMouseEnter, '命中率 chip 必须挂 hover 处理');
			cachePill!.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 40 }) } });
			const flat = JSON.stringify(doRender());
			for (const label of ['Token 消耗明细', '总计', '输入', '缓存命中', '缓存未命中', '缓存写入', '输出', '思考过程', '回复内容', '缓存命中率']) {
				assert.ok(flat.includes(label), `浮层缺少「${label}」`);
			}
		});

		test('数据未到时显示耗时、tokens 和缓存占位', () => {
			const h = makeHarness();
			const empty = { nodes: { values: () => [] }, legacy: {} };
			const tree = h.render({ turn: { turn: 9, start: { time: Date.now() } }, useChat: (sel: any) => sel(empty) });
			assert.deepStrictEqual(pillsOf(tree).map(p => p.text), ['0s', '0', '缓存 —']);
		});
	});

	suite('实时更新（单回合运行中）', () => {
		test('★ composer 实时页脚：不传 turn 也能从 store 的 timeline 找到正在进行的回合并渲染（此前永远 null）', () => {
			const h = makeHarness();
			const now = Date.now();
			const state = {
				timeline: { turns: new Map<number, any>([
					[1, { turn: 1, start: { time: now - 60_000 }, end: { time: now - 50_000 } }],
					[2, { turn: 2, start: { time: now - 7_000 } }],
				]) },
				nodes: { values: () => [
					{ kind: 'assistant-step', data: { turn: 2, step: 1, usage: { inputTokens: 1000, cacheReadTokens: 900, uncachedInputTokens: 100, outputTokens: 50, totalTokens: 1050 } } },
				] },
				legacy: { partial: { turn: 2, step: 2, blocks: [{ kind: 'text', text: '你好世界' + 'a'.repeat(40) }] } },
			};
			const pills = pillsOf(h.renderLive({ useChat: (sel: any) => sel(state) }));
			assert.strictEqual(pills.length, 3, `应渲染 3 个 pill，实为 ${JSON.stringify(pills.map(p => p.text))}`);
			assert.match(pills[0].text, /^[67]s$/, '耗时从 timeline 的回合起点算（约 7s）');
			// 已完成步骤 1050 + 正在输出估算（4 个汉字 + 40/4）= 1064 ⇒ ≈1.1k
			assert.strictEqual(pills[1].text, '≈1.1k');
			assert.match(String(pills[1].props.title), /正在输出约 14/);
			assert.strictEqual(pills[2].text, '90.0%');
		});

		test('composer 实时页脚：没有进行中的回合（都结束了 / 还没开始）⇒ 不渲染（交给 turnTail 那份）', () => {
			const h = makeHarness();
			const ended = { timeline: { turns: new Map([[1, { turn: 1, start: { time: 1 }, end: { time: 2 } }]]) }, nodes: { values: () => [] }, legacy: {} };
			assert.strictEqual(h.renderLive({ useChat: (sel: any) => sel(ended) }), null);
			const none = { timeline: { turns: new Map() }, nodes: { values: () => [] }, legacy: {} };
			assert.strictEqual(h.renderLive({ useChat: (sel: any) => sel(none) }), null);
		});

		test('liveTurnOf：取最大回合号里还没结束的那个', () => {
			const tl = { turns: new Map<number, any>([
				[3, { turn: 3, start: { time: 1 } }],
				[5, { turn: 5, start: { time: 2 }, end: { time: 3 } }],
				[4, { turn: 4, start: { time: 2 } }],
			]) };
			assert.strictEqual(t.liveTurnOf(tl)?.turn, 4);
			assert.strictEqual(t.liveTurnOf(undefined), null);
			assert.strictEqual(t.liveTurnOf({ turns: new Map([[1, { turn: 1 }]]) }), null, '没有 start 的不算');
		});

		test('estimatePartialTokens：CJK 1 字 ≈ 1 token、其余 4 字符 ≈ 1；不属于本回合的 partial 不算', () => {
			assert.strictEqual(t.estimatePartialTokens({ turn: 2, blocks: [{ kind: 'text', text: '中文测试' }] }, 2), 4);
			assert.strictEqual(t.estimatePartialTokens({ turn: 2, blocks: [{ kind: 'reasoning', text: 'abcdefgh' }, { kind: 'text', text: 'x' }] }, 2), 3);
			assert.strictEqual(t.estimatePartialTokens({ turn: 1, blocks: [{ kind: 'text', text: '中文' }] }, 2), 0);
			assert.strictEqual(t.estimatePartialTokens(null, 2), 0);
		});
		const CB_STEP = { provider: 'vssaros-codebuddy', model: 'hy4-preview-ioa' };
		const step = (input: number, read: number, output: number, reasoning: number) => ({
			inputTokens: input, cacheReadTokens: read, uncachedInputTokens: input - read,
			outputTokens: output, reasoningTokens: reasoning, totalTokens: input + output, routes: [CB_STEP],
		});

		test('运行中耗时随 now 增长（组件里由秒级 ticker 驱动刷新）', () => {
			const turn = { turn: 1, start: { time: 1_000 } };
			const a = t.deriveTurnFooter({ turn, stepUsages: [], now: 4_000 });
			const b = t.deriveTurnFooter({ turn, stepUsages: [], now: 9_000 });
			assert.strictEqual(a.running, true);
			assert.strictEqual(a.ms, 3_000);
			assert.strictEqual(b.ms, 8_000, '同一回合内耗时必须随 now 增长');
			assert.strictEqual(t.formatTurnMs(a.ms), '3s');
		});

		test('★★ 运行中 tokens/命中率按 assistant 步骤 usage 实时累加（每轮 LLM 调用后上涨）', () => {
			const turn = { turn: 1, start: { time: 1_000 } };
			const one = t.deriveTurnFooter({ turn, stepUsages: [step(100, 80, 10, 4)], now: 2_000 });
			const two = t.deriveTurnFooter({ turn, stepUsages: [step(100, 80, 10, 4), step(200, 150, 20, 6)], now: 2_000 });
			assert.strictEqual(one.tokens, 110);
			assert.strictEqual(two.tokens, 330, '第二步完成后 tokens 必须上涨');
			assert.strictEqual(two.usage.prompt, 300);
			assert.strictEqual(two.hitRateText, '76.7%', '命中率随流式数字一起变（230/300）');
			assert.strictEqual(two.usage.reasoning, 10);
			assert.strictEqual(two.usage.content, 20);
			assert.notStrictEqual(two.usageKey, one.usageKey, 'usageKey 必须变化 ⇒ 才会触发重渲染');
		});

		test('回合结束后改用 turn-tail 的权威汇总（不再用逐步求和）', () => {
			const turn = { turn: 1, start: { time: 1_000 }, end: { time: 5_000 } };
			const tailUsage = { inputTokens: 300, cacheReadTokens: 230, uncachedInputTokens: 70, outputTokens: 30, totalTokens: 330 };
			const info = t.deriveTurnFooter({ turn, tailUsage, stepUsages: [{ totalTokens: 110 }], now: 9_999 });
			assert.strictEqual(info.running, false);
			assert.strictEqual(info.tokens, 330, '结束后用 tail 的权威值');
			assert.strictEqual(info.ms, 4_000, '结束后耗时取 start/end，不随 now 变');
		});

		test('运行中收到积分样本时，聊天快照无需变化即可显示积分', () => {
			const h = makeHarness();
			const turn = { turn: 1, start: { time: 1_000 } };
			const snapshot = { nodes: { values: () => [] }, timeline: { turns: new Map([[1, turn]]) } };
			const info = t.deriveTurnFooter({ turn, stepUsages: [], now: 9_500 });
			const useChat = (select: (state: unknown) => unknown, compare?: unknown) => compare ? info : select(snapshot);
			const renderCredit = () => pillsOf(h.renderLive({ useChat })).find(p => p.text.startsWith('积分'))?.text;
			assert.strictEqual(renderCredit(), undefined);
			h.exports.__test.pushCreditSample({ route: CB_STEP.provider, model: CB_STEP.model, credit: 1.5, at: 9_000 });
			assert.strictEqual(renderCredit(), '积分 1.5');
		});

		test('没有 start/end 时回落 legacy.turnTimings 的耗时', () => {
			const info = t.deriveTurnFooter({ turn: { turn: 3 }, stepUsages: [], legacyMs: 2_500, now: 1 });
			assert.strictEqual(info.ms, 2_500);
		});
	});

	/**
	 * 「重启后积分 pill 显示 —」的回归（2026-10-20）。
	 *
	 * 修法跨两层，任一层缺了症状都会回来：
	 *   · 主进程：样本池原来只在内存 ⇒ 重开 app 就空 ⇒ **必须落盘 + 启动时恢复**；
	 *   · 页面：宿主"恢复完成后再补发一遍"会让同一批样本进池两次 ⇒ 求和翻倍 ⇒ **必须按样本键去重**。
	 */
	suite('重启后积分仍要显示（样本落盘 / 恢复后补发 / 页面去重）', () => {
		test('★ 会话账本优先：投影里有本回合 ⇒ 直接用（含"响应都没带 credit"的 null）', () => {
			const view = { byTurn: { 2: { credit: 0.3, responses: 2 }, 3: { credit: null, responses: 1 } }, outside: { credit: null, responses: 0 } };
			assert.deepStrictEqual(t.ledgerEntryFor(view, { turn: 2 }), { credit: 0.3, responses: 2 });
			assert.deepStrictEqual(t.ledgerEntryFor(view, { turn: 3 }), { credit: null, responses: 1 });
		});

		test('投影缺失 / 形状不对 / 没有该回合 ⇒ null（页面退回时间窗估算）', () => {
			assert.strictEqual(t.ledgerEntryFor(undefined, { turn: 1 }), null);
			assert.strictEqual(t.ledgerEntryFor({}, { turn: 1 }), null);
			assert.strictEqual(t.ledgerEntryFor({ byTurn: {} }, { turn: 1 }), null);
			assert.strictEqual(t.ledgerEntryFor({ byTurn: { 1: { credit: 1, responses: 0 } } }, { turn: 1 }), null);
			assert.strictEqual(t.ledgerEntryFor({ byTurn: { 1: { credit: 1, responses: 1 } } }, null), null);
		});
		const PROXY_REL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshCreditProxy.ts';
		const CHANNEL_REL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts';
		const VIEWHOST_REL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts';

		test('主进程：样本要写入磁盘，且启动时读回来', () => {
			const src = read(PROXY_REL);
			assert.match(src, /_restoreSamples\(\)/, '构造时必须恢复历史样本（否则重开 app 池子又是空的）');
			assert.match(src, /this\._persistSamples\(\)/, '抓到一个样本就要落盘');
			assert.match(src, /fsp\.writeFile\(/, '必须异步写（主进程同步写有守卫测试盯着）');
			assert.match(src, /onSamplesRestored/, '恢复完成要通知外层（页面可能需要补发）');
		});

		test('主进程：恢复后给已就绪的页补发一次，且不抢跑未就绪的页', () => {
			const src = read(VIEWHOST_REL);
			assert.match(src, /replayCreditsAgain\(\)/, '需要有"再补发一遍"的入口');
			assert.match(src, /if \(!slot\.creditsReplayedAt\) \{\s*continue;/, '没补发过的页交给正常流程，别抢跑');
			assert.match(read(CHANNEL_REL), /onSamplesRestored:\s*\(\)\s*=>\s*this\._views\.replayCreditsAgain\(\)/, 'channel 要把回调接到视图层');
		});

		test('页面：同一样本进池两次只算一次（补发是幂等的）', () => {
			const src = read(USAGE_REL);
			assert.match(src, /creditSampleKeys/, '要有"已收样本键"的集合');
			assert.match(src, /creditSampleKeys\.has\(key\)/, '入池前必须查重');
			assert.match(src, /creditSampleKeys\.delete\(/, '样本被挤出池时键也要删（否则集合无限长）');
		});
	});
});
