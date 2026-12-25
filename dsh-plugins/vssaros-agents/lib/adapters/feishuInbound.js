// @vssaros/dsh-agents — 飞书**入站**骨架（P2）
//
// ── 为什么是"骨架" ──────────────────────────────────────────────────────────
// 飞书的「长连接」不是裸 WebSocket：它用官方 SDK 做 protobuf 握手/心跳/分帧
// （`@larksuiteoapi/node-sdk` 的 `WSClient`）。手写那一层不现实，也不该自己维护。
// 所以这里把**传输层做成注入的**：
//   · 有 SDK 时（P2 真机）：`createSdkTransport()` 用官方 WSClient
//   · 没有 SDK 时：`transport.start()` 抛 `unavailable`，网关如实上报（UI 显示"没装 SDK"）
//   · 单测/演练：注入假 transport，喂事件即可验完整链路
//
// ── 这一层只做三件事 ────────────────────────────────────────────────────────
// ① 解析：飞书事件 → 我们统一的 `msg`（`parseFeishuEvent`，纯函数）
// ② 防环：**bot 自己发的消息**（`sender_type === 'app'`）直接丢
// ③ 重连：断线指数退避（1s→2s→…→30s），`stop()` 后不再重连
//
// 幂等不在这里做 —— 它在 `imSeen.js`（跨重启），因为飞书会重投事件。

import { createHash } from 'node:crypto';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 从 SDK 事件里取出**事件类型**（只用于日志，不含正文）。
 *
 * 为什么单独要一个：排查"飞书到底推没推消息"时，最缺的就是**事件到没到**这一条证据。
 * 之前只有"解析成 ignore"才留痕 ⇒ 事件没来时日志干干净净，看起来像"一切正常"。
 * ⚠ 绝不打印正文/消息内容（那是用户的聊天内容）。
 */
function describeEventType(payload) {
	const t = payload?.header?.event_type
		|| payload?.event?.type
		|| payload?.schema
		|| payload?.type
		|| '未知类型';
	return String(t).slice(0, 60);
}

/** 去掉飞书 @ 占位符（`@_user_1`）并收拾多余空格。 */
export function stripAtPlaceholders(text) {
	return String(text ?? '')
		.replace(/@_user_\d+/g, ' ')
		.replace(/[ \t]{2,}/g, ' ')
		.replace(/[ \t]+\n/g, '\n')
		.trim();
}

/** 从飞书 `content` 里取纯文本（它是 JSON 字符串；解析失败就原样返回）。 */
export function textOfContent(content) {
	const raw = String(content ?? '');
	if (!raw) {
		return '';
	}
	try {
		const j = JSON.parse(raw);
		if (j && typeof j.text === 'string') {
			return stripAtPlaceholders(j.text);
		}
		return '';
	} catch {
		return stripAtPlaceholders(raw);
	}
}

/**
 * 解析飞书事件（纯函数，便于单测）。
 *
 * 返回：
 *   `{ kind:'challenge', challenge }`  —— URL 校验（HTTP 模式用；长连接不走这条，但保留）
 *   `{ kind:'message', msg }`          —— 一条可处理的用户消息
 *   `{ kind:'ignore', reason }`        —— 明确不处理（原因写清，别静默）
 */
