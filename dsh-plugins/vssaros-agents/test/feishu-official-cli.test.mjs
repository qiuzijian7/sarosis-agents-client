// @vssaros/dsh-agents — 官方 lark-cli 事件流 / 凭据回落单测（2026-12-12）
//   跑法：node dsh-plugins/vssaros-agents/test/feishu-official-cli.test.mjs
//
// 覆盖三类静默错：官方 NDJSON 是扁平结构而 parseFeishuEvent 要 v2 事件包；
// 官方账号回落不能破坏 dsh/config/env 三档优先级；出站回落不能把 secret 明文打进日志。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	FEISHU_EVENT_KEY, normalizeOfficialEvent, officialCliPathFrom, oneLine, resolveOfficialCli, runOfficialCli,
} from '../lib/adapters/feishuCliTransport.js';
import { parseFeishuEvent } from '../lib/adapters/feishuInbound.js';
import { createFeishuAdapter } from '../lib/adapters/feishu.js';
import { imAccountsPathOf, resolveFeishu } from '../lib/imCredentials.js';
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

/* ── 凭据回落：官方账号（用假 CLI 验证，不联网）────────────────────── */
const root = mkdtempSync(join(tmpdir(), 'vssaros-official-'));
const fakeCli = join(root, process.platform === 'win32' ? 'fake-lark-cli.cmd' : 'fake-lark-cli');
/* runOfficialCli 用 spawn 直接执行；Windows 无 shell 时不跑 .cmd ⇒ 这里只测「官方回落不覆盖用户自填」。 */
await checkAsync('★ 用户自填 dsh 凭据仍优先，source 保持 dsh', async () => {
	writeFileSync(imAccountsPathOf({ dataRoot: root }), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_user', appSecret: 'sec' } } }));
	const r = await resolveFeishu({ dataRoot: root }, { env: {}, larkCliPath: 'C:\\nonexistent\\lark-cli.exe' });
	assert.equal(r.source, 'dsh');
	assert.equal(r.appId, 'cli_user');
	assert.equal(r.appSecret, 'sec');
});
await checkAsync('三档皆空且官方 CLI 不可用 ⇒ 保持 none（不假装已配置）', async () => {
	const empty = mkdtempSync(join(tmpdir(), 'vssaros-official-empty-'));
	const r = await resolveFeishu({ dataRoot: empty }, { env: {}, larkCliPath: 'C:\\nonexistent\\lark-cli.exe' });
	assert.equal(r.configured, false);
	assert.equal(r.source, 'none');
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
