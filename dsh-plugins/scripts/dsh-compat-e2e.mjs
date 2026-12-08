#!/usr/bin/env node
// dsh-compat-e2e.mjs — DS Bot 兼容能力的**真机自检**（2026-11-09）
//
// 分两层：
//   --preflight  只查文件/版本/编译状态，不连任何进程 ⇒ 重启前后都能跑
//   --all        追加连运行中 dev app 的 Host，验证本地 Agent 设置页
//
//   node dsh-plugins/scripts/dsh-compat-e2e.mjs --preflight
//   node dsh-plugins/scripts/dsh-compat-e2e.mjs --all
//   node dsh-plugins/scripts/dsh-compat-e2e.mjs --all --wait 90   # 等 Host 起来
//
// ★ 只做 Host 认证及本地 Agent 设置页自检；不操作桌面。
// ★ Host Cookie 与日志依据：dshHostHttp.ts / dshHostSupervisor.ts。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const MODE = argv.includes('--preflight') ? 'preflight' : 'all';
const WAIT = Number(argv[argv.indexOf('--wait') + 1]) || 0;
const ARG = (flag, fallback) => {
	const at = argv.indexOf(flag);
	return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
};
const DEV_ROOT = ARG('--data-root', join(homedir(), '.vssaros-dev'));
const RUN_DIR = join(DEV_ROOT, 'dsh-run');
const DSH_HOME = join(DEV_ROOT, 'dsh-home');
const DEV_PROFILE = join(DSH_HOME, 'profiles', 'vssaros');

const results = [];
const check = (name, ok, detail = '') => {
	results.push({ name, ok: !!ok, detail });
	console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const skip = (name, why) => { results.push({ name, ok: undefined, detail: why }); console.log(`  skip ${name} — ${why}`); };
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; } };
const text = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PLUGINS = ['vssaros-local-agents', 'vssaros-browser', 'vssaros-chat-surface'];
const repoVersion = (name) => readJson(join(REPO, 'dsh-plugins', name, 'package.json'))?.version;
const installedVersion = (name) => {
	const direct = join(DEV_PROFILE, 'node_modules', `@vssaros/dsh-${name.replace(/^vssaros-/, '')}`, 'package.json');
	const found = readJson(direct)?.version;
	if (found) return found;
	// 也可能落在 .vssaros/plugins/<name>-<ver>-<hash>/ 暂存目录
	const stash = join(DEV_PROFILE, '.vssaros', 'plugins');
	if (!existsSync(stash)) return undefined;
	const dirs = readdirSync(stash).filter((entry) => entry.startsWith(`${name}-`)).sort();
	for (const dir of dirs.reverse()) {
		const version = readJson(join(stash, dir, 'package.json'))?.version;
		if (version) return version;
	}
	return undefined;
};

console.log(`\n== L0 预检（${DEV_ROOT}） ==`);
const nodeMajor = Number(process.versions.node.split('.')[0]);
const nodeMinor = Number(process.versions.node.split('.')[1]);
check('Node ≥ 24.9', nodeMajor > 24 || (nodeMajor === 24 && nodeMinor >= 9), `v${process.versions.node}`);
const bundledRuntime = readJson(join(REPO, 'dsh-plugins', 'dsh-compat.json'))?.bundled;
check(`runtime 契约探针依赖的 bundled=${bundledRuntime} 存在`,
	!!bundledRuntime && existsSync(join(REPO, 'dsh-runtime', bundledRuntime, 'node_modules', '@deepseek-ai', 'dsh-llm', 'package.json')));

for (const name of PLUGINS) {
	const repo = repoVersion(name);
	const installed = installedVersion(name);
	check(`插件版本 · ${name}`, !!repo, `仓库=${repo} 已装=${installed ?? '(未安装)'}${repo && installed && repo !== installed ? ' ⇒ 待 F5 追平' : ''}`);
}
const patch = text(join(DEV_PROFILE, 'cordis.patch.yml'));
const localAgentsEnabled = /id:\s*vssaros-local-agents[\s\S]{0,400}?enabled:\s*true/.test(patch);
check('profile 启用 · vssaros-local-agents', localAgentsEnabled, localAgentsEnabled ? 'enabled:true' : 'enabled:false（功能不会加载）');

const outMain = join(REPO, 'out', 'main.js');
const outApp = join(REPO, 'out', 'vs', 'code', 'electron-main', 'app.js');
check('主进程已编译', existsSync(outMain) && existsSync(outApp),
	existsSync(outMain) && existsSync(outApp) ? '' : '需 npm run transpile-client');

