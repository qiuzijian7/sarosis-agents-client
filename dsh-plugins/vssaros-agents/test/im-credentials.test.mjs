// @vssaros/dsh-agents — 多渠道凭据单测（2026-10-27）
//   跑法：node dsh-plugins/vssaros-agents/test/im-credentials.test.mjs
//
// 为什么要单测：这里有三类"静默错"——
//   ① 优先级写反 ⇒ 用户在设置里填了，却还在用旧的覆盖层/环境变量（改了不生效）；
//   ② secret 泄漏 ⇒ 接口把明文回给浏览器（一旦发生就收不回）；
//   ③ 局部更新把 secret 清掉 ⇒ 只改了 appId，secret 却没了（连不上，界面还显示"已配置"）；
//   ④ **多平台互相覆盖** ⇒ 存 telegram 把 feishu 写没了（一个 accounts 对象里最容易犯的错）。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	describeFeishu, describeFeishuApps, describePlatform, describePlatforms, imAccountsPathOf, maskAppId, maskValue,
	migrateLegacyFeishu, readImAccounts, resolveFeishu, resolveFeishuApp, resolvePlatform, saveFeishu, savePlatform,
} from '../lib/imCredentials.js';
import { IM_PLATFORM_DEFS, IM_PLATFORM_KEYS, isPlatformImplemented, platformDefOf } from '../lib/imPlatforms.js';

let pass = 0;
const fails = [];
const check = (n, fn) => { try { fn(); pass += 1; } catch (e) { fails.push(`${n} → ${String((e && e.message) || e).split('\n')[0]}`); } };
const checkAsync = async (n, fn) => { try { await fn(); pass += 1; } catch (e) { fails.push(`${n} → ${String((e && e.message) || e).split('\n')[0]}`); } };

/* ── 平台定义（单一真源）────────────────────────────────────────────── */
check('★ 定义表：四个平台都已接入，且 implemented 与适配器一致', () => {
	assert.deepEqual(IM_PLATFORM_KEYS, ['feishu', 'telegram', 'discord', 'wecom']);
	/* 2026-10-27：飞书 / Telegram / Discord / 企业微信 四个适配器全部落地。
	   ⚠ 这条断言历史上改过三次（每接一个渠道就要改一次）。
	   现在改成**不钉具体平台**的语义：`implemented` 必须是布尔，
	   且 `false` 只能出现在"确实还没有适配器"的情况下（下面用跨平台集合校验）。 */
	assert.equal(isPlatformImplemented('feishu'), true);
	assert.equal(isPlatformImplemented('telegram'), true);
	assert.equal(isPlatformImplemented('discord'), true);
	assert.equal(isPlatformImplemented('wecom'), true);
	/* 未知平台不能"默认已接入" —— 这才是"不做假入口"的守卫 */
	assert.equal(isPlatformImplemented('nope'), false);
	assert.equal(platformDefOf('nope'), undefined);
	for (const d of IM_PLATFORM_DEFS) {
		assert.ok(d.fields.length > 0, d.key + ' 应有字段');
		assert.ok(d.fields.some((f) => f.required), d.key + ' 应有必填字段');
	}
});
check('字段定义齐（key/label/type；secret 必须是 password）', () => {
	for (const d of IM_PLATFORM_DEFS) {
		for (const f of d.fields) {
			assert.ok(f.key && f.label && f.type, d.key + '.' + f.key + ' 定义不全');
			if (f.secret) { assert.equal(f.type, 'password', f.key + ' 是 secret 就必须 password'); }
		}
	}
});

/* ── 掩码 ─────────────────────────────────────────────────────────────── */
check('打码：长值留前后缀，短值只留前两位', () => {
	assert.equal(maskValue('cli_a1b2c3d4e5f6g7h8'), 'cli_a1…h8');
	assert.equal(maskValue('abc'), 'ab***');
	assert.equal(maskValue(''), '');
	assert.equal(maskAppId, maskValue, 'maskAppId 是兼容别名');
});

