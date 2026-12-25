// @vssaros/dsh-agents — 飞书官方 CLI 的事件流 / 命令 transport（统一认证链路，2026-12-12）
//
// ── 为什么要有这一层 ──────────────────────────────────────────────────────
// 官方飞书插件（@deepseek-ai/dsh-feishu）用 ctx.cliAccounts 注册 lark-cli，
// 在插件页完成应用关联与用户登录，凭据由 lark-cli 自己保管（keychain）、与用户终端共用。
// 本插件原先自建一套 App ID / App Secret（agent-im-accounts.json）+ 自研 WS 长连接，
// 结果：官方插件登录成功，其它插件仍显示「未配置凭据」，飞书发消息没有任何反应。
//
// 官方 lark-cli 自带 event consume im.message.receive_v1（bot 身份、NDJSON 输出），
// 以及 im +messages-send / --profile 等命令 ⇒ 这一层把**官方 CLI 当作唯一凭据与登录入口**：
//   · 入站：spawn 官方 CLI 的 event consume，逐行解析 NDJSON，转成 feishuInbound.js 的
//     parseFeishuEvent 能吃的 { header:{event_type}, event:{...} } 形状；
//   · 出站 / 账号：runCli / resolveOfficialAccount 走同一可执行文件，不再需要 App Secret 明文。
//
// ── 可执行文件定位（优先级）──────────────────────────────────────────────
//   ① 注入的 executable（Host 侧从官方插件的 cliAccounts 注册拿到时传入）
//   ② 环境变量 LARK_CLI_PATH / VSSAROS_LARK_CLI_PATH
//   ③ 从本包位置逐级向上找 node_modules/@larksuite/cli/bin/lark-cli[.exe]
//   ④ 兜底 PATH 上的 lark-cli（Windows 的 .cmd shim 由宿主 shell 处理，不在这里 spawn）
// 找不到时给出 human-readable 的 unavailable 错误（网关据此判定不可恢复）。
//
// ⚠ 绝不打印 / 保存任何 App Secret 或 token；spawn 的 argv 只含命令与公开 id。
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Windows 上官方 @larksuite/cli 安装脚本放下的可执行文件。 */
const EXE_NAME = process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli';

/** 官方事件流的 EventKey（lark-cli event list 中 bot 身份、0 参数的那一条）。 */
export const FEISHU_EVENT_KEY = 'im.message.receive_v1';

