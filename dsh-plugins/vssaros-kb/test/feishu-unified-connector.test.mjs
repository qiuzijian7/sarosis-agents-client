// @vssaros/dsh-kb — 统一飞书连接器回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/feishu-unified-connector.test.mjs
//
// 覆盖：
//   ① auth status --verify --json 四态解析（connected / signed-out / unverified / unconfigured / invalid json）；
//   ② 无论官方连接器已连接还是未连接，设置页都不渲染应用下拉 / App ID / App Secret / 新增应用表单 / CLI 路径 / 升级按钮，只保留只读状态与引导；
//   ③ performFeishuSync / kb_feishu_sync / 文档工具统一走 KB_DEFAULT_LARK_CLI（官方 profile 的 lark-cli）；
//   ④ GET /x/kb/api/feishu-apps 返回 officialStatus；旧 .kb-settings.json（appId/customApps）兼容且不回 secret。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildAppOptions, parseLarkAuthStatus } from '../lib/core/kbFeishuApps.js';
import { effectiveKbProfile } from '../lib/core/kbFeishuApp.js';

const HERE = new URL('.', import.meta.url);
const INDEX = readFileSync(new URL('../lib/index.js', HERE), 'utf8');
const CLIENT = readFileSync(new URL('../lib/client.js', HERE), 'utf8');
const TSX = readFileSync(new URL('../../../src/vs/sessions/contrib/agentStudio/webview/src/kbSideview/index.tsx', HERE), 'utf8');

test('parseLarkAuthStatus：connected / signed-out / unverified / unconfigured / invalid json', () => {
	const connected = parseLarkAuthStatus(JSON.stringify({
		appId: 'cli_aa8b38921fa35bb4', identity: 'user', verified: true,
		identities: { user: { status: 'ready', available: true, verified: true, userName: '测试用户', openId: 'ou_1' } },
	}));
	assert.equal(connected.connected, true);
	assert.equal(connected.phase, 'connected');
	assert.equal(connected.appId, 'cli_aa8b38921fa35bb4');
	assert.equal(connected.userName, '测试用户');
	assert.equal(connected.openId, 'ou_1');

	const signedOut = parseLarkAuthStatus(JSON.stringify({
		appId: 'cli_x', identities: { user: { status: 'missing', available: false } },
	}));
	assert.equal(signedOut.connected, false);
	assert.equal(signedOut.phase, 'signed-out');

	const unverified = parseLarkAuthStatus(JSON.stringify({
		appId: 'cli_x', identities: { user: { status: 'ready', available: true, verified: false } },
	}));
	assert.equal(unverified.connected, false);
	assert.equal(unverified.phase, 'unverified');

	const unconfigured = parseLarkAuthStatus(JSON.stringify({ ok: false, error: { subtype: 'not_configured' } }));
	assert.equal(unconfigured.connected, false);
	assert.equal(unconfigured.phase, 'unconfigured');

	const invalid = parseLarkAuthStatus('not json');
	assert.equal(invalid.connected, false);
	assert.equal(invalid.phase, 'unconfigured');
	assert.equal(invalid.error, 'invalid-json');
});

