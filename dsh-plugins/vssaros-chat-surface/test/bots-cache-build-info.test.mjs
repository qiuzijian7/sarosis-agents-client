import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../lib/client.workspaces.js", import.meta.url), "utf8");
const CACHE_KEY = "vssaros.ws.bots.v1";

/** 每次重新装载 chunk：window 是模块闭包参数，可注入 __vssarosBuildInfo 与 location.search。 */
function loadApi(opts = {}) {
	let definition;
	const win = { __ModuleLoader__: { load(value) { definition = value; } } };
	if (opts.buildInfo !== undefined) { win.__vssarosBuildInfo = opts.buildInfo; }
	win.location = { search: opts.search ?? "" };
	new Function("window", source)(win);
	return definition.factory(() => ({})).__test;
}

function withEnv(opts, fn) {
	const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
	const prevLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
	const store = new Map(Object.entries(opts.storage || {}));
	globalThis.localStorage = {
		getItem: (key) => (store.has(key) ? store.get(key) : null),
		setItem: (key, value) => { store.set(key, String(value)); },
		removeItem: (key) => { store.delete(key); },
	};
	if (opts.meta === undefined) {
		delete globalThis.document;
	} else {
		globalThis.document = {
			querySelector: (selector) => (selector === 'meta[name="vssaros-build-info"]'
				? { getAttribute: (name) => (name === "content" ? opts.meta : null) }
				: null),
		};
	}
	try {
		return fn(store);
	} finally {
		if (prevDoc) { Object.defineProperty(globalThis, "document", prevDoc); } else { delete globalThis.document; }
		if (prevLs) { Object.defineProperty(globalThis, "localStorage", prevLs); } else { delete globalThis.localStorage; }
	}
}

const baseCache = (overrides = {}) => JSON.stringify({
	schemaVersion: 2,
	productVersion: "2.2.100",
	pluginsFingerprint: "fp-a",
	agents: [{ id: "helper" }],
	home: { helper: { sessions: [] } },
	rooms: [],
	imBadges: {},
	at: 123,
	...overrides,
});

test("没有构建信息时不读取缓存，并清理旧缓存条目（避免跨构建复用陈旧名册）", () => {
	const api = loadApi();
	withEnv({ storage: { [CACHE_KEY]: baseCache() } }, (store) => {
		assert.equal(api.getCurrentBuildInfo(), null);
		assert.equal(api.readBotsCache(), null);
		assert.equal(store.has(CACHE_KEY), false, "无构建身份时也必须移除旧缓存");
	});
});

test("损坏 JSON 缓存条目在 catch 中移除并返回 null", () => {
	const api = loadApi({ buildInfo: { productVersion: "2.2.100", pluginsFingerprint: "fp-a" } });
	withEnv({ storage: { [CACHE_KEY]: "{not valid json" } }, (store) => {
		assert.equal(api.readBotsCache(), null);
		assert.equal(store.has(CACHE_KEY), false, "损坏 JSON 必须从 localStorage 移除");
	});
});

test("缓存缺 schemaVersion / productVersion / pluginsFingerprint 时失效并移除", () => {
	const api = loadApi({ buildInfo: { productVersion: "2.2.100", pluginsFingerprint: "fp-a" } });
	const broken = [
		baseCache({ schemaVersion: undefined }),
		baseCache({ schemaVersion: 1 }),
		baseCache({ productVersion: undefined }),
		baseCache({ pluginsFingerprint: undefined }),
		baseCache({ pluginsFingerprint: "" }),
	];
	for (const raw of broken) {
		withEnv({ storage: { [CACHE_KEY]: raw } }, (store) => {
			assert.equal(api.readBotsCache(), null);
			assert.equal(store.has(CACHE_KEY), false, "失效缓存必须从 localStorage 移除");
		});
	}
});

