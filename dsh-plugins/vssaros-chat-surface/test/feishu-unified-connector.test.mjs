// @vssaros/dsh-chat-surface — 统一飞书连接器回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-chat-surface/test/feishu-unified-connector.test.mjs
//
// 覆盖：
//   ① 官方 @deepseek-ai/dsh-feishu 已连接 ⇒ BotChannelBindingsCard 展示官方连接状态，
//      不再出现手动 App ID / App Secret 输入、「+ 添加新应用」或飞书应用下拉；
//   ② 未连接 / signed-out ⇒ 同样不渲染应用凭证入口，展示引导文案（@deepseek-ai/dsh-feishu）且不显示 undefined；
//   ③ 新建 / 编辑绑定提交时 appId 留空（复用官方默认账号），业务字段保留；
//   ④ 接口缺字段 / feishuApps 为 undefined ⇒ 不崩、不渲染 undefined；
//   ⑤ client.channel.js 的来源标签补齐 official。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
	url: 'http://localhost/', pretendToBeVisual: true,
});
Object.assign(globalThis, {
	window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
	Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');

function loadChunk(name) {
	let captured;
	dom.window.__ModuleLoader__ = { load(value) { captured = value; } };
	vm.runInNewContext(readFileSync(new URL(`../lib/${name}`, import.meta.url), 'utf8'), {
		window: dom.window,
		fetch: (...args) => globalThis.fetch(...args),
		console,
		setTimeout, clearTimeout,
		Promise,
	});
	return captured.factory((specifier) => {
		if (specifier === 'react') { return React; }
		throw new Error('Unexpected shared module: ' + specifier);
	});
}

const views = loadChunk('client.conversationViews.js');
const { BotChannelBindingsCard } = views.__test;

/** 用一份 /x/agents/api/bindings 响应渲染 BotChannelBindingsCard，返回根节点与卸载函数。 */
async function renderCard(payload, opts = {}) {
	const container = dom.window.document.createElement('div');
	dom.window.document.body.appendChild(container);
	globalThis.fetch = async (url, init) => {
		if (String(url).indexOf('/x/agents/api/bindings') === 0 && init && init.method === 'POST' && opts.onPost) {
			opts.onPost(url, init);
		}
		if (String(url).indexOf('/x/agents/api/bindings') === 0) {
			if (opts.httpError) {
				return { ok: false, status: opts.httpStatus || 404, json: async () => ({ error: 'not found' }) };
			}
			return { ok: true, status: 200, json: async () => payload };
		}
		return { ok: true, status: 200, json: async () => ({ ok: true }) };
	};
	const root = createRoot(container);
	await act(async () => {
		root.render(React.createElement(BotChannelBindingsCard, { agentId: 'bot-1' }));
		await Promise.resolve();
		await Promise.resolve();
	});
	return {
		container,
		text: () => container.textContent || '',
		cleanup: async () => {
			await act(async () => { root.unmount(); });
			container.remove();
		},
	};
}

const FEISHU_DEF = { key: 'feishu', label: '飞书', implemented: true, fields: [], chatIdHint: 'oc_… / ou_…' };

test('官方已连接：显示官方连接状态，不出现 App ID / App Secret 输入与手动新增入口', async () => {
	const card = await renderCard({
		channelDefs: [FEISHU_DEF], bindings: [],
		feishuApps: [{
			appId: 'cli_aa8b38921fa35bb4', name: '邱子鉴', isDefault: true, configured: true,
			hasSecret: false, source: 'official', connected: true, phase: 'connected',
			userName: '邱子鉴', openId: 'ou_test',
		}],
	});
	try {
		const banner = card.container.querySelector('[data-vssaros-feishu-official]');
		assert.ok(banner, '缺少官方连接状态条');
		assert.equal(banner.getAttribute('data-vssaros-feishu-official'), 'connected');
		assert.ok(card.text().includes('@deepseek-ai/dsh-feishu'));
		assert.ok(card.text().includes('邱子鉴'));
		assert.ok(card.text().includes('已连接'));
		/* 展开新建绑定表单，确认没有任何手动填密钥的入口 */
		const toggle = card.container.querySelector('[data-vssaros-botbind-new-toggle]');
		assert.ok(toggle);
		await act(async () => { toggle.click(); });
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-newappid]').length, 0);
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-newappsecret]').length, 0);
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-add-app]').length, 0);
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-appid]').length, 0, '已连接也不应渲染飞书应用下拉');
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-edit-appid]').length, 0);
		assert.equal(card.container.textContent.includes('__new__'), false);
		/* 绑定业务字段仍在 */
		assert.ok(card.container.querySelector('[data-vssaros-botbind-platform]'));
		assert.ok(card.container.querySelector('[data-vssaros-botbind-chatid]'));
	} finally {
		await card.cleanup();
	}
});