export function parseFeishuEvent(payload) {
	const p = payload && typeof payload === 'object' ? payload : {};

	// ① URL 校验（HTTP 模式）
	if (p.type === 'url_verification' || p.challenge) {
		return { kind: 'challenge', challenge: String(p.challenge ?? '') };
	}

	// ② 事件包：v2 结构 `{ header:{event_type}, event:{...} }`
	const eventType = String(p?.header?.event_type ?? p?.event?.type ?? '');
	const ev = p?.event ?? p;
	if (!eventType) {
		return { kind: 'ignore', reason: 'no-event-type' };
	}
	if (eventType !== 'im.message.receive_v1') {
		return { kind: 'ignore', reason: 'unsupported-event:' + eventType };
	}

	const message = ev?.message ?? {};
	// ③ 防环：bot 自己（或别的应用）发的消息不能回灌，否则 IM→bot→IM 会自激
	const senderType = String(ev?.sender?.sender_type ?? message?.sender_type ?? '');
	if (senderType === 'app') {
		return { kind: 'ignore', reason: 'from-app' };
	}

	const chatId = String(message.chat_id ?? ev?.chat_id ?? '').trim();
	const messageId = String(message.message_id ?? '').trim();
	const chatType = String(message.chat_type ?? 'p2p') === 'group' ? 'group' : 'p2p';
	const msgType = String(message.message_type ?? 'text');
	if (!chatId || !messageId) {
		return { kind: 'ignore', reason: 'missing-chat-or-message-id' };
	}
	if (msgType !== 'text') {
		/* P2 只处理文本；图片/文件等如实标注（P4 再说），不要当成空消息丢进去 */
		return { kind: 'ignore', reason: 'unsupported-message-type:' + msgType };
	}

	const mentions = Array.isArray(message.mentions) ? message.mentions : [];
	const text = textOfContent(message.content);
	if (!text) {
		return { kind: 'ignore', reason: 'empty-text' };
	}

	const openId = String(ev?.sender?.sender_id?.open_id ?? ev?.sender?.sender_id?.user_id ?? '').trim();
	const userName = String(ev?.sender?.sender_id?.union_id ?? '').trim();

	return {
		kind: 'message',
		msg: {
			platform: 'feishu',
			chatId,
			chatType,
			messageId,
			userId: openId,
			userName: userName || openId,
			content: text,
			/* 群里是否 @ 了我们的 bot：mention 里带 `bot` 标记，或 key 是 bot 的 open_id。
			   我们不知道自己的 open_id ⇒ 采用「有任意 mention 就算 @」的保守近似，
			   并把原始 mentions 一起带出去（将来可精确匹配）。 */
			mentionsBot: mentions.length > 0,
			mentions: mentions.map((m) => ({
				key: String(m?.key ?? ''),
				name: String(m?.name ?? ''),
				openId: String(m?.id?.open_id ?? ''),
			})),
		},
	};
}

/* ────────────────────────────────────────────────────────────────────────────
 * ★ 2026-12-25（P0-4，评审 §5.2.3）：飞书 IM 入站**多类型**解析 + KB 统一入库桥接。
 *
 * 与 `parseFeishuEvent` 分工（不破坏 Bot 会话逻辑与 VSA-10 统一飞书连接器约束）：
 *   · `parseFeishuEvent` 仍是 **Bot 会话**的唯一入口（只收 text）⇒ 一行未改；
 *   · `parseFeishuInboundMessage` 是 **KB raw 入库**的旁路解析（text/post/image/file/interactive…），
 *     保留 message_id / chat_id / thread_id / actor / 时间；解析失败不丢消息，留原文与原因。
 *   · `feishuIngestEnvelopeOf` 产出统一 Ingest Envelope 的**普通对象**（不 import kb 侧模块，
 *     插件间不能互相 import）；由队列的 `createEnvelope` 再校验，落盘 `数据源/raw/`。
 * ──────────────────────────────────────────────────────────────────────────── */

/** 把 post（富文本）的段落矩阵压成纯文本，并把链接登记成附件。 */
function postParts(obj, attachments) {
	const lines = [];
	if (typeof obj?.title === 'string' && obj.title.trim()) { lines.push(obj.title.trim()); }
	for (const block of Array.isArray(obj?.content) ? obj.content : []) {
		const parts = Array.isArray(block) ? block : [block];
		let line = '';
		for (const el of parts) {
			if (!el || typeof el !== 'object') { continue; }
			const text = String(el.text ?? el.content ?? '');
			if (el.tag === 'a' || el.href) {
				const url = String(el.href ?? el.url ?? '');
				if (url) { attachments.push({ kind: 'link', url, text }); }
				line += text + (url && !text.includes(url) ? `（${url}）` : '');
			} else {
				line += text;
			}
		}
		if (line.trim()) { lines.push(line.trim()); }
	}
	return lines.join('\n');
}

