import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../lib/client.workspaces.js", import.meta.url), "utf8");
let definition;
new Function("window", source)({ __ModuleLoader__: { load(value) { definition = value; } } });
const api = definition.factory(() => ({})).__test;

const HOME = "/x/agents/api/home";
const ROOMS = "/x/agents/api/rooms";
const BINDINGS = "/x/agents/api/bindings";

const flush = async (rounds = 6) => {
	for (let i = 0; i < rounds; i += 1) {
		await new Promise((resolve) => setImmediate(resolve));
	}
};

const jsonResponse = (value) => ({ ok: true, status: 200, json: async () => value });

test("stale cache backoff is 3s, 6s, then 12s and stops after 5 attempts", () => {
	const delay = api.nextBotsStaleRetryDelay;
	assert.equal(typeof delay, "function");
	assert.deepEqual([0, 1, 2, 3, 4].map((n) => delay(n)), [3000, 6000, 12000, 12000, 12000]);
	assert.equal(delay(5), 0);
	assert.equal(delay(9), 0);
	assert.equal(delay(-1), 0);
});

test("stale retryability requires status ready + stale + error, loading is not retryable", () => {
	assert.equal(api.isBotsStaleRetryable({ status: "loading", stale: true, error: "读取超时" }), false);
	assert.equal(api.isBotsStaleRetryable({ status: "ready", stale: true, error: "读取超时" }), true);
	assert.equal(api.isBotsStaleRetryable({ status: "ready", stale: true, error: "" }), false);
	assert.equal(api.isBotsStaleRetryable({ status: "ready", stale: false, error: "读取超时" }), false);
	assert.equal(api.isBotsStaleRetryable({ status: "error", stale: true, error: "读取超时" }), false);

	let reloads = 0;
	const loading = { status: "loading", stale: true, error: "读取超时" };
	const controller = api.createBotsStaleRetryController({
		reload: () => { reloads += 1; },
		isActive: () => true,
		isStale: () => api.isBotsStaleRetryable(loading),
	});
	assert.equal(controller.triggerIfStale(), false);
	assert.equal(controller.schedule(), 0);
	assert.equal(reloads, 0);
});

test("stale controller schedules bounded backoff, clears on leave, and resets attempts for a new round", () => {
	let nextId = 1;
	const scheduled = new Map();
	const timers = {
		setTimeout: (fn, ms) => { const id = nextId++; scheduled.set(id, { fn, ms }); return id; },
		clearTimeout: (id) => { scheduled.delete(id); },
	};
	let reloads = 0;
	let active = true;
	let stale = true;
	const controller = api.createBotsStaleRetryController({
		reload: () => { reloads += 1; },
		isActive: () => active,
		isStale: () => stale,
		timers,
		cooldownMs: 0,
		now: () => 0,
	});
	const fire = () => {
		const entry = scheduled.entries().next().value;
		assert.ok(entry, "expected a scheduled retry timer");
		scheduled.delete(entry[0]);
		entry[1].fn();
	};

	assert.equal(controller.schedule(), 3000);
	assert.equal(scheduled.size, 1);
	fire();
	assert.equal(reloads, 1);
	assert.equal(controller.attempts(), 1);
	assert.equal(controller.schedule(), 6000);
	fire();
	assert.equal(reloads, 2);
	assert.equal(controller.attempts(), 2);
	assert.equal(controller.schedule(), 12000);
	fire();
	assert.equal(reloads, 3);
	assert.equal(controller.schedule(), 12000);
	fire();
	assert.equal(reloads, 4);
	assert.equal(controller.schedule(), 12000);
	fire();
	assert.equal(reloads, 5);
	assert.equal(controller.attempts(), 5);
	assert.equal(controller.schedule(), 0, "after 5 attempts backoff stops");
	assert.equal(scheduled.size, 0);

	// 重新进入 Bots / 手动刷新会重置 attempts：重新获得一轮有上限的退避
	controller.resetAttempts();
	assert.equal(controller.attempts(), 0);
	assert.equal(controller.schedule(), 3000);

	// 离开 Bots：取消已排的定时器，不再触发
	active = false;
	assert.equal(controller.schedule(), 0);
	assert.equal(scheduled.size, 0);
	active = true;
	stale = true;
	assert.equal(controller.schedule(), 3000);
	assert.equal(scheduled.size, 1);
	stale = false;
	assert.equal(controller.schedule(), 0);
	assert.equal(scheduled.size, 0);
	assert.equal(reloads, 5);
});

