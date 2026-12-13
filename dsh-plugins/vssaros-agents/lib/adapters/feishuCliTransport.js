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
 * 从本包位置推 profile 根，再找官方 CLI 的 bin。
 * 真机形态：<profile>/node_modules/@vssaros/dsh-agents/lib/adapters/… → <profile>/node_modules/@larksuite/cli/bin/…
 */
export function officialCliPathFrom(filePath) {
	const s = String(filePath ?? '');
	const marker = sep + 'node_modules' + sep;
	const idx = s.lastIndexOf(marker);
	if (idx <= 0) { return ''; }
	return join(s.slice(0, idx), 'node_modules', '@larksuite', 'cli', 'bin', EXE_NAME);
}

/** 解析可执行文件：注入 > 环境变量 > 官方包位置 > PATH 名。 */
export async function resolveOfficialCli(executable, deps = {}) {
	const env = deps.env || process.env;
	const exists = deps.exists || (async (p) => {
		try { await access(p, constants.X_OK); return true; } catch { return false; }
	});
	const candidates = [
		String(executable ?? '').trim(),
		String(env.LARK_CLI_PATH ?? '').trim(),
		String(env.VSSAROS_LARK_CLI_PATH ?? '').trim(),
		officialCliPathFrom(deps.selfPath || fileURLToPath(import.meta.url)),
	].filter(Boolean);
	for (const p of candidates) {
		if (await exists(p).catch(() => false)) { return p; }
	}
	/* PATH 兜底：不由本层 spawn .cmd，交给宿主 shell 语义；返回裸名让错误可诊断。 */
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

/** 解析 config show 的 JSON（appId / profile；appSecret 打码，不读明文）。 */
export async function resolveOfficialAccount({ executable } = {}) {
	const r = await runOfficialCli({ executable, args: ['config', 'show'], timeoutMs: 15_000 });
	let body = null;
	try { body = JSON.parse(r.stdout); } catch { /* 非 JSON ⇒ 未配置 */ }
	const appId = String(body?.appId ?? '').trim();
	const profile = String(body?.profile ?? '').trim();
	if (r.exitCode !== 0 || !appId) {
		return { configured: false, appId: '', profile: '', source: 'official' };
	}
	return { configured: true, appId, profile, source: 'official' };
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
