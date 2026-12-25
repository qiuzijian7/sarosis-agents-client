// @vssaros/dsh-kb — P0-4 统一入库信封 + 有界幂等异步队列（2026-12-25）
//
// 评审 §5.2.2「统一入库契约」/ §5.2.4「双轨归档」/ §6.3 G1-1：
//   · 所有来源（飞书 IM、飞书云文档、会话轮次/交付物、外部链接/视频）先转成同一个
//     **Ingest Envelope**，再进入有界异步队列；
//   · 幂等去重键 `(source_type, source_id, revision)` + `content_hash`（事件重放不产生重复 raw）；
//   · 有界队列、背压、指数退避重试、最大重试与死信队列可观测（状态/查询接口）；
//   · 规范落盘 `数据源/raw/`（只追加 + 内容哈希去重 + 完整溯源元数据 + 脱敏）。
//
// 纯 Node、零 dsh 依赖 ⇒ 可被守卫/单测直接 import；I/O 只在 `storeRawEnvelope`。

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** 异步状态机：不把"已收到"误报为"已入库/已蒸馏"。 */
export const INGEST_STATUSES = ['received', 'normalized', 'raw_stored', 'distilled', 'framework_linked', 'study_ready', 'failed'];
/** L0 原始证据层唯一落点（相对 vault 根）。 */
export const INGEST_RAW_DIR = '数据源/raw';
const INGEST_SUBDIR = '.ingest';
const DEFAULT_MAX_PENDING = 16384;
const DEFAULT_MAX_ATTEMPTS = 3;
/** ★ R1 整改 L-2：jobs / seen / dead 三张内存表的容量上限（FIFO/LRU 淘汰，防长驻进程无界增长）。 */
const DEFAULT_MAX_HISTORY = 4096;

const sha256 = (value) => createHash('sha256').update(typeof value === 'string' ? Buffer.from(value, 'utf8') : value).digest('hex');
const safeSegment = (value) => String(value ?? '').replace(/[^\w.-]/g, '_').slice(0, 64) || 'unknown';
const str = (value) => typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value));

/**
 * 组装 / 校验入库信封。**不猜**：source_type / source_id / content_hash 必填
 * （给了 content 则自动算 sha256）；其它字段按契约补缺省（不伪造来源/时间之外的信息）。
 */
export function createEnvelope(input = {}) {
	const source_type = str(input.source_type).trim();
	const source_id = str(input.source_id).trim();
	let content_hash = str(input.content_hash).trim().toLowerCase();
	if (!content_hash && (typeof input.content === 'string' || Buffer.isBuffer(input.content))) {
		content_hash = sha256(input.content);
	}
	if (!source_type || !source_id || !/^[a-f0-9]{64}$/.test(content_hash)) {
		throw new Error('Ingest Envelope 需要 source_type / source_id / content_hash（或 content）');
	}
	const revision = input.revision === undefined || input.revision === null || input.revision === '' ? 1 : input.revision;
	return {
		source_type,
		source_id,
		revision,
		content_hash,
		canonical_url: str(input.canonical_url),
		captured_at: str(input.captured_at) || new Date().toISOString(),
		actor: str(input.actor),
		thread_id: str(input.thread_id),
		target_kb: str(input.target_kb),
		visibility: str(input.visibility) || 'local-only',
		status: INGEST_STATUSES.includes(input.status) ? input.status : 'received',
		...(typeof input.content === 'string' ? { content: input.content } : {}),
		...(Array.isArray(input.raw_artifact_refs) ? { raw_artifact_refs: [...input.raw_artifact_refs] } : {}),
		...(input.capture_method ? { capture_method: str(input.capture_method) } : {}),
		...(input.policy_tag ? { policy_tag: str(input.policy_tag) } : {}),
		...(Number.isFinite(input.retention_days) ? { retention_days: input.retention_days } : {}),
		...(input.message_id ? { message_id: str(input.message_id) } : {}),
		...(input.chat_id ? { chat_id: str(input.chat_id) } : {}),
	};
}

/** 幂等主键 `(source_type, source_id, revision)`（消息编辑/重剪由 revision 或 content_hash 区分）。 */
export function identityKeyOf(env) {
	return `${str(env?.source_type)}|${str(env?.source_id)}|${str(env?.revision)}`;
}
/** 内容层幂等键（同一正文/附件无论来自哪个 source_id 都只留一份 raw）。 */
export function contentKeyOf(env) {
	return 'sha256:' + str(env?.content_hash);
}
export function ingestKeyOf(env) {
	return identityKeyOf(env) + '|' + contentKeyOf(env);
}

export function transitionOf(env, next) {
	if (!INGEST_STATUSES.includes(next)) { throw new Error('未知入库状态：' + String(next)); }
	return { ...env, status: next };
}