console.log('\n== L1 运行时文件 ==');
const portFile = join(DSH_HOME, 'host-port.json');
const runFiles = existsSync(RUN_DIR) ? readdirSync(RUN_DIR) : [];
check('dsh-run 目录存在', existsSync(RUN_DIR), runFiles.slice(0, 8).join(', '));
check('host-port.json 存在', existsSync(portFile), existsSync(portFile) ? JSON.stringify(readJson(portFile)) : '');
if (existsSync(RUN_DIR)) {
	const logs = runFiles.filter((name) => /^(host|harness)-[0-9a-f]+\.log$/.test(name));
	check('Host / harness 日志存在', logs.length > 0, logs.slice(-3).join(', '));
}

if (MODE === 'preflight') {
	console.log('\n[preflight] 未连接任何进程。加 --all 跑运行时自检。');
	finish();
}

// ── L2 运行时 ────────────────────────────────────────────────────────────
console.log('\n== L2 运行时自检（连接 dev Host） ==');

// Host HTTP：真源是 dsh-home/host.json 的 authUrl/origin；host-*.log 只作回退。
const readHost = () => {
	const state = readJson(join(DSH_HOME, 'host.json'));
	const port = state?.origin ? Number(new URL(state.origin).port) : readJson(portFile)?.port;
	return { state, port };
};
let host = readHost();
for (let i = 0; i < WAIT && !host.port; i += 3) {
	await sleep(3000);
	host = readHost();
}
const { state: hostState, port } = host;
if (!port) {
	skip('SSR 设置页用例', 'host.json / host-port.json 都没有可用端口');
} else {
	const logs = (existsSync(RUN_DIR) ? readdirSync(RUN_DIR) : []).filter((name) => /^host-[0-9a-f]+\.log$/.test(name))
		.map((name) => join(RUN_DIR, name)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
	const candidates = [];
	if (hostState?.authUrl) candidates.push(hostState.authUrl);
	for (const file of logs.slice(0, 2)) {
		const found = text(file).match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[0-9a-f]+/g) ?? [];
		candidates.push(...found.reverse());
	}
	let cookie = '';
	let lastStatus = 0;
	for (const url of candidates.slice(0, 6)) {
		try {
			const exchange = await fetch(url, { redirect: 'manual' });
			lastStatus = exchange.status;
			const raw = exchange.headers.get('set-cookie') ?? '';
			if (exchange.status === 303 && raw) { cookie = raw.split(';')[0]; break; }
		} catch { /* 换下一个候选 */ }
	}
	check('Host auth exchange（303 + Set-Cookie）', !!cookie,
		`status=${lastStatus} 候选=${candidates.length} pid=${hostState?.pid ?? '?'}`);
	if (!localAgentsEnabled) {
		skip('SSR 设置页用例', 'profile 里 vssaros-local-agents 未启用 ⇒ 页面不注册（启用并重启后重跑）');
	} else if (!cookie) {
		skip('SSR 设置页用例', '拿不到 Host Cookie');
	} else {
		{
			const origin = hostState?.origin ?? `http://127.0.0.1:${port}`;
			try {
				const state = await fetch(`${origin}/x/local-agents/api/state`, { headers: { cookie } });
				const body = await state.json().catch(() => ({}));
				check('/x/local-agents/api/state', state.status === 200 && Array.isArray(body.engines),
					`status=${state.status} engines=${body.engines?.length} routes=${body.routes?.length}`);
			} catch (error) { check('/x/local-agents/api/state', false, error.message); }
			try {
				const page = await fetch(`${origin}/x/local-agents/`, { headers: { cookie } });
				const html = await page.text();
				check('SSR 页面含严格 CSP 且零脚本',
					page.status === 200 && html.includes("default-src 'none'") && !html.includes('<script'),
					`status=${page.status}`);
			} catch (error) { check('SSR 页面', false, error.message); }
			try {
				const cross = await fetch(`${origin}/x/local-agents/refresh`, {
					method: 'POST', headers: { cookie, origin: 'http://evil.example' },
				});
				check('跨站 POST 被同源闸拒绝', cross.status === 403, `status=${cross.status}`);
			} catch (error) { check('跨站 POST', false, error.message); }
		}
	}
}

finish();

function finish() {
	const ok = results.filter((row) => row.ok === true).length;
	const bad = results.filter((row) => row.ok === false);
	const skipped = results.filter((row) => row.ok === undefined).length;
	console.log(`\n[dsh-compat-e2e] ${ok} 通过 / ${bad.length} 失败 / ${skipped} 跳过`);
	if (bad.length) { for (const row of bad) console.error(`  - ${row.name}: ${row.detail}`); process.exitCode = 1; }
	process.exit(process.exitCode ?? 0);
}
