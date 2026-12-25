// @vssaros/dsh-agents — 官方 lark-cli 事件流 / 凭据回落单测（2026-12-12）
//   跑法：node dsh-plugins/vssaros-agents/test/feishu-official-cli.test.mjs
//
// 覆盖三类静默错：官方 NDJSON 是扁平结构而 parseFeishuEvent 要 v2 事件包；
// 官方账号回落不能破坏 dsh/config/env 三档优先级；出站回落不能把 secret 明文打进日志。
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	FEISHU_EVENT_KEY, checkOfficialAccount, createOfficialCliTransport, normalizeOfficialEvent, officialCliPathCandidatesFrom,
	officialCliPathFrom, oneLine, parseLarkAuthStatus, resolveOfficialAccount, resolveOfficialCli, runOfficialCli,
} from '../lib/adapters/feishuCliTransport.js';
import { parseFeishuEvent } from '../lib/adapters/feishuInbound.js';
import { createFeishuAdapter } from '../lib/adapters/feishu.js';
import { describeFeishuApps, imAccountsPathOf, resolveFeishu } from '../lib/imCredentials.js';
import { officialLarkCliPath } from '../../vssaros-kb/lib/core/feishuSpaces.js';

let pass = 0;
const fails = [];
const check = (n, fn) => { try { fn(); pass += 1; } catch (e) { fails.push(`${n} → ${String((e && e.message) || e).split('\n')[0]}`); } };
const checkAsync = async (n, fn) => { try { await fn(); pass += 1; } catch (e) { fails.push(`${n} → ${String((e && e.message) || e).split('\n')[0]}`); } };

/* ── NDJSON → v2 事件包 → 现有解析层 ─────────────────────────────────── */
check('官方扁平 NDJSON 被转成 v2 事件包，且 parseFeishuEvent 认出私聊消息', () => {
	const line = JSON.stringify({
		chat_id: 'oc_dm_official', message_id: 'om_official_1', chat_type: 'p2p',
		message_type: 'text', content: 'test', sender_id: 'ou_user_1', sender_type: 'user',
		app_id: 'cli_officialapp',
	});
	const ev = normalizeOfficialEvent(line);
	assert.ok(ev);
	assert.equal(ev.header.event_type, FEISHU_EVENT_KEY);
	assert.equal(ev.header.app_id, 'cli_officialapp');
	const parsed = parseFeishuEvent(ev);
	assert.equal(parsed.kind, 'message');
	assert.equal(parsed.msg.chatId, 'oc_dm_official');
	assert.equal(parsed.msg.messageId, 'om_official_1');
	assert.equal(parsed.msg.content, 'test');
	assert.equal(parsed.msg.userId, 'ou_user_1');
	assert.equal(parsed.msg.chatType, 'p2p');
});
check('sender_type=app ⇒ 仍被解析层丢弃（防环）', () => {
	const ev = normalizeOfficialEvent({ chat_id: 'oc_1', message_id: 'om_2', content: 'hi', sender_type: 'app' });
	assert.equal(parseFeishuEvent(ev).kind, 'ignore');
	assert.equal(parseFeishuEvent(ev).reason, 'from-app');
});
check('群聊 mentions 转成 v2 mentions', () => {
	const ev = normalizeOfficialEvent({ chat_id: 'oc_g', message_id: 'om_3', chat_type: 'group',
		content: '@_user_1 帮我看下', sender_type: 'user',
		mentions: [{ key: '@_user_1', name: 'Bot', id: 'ou_bot' }] });
	const parsed = parseFeishuEvent(ev);
	assert.equal(parsed.kind, 'message');
	assert.equal(parsed.msg.mentionsBot, true);
	assert.equal(parsed.msg.content, '帮我看下');
	assert.equal(parsed.msg.mentions[0].openId, 'ou_bot');
});
check('v2 事件包原样透传；坏行返回 null', () => {
	const v2 = { header: { event_type: FEISHU_EVENT_KEY }, event: { message: { chat_id: 'oc', message_id: 'om', content: '{}' } } };
	assert.equal(normalizeOfficialEvent(v2), v2);
	assert.equal(normalizeOfficialEvent('not json'), null);
	assert.equal(normalizeOfficialEvent({ foo: 1 }), null);
});
check('KB 官方 CLI 路径解析：两种分隔符都能定位 @larksuite/cli/bin', () => {
	const posix = 'C:/p/node_modules/@vssaros/dsh-kb/lib/core/feishuSpaces.js';
	const win = 'C:\\p\\node_modules\\@vssaros\\dsh-kb\\lib\\core\\feishuSpaces.js';
	for (const f of [posix, win]) {
		const p = officialLarkCliPath(f, {});
		assert.ok(p.includes('@larksuite'), p);
		assert.ok(p.includes('bin'));
		assert.ok(p.endsWith('lark-cli.exe') || p.endsWith('lark-cli'));
	}
	assert.equal(officialLarkCliPath('/no/such/dir/here.js', {}), 'lark-cli');
	assert.equal(officialLarkCliPath(posix, { LARK_CLI_PATH: 'C:/custom/lark-cli.exe' }), 'C:/custom/lark-cli.exe');
});
check('oneLine 压成单行；officialCliPathFrom 定位官方 bin', () => {
	assert.equal(oneLine(' a\nb  c '), 'a b c');
	const self = join('C:', 'profile', 'node_modules', '@vssaros', 'dsh-agents', 'lib', 'adapters', 'feishuCliTransport.js');
	const p = officialCliPathFrom(self);
	assert.ok(p.includes('@larksuite'));
	assert.ok(p.endsWith('lark-cli.exe') || p.endsWith('lark-cli'));
	assert.equal(officialCliPathFrom('/no/node_modules/here.js'), '');
});