/* ── 取值优先级 ───────────────────────────────────────────────────────── */
const root = mkdtempSync(join(tmpdir(), 'vssaros-imcred-'));
const config = { dataRoot: root };
const ENV = { VSSAROS_FEISHU_APP_ID: 'env_id', VSSAROS_FEISHU_APP_SECRET: 'env_sec' };
/** 确定性「官方未连接」回落（不依赖本机 PATH 上的 lark-cli 登录态）。 */
const noOfficial = async () => ({ exitCode: 1, stdout: '', stderr: JSON.stringify({ ok: false, error: { subtype: 'not_configured' } }) });
const offline = (extra = {}) => ({ env: {}, runOfficialCli: noOfficial, ...extra });
const OFFICIAL_CONNECTED = {
	appId: 'cli_official_connected', brand: 'feishu', identity: 'user', verified: true,
	identities: {
		bot: { status: 'not_configured', available: false },
		user: { status: 'ready', available: true, verified: true, userName: '官方用户', openId: 'ou_official_1' },
	},
};
const officialConnectedRun = async ({ args }) => {
	if (args && args[0] === 'auth') { return { exitCode: 0, stdout: JSON.stringify(OFFICIAL_CONNECTED), stderr: '' }; }
	if (args && args[0] === 'config') {
		return { exitCode: 0, stdout: JSON.stringify({ appId: OFFICIAL_CONNECTED.appId, profile: OFFICIAL_CONNECTED.appId }), stderr: '' };
	}
	return { exitCode: 1, stdout: '', stderr: '' };
};
const officialSignedOutRun = async () => ({
	exitCode: 0, stdout: JSON.stringify({ appId: 'cli_official_offline', identities: { user: { status: 'missing', available: false, verified: false } } }), stderr: '',
});

await checkAsync('★ 三档全无 ⇒ 所有平台都是 configured false / source none（不再有内置回落）', async () => {
	const empty = { dataRoot: mkdtempSync(join(tmpdir(), 'vssaros-none-')) };
	const f = await resolvePlatform(empty, 'feishu', offline());
	assert.equal(f.configured, false);
	assert.equal(f.source, 'none');
	assert.deepEqual(f.values, {});
	const r = await resolveFeishu(empty, offline());
	assert.equal(r.appId, '');
	assert.equal(r.appSecret, '');
	const tg = await resolvePlatform(empty, 'telegram', offline());
	assert.equal(tg.configured, false);
	assert.equal(tg.source, 'none');
});

await checkAsync('★ 用户填过的字段优先；半份凭据不会凭空补出 Secret', async () => {
	const own = { dataRoot: mkdtempSync(join(tmpdir(), 'vssaros-own-')) };
	await saveFeishu(own, { appId: 'cli_userownapp', appSecret: 'user-secret' });
	const r = await resolveFeishu(own, offline());
	assert.equal(r.appId, 'cli_userownapp');
	assert.equal(r.appSecret, 'user-secret');
	assert.equal(r.source, 'dsh');
	/* 只填了 App ID、没填 Secret ⇒ 未配置（产品不再内置任何 Secret 可凑）。
	   saveFeishu 不允许半份凭据，直接构造文件模拟手工/旧版本留下的半份记录。 */
	const half = { dataRoot: mkdtempSync(join(tmpdir(), 'vssaros-half-')) };
	writeFileSync(imAccountsPathOf(half), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_userownapp' } } }));
	const h = await resolveFeishu(half, offline());
	assert.equal(h.configured, false);
	assert.equal(h.appSecret, '', '没有内置 Secret 可补，半份凭据就是未配置');
});

await checkAsync('★ 半份凭据不补 Secret；未登记的非默认应用解析为未配置', async () => {
	const half = { dataRoot: mkdtempSync(join(tmpdir(), 'vssaros-builtin-half-')) };
	writeFileSync(imAccountsPathOf(half), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_userownapp' } } }));
	const r = await resolveFeishu(half, offline());
	assert.equal(r.configured, false);
	assert.equal(r.appSecret, '');
	const empty = { dataRoot: mkdtempSync(join(tmpdir(), 'vssaros-builtin-pick-')) };
	await saveFeishu(empty, { appId: 'cli_anotherapp', appSecret: 'another-secret' });
	const picked = await resolveFeishuApp(empty, 'cli_unregistered');
	assert.equal(picked.configured, false);
	assert.equal(picked.appSecret, '');
	assert.equal(picked.isDefault, false);
});

await checkAsync('只有环境变量 ⇒ source=env（且只对飞书生效）', async () => {
	const r = await resolveFeishu(config, offline({ env: ENV }));
	assert.equal(r.source, 'env');
	assert.equal(r.appId, 'env_id');
	const tg = await resolvePlatform(config, 'telegram', offline({ env: ENV }));
	assert.equal(tg.source, 'none', 'telegram 不该被飞书的环境变量顶替');
});

await checkAsync('★ config（IDE 覆盖层）优先于环境变量 ⇒ source=config', async () => {
	const r = await resolveFeishu({ dataRoot: root, feishu: { appId: 'cfg_id', appSecret: 'cfg_sec' } }, offline({ env: ENV }));
	assert.equal(r.source, 'config');
	assert.equal(r.appId, 'cfg_id');
});

await checkAsync('★ dsh 侧文件优先于 config 与环境变量', async () => {
	await savePlatform(config, 'feishu', { appId: 'dsh_id', appSecret: 'dsh_sec' });
	const r = await resolveFeishu({ dataRoot: root, feishu: { appId: 'cfg_id', appSecret: 'cfg_sec' } }, offline({ env: ENV }));
	assert.equal(r.source, 'dsh');
	assert.equal(r.appId, 'dsh_id');
});

await checkAsync('半份凭据不算配置（缺 secret ⇒ 回落下一档）', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-half-'));
	const cfg = { dataRoot: dir, feishu: { appId: 'cfg_id', appSecret: 'cfg_sec' } };
	writeFileSync(imAccountsPathOf(cfg), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'half' } } }), 'utf8');
	const r = await resolveFeishu(cfg, offline());
	assert.equal(r.source, 'config', '半份的 dsh 记录必须被跳过');
});