// ── 脱敏：绝不把明文 Cookie / Token / Secret 写进 raw 或日志 ──────────────────
const SECRET_KEY = /(?:^|[-_.])(?:cookie|token|secret|app_?secret|client_?secret|authorization|password|passwd|api_?key|private_?key|access_?key|session|credential|bearer|jwt|app_?id)(?:$|[-_.])/i;
const SECRET_VALUE = [
	/\bBearer\s+[A-Za-z0-9._\-+/=]+/gi,
	/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
	/(?:cookie|token|secret|password|passwd|api[_-]?key|session)\s*[:=]\s*[^\s,;"'}]+/gi,
];
/** 递归脱敏（对象/数组/字符串）；保留非敏感内容（会话正文、标题、来源 URL）。 */
export function redactSecrets(value) {
	if (typeof value === 'string') {
		let out = value;
		for (const rx of SECRET_VALUE) { out = out.replace(rx, '[REDACTED]'); }
		return out;
	}
	if (Buffer.isBuffer(value)) { return '[REDACTED:buffer]'; }
	if (Array.isArray(value)) { return value.map(redactSecrets); }
	if (value && typeof value === 'object') {
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			out[k] = SECRET_KEY.test(String(k)) ? '[REDACTED]' : redactSecrets(v);
		}
		return out;
	}
	return value;
}

// ── raw 落盘（只追加 + 内容哈希去重 + 完整溯源元数据） ──────────────────────
export function planRawPaths(vaultDir, env) {
	const hash = str(env.content_hash).toLowerCase();
	const dir = join(vaultDir, ...INGEST_RAW_DIR.split('/'), INGEST_SUBDIR, safeSegment(env.source_type), hash.slice(0, 2));
	return {
		dir,
		manifest: join(dir, `${hash}.json`),
		rel: `${INGEST_RAW_DIR}/${INGEST_SUBDIR}/${safeSegment(env.source_type)}/${hash.slice(0, 2)}/${hash}.json`,
	};
}

/**
 * 把一个信封规范落盘到 `数据源/raw/`（只追加、内容哈希去重）。
 * `artifacts: [{ name, bytes }]` 为原件（会话交付物 / 附件 / transcript），按内容哈希只写一次。
 * 返回的 manifest 含完整溯源元数据且**全部脱敏**（绝不含明文 Cookie/Token/Secret）。
 */
export async function storeRawEnvelope({ vaultDir, env, artifacts = [], metadata = {} } = {}) {
	const normalized = createEnvelope(env);
	const { dir, manifest, rel } = planRawPaths(vaultDir, normalized);
	const refs = [];
	await mkdir(dir, { recursive: true });
	for (const artifact of Array.isArray(artifacts) ? artifacts : []) {
		const name = safeSegment(basename(str(artifact?.name) || 'artifact.bin'));
		const bytes = Buffer.isBuffer(artifact?.bytes) ? artifact.bytes : Buffer.from(String(artifact?.bytes ?? ''), 'utf8');
		const digest = sha256(bytes);
		const file = join(dir, `${normalized.content_hash.slice(0, 12)}-${digest.slice(0, 12)}-${name}`);
		let existed = false;
		try { await stat(file); existed = true; } catch { /* 不存在 ⇒ 只追加写 */ }
		if (!existed) {
			const h = await open(file, 'wx');
			try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
		}
		refs.push({
			path: `${INGEST_RAW_DIR}/${INGEST_SUBDIR}/${safeSegment(normalized.source_type)}/${normalized.content_hash.slice(0, 2)}/${basename(file)}`,
			name, sha256: digest, bytes: bytes.length,
		});
	}
	const body = JSON.stringify({
		version: 1,
		envelope: redactSecrets(normalized),
		status: 'raw_stored',
		captured_at: normalized.captured_at,
		stored_at: new Date().toISOString(),
		raw_artifact_refs: refs,
		metadata: redactSecrets(metadata ?? {}),
	}, null, 2) + '\n';
	let duplicate = false;
	try {
		await writeFile(manifest, body, { flag: 'wx' });
	} catch (e) {
		if (e?.code !== 'EEXIST') { return { ok: false, error: String(e?.message ?? e), manifest, rel }; }
		duplicate = true;
	}
	return { ok: true, duplicate, manifest, rel, rawRef: rel, files: refs.map(r => r.path) };
}

/**
 * 有界幂等异步入库队列。
 * `process(env, { attempt, jobId })` 由调用方注入（通常是 storeRawEnvelope）；
 * 返回 `{ ok:true }` 或抛错 / `{ ok:false }` ⇒ 指数退避重试，超过 maxAttempts 进死信。
 */