test("focus and visibilitychange listeners are paired and coalesce into one roster request", () => {
	const makeEmitter = () => {
		const handlers = new Map();
		return {
			addEventListener(name, fn) {
				if (!handlers.has(name)) { handlers.set(name, []); }
				handlers.get(name).push(fn);
			},
			removeEventListener(name, fn) {
				const list = handlers.get(name) || [];
				const at = list.indexOf(fn);
				if (at >= 0) { list.splice(at, 1); }
			},
			dispatch(name) {
				for (const fn of (handlers.get(name) || []).slice()) { fn(); }
			},
			count(name) { return (handlers.get(name) || []).length; },
		};
	};
	const win = makeEmitter();
	const doc = Object.assign(makeEmitter(), { visibilityState: "visible" });
	let reloads = 0;
	let active = true;
	let stale = true;
	let now = 1000;
	const controller = api.createBotsStaleRetryController({
		reload: () => { reloads += 1; },
		isActive: () => active,
		isStale: () => stale,
		now: () => now,
		cooldownMs: 500,
		timers: { setTimeout: () => 0, clearTimeout: () => {} },
	});
	const unbind = controller.bindFocusVisibility(win, doc);
	assert.equal(win.count("focus"), 1);
	assert.equal(doc.count("visibilitychange"), 1);

	// 回到前台时 visibilitychange + focus 连续派发：只发起一次名册请求
	now = 2000;
	win.dispatch("focus");
	doc.dispatch("visibilitychange");
	assert.equal(reloads, 1);

	// 页面隐藏时 focus 不触发
	doc.visibilityState = "hidden";
	now = 5000;
	win.dispatch("focus");
	assert.equal(reloads, 1);

	// 冷却过后再次回到前台可以正常触发
	doc.visibilityState = "visible";
	now = 6000;
	doc.dispatch("visibilitychange");
	assert.equal(reloads, 2);

	unbind();
	assert.equal(win.count("focus"), 0);
	assert.equal(doc.count("visibilitychange"), 0);
	now = 9000;
	win.dispatch("focus");
	doc.dispatch("visibilitychange");
	assert.equal(reloads, 2, "unbind 后不再触发重试");

	// 组件接线：focus 监听与手动刷新均走抽出的 helper
	assert.ok(source.includes("bindFocusVisibility("));
	assert.ok(source.includes("manualReloadBots()"));
	assert.ok(source.includes("点击顶部刷新按钮重试"));
});

test("reloadBots coalesces in-flight requests and only starts one roster batch at a time", async () => {
	const pending = [];
	const fetchImpl = (url) => new Promise((resolve) => {
		pending.push({ url, resolve });
	});
	let started = 0;
	let successes = 0;
	let failures = 0;
	const reloader = api.createBotsRosterReloader({
		fetchImpl,
		onStart: () => { started += 1; },
		onSuccess: () => { successes += 1; },
		onFailure: () => { failures += 1; },
	});
	assert.equal(reloader.reload(), true);
	assert.equal(reloader.reload(), false, "in-flight reload must be skipped");
	assert.equal(reloader.isInFlight(), true);
	await flush();
	assert.deepEqual(pending.map((p) => p.url).sort(), [BINDINGS, HOME, ROOMS].sort());

	const first = pending.splice(0, 3);
	for (const p of first) {
		p.resolve(jsonResponse(p.url === HOME
			? { agents: [{ id: "helper" }], home: {} }
			: p.url === ROOMS ? { rooms: [] } : { bindings: [] }));
	}
	await flush();
	// R2 N-1：在途期间那次 reload 转为 trailing 补拉，不会并发叠发，而是顺序再拉一组
	assert.equal(started, 2);
	assert.equal(successes, 1);
	assert.equal(reloader.isInFlight(), true);
	assert.equal(reloader.sequence(), 2);
	assert.equal(pending.length, 3);
	const second = pending.splice(0, 3);
	for (const p of second) {
		p.resolve(jsonResponse(p.url === HOME
			? { agents: [{ id: "helper" }], home: {} }
			: p.url === ROOMS ? { rooms: [] } : { bindings: [] }));
	}
	await flush();
	assert.equal(started, 2);
	assert.equal(successes, 2);
	assert.equal(failures, 0);
	assert.equal(reloader.isInFlight(), false);
	assert.equal(reloader.sequence(), 2);
});

