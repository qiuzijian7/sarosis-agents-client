import { IMAGE_TOOLS, imagesForResult } from './gallery.js';

export const IMAGE_RESULT_KIND = 'vssaros-image-result';

const EMPTY = Object.freeze({ result: null });

function coordinate(value) {
	return Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
}

function identifier(value) {
	return typeof value === 'string' && value.length > 0;
}

function toolOccurrence(seq) {
	return `tool:${seq}`;
}

function matchCall(event) {
	const data = event.data;
	if (!coordinate(event.seq) || !coordinate(data?.turn) || !coordinate(data.step)
		|| !identifier(data.callId) || !IMAGE_TOOLS.has(data.name)) { return null; }
	return { id: toolOccurrence(event.seq), role: 'start' };
}

function matchResult(event) {
	const data = event.data;
	const message = data?.message;
	const sources = event.sourceEventSeqs;
	// The controller keeps the raw SurfaceOp on both live and paged history.
	// Compaction copies are replacements, not new chat results. The native tool
	// scheduler cites exactly one call; without it leave the old tool view intact.
	if (event.surfaceOp !== 'append' || !coordinate(event.seq)
		|| !Array.isArray(sources) || sources.length !== 1 || !coordinate(sources[0]) || sources[0] >= event.seq
		|| !coordinate(data?.turn) || !coordinate(data.step) || data.error !== undefined
		|| message?.role !== 'tool' || message.source?.kind !== 'tool' || !identifier(message.source.callId)
		|| message.toolCallId !== message.source.callId || !Array.isArray(message.content)
		|| (message.isError !== undefined && message.isError !== false)) { return null; }
	return { id: toolOccurrence(sources[0]), role: 'update' };
}

function matchDispatch(event) {
	const data = event.data;
	if (!coordinate(event.seq) || event.surfaceOp !== undefined || data?.isError !== false || data.error !== undefined
		|| !IMAGE_TOOLS.has(data.name) || !Array.isArray(data.content)
		|| !identifier(data.rootCallId) || !identifier(data.parentCallId) || !identifier(data.subCallId)
		|| data.subCallId === data.parentCallId || data.subCallId === data.rootCallId) { return null; }
	return { id: `ptc:${JSON.stringify([data.rootCallId, data.parentCallId, data.subCallId])}`, role: 'start' };
}

function projectResult(seq, name, content, meta) {
	const media = imagesForResult(name, content, meta).map(({ attachment, originalGif, mediaKey }) => ({ attachment, originalGif, mediaKey }));
	return media.length ? { seq, media } : null;
}

export function createImageResultDefinition() {
	return {
		kind: IMAGE_RESULT_KIND,
		target: 'chat',
		match: { 'tool/call': matchCall, 'tool/result': matchResult, 'tool/ptc-dispatch': matchDispatch },
		start(_context, { event }) {
			if (event.type !== 'tool/ptc-dispatch') { return EMPTY; }
			const { name, content, meta } = event.data;
			return { result: projectResult(event.seq, name, content, meta) };
		},
		update(context, { event }) {
			const state = context.state;
			// The first successful PTC settlement owns the child identity. Native
			// calls instead own their exact sequence, even if a provider reuses an ID.
			if (state.result !== null || event.type !== 'tool/result') { return state; }
			const call = context.start?.event;
			const { turn, step, message, meta } = event.data;
			if (call?.type !== 'tool/call' || call.seq !== event.sourceEventSeqs[0]
				|| call.data.turn !== turn || call.data.step !== step || call.data.callId !== message.source.callId) { return state; }
			const result = projectResult(event.seq, call.data.name, message.content, meta);
			return result === null ? state : { result };
		},
		buildViewNode(context) {
			const data = context.state?.result;
			const current = context.current.get('chat');
			// Read the latest resolved Location; a prepended page can resolve a
			// PTC dispatch that carried no turn/step coordinates of its own.
			const location = data && context.matches.find(({ event }) => event.seq === data.seq)?.location;
			if (!data || (location?.kind !== 'turn' && location?.kind !== 'step')) {
				return current == null ? null : current.visibility === 'hidden' ? current : { ...current, visibility: 'hidden' };
			}
			if (current?.data === data && current.location === location && current.visibility === 'visible') { return current; }
			return {
				key: context.key, id: context.id, kind: IMAGE_RESULT_KIND, target: 'chat',
				groupTree: 'turn', visibility: 'visible', location, anchorSeq: data.seq, data,
			};
		},
	};
}