/* ── 多平台互不干扰 ───────────────────────────────────────────────────── */
await checkAsync('★ 存 telegram 不会把 feishu 写没', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-multi-'));
	const cfg = { dataRoot: dir };
	await savePlatform(cfg, 'feishu', { appId: 'f_id', appSecret: 'f_sec' });
	await savePlatform(cfg, 'telegram', { botToken: 'tg_tok' });
	const accounts = await readImAccounts(cfg);
	assert.equal(accounts.feishu.appId, 'f_id');
	assert.equal(accounts.telegram.botToken, 'tg_tok');
	const f = await describePlatform(cfg, 'feishu', offline());
	const t = await describePlatform(cfg, 'telegram', offline());
	assert.equal(f.configured, true);
	assert.equal(t.configured, true);
	assert.equal(t.fields.botToken, undefined, 'secret 字段不该出现在掩码视图里');
});

await checkAsync('★ 视图里的 implemented 与定义表一致（当前四个平台都已接入）', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-pre-'));
	/* ⚠ 这条早先是「未接入平台可保存，implemented:false」，样本从 discord 换成 wecom；
	   2026-10-27 企业微信也接入后**已经没有未接入平台**，再钉具体平台就必然过期。
	   改成断言语义本身：`implemented` 是布尔、且与 `isPlatformImplemented` 一致。 */
	const d = await savePlatform({ dataRoot: dir }, 'wecom', { corpId: 'ww1', agentId: '1000002', secret: 'sec' });
	assert.equal(d.configured, true);
	assert.equal(typeof d.implemented, 'boolean');
	assert.equal(d.implemented, isPlatformImplemented('wecom'));
});

await checkAsync('describePlatforms 覆盖全部平台且顺序与定义一致', async () => {
	const list = await describePlatforms(config, offline());
	assert.deepEqual(list.map((x) => x.key), IM_PLATFORM_KEYS);
});

/* ── 写语义 ───────────────────────────────────────────────────────────── */
await checkAsync('★ 掩码视图永不回 secret（连序列化都不许出现明文）', async () => {
	const v = await describePlatform({ dataRoot: root }, 'feishu', offline());
	assert.equal(v.hasSecret, true);
	assert.ok(!JSON.stringify(v).includes('dsh_sec'), '序列化里不能出现 secret 明文');
	assert.equal(v.fields.appId, maskValue('dsh_id'));
});

await checkAsync('describeFeishu 兼容视图仍是老形状', async () => {
	const v = await describeFeishu({ dataRoot: root }, offline());
	assert.deepEqual(Object.keys(v).sort(), ['appIdMasked', 'configured', 'hasSecret', 'source']);
});

await checkAsync('★ 局部更新：只改 appId 时 secret 保留', async () => {
	await saveFeishu({ dataRoot: root }, { appId: 'dsh_id2' });
	const r = await resolveFeishu({ dataRoot: root }, offline());
	assert.equal(r.appId, 'dsh_id2');
	assert.equal(r.appSecret, 'dsh_sec', 'secret 必须保留');
});

await checkAsync('secret 传空串 ⇒ 视为"没改"', async () => {
	await saveFeishu({ dataRoot: root }, { appId: 'dsh_id2', appSecret: '' });
	const r = await resolveFeishu({ dataRoot: root }, offline());
	assert.equal(r.appSecret, 'dsh_sec');
});