test("productVersion 不一致时缓存失效并移除", () => {
	const api = loadApi({ buildInfo: { productVersion: "2.2.101", pluginsFingerprint: "fp-a" } });
	withEnv({ storage: { [CACHE_KEY]: baseCache({ productVersion: "2.2.100" }) } }, (store) => {
		assert.equal(api.readBotsCache(), null);
		assert.equal(store.has(CACHE_KEY), false);
	});
});

test("pluginsFingerprint 不一致时缓存失效并移除", () => {
	const api = loadApi({ buildInfo: { productVersion: "2.2.100", pluginsFingerprint: "fp-b" } });
	withEnv({ storage: { [CACHE_KEY]: baseCache({ pluginsFingerprint: "fp-a" }) } }, (store) => {
		assert.equal(api.readBotsCache(), null);
		assert.equal(store.has(CACHE_KEY), false);
	});
});

test("schemaVersion + productVersion + pluginsFingerprint 全部一致时命中缓存", () => {
	const api = loadApi({ buildInfo: { productVersion: "2.2.100", pluginsFingerprint: "fp-a" } });
	withEnv({ storage: { [CACHE_KEY]: baseCache() } }, (store) => {
		const hit = api.readBotsCache();
		assert.ok(hit);
		assert.deepEqual(hit.agents, [{ id: "helper" }]);
		assert.deepEqual(hit.home, { helper: { sessions: [] } });
		assert.equal(hit.at, 123);
		assert.equal(store.has(CACHE_KEY), true);
	});
});

test("URL query 与 meta 也能提供构建信息（缺任一项则视为未知构建）", () => {
	const fromQuery = loadApi({ search: "?version=2.2.100&pluginsFingerprint=fp-a" });
	withEnv({ storage: { [CACHE_KEY]: baseCache() } }, () => {
		assert.deepEqual(fromQuery.getCurrentBuildInfo(), { productVersion: "2.2.100", pluginsFingerprint: "fp-a" });
		assert.ok(fromQuery.readBotsCache());
	});
	const incompleteQuery = loadApi({ search: "?version=2.2.100" });
	withEnv({ storage: { [CACHE_KEY]: baseCache() } }, () => {
		assert.equal(incompleteQuery.getCurrentBuildInfo(), null);
		assert.equal(incompleteQuery.readBotsCache(), null);
	});
	const fromMeta = loadApi({});
	const meta = JSON.stringify({ productVersion: "2.2.100", pluginsFingerprint: "fp-a" });
	withEnv({ meta, storage: { [CACHE_KEY]: baseCache() } }, () => {
		assert.deepEqual(fromMeta.getCurrentBuildInfo(), { productVersion: "2.2.100", pluginsFingerprint: "fp-a" });
		assert.ok(fromMeta.readBotsCache());
	});
});

test("saveBotsCache 写入构建身份可往返，且不影响 stale 重试逻辑导出", () => {
	const api = loadApi({ buildInfo: { productVersion: "2.2.100", pluginsFingerprint: "fp-a" } });
	withEnv({ storage: {} }, (store) => {
		api.saveBotsCache({ agents: [{ id: "saved" }], home: {}, rooms: [], imBadges: {} });
		const saved = JSON.parse(store.get(CACHE_KEY));
		assert.equal(saved.schemaVersion, 2);
		assert.equal(saved.productVersion, "2.2.100");
		assert.equal(saved.pluginsFingerprint, "fp-a");
		const hit = api.readBotsCache();
		assert.deepEqual(hit.agents, [{ id: "saved" }]);
	});
	// 没有构建信息时不写缓存
	const unknown = loadApi();
	withEnv({ storage: {} }, (store) => {
		unknown.saveBotsCache({ agents: [{ id: "x" }] });
		assert.equal(store.has(CACHE_KEY), false);
	});
	// stale 重试导出与本缓存改造互不影响
	assert.deepEqual([0, 1, 2, 3, 4, 5].map((n) => api.nextBotsStaleRetryDelay(n)), [3000, 6000, 12000, 12000, 12000, 0]);
	assert.equal(api.isBotsStaleRetryable({ status: "ready", stale: true, error: "读取超时" }), true);
});