test('未连接（signed-out）：展示 @deepseek-ai/dsh-feishu 登录引导，仍不渲染任何应用凭证入口', async () => {
	const card = await renderCard({
		channelDefs: [FEISHU_DEF], bindings: [],
		feishuApps: [{
			appId: 'cli_x', name: '', isDefault: true, configured: false,
			hasSecret: false, source: 'official', connected: false, phase: 'signed-out',
		}],
	});
	try {
		const banner = card.container.querySelector('[data-vssaros-feishu-official]');
		assert.ok(banner);
		assert.equal(banner.getAttribute('data-vssaros-feishu-official'), 'signed-out');
		assert.match(card.text(), /@deepseek-ai\/dsh-feishu/);
		assert.match(card.text(), /尚未连接/);
		assert.match(card.text(), /连接器/);
		assert.equal(card.text().includes('undefined'), false, '界面不应渲染 undefined');
		const toggle = card.container.querySelector('[data-vssaros-botbind-new-toggle]');
		await act(async () => { toggle.click(); });
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-appid]').length, 0, '未连接也不得出现应用下拉');
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-newappsecret]').length, 0);
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-add-app]').length, 0);
	} finally {
		await card.cleanup();
	}
});

test('新建 / 编辑绑定提交时 appId 留空（复用官方默认账号），业务字段保留', async () => {
	const posted = [];
	const card = await renderCard({
		channelDefs: [FEISHU_DEF],
		bindings: [{ id: 'b-1', platform: 'feishu', targetKind: 'agent', targetId: 'bot-1', enabled: true,
			chatId: 'oc_old', chatType: 'group', direction: 'both', groupPolicy: 'open', appId: 'cli_legacy', allowFrom: [] }],
		feishuApps: [{ appId: 'cli_legacy', name: '旧应用', isDefault: false, hasSecret: true, source: 'dsh' }],
	}, { onPost: (_url, init) => { try { posted.push(JSON.parse(String((init && init.body) || '{}'))); } catch { /* ignore */ } } });
	try {
		/* 编辑已有绑定：展开后不得有应用选择，保存提交 appId 为空 */
		const row = card.container.querySelector('[data-vssaros-botbind-row="b-1"]');
		assert.ok(row);
		await act(async () => { row.click(); });
		assert.equal(card.container.querySelectorAll('[data-vssaros-botbind-edit-appid]').length, 0, '编辑绑定不得再展示应用下拉');
		const saveBtn = card.container.querySelector('[data-vssaros-botbind-edit-save="b-1"]');
		assert.ok(saveBtn);
		await act(async () => { saveBtn.click(); });
		const editReq = posted.find((b) => b.action === 'update' && b.id === 'b-1');
		assert.ok(editReq, '未发送编辑保存请求');
		assert.equal(editReq.appId, '', '编辑保存应把 appId 留空以复用官方默认账号');
		assert.equal(editReq.chatId, 'oc_old');
		/* 新建绑定：填 chat_id 后提交，appId 为空，业务字段齐全 */
		const toggle = card.container.querySelector('[data-vssaros-botbind-new-toggle]');
		await act(async () => { toggle.click(); });
		const chatInput = card.container.querySelector('[data-vssaros-botbind-chatid]');
		await act(async () => {
			const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
			setValue.call(chatInput, 'oc_new');
			chatInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		});
		const createBtn = card.container.querySelector('[data-vssaros-botbind-create]');
		await act(async () => { createBtn.click(); });
		const createReq = posted.find((b) => b.action === 'create');
		assert.ok(createReq, '未发送新建绑定请求');
		assert.equal(createReq.platform, 'feishu');
		assert.equal(createReq.appId, '');
		assert.equal(createReq.chatId, 'oc_new');
		for (const k of ['chatType', 'direction', 'allowFrom']) {
			assert.ok(k in createReq, '业务字段丢失：' + k);
		}
	} finally {
		await card.cleanup();
	}
});

