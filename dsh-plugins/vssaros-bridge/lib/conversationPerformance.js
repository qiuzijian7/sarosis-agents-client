/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Observe only timing metadata; retain every chunk, error and iterator cancellation unchanged. */
export function createStreamTimingListener({ now = () => performance.now(), report = value => console.info('[vssaros-llm-timing]', JSON.stringify(value)) } = {}) {
	let sequence = 0;
	return (options, next) => (async function* () {
		const callId = ++sequence;
		const startedAt = now();
		const meta = { callId, sessionId: options.sessionId, provider: options.provider, model: options.model, purpose: options.purpose };
		const emit = (phase, extra = {}) => {
			try { report({ ...meta, phase, elapsedMs: now() - startedAt, ...extra }); } catch { }
		};
		let firstReasoning = false, firstText = false, outcome = 'cancelled';
		emit('request');
		try {
			for await (const chunk of await next()) {
				if (chunk.type === 'reasoning-delta' && chunk.text && !firstReasoning) { firstReasoning = true; emit('first-reasoning'); }
				if (chunk.type === 'text-delta' && chunk.text && !firstText) { firstText = true; emit('first-text'); }
				if (chunk.type === 'finish') { outcome = chunk.reason?.kind === 'error' ? 'error' : 'finished'; }
				yield chunk;
			}
		} catch (error) {
			outcome = options.signal?.aborted ? 'cancelled' : 'error';
			throw error;
		} finally {
			emit('settled', { outcome });
		}
	})();
}
