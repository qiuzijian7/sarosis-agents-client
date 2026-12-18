/** Host diagnostics: allowlisted metadata, bounded logging. No message content, credentials, cookie or request URL. */
import { performance } from 'node:perf_hooks';
const MARK = '[vssaros-conn]';
export const enabledBy = config => { let value; try { value = typeof config?.vssarosConnectionDiagnostics?.decode === 'function' ? config.vssarosConnectionDiagnostics.decode() : config?.vssarosConnectionDiagnostics?.decode; } catch {} return Number(value) === 1; };
export const label = value => typeof value === 'string' && /^[\w.:-]{1,64}$/.test(value) ? value : undefined;
export const safeCount = value => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.round(value))) : undefined;
export const line = event => `${MARK} ${JSON.stringify(event)}`;
export function emit(event, write = console.log) { try { write(line(event)); } catch {} }
export function safeField(key, value) { if (typeof value === 'string' && ['phase','state','visibility','sendPhase','namespace'].includes(key)) { return label(value); } if (typeof value === 'boolean' && ['ready','domReady','composerVisible','writeBlocked','receiveBlocked','compression'].includes(key)) { return value; } return typeof value === 'number' ? safeCount(value) : undefined; }
function allowed(body, keys) { const result = {}; for (const key of keys) { const value = safeField(key, body?.[key]); if (value !== undefined) { result[key] = value; } } return result; }
function metadata(body) { return { phase: label(body.phase), code: label(body.code), payloadBytes: safeCount(body.payloadBytes), bufferedBytes: safeCount(body.bufferedBytes), socketBufferedBytes: safeCount(body.socketBufferedBytes), receiveBacklogBytes: safeCount(body.receiveBacklogBytes), writeBlocked: safeField('writeBlocked', body.writeBlocked), receiveBlocked: safeField('receiveBlocked', body.receiveBlocked), maxFrameAgeMs: safeCount(body.maxFrameAgeMs), ready: safeField('ready', body.ready), pongs: safeCount(body.pongs), status: label(body.status) }; }
/** Opt-in phase logs. Stream payloads and raw errors never reach the writer; original terminal values are returned. */
export function observeProgress(host, { enabled = enabledBy(process.env), write = console.log, now = () => performance.now() } = {}) {
	if (!enabled) { return; } let call = 0; const seen = new WeakSet();
	host?.on?.('llm/stream', async function* (request, next) {
		if (typeof next !== 'function' || seen.has(request)) { return yield* actualNext(); }
		const provider = label(request.provider), model = label(request.model); if (!provider || !model) { return yield* actualNext(); }
		function actualNext() { return next(); }
		seen.add(request); const started = now(); let phase, done = false, finished = false, reported = false;
		const report = (event, outcome, detail) => { if (event === 'outcome' || event === 'cancelled') { if (reported) { return; } reported = true; } try { emit({ source: 'host-llm', provider, model, session: label(request.sessionId), purpose: label(request.purpose), call: `${process.pid.toString(36)}-${++call}`, event, elapsedMs: safeCount(now() - started), ...(outcome ? { outcome: label(outcome) } : {}), ...(detail ? { phase: label(detail) } : {}) }, write); } catch {} };
		try {
			const stream = actualNext();
			if (!stream || typeof stream.next !== 'function') { return yield* stream; }
			while (true) {
				const step = await stream.next(); if (step.done) { done = true; if (!finished) { report('outcome', phase ? 'before-finish' : 'no-output'); } return step.value; }
				const chunk = step.value, kind = chunk?.type;
				if (!phase && chunk && kind !== 'finish' && kind !== 'usage') { const isText = ['text-delta','reasoning-delta','thinking'].includes(kind), raw = chunk.text ?? chunk.delta ?? chunk.content; const nonempty = typeof raw === 'string' ? raw.length > 0 : raw != null && typeof raw === 'object' && Object.keys(raw).length > 0; if (!isText || nonempty) { phase = kind; report(['reasoning-delta','thinking'].includes(kind) ? 'first-reasoning' : isText ? 'first-output' : 'first-activity', undefined, kind); } }
				if (kind === 'finish') { report('outcome', chunk.reason?.kind === 'error' ? 'model-error' : chunk.reason?.kind === 'stop' ? 'stop' : chunk.reason?.kind === 'length' ? 'length' : 'other', kind); }
				yield chunk;
			}
		} catch (error) { if (!done) { report(request.signal?.aborted ? 'cancelled' : 'outcome', request.signal?.aborted ? 'cancelled' : 'model-error'); } throw error; } finally { if (!done && !phase) { report(request.signal?.aborted ? 'cancelled' : 'outcome', request.signal?.aborted ? 'cancelled' : 'before-finish'); } }
	});
}