/** 各消息类型的正文 + 附件清单（**绝不丢消息**：拿不到正文也留占位与原始类型）。 */
function inboundBody(msgType, obj, raw) {
	const attachments = [];
	let content = '';
	if (msgType === 'text') {
		content = stripAtPlaceholders(typeof obj?.text === 'string' ? obj.text : raw);
	} else if (msgType === 'post') {
		content = postParts(obj, attachments);
	} else if (msgType === 'image' || msgType === 'sticker') {
		attachments.push({ kind: 'image', key: String(obj?.image_key ?? ''), name: String(obj?.file_name ?? '') });
		content = msgType === 'sticker' ? '[表情贴纸]' : '[图片]';
	} else if (msgType === 'file' || msgType === 'audio' || msgType === 'video' || msgType === 'media') {
		attachments.push({ kind: msgType, key: String(obj?.file_key ?? obj?.image_key ?? ''), name: String(obj?.file_name ?? obj?.file_name ?? '') });
		content = String(obj?.file_name ?? `[飞书${msgType}消息]`);
	} else if (msgType === 'interactive') {
		const elements = Array.isArray(obj?.elements) ? obj.elements : [];
		content = [String(obj?.title ?? ''), ...elements.map(el => typeof el?.text?.content === 'string' ? el.text.content : '')].filter(Boolean).join('\n');
		if (obj?.action) { attachments.push({ kind: 'action', name: String(obj.action) }); }
	} else {
		content = stripAtPlaceholders(typeof obj?.text === 'string' ? obj.text : raw);
	}
	return { content: content.trim() || `[飞书${msgType}消息]`, attachments };
}

/** 飞书 `content` 是 JSON 字符串；解析失败按原样文本处理（不丢消息）。 */
function contentObject(content) {
	const raw = String(content ?? '');
	try {
		const parsed = JSON.parse(raw);
		return { obj: parsed && typeof parsed === 'object' ? parsed : {}, raw };
	} catch { return { obj: {}, raw: stripAtPlaceholders(raw) }; }
}

/**
 * 飞书事件 → **KB 入库用**的完整消息（纯函数）。
 * 保留 message_id / chat_id / chat_type / thread_id / root_id / 发送者 / 时间 / mentions。
 * @returns `{ kind:'message', msg }` / `{ kind:'challenge', challenge }` / `{ kind:'ignore', reason }`
 */
export function parseFeishuInboundMessage(payload) {
	const p = payload && typeof payload === 'object' ? payload : {};
	if (p.type === 'url_verification' || p.challenge) {
		return { kind: 'challenge', challenge: String(p.challenge ?? '') };
	}
	const eventType = String(p?.header?.event_type ?? p?.event?.type ?? '');
	const ev = p?.event ?? p;
	if (!eventType) { return { kind: 'ignore', reason: 'no-event-type' }; }
	if (eventType !== 'im.message.receive_v1') { return { kind: 'ignore', reason: 'unsupported-event:' + eventType }; }
	const message = ev?.message ?? {};
	const senderType = String(ev?.sender?.sender_type ?? message?.sender_type ?? '');
	if (senderType === 'app') { return { kind: 'ignore', reason: 'from-app' }; }
	const chatId = String(message.chat_id ?? ev?.chat_id ?? '').trim();
	const messageId = String(message.message_id ?? '').trim();
	if (!chatId || !messageId) { return { kind: 'ignore', reason: 'missing-chat-or-message-id' }; }
	const msgType = String(message.message_type ?? 'text').toLowerCase();
	const parsed = contentObject(message.content);
	const body = inboundBody(msgType, parsed.obj, parsed.raw);
	const mentions = Array.isArray(message.mentions) ? message.mentions : [];
	const openId = String(ev?.sender?.sender_id?.open_id ?? ev?.sender?.sender_id?.user_id ?? '').trim();
	const userName = String(ev?.sender?.sender_id?.union_id ?? '').trim();
	const stamp = Number(message.create_time ?? ev?.create_time ?? 0);
	const capturedAt = Number.isFinite(stamp) && stamp > 0 ? new Date(stamp).toISOString() : new Date().toISOString();
	return {
		kind: 'message',
		msg: {
			platform: 'feishu',
			msgType,
			chatId,
			chatType: String(message.chat_type ?? 'p2p') === 'group' ? 'group' : 'p2p',
			messageId,
			threadId: String(message.thread_id ?? message.root_id ?? ''),
			rootId: String(message.root_id ?? ''),
			userId: openId,
			userName: userName || openId,
			content: body.content,
			attachments: body.attachments,
			mentionsBot: mentions.length > 0,
			mentions: mentions.map(m => ({ key: String(m?.key ?? ''), name: String(m?.name ?? ''), openId: String(m?.id?.open_id ?? '') })),
			capturedAt,
			createTime: Number.isFinite(stamp) && stamp > 0 ? stamp : 0,
			updateTime: String(message.update_time ?? ''),
			revision: String(message.update_time ?? message.create_time ?? p?.header?.event_id ?? '1'),
			captureMethod: 'feishu_im_event',
		},
	};
}