test("an older request's 8s timeout or late error cannot overwrite a newer successful roster", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let batch = 0;
	let calls = 0;
	const fetchImpl = (url) => {
		calls += 1;
		if (batch === 0) { return new Promise(() => {}); }
		return Promise.resolve(jsonResponse(url === HOME
			? { agents: [{ id: "new-bot" }], home: {} }
			: url === ROOMS ? { rooms: [] } : { bindings: [] }));
	};
	const successes = [];
	const failures = [];
	const reloader = api.createBotsRosterReloader({
		fetchImpl,
		onSuccess: (d) => { successes.push(d); },
		onFailure: (e) => { failures.push(e); },
	});

	assert.equal(reloader.reload(), true);
	await flush();
	const firstBatchCalls = calls;
	assert.equal(firstBatchCalls, 3);

	batch = 1;
	assert.equal(reloader.reload({ supersede: true }), true);
	await flush();
	assert.equal(reloader.sequence(), 2);
	assert.equal(successes.length, 1);
	assert.deepEqual(successes[0].agents.map((a) => a.id), ["new-bot"]);

	// 较旧请求的 8s 超时（以及 2s 附加接口超时）晚到：不得覆盖新名册
	t.mock.timers.tick(8000);
	await flush();
	assert.equal(failures.length, 0);
	assert.equal(successes.length, 1);
	assert.deepEqual(successes[0].agents.map((a) => a.id), ["new-bot"]);
});