export function createIngestQueue({
	process: processJob, maxPending = DEFAULT_MAX_PENDING, maxAttempts = DEFAULT_MAX_ATTEMPTS,
	maxHistory = DEFAULT_MAX_HISTORY,
	baseDelayMs = 250, maxDelayMs = 30_000, now = Date.now, sleep: injectedSleep,
} = {}) {
	const jobs = new Map();
	const seen = new Map();
	const pending = [];
	const dead = [];
	const idleWaiters = [];
	/* ★ R1 整改 L-2：退避定时器登记在册，`stop()` 才能清掉并唤醒等待者，
	   否则长退避会让进程停不下来、`whenIdle()` 永久挂起。 */
	const backoffTimers = new Set();
	const defaultSleep = (ms) => new Promise(resolve => {
		const entry = { timer: null, resolve };
		entry.timer = setTimeout(() => { backoffTimers.delete(entry); resolve(); }, ms);
		if (typeof entry.timer?.unref === 'function') { entry.timer.unref(); }
		backoffTimers.add(entry);
	});
	const sleep = injectedSleep || defaultSleep;
	const cap = Math.max(1, Number(maxHistory) || DEFAULT_MAX_HISTORY);
	const trimMap = (map) => {
		while (map.size > cap) {
			const oldest = map.keys().next().value;
			if (oldest === undefined) { break; }
			map.delete(oldest);
		}
	};
	const trimDead = () => { while (dead.length > cap) { dead.shift(); } };
	let running = 0;
	let completed = 0;
	let backpressure = 0;
	let draining = false;
	let stopped = false;

	const backoff = (attempt) => Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
	const settleIdle = () => {
		if (pending.length === 0 && running === 0) {
			for (const waiter of idleWaiters.splice(0)) { waiter(); }
		}
	};

	async function execute(job) {
		for (let attempt = 1; attempt <= maxAttempts && !stopped; attempt++) {
			job.attempts = attempt;
			job.status = 'normalized';
			let result;
			try { result = await processJob?.(job.envelope, { attempt, jobId: job.jobId }); }
			catch (e) { result = { ok: false, error: String(e?.message ?? e) }; }
		if (result && result.ok !== false) {
			/* ★ R1 整改 H-2②：`processJob` 只完成 L0 `storeRawEnvelope`，绝不能报 `study_ready`
			   （不把已收到误报为已入库/已蒸馏）。默认 `raw_stored`，若处理器明确回了状态取它的。 */
			job.status = result.status && INGEST_STATUSES.includes(result.status) ? result.status : 'raw_stored';
			job.result = result;
			completed++;
			return;
		}
			job.error = String(result?.error ?? '入库失败');
			if (attempt < maxAttempts) { await sleep(backoff(attempt)); }
		}
		if (stopped) { return; }
		job.status = 'failed';
		dead.push(job);
		trimDead();
	}

	async function drain() {
		if (draining) { return; }
		draining = true;
		try {
			while (!stopped && pending.length) {
				const job = pending.shift();
				running++;
				try { await execute(job); } finally { running--; }
			}
		} finally {
			draining = false;
			settleIdle();
		}
	}

	return {
		enqueue(input) {
			let env;
			try { env = createEnvelope(input); } catch (e) { return { accepted: false, reason: 'invalid-envelope', error: String(e?.message ?? e) }; }
			const keys = [identityKeyOf(env), contentKeyOf(env)];
			for (const key of keys) {
				if (seen.has(key)) {
					// LRU：命中过的去重键刷新到队尾，热键不会被 FIFO 淘汰（淘汰仍是容量有界的）。
					const jobId = seen.get(key);
					seen.delete(key);
					seen.set(key, jobId);
					return { accepted: false, duplicate: true, jobId };
				}
			}
			if (pending.length + running >= maxPending) {
				backpressure++;
				return { accepted: false, reason: 'backpressure' };
			}
			const jobId = randomUUID();
			const job = { jobId, envelope: env, status: 'received', attempts: 0, error: '', createdAt: now() };
			jobs.set(jobId, job);
			for (const key of keys) { seen.set(key, jobId); }
			trimMap(jobs);
			trimMap(seen);
			pending.push(job);
			void drain();
			return { accepted: true, duplicate: false, jobId };
		},
		status() {
			return {
				pending: pending.length, running, completed, deadLetters: dead.length,
				backpressure, maxPending, maxAttempts, maxHistory: cap,
				jobs: jobs.size, seen: seen.size,
			};
		},
		getJob(jobId) { return jobs.get(jobId); },
		listDeadLetters() { return dead.slice(); },
		whenIdle() {
			if (stopped || (pending.length === 0 && running === 0)) { return Promise.resolve(); }
			return new Promise(resolve => { idleWaiters.push(resolve); });
		},
		/* ★ R1 整改 L-2：`stop()` 清掉在途退避定时器、唤醒 idleWaiters（不永久挂起、不留后台定时器）。 */
		stop() {
			stopped = true;
			for (const entry of backoffTimers) { clearTimeout(entry.timer); entry.resolve(); }
			backoffTimers.clear();
			for (const waiter of idleWaiters.splice(0)) { waiter(); }
		},
	};
}

/**
 * 装**进程内统一入库总线**（跨插件协作，与 `feishuEventBus` 同款：挂 globalThis，
 * 消费者不必 import 本包、HMR 重载不丢）。飞书 IM 入站等来源只需把 Ingest Envelope
 * 交给 `bus.enqueue`，落盘/幂等/重试/死信全部由这里唯一的队列负责。
 */
export function installIngestBus(queue, root = globalThis) {
	const KEY = Symbol.for('vssaros.kbIngest');
	const bus = {
		version: 1,
		enqueue: (env) => queue.enqueue(env),
		status: () => queue.status(),
		deadLetters: () => queue.listDeadLetters(),
		whenIdle: () => queue.whenIdle(),
	};
	root[KEY] = bus;
	return () => { if (root[KEY] === bus) { delete root[KEY]; } };
}