test('缺字段 / feishuApps 非数组 / 接口 404：不崩、不渲染 undefined', async () => {
	const card1 = await renderCard({ channelDefs: [FEISHU_DEF], bindings: [] });
	try {
		assert.equal(card1.text().includes('undefined'), false);
		const banner = card1.container.querySelector('[data-vssaros-feishu-official]');
		assert.ok(banner);
		assert.equal(banner.getAttribute('data-vssaros-feishu-official'), 'unconfigured');
		assert.ok(card1.text().includes('@deepseek-ai/dsh-feishu'));
	} finally {
		await card1.cleanup();
	}
	const card2 = await renderCard({ channelDefs: [FEISHU_DEF], bindings: [], feishuApps: [{ source: 'official', connected: false }] });
	try {
		assert.equal(card2.text().includes('undefined'), false);
		assert.ok(card2.text().includes('@deepseek-ai/dsh-feishu'));
	} finally {
		await card2.cleanup();
	}
	const card3 = await renderCard({}, { httpError: true, httpStatus: 404 });
	try {
		assert.match(card3.text(), /读取失败/);
		assert.equal(card3.text().includes('undefined'), false);
	} finally {
		await card3.cleanup();
	}
});

test('★ B-1：存量本地凭据 + 官方已连接 ⇒ 显示官方已连接（不再因残留本地凭据卡在未连接）', async () => {
	const card = await renderCard({
		channelDefs: [FEISHU_DEF], bindings: [],
		feishuApps: [
			{ appId: 'cli_official', name: '官方用户', isDefault: true, configured: true, hasSecret: false, source: 'official', connected: true, phase: 'connected', userName: '官方用户', openId: 'ou_1' },
			{ appId: 'cli_legacy', name: '旧应用', isDefault: false, configured: true, hasSecret: true, source: 'dsh' },
		],
	});
	try {
		const banner = card.container.querySelector('[data-vssaros-feishu-official]');
		assert.ok(banner);
		assert.equal(banner.getAttribute('data-vssaros-feishu-official'), 'connected');
		assert.equal(banner.getAttribute('data-vssaros-feishu-legacy'), '0');
		assert.ok(card.text().includes('@deepseek-ai/dsh-feishu'));
		assert.ok(card.text().includes('已连接'));
		assert.equal(card.text().includes('尚未连接'), false, '官方已连接不应显示未连接死锁文案');
		assert.equal(card.text().includes('选择申请'), false, 'L-1 笔误已修正');
	} finally {
		await card.cleanup();
	}
});

test('★ B-1：存量本地凭据 + 官方未连接（signed-out / unconfigured）⇒ 清晰提示历史凭据回落，不死锁', async () => {
	for (const payloadApps of [
		[
			{ appId: 'cli_legacy', name: '旧应用', isDefault: true, configured: true, hasSecret: true, source: 'dsh', connected: true, phase: 'connected' },
			{ appId: 'cli_official', name: '', isDefault: false, configured: false, hasSecret: false, source: 'official', connected: false, phase: 'signed-out' },
		],
		[
			{ appId: 'cli_legacy', name: '旧应用', isDefault: true, configured: true, hasSecret: true, source: 'dsh', connected: true, phase: 'connected' },
		],
	]) {
		const card = await renderCard({ channelDefs: [FEISHU_DEF], bindings: [], feishuApps: payloadApps });
		try {
			const banner = card.container.querySelector('[data-vssaros-feishu-official]');
			assert.ok(banner);
			assert.equal(banner.getAttribute('data-vssaros-feishu-legacy'), '1');
			assert.ok(card.text().includes('历史本地凭据'));
			assert.ok(card.text().includes('cli_legacy'));
			assert.ok(card.text().includes('@deepseek-ai/dsh-feishu'));
			assert.equal(card.text().includes('undefined'), false);
		} finally {
			await card.cleanup();
		}
	}
});

test('client.channel.js 的来源标签包含 official', () => {
	const src = readFileSync(new URL('../lib/client.channel.js', import.meta.url), 'utf8');
	assert.match(src, /official:\s*"官方飞书插件（@deepseek-ai\/dsh-feishu）"/);
	/* 渠道页分区保持下线（install 仍提前 return） */
	assert.match(src, /function install\(ctx\)[\s\S]*?return;/);
});
