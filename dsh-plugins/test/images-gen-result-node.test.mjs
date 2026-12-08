import assert from 'node:assert/strict';
import test from 'node:test';
import { IMAGE_RESULT_KIND, createImageResultDefinition } from '../vssaros-images-gen/src/image-result-node.js';

const generate = 'vssaros_images_generate';
const batch = 'vssaros_images_batch';
const gifEdit = 'vssaros_images_edit_gif_frame';
const stepLocation = { kind: 'step', turn: { turn: 7 }, step: { turn: 7, step: 3 } };
const turnLocation = { kind: 'turn', turn: { turn: 7 } };
const image = (digit, mediaType = 'image/png') => ({
	attachmentId: `sha256:${digit.repeat(64)}`, mediaType, bytes: 12, width: 2, height: 3,
});
const a = image('a');
const b = image('b');
const gif = { attachmentId: `sha256:${'c'.repeat(64)}`, bytes: 13, name: 'original.gif' };
const block = attachment => ({ type: 'image', attachment });
const event = (type, seq, data, surface) => ({ type, seq, time: 1_000 + seq, data, ...surface });
const call = (seq, name = generate, coordinates = {}, callId = 'same') => event('tool/call', seq, {
	turn: 7, step: 3, callId, name, arguments: '{}', ...coordinates,
});
const result = (seq, source, overrides = {}, message = {}, surfaceOp = 'append') => event('tool/result', seq, {
	turn: 7, step: 3,
	message: { role: 'tool', source: { kind: 'tool', callId: 'same' }, toolCallId: 'same', content: [block(a)], isError: false, ...message },
	...overrides,
}, { surfaceOp, ...(source === undefined ? {} : { sourceEventSeqs: source }) });
const dispatch = (seq, overrides = {}, type = 'tool/ptc-dispatch') => event(type, seq, {
	rootCallId: 'run', parentCallId: 'run', subCallId: 'run:ptc:0', name: generate,
	arguments: {}, isError: false, content: [block(a)], ...overrides,
});

// Minimal driver of Conversation's public match/start/update/build contract. It
// preserves context-scoped keys and allows replacing snapshots as history prepends.
function assembler() {
	const definition = createImageResultDefinition();
	const contexts = new Map();
	return {
		definition,
		append(event, location = stepLocation) {
			const found = typeof definition.match === 'function' ? definition.match(event) : definition.match[event?.type]?.(event);
			if (!found) { return; }
			assert.notEqual(found.exclusive, true);
			const { id, role } = found;
			const key = `${definition.kind.length}:${definition.kind}${id}`;
			const context = contexts.get(key) ?? { key, kind: definition.kind, id, matches: [], current: new Map() };
			contexts.set(key, context);
			const match = { event, role, location };
			context.matches.push(match);
			if (context.start === undefined && role === 'start') {
				assert.equal(context.matches.length, 1, 'real Conversation disallows an update before its start on live append');
				context.start = match;
				context.state = definition.start(context, match);
			} else if (context.state !== undefined) {
				context.state = definition.update(context, match);
			}
		},
		relocate(seq, location) {
			for (const context of contexts.values()) {
				context.matches = context.matches.map(match => {
					if (match.event.seq !== seq) { return match; }
					const next = { ...match, location };
					if (context.start === match) { context.start = next; }
					return next;
				});
			}
		},
		visible() {
			return [...contexts.values()].flatMap(context => {
				const row = definition.buildViewNode(context);
				if (row !== null) { assert.equal(row.key, context.key); }
				if (context.current.get('chat')) { assert.notEqual(row, null, 'published nodes must hide, not withdraw'); }
				context.current.set('chat', row);
				return row?.visibility === 'visible' ? [row] : [];
			}).sort((left, right) => left.anchorSeq - right.anchorSeq);
		},
	};
}

test('holds a native image card until the append result cites its prior call', () => {
	const view = assembler();
	assert.equal(IMAGE_RESULT_KIND, 'vssaros-image-result');
	assert.equal(view.definition.kind, IMAGE_RESULT_KIND);
	assert.equal(view.definition.target, 'chat');
	view.append(call(10));
	assert.deepEqual(view.visible(), []);
	view.append(result(11, [10]), turnLocation);
	const [row] = view.visible();
	assert.equal(row.kind, IMAGE_RESULT_KIND);
	assert.equal(row.target, 'chat');
	assert.equal(row.groupTree, 'turn');
	assert.equal(row.anchorSeq, 11);
	assert.equal(row.location, turnLocation);
	assert.deepEqual(row.data, { seq: 11, media: [{ attachment: a, originalGif: undefined, mediaKey: `${a.attachmentId}:` }] });
	assert.equal(view.visible()[0], row);
});

test('keeps independently cited occurrences with the same native call identity', () => {
	const view = assembler();
	view.append(call(10));
	view.append(call(11));
	view.append(result(12, [10]));
	view.append(result(13, [11], {}, { content: [block(b)] }));
	view.append(result(14, [10], {}, { content: [block(b)] }));
	assert.deepEqual(view.visible().map(row => [row.data.seq, row.data.media[0].attachment]), [[12, a], [13, b]]);
});

