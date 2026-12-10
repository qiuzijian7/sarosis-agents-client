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
