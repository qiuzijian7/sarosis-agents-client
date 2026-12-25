// @vssaros/dsh-kb — 统一飞书连接器 R1 整改 H-2 回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/feishu-kb-official-profile.test.mjs
//
// 覆盖：官方连接器已连接 + 旧 .kb-settings.json 含 KB_FEISHU_APP_ID 时，
//   执行路径（kb_feishu_spaces / runLarkCli）不注入旧 --profile（对齐官方默认账号）；
//   官方未连接时保持历史 --profile 兼容回落。
// ⚠ 单独一个测试文件：本用例会真实 apply KB 插件并注册 /x/kb 路由，
//   同一进程多次 apply 会被路由 owner 去重拦住（与其它用例共享进程会互相干扰）。
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const HERE = new URL('.', import.meta.url);

/** 写一个假 lark-cli：记录每次调用的参数，并按 connected 返回 auth status JSON。 */
function makeFakeLarkCli(dir, logFile, connected) {
	const status = connected
		? { appId: 'cli_official', brand: 'feishu', identity: 'user', verified: true,
			identities: { bot: { status: 'not_configured', available: false },
				user: { status: 'ready', available: true, verified: true, userName: '官方用户', openId: 'ou_1' } } }
		: { appId: 'cli_official', identities: { user: { status: 'missing', available: false, verified: false } } };
	const js = join(dir, 'fake-lark-cli.cjs');
	writeFileSync(js, [
		"const fs = require('node:fs');",
		`fs.appendFileSync(${JSON.stringify(logFile)}, process.argv.slice(2).join(' ') + '\\n');`,
		"const a = process.argv.slice(2);",
		`if (a[0] === 'auth') { process.stdout.write(${JSON.stringify(JSON.stringify(status))}); }`,
		"else { process.stdout.write('[]'); }",
	].join('\n'), 'utf8');
	if (process.platform === 'win32') {
		const cmd = join(dir, 'fake-lark-cli.cmd');
		writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`, 'utf8');
		return cmd;
	}
	const sh = join(dir, 'fake-lark-cli');
	writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, 'utf8');
	chmodSync(sh, 0o755);
	return sh;
}

test('★ H-2：官方已连接 + 旧 .kb-settings.json 含 KB_FEISHU_APP_ID ⇒ 执行不注入旧 --profile；官方未连接 ⇒ 兼容回落', async () => {
	const FND = await import(new URL('../../vssaros-foundation/lib/index.js', HERE).href);
	const KB = await import(new URL('../lib/index.js', HERE).href);
	/** 跑一次「GET feishu-apps 刷新状态 → 调 kb_feishu_spaces」并返回 wiki 列表命令的 argv 行。 */
	const runCase = async (connected) => {
		const tmp = mkdtempSync(join(tmpdir(), `kb-h2-${connected ? 'on' : 'off'}-`));
		const kbDir = join(tmp, 'knowledge-base');
		mkdirSync(kbDir, { recursive: true });
		const logFile = join(tmp, 'calls.log');
		const fakeExe = makeFakeLarkCli(tmp, logFile, connected);
		writeFileSync(join(kbDir, '.kb-settings.json'), JSON.stringify({
			feishu: { enabled: true, appId: 'cli_legacy', cliPath: fakeExe },
		}), 'utf8');
		const foundation = FND.createFoundationService();
		const tools = new Map();
		const disposers = [];
		let handler;
		const noop = () => () => {};
		const ctx = new Proxy({}, {
			get(_t, key) {
				if (key === 'inject') {
					return (deps, cb) => {
						if (Array.isArray(deps) && deps.includes('webServer')) {
							cb({
								effect: fn => { const d = fn(); if (typeof d === 'function') { disposers.push(d); } return noop(); },
								connection: { requestRejection: () => undefined },
								webServer: { register: spec => { handler = spec.handler; return noop(); } },
							});
						} else if (Array.isArray(deps) && deps.includes('vssarosFoundation')) {
							cb({ vssarosFoundation: foundation });
						}
						return noop();
					};
				}
				if (key === 'effect') { return fn => { try { const d = fn(); if (typeof d === 'function') { disposers.push(d); } return typeof d === 'function' ? d : noop(); } catch { return noop(); } }; }
				if (key === 'get') { return n => (n === 'vssarosFoundation' ? foundation : null); }
				if (key === 'tools') { return { register: definition => { tools.set(definition.name, definition); return noop(); } }; }
				if (key === 'on') { return noop; }
				return undefined;
			},
		});
		try {
			KB.apply(ctx, { dataRoot: tmp });
			assert.ok(typeof handler === 'function', '/x/kb 路由未注册');
			const out = [];
			await handler({ method: 'GET', url: '/x/kb/api/feishu-apps' }, { writeHead() {}, end(b) { out.push(String(b ?? '')); } });
			const json = JSON.parse(out.join('') || '{}');
			assert.equal(json.officialStatus.connected, connected, '官方状态刷新失败');
			const spaced = tools.get('kb_feishu_spaces');
			assert.ok(spaced, '未注册 kb_feishu_spaces 工具');
			await spaced.execute({ cliPath: fakeExe });
			const calls = readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean);
			return calls.filter((line) => line.includes('wiki') && line.includes('+space-list'));
		} finally {
			for (const dispose of disposers.reverse()) { try { dispose(); } catch { /* 忽略 */ } }
			rmSync(tmp, { recursive: true, force: true });
		}
	};
	const on = await runCase(true);
	assert.ok(on.length > 0, '官方已连接场景没有发出 wiki 列表命令');
	for (const line of on) {
		assert.equal(line.includes('--profile'), false, '官方已连接时不应注入旧 --profile：' + line);
		assert.ok(line.includes('wiki +space-list'), line);
	}
	const off = await runCase(false);
	assert.ok(off.length > 0, '官方未连接场景没有发出 wiki 列表命令');
	for (const line of off) {
		assert.ok(line.startsWith('--profile cli_legacy '), '官方未连接时应兼容回落旧 --profile：' + line);
	}
});