/**
 * 飞书消息 → 统一 Ingest Envelope（**普通对象**，不依赖 kb 侧模块）。
 * 幂等键：`(feishu_im, message_id, revision)` + 内容哈希；会话保持 local-only、带保留期元数据；
 * 绝不写明文 Cookie/Token/Secret（内容只含消息正文与附件引用）。
 */
export function feishuIngestEnvelopeOf(msg) {
	const m = msg && typeof msg === 'object' ? msg : {};
	const content_hash = createHash('sha256').update(JSON.stringify({
		messageId: String(m.messageId ?? ''), msgType: String(m.msgType ?? ''),
		content: String(m.content ?? ''), attachments: Array.isArray(m.attachments) ? m.attachments : [],
		revision: String(m.revision ?? '1'),
	})).digest('hex');
	return {
		source_type: 'feishu_im',
		source_id: String(m.messageId ?? ''),
		revision: String(m.revision ?? '1'),
		content_hash,
		canonical_url: '',
		captured_at: String(m.capturedAt ?? new Date().toISOString()),
		actor: String(m.userId ?? ''),
		thread_id: String(m.threadId || m.rootId || m.chatId || ''),
		target_kb: '',
		visibility: 'local-only',
		status: 'received',
		message_id: String(m.messageId ?? ''),
		chat_id: String(m.chatId ?? ''),
		capture_method: 'feishu_im_event',
		policy_tag: 'local-only',
		retention_days: 90,
		raw_artifact_refs: (Array.isArray(m.attachments) ? m.attachments : []).map(a => ({
			kind: String(a?.kind ?? ''), key: String(a?.key ?? ''), name: String(a?.name ?? ''), url: String(a?.url ?? ''),
		})),
		content: String(m.content ?? ''),
	};
}

/**
 * 向 KB 侧**统一入库队列**投递信封（跨插件不 import：globalThis 总线契约，
 * 与 `feishuEventBus` 同款）。总线未装（kb 插件未激活）⇒ 如实回 `kb-ingest-unavailable`，
 * 不影响 Bot 会话主链路、不缓存、不重试撞墙。
 */
export function publishIngestEnvelope(envelope) {
	const bus = globalThis[Symbol.for('vssaros.kbIngest')];
	if (!bus || bus.version !== 1 || typeof bus.enqueue !== 'function') {
		return { accepted: false, reason: 'kb-ingest-unavailable' };
	}
	try { return bus.enqueue(envelope); }
	catch (e) { return { accepted: false, reason: 'kb-ingest-error', error: String(e?.message ?? e) }; }
}

/**
 * 建入站网关。
 *
 * `transport` 契约（注入）：
 *   `{ start({ onEvent, onError }) => Promise<{ close(): void|Promise<void> }> }`
 *   —— 只要能"开始收事件 / 关闭"就够了，具体是 SDK 长连接还是假实现由调用方决定。
 *
 * `onMessage(msg)`：解析出的消息（调用方一般接到 `hub.handleInbound`）。
 */
/**
 * 本文件所在包的**安装位置**（用来告诉用户"在哪装依赖"）。
 *
 * 为什么能这么算：本文件在 `<profile>/node_modules/@vssaros/dsh-agents/lib/adapters/`，
 * 上溯 5 层正好是 `<profile>`。装法不同（比如装进项目 node_modules）时，
 * 结果同样是"npm install 在这个目录执行就能被解析到"的那个目录 —— 语义不会错。
 *
 * ⚠ 只说"npm i 后重启 Host"是不够的：用户会在项目目录执行，装到不相干的地方，
 *   然后回来看到**一样的报错** —— 这次真机就差点是这样。
 */