await checkAsync('secret 传 null ⇒ 清除该字段（随后不算配置）', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-clear-'));
	await savePlatform({ dataRoot: dir }, 'feishu', { appId: 'x_id', appSecret: 'x_sec' });
	const after = await savePlatform({ dataRoot: dir }, 'feishu', { appId: 'x_id', appSecret: null });
	assert.equal(after.hasSecret, false);
	const r = await resolvePlatform({ dataRoot: dir }, 'feishu', offline());
	assert.equal(r.configured, false);
});

await checkAsync('★ 必填缺失 ⇒ 400（不存半份）', async () => {
	await assert.rejects(
		() => savePlatform({ dataRoot: mkdtempSync(join(tmpdir(), 'vssaros-req-')) }, 'feishu', { appId: 'only_id' }),
		(e) => e.httpStatus === 400 && /缺少必填项/.test(e.message),
	);
});

await checkAsync('未知平台 ⇒ 400（并列出支持的平台）', async () => {
	await assert.rejects(
		() => savePlatform({ dataRoot: root }, 'slack', { botToken: 'x' }),
		(e) => e.httpStatus === 400 && /支持 feishu/.test(e.message),
	);
});

await checkAsync('★ 只有人能写（bot ⇒ 403）', async () => {
	await assert.rejects(
		() => savePlatform({ dataRoot: root }, 'feishu', { appId: 'z', appSecret: 'z', actor: { kind: 'bot', agentId: 'coder' } }),
		(e) => e.httpStatus === 403,
	);
});

await checkAsync('全部字段清空 ⇒ 删掉该平台记录', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-del-'));
	await savePlatform({ dataRoot: dir }, 'telegram', { botToken: 'tok' });
	await savePlatform({ dataRoot: dir }, 'telegram', { botToken: null });
	assert.deepEqual(await readImAccounts({ dataRoot: dir }), {});
});

await checkAsync('文件落在 dataRoot 下（便于排查/手工清除）', async () => {
	assert.ok(imAccountsPathOf(config).endsWith('agent-im-accounts.json'));
});


/* ── 旧位置一次性迁移（2026-10-27「数据源统一」）────────────────────── */
await checkAsync('★ 迁移：dsh 侧没有、IDE 覆盖层有 ⇒ 搬进 dsh 文件并记来源', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-mig1-'));
	const cfg = { dataRoot: dir, feishu: { appId: 'ide_id', appSecret: 'ide_sec' } };
	const r = await migrateLegacyFeishu(cfg);
	assert.equal(r.migrated, true);
	const onDisk = await readImAccounts(cfg);
	assert.equal(onDisk.feishu.appId, 'ide_id');
	assert.equal(onDisk.feishu.migratedFrom, 'ide-overlay');
	// 迁移后 source 变成 dsh（不再依赖覆盖层）
	const cur = await resolvePlatform(cfg, 'feishu', offline());
	assert.equal(cur.source, 'dsh');
});

await checkAsync('★ 迁移**不覆盖** dsh 侧已有的凭据（dsh 是权威）', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-mig2-'));
	const cfg = { dataRoot: dir, feishu: { appId: 'ide_id', appSecret: 'ide_sec' } };
	await savePlatform(cfg, 'feishu', { appId: 'dsh_id', appSecret: 'dsh_sec' });
	const r = await migrateLegacyFeishu(cfg);
	assert.equal(r.migrated, false);
	assert.equal(r.reason, 'already-in-dsh');
	const onDisk = await readImAccounts(cfg);
	assert.equal(onDisk.feishu.appId, 'dsh_id', '用户后来在 dsh 侧填的值不能被旧位置盖掉');
});

await checkAsync('★ 半份凭据不搬（搬进去也连不上，只会显示"已配置"却报 unavailable）', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-mig3-'));
	const r = await migrateLegacyFeishu({ dataRoot: dir, feishu: { appId: 'only_id' } });
	assert.equal(r.migrated, false);
	assert.equal(r.reason, 'nothing-to-migrate');
	assert.deepEqual(await readImAccounts({ dataRoot: dir }), {});
});

