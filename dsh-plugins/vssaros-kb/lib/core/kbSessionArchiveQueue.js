// Only bounded, generation-tagged session turn pointers are durable; never persist source or output content.
const MAX_PENDING = 256;
const MAX_COMPLETED = 1024;
const MAX_RANGE = 16384;

export function readQueueEntry(input, revision) {
	const { sessionId, turn, from, to } = input ?? {};
	if (typeof sessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(sessionId)
		|| !Number.isSafeInteger(turn) || turn < 0 || !Number.isSafeInteger(revision) || revision < 1
		|| !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to - from >= MAX_RANGE) {
		return null;
	}
	return { sessionId, turn, from, to, revision };
}

function sameTurn(a, b) { return a.sessionId === b.sessionId && a.turn === b.turn && a.revision === b.revision; }

export function readQueue(value, revision) {
	if (!Array.isArray(value.pending) || value.pending.length > MAX_PENDING
		|| !Array.isArray(value.completed) || value.completed.length > MAX_COMPLETED) {
		throw new Error('Invalid session archive state');
	}
	function currentEntries(entries) {
		return entries.flatMap(input => {
			const entry = readQueueEntry(input, input?.revision);
			if (!entry) { throw new Error('Invalid session archive state'); }
			return entry.revision === revision ? [entry] : [];
		});
	}
	return { pending: currentEntries(value.pending), completed: currentEntries(value.completed) };
}

export function addEntry(state, entry) {
	if (state.pending.length >= MAX_PENDING || state.pending.some(item => sameTurn(item, entry))
		|| state.completed.some(item => sameTurn(item, entry))) {
		return false;
	}
	state.pending.push(entry);
	return true;
}

export function removeEntry(state, entry) {
	const i = state.pending.findIndex(item => sameTurn(item, entry) && item.from === entry.from && item.to === entry.to);
	if (i === -1) { return false; }
	state.completed.push(state.pending.splice(i, 1)[0]);
	if (state.completed.length > MAX_COMPLETED) { state.completed.shift(); }
	return true;
}