/**
 * 从任意文件路径推出"该在哪个目录装依赖"（纯函数，可测）。
 *
 * 按 `node_modules` 定位，而不是"上溯 N 层"：
 *   · 真机：`<profile>/node_modules/@vssaros/dsh-agents/lib/adapters/x.js` → `<profile>` ✓
 *   · 源码：`G:/…/dsh-plugins/vssaros-agents/lib/adapters/x.js` 里**没有** node_modules
 *     ⇒ 返回空串，让调用方用通用提示。
 *
 * ⚠ 我第一版写的是"上溯 5 层"，在源码环境下返回 `G:\SarosWorkspace` ——
 *   一个看起来很像答案、但完全错误的目录。**宁可返回空，也不给错答案。**
 * ⚠ 同一路径里有多个 `node_modules` 时取**最后一个**（离文件最近的）：
 *   在那安装同样能被解析到（npm 逐级向上查找）。
 */
export function profileDirFrom(filePath) {
	const s = String(filePath ?? '');
	const marker = sep + 'node_modules' + sep;
	const idx = s.lastIndexOf(marker);
	return idx > 0 ? s.slice(0, idx) : '';
}

export function installDirOf() {
	try {
		return profileDirFrom(fileURLToPath(import.meta.url));
	} catch {
		return '';
	}
}

/**
 * 这个错误重试也不会有结果 ⇒ 直接停（缺依赖 / 缺凭据）。
 *
 * 判据用"消息前缀 + 关键字"而不是错误类：`unavailable` 是本项目**约定**的前缀
 * （见各适配器抛错处），不需要为此引入错误类型体系。
 */
export function isUnrecoverableError(e) {
	const msg = String((e && e.message) || e);
	return msg.startsWith('unavailable') || /未安装|缺少 app_id|缺少 app_secret|缺少 Bot Token/.test(msg);
}

export function createFeishuGateway({ transport, onMessage, onRaw, onIngest, log, baseDelayMs = 1000, maxDelayMs = 30_000 } = {}) {
	let handle = null;
	let stopped = false;
	let attempt = 0;
	let timer = null;
	const state = { status: 'idle', attempts: 0, lastError: '', lastEventAt: 0 };

	const note = (level, msg) => {
		try { log?.(level, msg); } catch { /* 忽略 */ }
	};

	function scheduleRetry() {
		if (stopped) {
			return;
		}
		attempt += 1;
		state.attempts = attempt;
		const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
		note('warn', `飞书长连接断开，${delay}ms 后重连（第 ${attempt} 次）`);
		timer = setTimeout(() => { void connect(); }, delay);
		if (typeof timer?.unref === 'function') {
			timer.unref();
		}
	}

	async function connect() {
		if (stopped) {
			return;
		}
		state.status = 'connecting';
		try {
			handle = await transport.start({
				/* 把日志通道交给 transport：SDK 的生命周期（已建立 / 断开 / 重连）必须留痕 ——
				   否则"连接活着但收不到事件"和"连接压根没起来"在日志里长得一模一样
				   （2026-10-29 排查：只有一行"长连接已就绪"，看不出任何差别）。 */
				note: (level, msg) => { note(level, msg); },
				onEvent: (payload) => {
					state.lastEventAt = Date.now();
					/* ★ 2026-10-29：事件**到达**必须留痕。
					   之前只有"解析成 ignore"才打日志 ⇒ **事件根本没来时日志一片干净**，
					   于是分不清"飞书没推"和"推了但被忽略"（2026-10-29 排查时栽在这）。
					   现在任何事件都先打一行：只打**事件类型**，不打正文（隐私）。 */
					note('info', `收到飞书事件：${describeEventType(payload)}`);
					/* ★ 2026-11-04：原始事件先扇出给同进程的其它订阅者（feishuEventBus.js）——
					   同一应用只能有一条连接，别的插件只能从这里拿到消息。出错不影响 Bots 自己的处理。 */
					try { onRaw?.(payload); } catch (e) { note('warn', `事件扇出失败：${String(e?.message ?? e)}`); }
					/* ★ 2026-12-25（P0-4）：KB 统一入库旁路 —— 多类型入站消息都能进
					   `数据源/raw/`。只投递信封，不碰 Bot 会话；失败只记日志，不影响 onMessage。 */
					if (onIngest) {
						try {
							const ingest = parseFeishuInboundMessage(payload);
							if (ingest.kind === 'message') {
								Promise.resolve(onIngest(feishuIngestEnvelopeOf(ingest.msg), ingest.msg)).catch((e) => {
									note('warn', `KB 入库投递失败：${String(e?.message ?? e)}`);
								});
							}
						} catch (e) { note('warn', `KB 入库解析失败：${String(e?.message ?? e)}`); }
					}
					const parsed = parseFeishuEvent(payload);
					if (parsed.kind === 'message') {
						state.status = 'ready';
						attempt = 0;
						Promise.resolve(onMessage?.(parsed.msg)).catch((e) => {
							note('warn', `入站处理失败：${String(e?.message ?? e)}`);
						});
						return;
					}
					if (parsed.kind === 'ignore') {
						note('info', `忽略事件：${parsed.reason}`);
					}
				},
				onError: (e) => {
					state.lastError = String(e?.message ?? e);
					note('warn', `飞书长连接错误：${state.lastError}`);
					try { handle?.close?.(); } catch { /* 忽略 */ }
					handle = null;
					scheduleRetry();
				},
			});
			state.status = 'ready';
			attempt = 0;
			note('info', '飞书长连接已就绪');
		} catch (e) {
			state.status = 'error';
			state.lastError = String(e?.message ?? e);
			/* ★ 2026-10-27 真机反馈：`unavailable`（缺依赖 / 缺凭据）是**不可恢复**的。
			   重试一百次也不会变好，却让界面一直显示"失败（第 1 次重试）"，
			   用户以为"等一会儿就好"，实际要做的是 `npm i` 或去填凭据。
			   ⇒ 直接停下（stopped=true），把原因留给用户看；他处理完再点「启动入站」。 */
			if (isUnrecoverableError(e)) {
				stopped = true;
				note('warn', `飞书入站已停止（不可恢复）：${state.lastError}`);
				return;
			}
			scheduleRetry();
		}
	}

	return {
		id: 'feishu-inbound',
		async start() {
			stopped = false;
			await connect();
		},
		async stop() {
			stopped = true;
			if (timer) { clearTimeout(timer); timer = null; }
			try { await handle?.close?.(); } catch { /* 忽略 */ }
			handle = null;
			state.status = 'stopped';
		},
		state() {
			return { ...state };
		},
	};
}