/* ── B-1（2026-12-25 R1）：存量本地凭据与官方连接器共存 ───────────────── */
await checkAsync('★ B-1：存量 dsh/config/env 凭据 + 官方已连接 ⇒ 官方优先（source=official），describeFeishuApps 含 official 已连接项', async () => {
	for (const kind of ['dsh', 'config', 'env']) {
		const dir = mkdtempSync(join(tmpdir(), `vssaros-b1-${kind}-`));
		const cfg = { dataRoot: dir };
		if (kind === 'dsh') {
			writeFileSync(imAccountsPathOf(cfg), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_legacy', appSecret: 'legacy-sec' } } }));
		} else if (kind === 'config') {
			cfg.feishu = { appId: 'cli_legacy', appSecret: 'legacy-sec' };
		}
		const deps = { env: kind === 'env' ? ENV : {}, runOfficialCli: officialConnectedRun };
		const r = await resolveFeishu(cfg, deps);
		assert.equal(r.source, 'official', kind + ' 存量凭据不应遮住官方已连接态');
		assert.equal(r.connected, true);
		assert.equal(r.appId, OFFICIAL_CONNECTED.appId);
		assert.equal(r.officialStatus.connected, true, kind + ' 缺 officialStatus');
		const apps = await describeFeishuApps(cfg, deps);
		const official = apps.find((a) => a.source === 'official');
		assert.ok(official, kind + ' describeFeishuApps 缺少 official 项');
		assert.equal(official.connected, true);
		assert.equal(official.phase, 'connected');
		assert.equal(official.hasSecret, false);
		assert.equal(apps.filter((a) => a.appId === 'cli_legacy').length, 0, kind + ' 历史默认凭据不应覆盖官方视图');
	}
});

await checkAsync('★ B-1：存量 dsh/config/env 凭据 + 官方未连接 ⇒ 保留历史凭据回落（不死锁）且透出官方状态', async () => {
	for (const kind of ['dsh', 'config', 'env']) {
		const dir = mkdtempSync(join(tmpdir(), `vssaros-b1-off-${kind}-`));
		const cfg = { dataRoot: dir };
		if (kind === 'dsh') {
			writeFileSync(imAccountsPathOf(cfg), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_legacy', appSecret: 'legacy-sec' } } }));
		} else if (kind === 'config') {
			cfg.feishu = { appId: 'cli_legacy', appSecret: 'legacy-sec' };
		}
		const deps = { env: kind === 'env' ? ENV : {}, runOfficialCli: officialSignedOutRun };
		const r = await resolveFeishu(cfg, deps);
		assert.equal(r.source, kind, kind + ' 官方未连接时应保持历史回落');
		assert.equal(r.configured, true);
		assert.equal(r.appId, kind === 'env' ? 'env_id' : 'cli_legacy');
		assert.equal(r.officialStatus.phase, 'signed-out');
		assert.equal(r.officialStatus.connected, false);
		const apps = await describeFeishuApps(cfg, deps);
		const legacy = apps.find((a) => a.source === kind);
		assert.ok(legacy, kind + ' 应保留历史应用项供回落');
		assert.equal(legacy.connected, true);
		const official = apps.find((a) => a.source === 'official');
		assert.ok(official, kind + ' 应透出官方 signed-out 状态供 UI 引导');
		assert.equal(official.connected, false);
		assert.equal(official.phase, 'signed-out');
	}
});

await checkAsync('★ B-1：存量本地凭据 + 官方 unconfigured ⇒ 历史凭据可用，不伪造已连接', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vssaros-b1-unconf-'));
	const cfg = { dataRoot: dir };
	writeFileSync(imAccountsPathOf(cfg), JSON.stringify({ version: 1, accounts: { feishu: { appId: 'cli_legacy', appSecret: 'legacy-sec' } } }));
	const r = await resolveFeishu(cfg, offline());
	assert.equal(r.source, 'dsh');
	assert.equal(r.configured, true);
	assert.equal(r.connected, false);
	assert.equal(r.officialStatus.phase, 'unconfigured');
	const apps = await describeFeishuApps(cfg, offline());
	assert.deepEqual(apps.map((a) => a.source), ['dsh']);
	const d = await describePlatform(cfg, 'feishu', { env: {}, runOfficialCli: officialSignedOutRun });
	assert.equal(d.source, 'dsh');
	assert.equal(d.connected, false);
	assert.equal(d.officialStatus.phase, 'signed-out');
});

try { rmSync(root, { recursive: true, force: true }); } catch { /* 忽略 */ }

const total = pass + fails.length;
if (fails.length) {
	console.log(`\n✗ ${fails.length}/${total} 失败：`);
	fails.forEach((f) => console.log('   - ' + f));
} else {
	console.log(`✓ IM 凭据单测（多渠道）${pass}/${total} 全部通过`);
}
process.exitCode = fails.length ? 1 : 0;