test('does not attribute media to an absent, wrong-scope, mismatched or foreign invocation', () => {
	const view = assembler();
	view.append(call(10));
	view.append(call(11, 'other_tool'));
	view.append(result(12, undefined));
	view.append(result(13, []));
	view.append(result(14, [9]));
	view.append(result(15, [10, 11]));
	view.append(result(16, [10], { turn: 6 }));
	view.append(result(17, [10], { step: 4 }));
	view.append(result(18, [10], {}, { source: { kind: 'tool', callId: 'other' }, toolCallId: 'other' }));
	view.append(result(19, [11]));
	assert.deepEqual(view.visible(), []);
});

test('keeps model-visible compaction copies from creating or displacing chat cards', () => {
	const view = assembler();
	view.append(call(10));
	view.append(result(11, [10]));
	const [original] = view.visible();
	const replacement = result(15, [11], { meta: { images: [{ attachment: b }] } }, {}, { op: 'replace', startSeq: 11, endSeq: 11 });
	view.append(JSON.parse(JSON.stringify(replacement)));
	assert.deepEqual(view.visible(), [original]);
	const history = assembler();
	history.append(JSON.parse(JSON.stringify(call(10))));
	history.append(JSON.parse(JSON.stringify(result(11, [10]))));
	history.append(JSON.parse(JSON.stringify(replacement)));
	assert.deepEqual(history.visible().map(row => row.data), [original.data]);
});

test('does not project malformed, failed or non-append tool results', () => {
	const view = assembler();
	view.append(call(10));
	view.append(result(11, [10], {}, { role: 'assistant' }));
	view.append(result(12, [10], {}, { source: { kind: 'model', callId: 'same' } }));
	view.append(result(13, [10], {}, { toolCallId: 'fake' }));
	view.append(result(14, [10], {}, { isError: true }));
	view.append(result(15, [10], {}, { isError: 'false' }));
	view.append(result(16, [10], { error: null }));
	view.append(result(17, [10], {}, {}, { op: 'append' }));
	view.append({ ...result(18, [10]), surfaceOp: undefined });
	view.append(result(19, [10], { message: null }));
	view.append(event('tool/result', 20, null));
	view.append(event('assistant/live-chunk', 20.25, { turn: 7, step: 3, chunk: { type: 'tool-call-delta' } }));
	assert.deepEqual(view.visible(), []);
});

test('projects deduplicated attachments from successful batch rows after PTC spill', () => {
	const view = assembler();
	view.append(dispatch(10, { name: batch, content: [{ type: 'text', text: 'spilled' }], meta: { results: [
		{ ok: true, images: [{ attachment: a }, { attachment: a }] },
		{ ok: false, images: [{ attachment: b }] },
		{ ok: true, images: [{ attachment: { ...b, width: 0 } }, { attachment: { ...b, attachmentId: 'https://example.com' } }] },
	] } }));
	assert.deepEqual(view.visible().map(row => row.data.media.map(item => item.attachment)), [[a]]);
});

test('preserves GIF original metadata while deduplicating its preview content block', () => {
	const view = assembler();
	view.append(call(10, gifEdit));
	view.append(result(11, [10], { meta: { images: [{ attachment: a, originalGif: gif }] } }));
	assert.deepEqual(view.visible()[0].data.media, [{ attachment: a, originalGif: gif, mediaKey: `${a.attachmentId}:${gif.attachmentId}` }]);
});

test('deduplicates PTC settlements by root, parent and child, never by attachment', () => {
	const view = assembler();
	view.append(dispatch(10, {}, 'tool/ptc-dispatch-start'));
	assert.deepEqual(view.visible(), []);
	view.append(dispatch(11));
	view.append(dispatch(12, { content: [block(b)] }));
	view.append(dispatch(13, { subCallId: 'run:ptc:1' }));
	view.append(dispatch(14, { rootCallId: 'another-root' }));
	view.append(dispatch(15, { parentCallId: 'another-parent' }));
	assert.deepEqual(view.visible().map(row => [row.data.seq, row.data.media[0].attachment]), [[11, a], [13, a], [14, a], [15, a]]);
});

test('rejects failed, malformed, unsupported and non-attachment PTC results', () => {
	const view = assembler();
	view.append(dispatch(10, { isError: true }));
	view.append(dispatch(11, { isError: 'false', subCallId: 'run:ptc:1' }));
	view.append(dispatch(12, { error: null, subCallId: 'run:ptc:2' }));
	view.append(dispatch(13, { name: 'other_tool', subCallId: 'run:ptc:3' }));
	view.append(dispatch(14, { parentCallId: '' }));
	view.append(dispatch(15, { rootCallId: undefined }));
	view.append(dispatch(16, { subCallId: 'run:ptc:4', content: [{ type: 'text', text: 'file:///elsewhere.png' }] }));
	assert.deepEqual(view.visible(), []);
});

test('waits for the real PTC turn when an older window initially lacks location', () => {
	const view = assembler();
	view.append(dispatch(10), { kind: 'session' });
	assert.deepEqual(view.visible(), []);
	view.relocate(10, stepLocation);
	const [row] = view.visible();
	assert.equal(row.location, stepLocation);
	assert.equal(row.anchorSeq, 10);
	view.relocate(10, { kind: 'unresolved' });
	assert.deepEqual(view.visible(), []);
});