/**
 * 默认 transport：用官方 SDK 的长连接（`@larksuiteoapi/node-sdk` 的 `WSClient`）。
 *
 * ⚠ 我们这个包**不把 SDK 作为依赖**（几十 MB，且只有真机用）：装了才用，没装就如实报
 *   `unavailable` —— 这一条比"假装连上了"重要得多（否则用户会一直等一个不存在的事件）。
 */
export function createSdkTransport({ appId, appSecret, resolve, importSdk } = {}) {
	return {
		async start({ onEvent, onError, note }) {
			/* transport 层也可能没有日志通道（单测里直接注入假 transport）⇒ 兜底用 console。 */
			const say = (level, msg) => {
				try {
					if (typeof note === 'function') { note(level, msg); return; }
				} catch { /* 忽略 */ }
				try { console.info(`[vssaros-agents][im-in] ${msg}`); } catch { /* 忽略 */ }
			};
			/* ★ 2026-10-27：凭据改成**每次 start 现取**（`resolve`）。
			   原来吃的是 apply 期的快照 ⇒ 用户在设置里填完必须重启 Host 才生效，
			   与"设置里改了应该有反应"的直觉冲突。`resolve` 缺省时回落到静态 appId/appSecret。 */
			let id = String(appId ?? '').trim();
			let secret = String(appSecret ?? '').trim();
			if (typeof resolve === 'function') {
				const r = (await resolve().catch(() => null)) || {};
				id = String(r.appId ?? '').trim() || id;
				secret = String(r.appSecret ?? '').trim() || secret;
			}
			if (!id || !secret) {
				throw new Error('unavailable：缺少 app_id / app_secret（在「设置 → 渠道」里填，或 IDE 设置 → Channel 配置 → Feishu）');
			}
			/* ★ 2026-10-27 方案 C：**包内 vendor 优先**，装完即用。
			   顺序：
			     ① `./vendor/node-sdk/lib/index.js` —— 打进包里的运行时（10.5MB，见 scripts/vendor-lark-sdk.mjs）
			     ② `@larksuiteoapi/node-sdk` —— 用户自己在 profile 里装过的话也能用
			     ③ 两个都没有 ⇒ 报错里给**具体目录 + 可复制命令**（推不出目录时给通用提示）
			   ⚠ 不能只留 ②：新装包的人一律缺 SDK，而"在哪个目录 npm i"是用户不知道的信息。 */
			const loadVendored = () => import('./vendor/node-sdk/lib/index.js');
			const loadNpm = () => import('@larksuiteoapi/node-sdk');
			const loadDefault = async () => {
				let vendorError = null;
				try {
					return await loadVendored();
				} catch (e) {
					vendorError = e;
				}
				try {
					return await loadNpm();
				} catch (npmError) {
					const dir = installDirOf();
					const err = new Error('unavailable：飞书 SDK 不可用（包内自带的那份也没能加载）。'
						+ (dir ? `\n  可手动安装后重试：\n  cd "${dir}"\n  npm i @larksuiteoapi/node-sdk`
							: '\n  可手动安装后重试：在 dsh profile 目录执行 npm i @larksuiteoapi/node-sdk')
						+ `\n  包内：${String((vendorError && vendorError.message) || vendorError).slice(0, 160)}`
						+ `\n  npm ：${String((npmError && npmError.message) || npmError).slice(0, 160)}`);
					throw err;
				}
			};
			const load = importSdk || loadDefault;
			let sdk;
			try {
				sdk = await load();
			} catch (e) {
				/* 测试注入的 importSdk 抛错时走这里；默认路径已在 loadDefault 里成型 */
				throw e instanceof Error ? e : new Error(String(e));
			}
			const WSClient = sdk?.WSClient || sdk?.default?.WSClient;
			if (typeof WSClient !== 'function') {
				throw new Error('unavailable：SDK 里没有 WSClient（版本不匹配）');
			}
			/* ★ 2026-10-29 诊断：把 **SDK 自己的日志**接进来。
			   SDK 默认不打任何连接日志 ⇒ "start() 返回了但握手其实没成" 与 "连上了但飞书不推事件"
			   这两种情况在日志里长得一模一样（都只有我们那两行）。
			   ⚠ 只保留含关键字的行（连接/就绪/事件/订阅/错误/心跳）—— debug 全量太吵。
			   ⚠ logger/loggerLevel 若该 SDK 版本不认，参数会被忽略（无害）。 */
			const sdkKeyword = /connect|ready|receive|event|subscribe|error|fail|clos|reconnect|ping|pong|endpoint|dispatch/i;
			const sdkLog = {
				error: (m) => say('warn', `[sdk] ${String(m).slice(0, 200)}`),
				warn: (m) => say('warn', `[sdk] ${String(m).slice(0, 200)}`),
				info: (m) => { if (sdkKeyword.test(String(m))) { say('info', `[sdk] ${String(m).slice(0, 200)}`); } },
				debug: (m) => { if (sdkKeyword.test(String(m))) { say('info', `[sdk] ${String(m).slice(0, 200)}`); } },
				trace: () => { },
			};
			const client = new WSClient({
				appId: id, appSecret: secret,
				...(sdk && sdk.LoggerLevel && typeof sdk.LoggerLevel.debug === 'number'
					? { loggerLevel: sdk.LoggerLevel.debug } : {}),
				logger: sdkLog,
			});
			/* SDK 的事件回调签名因版本而异：统一按 `{ header, event }` 透传给解析层，
			   解析层对其它形状也是宽容的（见 `parseFeishuEvent`）。
			   ★ 2026-10-29：把 SDK 的**连接生命周期**也接上（onReady / onReconnecting / onReconnected）。
			   之前只接 onEvent/onError ⇒ "连接活着但飞书不推事件"这种故障在日志里毫无痕迹。 */
			say('info', `正在建立飞书长连接（appId=${id.slice(0, 10)}…）`);
			await client.start({
				onEvent: (data) => { try { onEvent?.(data); } catch (e) { onError?.(e); } },
				onError: (e) => {
					say('warn', `SDK 长连接报错：${String((e && e.message) || e).slice(0, 160)}`);
					onError?.(e);
				},
				onReady: () => say('info', 'SDK 长连接已建立（飞书侧已确认）'),
				onReconnecting: () => say('warn', 'SDK 长连接断开，正在重连…'),
				onReconnected: () => say('info', 'SDK 长连接已重连'),
			});
			say('info', '飞书长连接握手完成（等待事件）');
			return { close: () => client.close?.() };
		},
	};
}
