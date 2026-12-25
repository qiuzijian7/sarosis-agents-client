import { redactSecrets } from './kbIngestQueue.js';

export function parseMarkedFinalText(value) {
	if (typeof value !== 'string') { return null; }
	const lines = value.replace(/^\uFEFF/, '').split(/\r\n|[\r\n]/);
	const first = lines.findIndex(line => line.trim());
	if (first < 0 || !/^ {0,3}【交付定稿】[ \t]*$/.test(lines[first])) { return null; }
	const body = lines.slice(first + 1).join('\n').trimEnd();
	return body.trim() ? body : null;
}

function assistantText(content) {
	if (typeof content === 'string') { return content; }
	return Array.isArray(content) ? content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n') : '';
}

/** Only a bounded single-turn window from the host's persisted session is accepted. */
export function collectArchiveCandidates({ turn, events, directory }) {
	if (!Number.isSafeInteger(turn) || !Array.isArray(events) || events[0]?.type !== 'turn/start' || events[0].data?.turn !== turn) { return []; }
	const end = events.at(-1);
	if (end?.type !== 'turn/end' || end.data?.turn !== turn || end.data?.reason?.kind !== 'completed') { return []; }
	const files = new Map();
	let human = false;
	let scanningInitialInput = true;
	let firstStepSeen = false;
	let final;
	for (let i = 1; i < events.length - 1; i++) {
		const event = events[i];
		const data = event?.data;
		if (event?.type === 'workspace-root/change' && directory !== undefined) { directory = data?.environment === undefined ? data?.cwd ?? null : null; }
		if (event?.type === 'turn/start' || event?.type === 'turn/end') { return []; }
		if (event?.type === 'step/start') {
			if (firstStepSeen) { scanningInitialInput = false; }
			firstStepSeen = true;
		}
		if (event?.type === 'assistant/message') { scanningInitialInput = false; }
		if (event?.type === 'user/message' && scanningInitialInput && data?.source?.kind === 'user') {
			human = true;
		}
		if (data?.turn !== turn) { continue; }
		if (event.type === 'deliverables/presented' && Array.isArray(data.files)) {
			for (const entry of data.files) {
				if (typeof entry?.path !== 'string' || !entry.path.trim() || files.size >= 100) { continue; }
				files.set(JSON.stringify([directory, entry.path]), { kind: 'file', path: entry.path, ...(directory !== undefined ? { directory } : {}), ...(typeof entry.description === 'string' ? { description: entry.description } : {}) });
			}
		} else if (event.type === 'assistant/message' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) { final = data; }
	}
	if (!human) { return []; }
	const text = final && !final.interrupted ? parseMarkedFinalText(assistantText(final.message?.content)) : null;
	return [...files.values(), ...(text ? [{ kind: 'text', text }] : [])];
}

/**
 * ★ 2026-12-25（P0-4，评审 §5.2.4 轨道 A）：**原始轮次**采集。
 * 与 `collectArchiveCandidates`（只收交付物/定稿）不同，这里收「所有已完成且人类发起的会话」
 * 的用户/助手消息，用于双轨归档的原始证据轨（local-only、脱敏、限界）。
 * 工具调用摘要不采集（避免把系统提示/凭据带进 raw）；敏感字段统一走 `redactSecrets`。
 * @returns `{ turn, text, messages }` / `null`（未完成 / 错回合 / 无消息）
 */
export function collectSessionTranscript({ turn, events, maxChars = 100_000 } = {}) {
	if (!Number.isSafeInteger(turn) || !Array.isArray(events) || events.length < 2) { return null; }
	const first = events[0];
	const end = events.at(-1);
	if (first?.type !== 'turn/start' || first.data?.turn !== turn) { return null; }
	if (end?.type !== 'turn/end' || end.data?.turn !== turn || end.data?.reason?.kind !== 'completed') { return null; }
	const messages = [];
	for (let i = 1; i < events.length - 1; i++) {
		const event = events[i];
		const data = event?.data;
		if (event?.type === 'turn/start' || event?.type === 'turn/end') { return null; }
		if (data?.turn !== undefined && data.turn !== turn) { continue; }
		let role = '';
		if (event.type === 'user/message' && data?.source?.kind === 'user') { role = 'user'; }
		else if (event.type === 'assistant/message' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) { role = 'assistant'; }
		if (!role) { continue; }
		const text = assistantText(data?.message?.content).trim();
		if (text) { messages.push({ role, text: redactSecrets(text) }); }
	}
	if (!messages.length) { return null; }
	const limit = Number.isSafeInteger(maxChars) && maxChars > 0 ? Math.min(maxChars, 100_000) : 100_000;
	const text = redactSecrets(messages.map(m => `${m.role === 'user' ? '用户' : '助手'}：${m.text}`).join('\n')).slice(0, limit);
	return { turn, text, messages };
}