test('buildAppOptions：不再提供「+ 添加新应用（App ID / App Secret）」选项', () => {
	const apps = [
		{ appId: 'cli_default', isDefault: true, hasSecret: true },
		{ appId: 'cli_extra', name: '测试应用', hasSecret: true },
	];
	for (const opts of [{}, { officialConnected: true }]) {
		const out = buildAppOptions(apps, opts);
		assert.equal(out.some((o) => o.value === '__new__'), false);
		assert.equal(JSON.stringify(out).includes('添加新应用'), false);
		assert.equal(JSON.stringify(out).includes('App ID / App Secret'), false);
	}
	const legacy = buildAppOptions(apps);
	assert.equal(legacy.length, 2);
	assert.equal(legacy[0].value, '');
	const connected = buildAppOptions(apps, { officialConnected: true });
	assert.equal(connected[0].label, '官方连接器（@deepseek-ai/dsh-feishu）');
});

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('设置页（client.js / TSX）：已连接与未连接两种状态都不渲染应用下拉/App Secret/升级按钮', () => {
	for (const [name, raw] of [['client.js', CLIENT], ['index.tsx', TSX]]) {
		const src = stripComments(raw);
		/* 凭证配置入口：两种状态都不渲染（不是 officialConnected ? null : ... 条件隐藏） */
		for (const forbidden of ['data-vssaros-kb-app-select', '__new__', '添加新应用', '保存应用', '保存并新增应用', 'newAppSecret', 'newAppId', 'newAppName', 'appIdDraft', 'appOptions']) {
			assert.equal(src.includes(forbidden), false, name + ' 仍残留旧应用凭证入口：' + forbidden);
		}
		/* App Secret 输入框不得出现在知识库设置页（其他无关密码框不算） */
		assert.equal(/type\s*[:=]\s*['"]password['"][^\n]{0,160}App Secret/.test(src), false, name + ' 仍渲染 App Secret 输入框');
		assert.equal(src.includes('App Secret（只进凭据库）'), false, name + ' 仍渲染 App Secret placeholder');
		/* CLI 可编辑路径与升级按钮入口已移除 */
		assert.equal(src.includes('保存并检测'), false, name + ' 仍渲染 CLI 路径保存入口');
		assert.equal(src.includes('升级 lark-cli'), false, name + ' 仍渲染 lark-cli 升级按钮');
		assert.equal(/<button[^>]*>[^<]*升级/.test(src), false, name + ' 仍渲染升级按钮');
		/* 只读官方连接器状态 + 统一连接器引导仍在 */
		assert.match(raw, /officialStatus/);
		assert.match(raw, /officialConnected/);
		assert.match(raw, /@deepseek-ai\/dsh-feishu/);
		assert.match(raw, /DSH 插件页 → 连接器 → 飞书/);
	}
	assert.match(CLIENT, /data-kb-feishu-official/);
	assert.match(TSX, /data-kb-feishu-official/);
	/* 保留业务同步配置 */
	for (const keep of ['启用飞书同步', '允许定时同步', '目录映射', 'data-vssaros-kb-identity-select', '预览同步计划', '立即同步到飞书']) {
		assert.ok(CLIENT.includes(keep), 'client.js 丢了业务字段：' + keep);
	}
	for (const keep of ['启用', '定时同步', '目录映射', 'data-vssaros-kb-identity-select', '立即同步']) {
		assert.ok(TSX.includes(keep), 'TSX 丢了业务字段：' + keep);
	}
});

test('后端 index.js：feishu-apps 带 officialStatus；同步工具走 KB_DEFAULT_LARK_CLI', () => {
	assert.match(INDEX, /function checkOfficialFeishuStatus/);
	assert.match(INDEX, /\['auth',\s*'status',\s*'--verify',\s*'--json'\]/);
	assert.match(INDEX, /send\(200,\s*\{\s*ok: true,\s*apps,\s*officialStatus\s*\}\)/);
	assert.match(INDEX, /parseOfficialAuthStatus/);
	/* performFeishuSync 与 kb_feishu_sync 未配 cliPath 时走 KB_DEFAULT_LARK_CLI */
	assert.match(INDEX, /cliPath:\s*String\(feishuCfg\.cliPath \?\? ''\)\.trim\(\) \|\| KB_DEFAULT_LARK_CLI/);
	assert.match(INDEX, /cliPath:\s*cliPath \|\| KB_DEFAULT_LARK_CLI/);
	/* 默认 CLI 探测：官方 profile 的 @larksuite/cli/bin/lark-cli(.exe) → PATH lark-cli */
	assert.match(INDEX, /KB_DEFAULT_LARK_CLI/);
	assert.match(INDEX, /@deepseek-ai',\s*'dsh-feishu'/);
	assert.match(INDEX, /@larksuite',\s*'cli',\s*'bin'/);
	/* 旧配置兼容：appId / customApps 仍可读，appSecret 永不落盘 */
	assert.match(INDEX, /customApps/);
	assert.match(INDEX, /delete next\.feishu\.appSecret/);
	assert.match(INDEX, /delete merged\.feishu\.appSecret/);
	assert.ok(INDEX.includes('VSSAROS_KB_FEISHU_PROFILE'));
});

test('★ H-2：effectiveKbProfile 官方已连接时忽略历史 appId，未连接时兼容回落', () => {
	assert.equal(effectiveKbProfile(true, 'cli_legacy'), '');
	assert.equal(effectiveKbProfile(false, 'cli_legacy'), 'cli_legacy');
	assert.equal(effectiveKbProfile(false, '  '), '');
});

test('GET /x/kb/api/feishu-apps 返回 officialStatus，旧 .kb-settings.json 兼容且不回 secret', async () => {
	const FND = await import(new URL('../../vssaros-foundation/lib/index.js', HERE).href);
	const KB = await import(new URL('../lib/index.js', HERE).href);
	const foundation = FND.createFoundationService();
	const tmp = mkdtempSync(join(tmpdir(), 'kb-feishu-unified-'));
	const kbDir = join(tmp, 'knowledge-base');
	mkdirSync(kbDir, { recursive: true });
	/* 旧存量：.kb-settings.json 里只有非机密 appId / customApps；顺手放一个历史明文 secret 验证 GET 会抹掉 */
	writeFileSync(join(kbDir, '.kb-settings.json'), JSON.stringify({
		feishu: { enabled: true, appId: 'cli_legacy', customApps: [{ appId: 'cli_legacy', name: '旧应用' }], cliPath: '__no_such_lark_cli__' },
	}), 'utf8');
	writeFileSync(join(tmp, 'agent-im-accounts.json'), JSON.stringify({
		accounts: { feishu: { appId: 'cli_legacy', appSecret: 'AGENT_SECRET_FOR_LEGACY' } },
	}), 'utf8');
	const credStore = new Map();
	const credentials = {
		async resolve(ref) { return credStore.has(ref) ? { value: credStore.get(ref) } : undefined; },
		async describe(ref) { return { configured: credStore.has(ref) }; },
		async set(ref, value) { credStore.set(ref, value); },
		async unset(ref) { credStore.delete(ref); },
	};
	let handler;
	const noop = () => () => {};
	const ctx = new Proxy({}, {
		get(_t, key) {
			if (key === 'inject') {
				return (deps, cb) => {
					if (Array.isArray(deps) && deps.includes('webServer')) {
						cb({
							effect: fn => { fn(); return noop(); },
							connection: { requestRejection: () => undefined },
							webServer: { register: spec => { handler = spec.handler; return noop(); } },
						});
					} else if (Array.isArray(deps) && deps.includes('vssarosFoundation')) {
						cb({ vssarosFoundation: foundation });
					} else if (Array.isArray(deps) && deps.includes('credentials')) {
						cb({ credentials });
					}
					return noop();
				};
			}
			if (key === 'effect') { return fn => { try { const d = fn(); return typeof d === 'function' ? d : noop(); } catch { return noop(); } }; }
			if (key === 'get') { return n => (n === 'vssarosFoundation' ? foundation : null); }
			if (key === 'tools') { return { register: noop }; }
			if (key === 'on') { return noop; }
			return undefined;
		},
	});
	try {
		KB.apply(ctx, { dataRoot: tmp, hostHalf: true });
		const call = async (path, method = 'GET', body = '') => {
			const out = [];
			const req = { method, url: path };
			if (method === 'POST') {
				const text = JSON.stringify(body);
				req[Symbol.asyncIterator] = async function* () { yield Buffer.from(text); };
			}
			await handler(req, { writeHead() {}, end(b) { out.push(String(b ?? '')); } });
			return { text: out.join(''), json: JSON.parse(out.join('') || '{}') };
		};
		const apps = await call('/x/kb/api/feishu-apps');
		assert.equal(apps.json.ok, true);
		assert.ok(apps.json.officialStatus && typeof apps.json.officialStatus === 'object', '缺 officialStatus');
		assert.equal(typeof apps.json.officialStatus.connected, 'boolean');
		assert.equal(typeof apps.json.officialStatus.phase, 'string');
		assert.ok(apps.json.apps.some((a) => a.appId === 'cli_legacy'), '旧应用应从 agents 池/自定义应用兼容列出');
		assert.equal(apps.text.includes('AGENT_SECRET_FOR_LEGACY'), false, '接口漏了 secret 明文');

		const settings = await call('/x/kb/api/kb-settings');
		assert.equal(settings.json.ok, true);
		assert.equal(settings.json.settings.feishu.appId, 'cli_legacy');
		assert.equal(settings.json.settings.feishu.customApps[0].appId, 'cli_legacy');
		assert.equal(settings.json.settings.feishu.appSecret, undefined, 'GET 不应回 secret');
		assert.equal(settings.text.includes('AGENT_SECRET_FOR_LEGACY'), false);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