/* ── 可执行文件解析 ─────────────────────────────────────────────────── */
await checkAsync('注入路径存在 ⇒ 优先；找不到 ⇒ 回落裸名', async () => {
	const exe = await resolveOfficialCli('C:\\fake\\lark-cli.exe', { env: {}, exists: async (p) => p === 'C:\\fake\\lark-cli.exe' });
	assert.equal(exe, 'C:\\fake\\lark-cli.exe');
	const fallback = await resolveOfficialCli('', { env: {}, exists: async () => false });
	assert.equal(fallback, 'lark-cli');
});

await checkAsync('★ M-2：官方 CLI 候选覆盖 .ignored / 嵌套 dsh-feishu / 顶层三种 pnpm 落点', async () => {
	const self = join('C:', 'profile', 'node_modules', '@vssaros', 'dsh-agents', 'lib', 'adapters', 'feishuCliTransport.js');
	const list = officialCliPathCandidatesFrom(self);
	assert.equal(list.length, 3);
	assert.ok(list[0].includes(join('node_modules', '.ignored', '@larksuite', 'cli', 'bin', 'lark-cli')), list[0]);
	assert.ok(list[1].includes(join('node_modules', '@deepseek-ai', 'dsh-feishu', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli')), list[1]);
	assert.ok(list[2].includes(join('node_modules', '@larksuite', 'cli', 'bin', 'lark-cli')), list[2]);
	const nested = await resolveOfficialCli('', { env: {}, selfPath: self, exists: async (p) => p === list[1] });
	assert.equal(nested, list[1]);
	const first = await resolveOfficialCli('', { env: {}, selfPath: self, exists: async (p) => p === list[0] || p === list[2] });
	assert.equal(first, list[0], '.ignored 应优先于顶层');
});

await checkAsync('★ M-3：PATH 上的 lark-cli 解析为真实绝对路径，状态检查与事件流准入一致', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-path-cli-'));
	const exeName = process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli';
	const target = join(dir, exeName);
	try { linkSync(process.execPath, target); } catch { copyFileSync(process.execPath, target); }
	try { chmodSync(target, 0o755); } catch { /* Windows 上 chmod 无意义，忽略 */ }
	const resolved = await resolveOfficialCli('', {
		env: { PATH: dir }, selfPath: '/no/such/file.js', platform: process.platform,
		exists: async (p) => p === target,
	});
	assert.equal(resolved, target);
	assert.notEqual(resolved, 'lark-cli');
	assert.equal(resolved.includes('lark-cli'), true);
	/* 同一路径传入事件流 transport：不再被「找不到官方 lark-cli」拒绝（与 state 检查同口径）。 */
	const transport = createOfficialCliTransport({ executable: resolved });
	const handle = await transport.start({ onEvent() {}, onError() {}, note() {} });
	assert.ok(handle && typeof handle.close === 'function');
	handle.close();
	await new Promise((r) => setTimeout(r, 100));
	rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/* ── 凭据回落：官方账号（用假 CLI 验证，不联网）────────────────────── */
const root = mkdtempSync(join(tmpdir(), 'vssaros-official-'));
const fakeCli = join(root, process.platform === 'win32' ? 'fake-lark-cli.cmd' : 'fake-lark-cli');
const noOfficialRun = async () => ({ exitCode: 1, stdout: '', stderr: JSON.stringify({ ok: false, error: { subtype: 'not_configured' } }) });
/* runOfficialCli 用 spawn 直接执行；Windows 无 shell 时不跑 .cmd ⇒ 这里只测「官方回落不覆盖用户自填」。 */
await checkAsync('★ 官方未连接时，用户自填 dsh 凭据仍优先，source 保持 dsh', async () => {
	writeFileSync(imAccountsPathOf({ dataRoot: root }), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_user', appSecret: 'sec' } } }));
	const r = await resolveFeishu({ dataRoot: root }, { env: {}, larkCliPath: 'C:\\nonexistent\\lark-cli.exe', runOfficialCli: noOfficialRun });
	assert.equal(r.source, 'dsh');
	assert.equal(r.appId, 'cli_user');
	assert.equal(r.appSecret, 'sec');
});
await checkAsync('三档皆空且官方 CLI 不可用 ⇒ 保持 none（不假装已配置）', async () => {
	const empty = mkdtempSync(join(tmpdir(), 'vssaros-official-empty-'));
	const r = await resolveFeishu({ dataRoot: empty }, { env: {}, larkCliPath: 'C:\\nonexistent\\lark-cli.exe', runOfficialCli: noOfficialRun });
	assert.equal(r.configured, false);
	assert.equal(r.source, 'none');
});

/* ── auth status --verify --json 四态解析（2026-12-25 统一连接器）───────── */
const CONNECTED_STATUS = {
	appId: 'cli_aa8b38921fa35bb4', brand: 'feishu', identity: 'user', verified: true,
	identities: {
		bot: { status: 'not_configured', available: false },
		user: { status: 'ready', available: true, verified: true, userName: '测试用户', openId: 'ou_test_user' },
	},
};
check('parseLarkAuthStatus：connected ⇔ user.available && user.verified === true', () => {
	const s = parseLarkAuthStatus(JSON.stringify(CONNECTED_STATUS));
	assert.equal(s.connected, true);
	assert.equal(s.configured, true);
	assert.equal(s.phase, 'connected');
	assert.equal(s.appId, 'cli_aa8b38921fa35bb4');
	assert.equal(s.userName, '测试用户');
	assert.equal(s.openId, 'ou_test_user');
	/* 只要 verified 不是严格 true，就不能算 connected */
	const loose = parseLarkAuthStatus(JSON.stringify({
		appId: 'cli_x', identities: { user: { status: 'ready', available: true, verified: 'true' } },
	}));
	assert.equal(loose.connected, false);
	assert.equal(loose.phase, 'unverified');
});
check('parseLarkAuthStatus：signed-out（missing / not_configured / needs_refresh）', () => {
	for (const status of ['missing', 'not_configured', 'needs_refresh']) {
		const s = parseLarkAuthStatus(JSON.stringify({
			appId: 'cli_x', identities: { user: { status, available: false, verified: false } },
		}));
		assert.equal(s.connected, false, status);
		assert.equal(s.phase, 'signed-out', status);
		assert.equal(s.appId, 'cli_x');
	}
});
check('parseLarkAuthStatus：unverified（user 可用但未通过服务端校验）', () => {
	const s = parseLarkAuthStatus(JSON.stringify({
		appId: 'cli_x', identities: { user: { status: 'ready', available: true, verified: false, userName: 'U', openId: 'ou_1' } },
	}));
	assert.equal(s.connected, false);
	assert.equal(s.phase, 'unverified');
	assert.equal(s.userName, 'U');
	assert.equal(s.openId, 'ou_1');
});
check('parseLarkAuthStatus：unconfigured（not_configured 错误 JSON / 空 appId）', () => {
	const err = parseLarkAuthStatus(JSON.stringify({ ok: false, error: { subtype: 'not_configured', message: 'no app' } }));
	assert.equal(err.connected, false);
	assert.equal(err.phase, 'unconfigured');
	assert.equal(parseLarkAuthStatus(JSON.stringify({ ok: true })).phase, 'unconfigured');
});
check('parseLarkAuthStatus：invalid json 不抛，按 unconfigured 处理', () => {
	for (const bad of ['not json', '', 'null', '[]']) {
		const s = parseLarkAuthStatus(bad);
		assert.equal(s.connected, false, String(bad));
		assert.equal(s.phase, 'unconfigured', String(bad));
		assert.equal(s.error, 'invalid-json', String(bad));
	}
});

/* ── resolve/check 官方账号：注入假 CLI 验证（不联网、不依赖 PATH）──────── */
const fakeConnectedRun = async ({ args }) => {
	if (args && args[0] === 'auth') { return { exitCode: 0, stdout: JSON.stringify(CONNECTED_STATUS), stderr: '' }; }
	if (args && args[0] === 'config') {
		return { exitCode: 0, stdout: JSON.stringify({ appId: 'cli_aa8b38921fa35bb4', profile: 'cli_aa8b38921fa35bb4' }), stderr: '' };
	}
	return { exitCode: 1, stdout: '', stderr: '' };
};
await checkAsync('★ B-1：官方已连接时，存量 dsh 凭据不遮住官方（source=official, connected=true）', async () => {
	const r = await resolveFeishu({ dataRoot: root }, { env: {}, runOfficialCli: fakeConnectedRun });
	assert.equal(r.source, 'official');
	assert.equal(r.connected, true);
	assert.equal(r.appId, 'cli_aa8b38921fa35bb4');
});
await checkAsync('checkOfficialAccount / resolveOfficialAccount 走 auth status 并用 config show 补 profile', async () => {
	const c = await checkOfficialAccount({ executable: 'fake-lark-cli', run: fakeConnectedRun });
	assert.equal(c.connected, true);
	assert.equal(c.configured, true);
	assert.equal(c.phase, 'connected');
	assert.equal(c.userName, '测试用户');
	const r = await resolveOfficialAccount({ executable: 'fake-lark-cli', run: fakeConnectedRun });
	assert.equal(r.configured, true);
	assert.equal(r.connected, true);
	assert.equal(r.source, 'official');
	assert.equal(r.appId, 'cli_aa8b38921fa35bb4');
	assert.equal(r.profile, 'cli_aa8b38921fa35bb4');
	assert.equal(r.userName, '测试用户');
});
await checkAsync('resolveOfficialAccount：signed-out/unverified 不假装已配置', async () => {
	const unverified = async ({ args }) => (args?.[0] === 'auth'
		? { exitCode: 0, stdout: JSON.stringify({ appId: 'cli_x', identities: { user: { status: 'ready', available: true, verified: false } } }), stderr: '' }
		: { exitCode: 0, stdout: '{}', stderr: '' });
	const r = await resolveOfficialAccount({ executable: 'fake', run: unverified });
	assert.equal(r.configured, false);
	assert.equal(r.connected, false);
	assert.equal(r.phase, 'unverified');
	/* lark-cli 的 not_configured 错误 JSON 在 stderr 时也能识别 */
	const unconfigured = async () => ({ exitCode: 1, stdout: '', stderr: JSON.stringify({ ok: false, error: { subtype: 'not_configured' } }) });
	const r2 = await resolveOfficialAccount({ executable: 'fake', run: unconfigured });
	assert.equal(r2.configured, false);
	assert.equal(r2.phase, 'unconfigured');
});
await checkAsync('describeFeishuApps：官方已连接 ⇒ 含 source:official / connected / phase 项', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-official-apps-'));
	const apps = await describeFeishuApps({ dataRoot: dir }, { env: {}, runOfficialCli: fakeConnectedRun });
	const hit = apps.find((a) => a.source === 'official');
	assert.ok(hit, '缺少官方应用项');
	assert.equal(hit.connected, true);
	assert.equal(hit.phase, 'connected');
	assert.equal(hit.appId, 'cli_aa8b38921fa35bb4');
	assert.equal(hit.userName, '测试用户');
	assert.equal(hit.hasSecret, false, '官方连接器不暴露 secret');
	rmSync(dir, { recursive: true, force: true });
});

/* ── 出站回落：无 secret 时走官方 CLI（注入假 CLI 不可用时如实抛） ─── */
await checkAsync('官方账号 ⇒ 出站用官方 CLI，不尝试换 tenant_access_token', async () => {
	let fetched = 0;
	const adapter = createFeishuAdapter({
		fetchImpl: async () => { fetched += 1; throw new Error('不该走 token 换发链路'); },
		resolveApp: async () => ({ configured: true, appId: 'cli_official', appSecret: '', cliPath: 'C:\\nonexistent\\lark-cli.exe', source: 'official' }),
	});
	await assert.rejects(() => adapter.send({ chatId: 'oc_test' }, 'hello'));
	assert.equal(fetched, 0, '没有 App Secret 时绝不走 token 换发');
});

console.log(`★ 官方 lark-cli 事件流/凭据回落单测 ${pass}/${pass + fails.length} 通过`);
if (fails.length) { for (const f of fails) { console.error('  FAIL ' + f); } process.exit(1); }
rmSync(root, { recursive: true, force: true });