/** 单行文本（NDJSON / 命令输出）压成可打印的一行；不碰凭据字段。 */
export function oneLine(value) {
	return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 官方 `lark-cli auth status --verify --json` 的四态解析（对齐 @deepseek-ai/dsh-feishu）：
 *   · connected     user.available === true && user.verified === true
 *   · signed-out    user.status ∈ { missing, not_configured, needs_refresh }
 *   · unverified    user 存在但未通过服务端校验（或状态未知）
 *   · unconfigured  未配置应用（含 `{ok:false,error:{subtype:'not_configured'}}`）或非 JSON
 * 纯函数：不 spawn、不联网，便于测试与 UI 自查。
 * 绝不包含 token / secret；只取公开的 userName / openId / appId。
 */
const AUTH_SIGNED_OUT = new Set(['missing', 'not_configured', 'needs_refresh']);

export function parseLarkAuthStatus(stdout) {
	const shell = {
		connected: false, configured: false, phase: 'unconfigured',
		appId: '', userName: '', openId: '', verified: false, identity: '', error: '',
	};
	let v = null;
	try { v = JSON.parse(String(stdout ?? '')); } catch { return { ...shell, error: 'invalid-json' }; }
	if (!v || typeof v !== 'object' || Array.isArray(v)) { return { ...shell, error: 'invalid-json' }; }
	if (v.ok === false) {
		const err = v.error && typeof v.error === 'object' ? v.error : {};
		const subtype = String(err.subtype ?? '').trim();
		const message = String(err.message ?? '').trim();
		return { ...shell, error: message || subtype || 'not-configured' };
	}
	const appId = String(v.appId ?? '').trim();
	const user = v.identities && typeof v.identities === 'object'
		&& v.identities.user && typeof v.identities.user === 'object' ? v.identities.user : {};
	const userName = String(user.userName ?? '').trim();
	const openId = String(user.openId ?? '').trim();
	const verified = user.verified === true;
	if (!appId) {
		return { ...shell, userName, openId, verified };
	}
	if (user.available === true && verified) {
		return {
			connected: true, configured: true, phase: 'connected',
			appId, userName, openId, verified: true,
			identity: String(v.identity ?? 'user'), error: '',
		};
	}
	const status = String(user.status ?? '').trim();
	const phase = AUTH_SIGNED_OUT.has(status) ? 'signed-out' : 'unverified';
	return {
		connected: false, configured: false, phase,
		appId, userName, openId, verified,
		identity: String(v.identity ?? ''), error: '',
	};
}

/**
 * 从本包位置推 profile 根，再列出官方 CLI 的 bin 候选（覆盖 pnpm 三种落点）：
 *   ① <profile>/node_modules/.ignored/@larksuite/cli/bin/…
 *   ② <profile>/node_modules/@deepseek-ai/dsh-feishu/node_modules/@larksuite/cli/bin/…
 *   ③ <profile>/node_modules/@larksuite/cli/bin/…
 * 真机形态：<profile>/node_modules/@vssaros/dsh-agents/lib/adapters/… → <profile>/node_modules/…
 */
export function officialCliPathCandidatesFrom(filePath) {
	const s = String(filePath ?? '');
	const marker = sep + 'node_modules' + sep;
	const idx = s.lastIndexOf(marker);
	if (idx <= 0) { return []; }
	const root = s.slice(0, idx);
	return [
		join(root, 'node_modules', '.ignored', '@larksuite', 'cli', 'bin', EXE_NAME),
		join(root, 'node_modules', '@deepseek-ai', 'dsh-feishu', 'node_modules', '@larksuite', 'cli', 'bin', EXE_NAME),
		join(root, 'node_modules', '@larksuite', 'cli', 'bin', EXE_NAME),
	];
}

export function officialCliPathFrom(filePath) {
	const list = officialCliPathCandidatesFrom(filePath);
	return list.length ? list[list.length - 1] : '';
}

/** 在 PATH 上解析真实的 lark-cli 可执行文件（返回绝对路径；找不到返回 ''）。 */
async function resolvePathLarkCli(env, exists, platform) {
	const raw = String(env.PATH ?? env.Path ?? env.path ?? '');
	if (!raw) { return ''; }
	const names = platform === 'win32' ? ['lark-cli.exe'] : ['lark-cli'];
	const dirs = raw.split(platform === 'win32' ? ';' : ':').map((d) => d.trim()).filter(Boolean);
	for (const dir of dirs) {
		for (const name of names) {
			const cand = join(dir, name);
			if (await exists(cand).catch(() => false)) { return cand; }
		}
	}
	return '';
}

/** 解析可执行文件：注入 > 环境变量 > 官方包位置（3 种 pnpm 落点）> PATH 上的真实绝对路径 > 裸名兜底。 */
export async function resolveOfficialCli(executable, deps = {}) {
	const env = deps.env || process.env;
	const platform = deps.platform || process.platform;
	const exists = deps.exists || (async (p) => {
		try { await access(p, constants.X_OK); return true; } catch { return false; }
	});
	const candidates = [
		String(executable ?? '').trim(),
		String(env.LARK_CLI_PATH ?? '').trim(),
		String(env.VSSAROS_LARK_CLI_PATH ?? '').trim(),
		...officialCliPathCandidatesFrom(deps.selfPath || fileURLToPath(import.meta.url)),
	].filter(Boolean);
	for (const p of candidates) {
		if (await exists(p).catch(() => false)) { return p; }
	}
	/* PATH 兜底：解析成真实绝对路径 ⇒ 状态检查与事件流启动对同一个可执行文件达成一致。 */
	const onPath = await resolvePathLarkCli(env, exists, platform);
	if (onPath) { return onPath; }
	/* 实在找不到：返回裸名让错误可诊断（checkOfficialAccount 会失败，transport 也会拒绝启动）。 */
	return 'lark-cli';
}

/**
 * 把官方 event consume 的一行 NDJSON 转成 raw 飞书事件。
 * 官方输出是**扁平结构**（chat_id / content / message_id / sender_id / sender_type …，
 * 见 lark-cli event schema im.message.receive_v1），而 parseFeishuEvent 要求 v2 事件包。
 * 已经是 v2 形状时原样返回；无法识别的行返回 null（上层只记事件类型，不记正文）。
 */
export function normalizeOfficialEvent(line) {
	const v = typeof line === 'string' ? (() => { try { return JSON.parse(line); } catch { return null; } })() : line;
	if (!v || typeof v !== 'object') { return null; }
	/* 有些版本把事件包一层 data / event；只取有消息语义的那一层。 */
	const p = (v.data && typeof v.data === 'object' ? v.data : v.event && typeof v.event === 'object' && !v.event.message ? v.event : v);
	if (p.header && p.event) { return p; }
	const msgId = String(p.message_id ?? p.id ?? '').trim();
	const chatId = String(p.chat_id ?? '').trim();
	if (!msgId || !chatId) { return null; }
	const mentions = Array.isArray(p.mentions) ? p.mentions.map((m) => ({
		key: String(m?.key ?? ''),
		name: String(m?.name ?? ''),
		id: { open_id: String(m?.id ?? m?.open_id ?? '') },
	})) : [];
	return {
		header: { event_type: FEISHU_EVENT_KEY, app_id: String(p.app_id ?? '') },
		event: {
			sender: {
				sender_type: String(p.sender_type ?? 'user') === 'app' ? 'app' : 'user',
				sender_id: { open_id: String(p.sender_id ?? ''), union_id: '' },
			},
			message: {
				chat_id: chatId,
				message_id: msgId,
				chat_type: String(p.chat_type ?? 'p2p') === 'group' ? 'group' : 'p2p',
				message_type: String(p.message_type ?? 'text'),
				content: JSON.stringify({ text: String(p.content ?? '') }),
				mentions,
			},
		},
	};
}

/**
 * 跑一条官方 CLI 命令（不等待用户，短命令）。
 * 返回 { exitCode, stdout, stderr }；spawn 失败时抛 unavailable 前缀错误。
 */
export function runOfficialCli({ executable, args = [], timeoutMs = 30_000, stdin } = {}) {
	return new Promise((resolve, reject) => {
		let child;
		try {
			child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
		} catch (e) {
			reject(new Error('unavailable：官方 lark-cli 无法启动：' + oneLine(e?.message ?? e)));
			return;
		}
		let stdout = '';
		let stderr = '';
		let done = false;
		const timer = setTimeout(() => {
			if (done) { return; }
			done = true;
			try { child.kill(); } catch { /* 忽略 */ }
			reject(new Error('官方 lark-cli 命令超时：' + oneLine(args.join(' '))));
		}, timeoutMs);
		child.stdout?.on('data', (d) => { stdout += String(d); });
		child.stderr?.on('data', (d) => { stderr += String(d); });
		child.on('error', (e) => {
			if (done) { return; }
			done = true; clearTimeout(timer);
			reject(new Error('unavailable：官方 lark-cli 无法启动：' + oneLine(e?.message ?? e)));
		});
		child.on('close', (code) => {
			if (done) { return; }
			done = true; clearTimeout(timer);
			resolve({ exitCode: code, stdout, stderr });
		});
		if (stdin !== undefined) {
			try { child.stdin?.end(String(stdin)); } catch { /* 忽略 */ }
		} else {
			try { child.stdin?.end(); } catch { /* 忽略 */ }
		}
	});
}

/**
 * 检查官方连接器状态：跑 `lark-cli auth status --verify --json`（对齐 @deepseek-ai/dsh-feishu）。
 * 只在 `user.available && user.verified === true` 时判 connected；CLI 不可用 / 非 JSON 不抛，回落 unconfigured。
 * 支持依赖注入：`run`（或 deps.run / deps.runOfficialCli / deps.runCli）默认 runOfficialCli。
 */
export async function checkOfficialAccount({ executable, deps = {}, run, runCli, runOfficialCli: runCliOpt, timeoutMs = 20_000 } = {}) {
	const d = deps && typeof deps === 'object' ? deps : {};
	let exe = String(executable ?? '').trim();
	try {
		if (!exe) { exe = await resolveOfficialCli('', d); }
		const invoke = typeof run === 'function' ? run
			: (typeof d.run === 'function' ? d.run
				: (typeof d.runOfficialCli === 'function' ? d.runOfficialCli
					: (typeof d.runCli === 'function' ? d.runCli
						: (typeof runCliOpt === 'function' ? runCliOpt
							: (typeof runCli === 'function' ? runCli : runOfficialCli)))));
		const r = await invoke({ executable: exe, args: ['auth', 'status', '--verify', '--json'], timeoutMs });
		let parsed = parseLarkAuthStatus(r?.stdout);
		/* lark-cli 的 not_configured 错误 JSON 写在 stderr ⇒ stdout 非 JSON 时再解析 stderr。 */
		if (parsed.error === 'invalid-json') {
			const alt = parseLarkAuthStatus(r?.stderr);
			if (alt.error !== 'invalid-json') { parsed = alt; }
		}
		return {
			...parsed,
			configured: parsed.connected,
			cliPath: exe,
			executable: exe,
			exitCode: typeof r?.exitCode === 'number' ? r.exitCode : -1,
		};
	} catch (e) {
		return {
			connected: false, configured: false, phase: 'unconfigured',
			appId: '', userName: '', openId: '', verified: false, identity: '',
			error: oneLine(e?.message ?? e), cliPath: exe, executable: exe, exitCode: -1,
		};
	}
}

/** 解析 config show 的 JSON（appId / profile；appSecret 打码，不读明文）。 */
export async function resolveOfficialAccount({ executable, deps = {}, run, runCli, runOfficialCli: runCliOpt, timeoutMs = 20_000 } = {}) {
	const d = deps && typeof deps === 'object' ? deps : {};
	const checked = await checkOfficialAccount({
		executable, deps: d, run, runCli, runOfficialCli: runCliOpt, timeoutMs,
	});
	const base = {
		configured: false, appId: checked.appId || '', profile: '', source: 'official',
		connected: false, phase: checked.phase || 'unconfigured',
		userName: checked.userName || '', openId: checked.openId || '',
		cliPath: checked.cliPath || '', executable: checked.cliPath || '', error: checked.error || '',
	};
	if (!checked.connected) { return base; }
	let appId = checked.appId || '';
	let profile = '';
	try {
		const invoke = typeof run === 'function' ? run
			: (typeof d.run === 'function' ? d.run
				: (typeof d.runOfficialCli === 'function' ? d.runOfficialCli
					: (typeof d.runCli === 'function' ? d.runCli
						: (typeof runCliOpt === 'function' ? runCliOpt
							: (typeof runCli === 'function' ? runCli : runOfficialCli)))));
		const r = await invoke({ executable: checked.cliPath, args: ['config', 'show'], timeoutMs: 15_000 });
		let body = null;
		try { body = JSON.parse(r?.stdout); } catch { /* 非 JSON ⇒ 用 auth status 的 appId */ }
		if (r?.exitCode === 0 && body && typeof body === 'object') {
			const id = String(body.appId ?? '').trim();
			if (id) { appId = id; }
			profile = String(body.profile ?? '').trim();
		}
	} catch { /* config show 不可用不影响已连接的判断（appId 来自 auth status） */ }
	return { ...base, configured: true, connected: true, phase: 'connected', appId, profile };
}

/**
 * 官方事件流 transport：契约与 createRawWsTransport / createSdkTransport 相同，
 * 即 start({ onEvent, onError, note }) → { close() }。
 *
 * · stdout 每行一条 NDJSON ⇒ normalizeOfficialEvent ⇒ onEvent（只打事件类型日志，不打正文）；
 * · 子进程退出 ⇒ onError（由网关做指数退避重连）；unavailable 类错误直接停；
 * · close() 杀掉子进程并不再触发重连。
 */
export function createOfficialCliTransport({ executable, eventKey = FEISHU_EVENT_KEY, profile = '' } = {}) {
	return {
		async start({ onEvent, onError, note } = {}) {
			const say = (level, msg) => {
				try { if (typeof note === 'function') { note(level, msg); return; } } catch { /* 忽略 */ }
				try { console.info('[vssaros-agents][im-in][official] ' + msg); } catch { /* 忽略 */ }
			};
			let exe = await resolveOfficialCli(executable);
			/* 允许注入的 executable 为裸名（PATH），但 spawn 需要真实路径：解析失败时如实报错。 */
			if (!exe || exe === 'lark-cli') {
				throw new Error('unavailable：找不到官方 lark-cli（请在插件页关联/登录飞书应用，或设置 LARK_CLI_PATH）');
			}
			const args = ['event', 'consume', eventKey, '--as', 'bot'];
			if (profile) { args.push('--profile', profile); }
			say('info', '正在启动官方飞书事件流（' + eventKey + '）');
			let child;
			try {
				child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
			} catch (e) {
				throw new Error('unavailable：官方 lark-cli 事件流无法启动：' + oneLine(e?.message ?? e));
			}
			let stopped = false;
			let buf = '';
			let stderrTail = '';
			const fail = (msg) => {
				if (stopped) { return; }
				stopped = true;
				try { child.kill(); } catch { /* 忽略 */ }
				say('warn', '官方飞书事件流结束：' + msg);
				try { onError?.(new Error(msg)); } catch { /* 忽略 */ }
			};
			const handleLine = (line) => {
				const t = String(line ?? '').trim();
				if (!t) { return; }
				if (!t.startsWith('{')) {
					say('info', '[cli] ' + oneLine(t).slice(0, 160));
					return;
				}
				const ev = normalizeOfficialEvent(t);
				if (!ev) { say('info', '收到官方事件（未识别形状，忽略）'); return; }
				say('info', '收到飞书事件：' + FEISHU_EVENT_KEY);
				try { onEvent?.(ev); } catch (e) { fail('事件处理失败：' + oneLine(e?.message ?? e)); }
			};
			child.stdout?.on('data', (d) => {
				buf += String(d);
				let i;
				while ((i = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					handleLine(line);
				}
			});
			child.stderr?.on('data', (d) => {
				stderrTail = (stderrTail + String(d)).slice(-2000);
				const line = oneLine(d);
				if (line) { say('warn', '[cli] ' + line.slice(0, 200)); }
			});
			child.on('error', (e) => fail('unavailable：官方 lark-cli 事件流无法启动：' + oneLine(e?.message ?? e)));
			child.on('close', (code) => {
				if (stopped) { return; }
				const tail = oneLine(stderrTail).slice(0, 200);
				fail('进程退出（exit ' + String(code) + (tail ? ' · ' + tail : '') + '）');
			});
			return {
				close() {
					if (stopped) { return; }
					stopped = true;
					try { child.kill(); } catch { /* 忽略 */ }
				},
			};
		},
	};
}