test("leaving Bots aborts the rooms SSE fetch, cancels reader, catches rejected cancel, and never reconnects", async () => {
	const unhandled = [];
	const onUnhandled = (reason) => { unhandled.push(reason); };
	process.on("unhandledRejection", onUnhandled);
	try {
		let fetchCalls = 0;
		let abortCount = 0;
		let cancelCalls = 0;
		let pendingRead = null;
		const reader = {
			read: () => new Promise((resolve, reject) => { pendingRead = { resolve, reject }; }),
			cancel: () => {
				cancelCalls += 1;
				return Promise.reject(new Error("cancel rejected after abort"));
			},
		};
		const fetchImpl = (url, init) => {
			fetchCalls += 1;
			assert.equal(url, "/x/agents/api/rooms-events");
			const signal = init && init.signal;
			assert.ok(signal, "SSE fetch must receive an AbortSignal");
			signal.addEventListener("abort", () => {
				abortCount += 1;
				if (pendingRead) {
					const err = new Error("aborted");
					err.name = "AbortError";
					pendingRead.reject(err);
				}
			});
			return Promise.resolve({ ok: true, status: 200, body: { getReader: () => reader } });
		};
		const timers = [];
		const cleanup = api.subscribeRoomEventsStream({
			fetch: fetchImpl,
			window: {
				setTimeout: (fn, ms) => { const id = { fn, ms, cleared: false }; timers.push(id); return id; },
				clearTimeout: (id) => { if (id) { id.cleared = true; } },
			},
			AbortController,
			onFrame: () => {},
		});
		await flush();
		assert.equal(fetchCalls, 1);
		assert.ok(pendingRead, "reader.read should be pending");

		cleanup();
		assert.equal(abortCount, 1, "cleanup must abort fetch");
		assert.equal(cancelCalls, 1, "cleanup must cancel reader");

		await flush();
		for (const timer of timers) {
			if (!timer.cleared) { timer.fn(); }
		}
		await flush();
		assert.equal(fetchCalls, 1, "cleanup 后不得再重连");
		assert.equal(cancelCalls, 1, "cleanup 不得对同一 reader 再次 cancel");
		assert.deepEqual(unhandled, [], "cancel 返回 rejected Promise 不得产生 unhandledRejection");
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
});

test("a connection that ended clears reader so cleanup does not cancel the finished reader", async () => {
	let cancelCalls = 0;
	let fetchCalls = 0;
	const timers = [];
	const reader = {
		read: () => Promise.resolve({ value: undefined, done: true }),
		cancel: () => { cancelCalls += 1; return Promise.resolve(); },
	};
	const cleanup = api.subscribeRoomEventsStream({
		fetch: () => {
			fetchCalls += 1;
			return Promise.resolve({ ok: true, status: 200, body: { getReader: () => reader } });
		},
		window: {
			setTimeout: (fn, ms) => { const id = { fn, ms, cleared: false }; timers.push(id); return id; },
			clearTimeout: (id) => { if (id) { id.cleared = true; } },
		},
		AbortController,
	});
	await flush();
	assert.equal(fetchCalls, 1);
	assert.ok(timers.length >= 1, "ended stream schedules a reconnect");
	cleanup();
	assert.equal(cancelCalls, 0, "finished reader is nulled, no cancel on stale reader");
	assert.equal(timers.every((timer) => timer.cleared), true, "cleanup clears reconnect timer");
	for (const timer of timers) { timer.fn(); }
	await flush();
	assert.equal(fetchCalls, 1, "cleanup 后定时器不再重连");
});

test("in-flight parameterless reload is not lost and queues one trailing refetch that yields the latest roster", async () => {
	const pending = [];
	const fetchImpl = (url) => new Promise((resolve, reject) => {
		pending.push({ url, resolve, reject });
	});
	const reloader = api.createBotsRosterReloader({
		fetchImpl,
		onSuccess: () => {},
		onFailure: () => {},
	});
	const resolveBatch = (items, bots) => {
		for (const p of items) {
			p.resolve(jsonResponse(p.url === HOME
				? { agents: bots.map((id) => ({ id })), home: {} }
				: p.url === ROOMS ? { rooms: [] } : { bindings: [] }));
		}
	};

	reloader.reload();
	await flush();
	assert.equal(pending.length, 3);
	assert.equal(reloader.isInFlight(), true);
	assert.equal(reloader.isTrailing(), false);

	// 在途期间发起写后刷新：不被静默丢掉，记为 trailing（不另起请求）
	assert.equal(reloader.reload(), false);
	assert.equal(reloader.isTrailing(), true);
	assert.equal(reloader.sequence(), 1);
	assert.equal(pending.length, 3);

	// 第一轮完成（旧名册），随后自动补拉一次
	const first = pending.splice(0, 3);
	resolveBatch(first, ["old-bot"]);
	await flush();
	assert.equal(reloader.sequence(), 2, "trailing refetch must advance the request sequence");
	assert.equal(reloader.isInFlight(), true);
	assert.equal(reloader.isTrailing(), false);
	assert.equal(pending.length, 3, "trailing refetch must start a new roster batch");

	// 补拉返回最新名册
	const second = pending.splice(0, 3);
	for (const p of second) {
		p.resolve(jsonResponse(p.url === HOME
			? { agents: [{ id: "latest-bot" }], home: {} }
			: p.url === ROOMS ? { rooms: [] } : { bindings: [] }));
	}
	await flush();
	assert.equal(reloader.isInFlight(), false);
	assert.equal(reloader.sequence(), 2);
	assert.equal(reloader.isTrailing(), false);
	assert.equal(pending.length, 0, "no further refetch after trailing reload completes");
});

test("multiple in-flight reloads coalesce into a single trailing refetch", async () => {
	const pending = [];
	const fetchImpl = (url) => new Promise((resolve, reject) => {
		pending.push({ url, resolve, reject });
	});
	const successes = [];
	const reloader = api.createBotsRosterReloader({
		fetchImpl,
		onSuccess: (d) => { successes.push(d); },
		onFailure: () => {},
	});
	const resolveBatch = (items) => {
		for (const p of items) {
			p.resolve(jsonResponse(p.url === HOME
				? { agents: [{ id: "latest-bot" }], home: {} }
				: p.url === ROOMS ? { rooms: [] } : { bindings: [] }));
		}
	};

	reloader.reload();
	await flush();
	const first = pending.splice(0, 3);
	assert.equal(first.length, 3);

	// 在途期间连续多次无参 reload：全部合并为 1 次补拉
	assert.equal(reloader.reload(), false);
	assert.equal(reloader.reload(), false);
	assert.equal(reloader.reload(), false);
	assert.equal(pending.length, 0);

	resolveBatch(first);
	await flush();
	const trailing = pending.splice(0, 3);
	assert.equal(trailing.length, 3, "multiple in-flight reloads coalesce into one refetch");
	assert.equal(reloader.sequence(), 2);

	resolveBatch(trailing);
	await flush();
	assert.equal(pending.length, 0, "only one trailing refetch is issued");
	assert.equal(reloader.isInFlight(), false);
	assert.equal(successes.length, 2);
	assert.deepEqual(successes[1].agents.map((a) => a.id), ["latest-bot"]);
});

test("supervisor display name stays 主管 Bot", () => {
	assert.ok(source.includes("主管 Bot") || readFileSync(new URL("../../vssaros-agents/lib/supervisor.js", import.meta.url), "utf8").includes("主管 Bot"));
});
