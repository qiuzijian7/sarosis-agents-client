import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { decodeGif, encodeGif, GIF_LIMITS } from '../vssaros-images-gen/lib/gif-media.js';
import { createGifRoute, gifFrameCodec, GIF_PATH } from '../vssaros-images-gen/lib/gif-host.js';

const plugin = () => import('../vssaros-images-gen/lib/index.js');
const tools = ['vssaros_images_models', 'vssaros_images_generate', 'vssaros_images_batch', 'vssaros_images_edit', 'vssaros_images_edit_gif_frame'];
const ref = { attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', bytes: 8, width: 1, height: 1 };
const otherRef = { ...ref, attachmentId: `sha256:${'a'.repeat(8)}${'b'.repeat(56)}` };
const png = Buffer.from('89504e470d0a1a0a', 'hex');
const url = 'https://images.example.com/image.png?signature=secret';
const model = 'picture_banana_2';
const edit = { prompt: ' recolor ', attachmentId: ref.attachmentId };
const execFor = (...content) => ({ signal: new AbortController().signal, agent: { session: { deriveMessages: () => [{ role: 'user', content }] } } });
const imageBlock = attachment => ({ type: 'image', attachment });

async function fixture({ signedIn = true, generate, save, lightAI = true, store = true } = {}) {
	const calls = [];
	const download = [];
	const reads = [];
	const saves = [];
	const svc = {
		status: async () => ({ signedIn, userId: 'private-account', cookie: 'never return this' }),
		models: async kind => { assert.equal(kind, 'image'); return { models: [{ id: model, name: 'Nano Banana 2' }, { id: 'picture_midjourney_8_2', name: 'Midjourney' }], defaultModel: model }; },
		generate: async (kind, args, opts) => { calls.push({ kind, args, opts }); return generate ? generate(args, opts) : { modelId: model, images: [{ url }] }; },
	};
	const attachments = {
		readImage: async (value, signal) => { reads.push({ value, signal }); return { ref: value, data: png }; },
		saveImage: async value => { saves.push(value); return save ? save(value) : ref; },
	};
	const services = { vssarosLightAI: lightAI ? svc : undefined, attachments: store ? attachments : undefined };
	const { createToolDefinitions } = await plugin();
	const defs = createToolDefinitions(name => services[name], async (value, options) => { download.push({ value, options }); return { data: png, mediaType: 'image/png' }; });
	return { defs, calls, reads, saves, download, run: (i, args, exec = execFor()) => defs.find(d => d.name === tools[i]).execute(args, exec) };
}

test('isolated tool registration, disposable approvals, and old tools unaffected', async () => {
	const { apply } = await plugin();
	const names = new Set(['image_generate', 'generate_images', 'edit_image']);
	const disposers = []; let gate, route;
	const ctx = { get: () => undefined, effect: fn => disposers.push(fn()), tools: { register: def => { names.add(def.name); return () => names.delete(def.name); } }, on: (event, listener) => { assert.equal(event, 'tools/pre-execute'); gate = listener; return () => { gate = null; }; } };
	ctx.webServer = { register(value) { route = value; return () => { route = null; }; } };
	ctx.inject = (names, callback) => { assert.deepEqual(names, ['webServer', 'sessionQuery', 'attachments']); callback(ctx); };
	apply(ctx);
	assert.deepEqual([...names].slice(3).sort(), [...tools].sort());
	assert.equal(route.path, GIF_PATH);
	for (const name of tools.slice(1)) { assert.equal((await gate({ name, arguments: { prompts: ['one', 'two'] } }, () => ({ kind: 'allow' }))).kind, 'ask'); }
	for (const name of [tools[0], 'image_generate', 'generate_images', 'edit_image']) { assert.equal((await gate({ name }, () => ({ kind: 'deny' }))).kind, 'deny'); }
	for (const dispose of disposers.reverse()) { dispose(); }
	assert.equal(gate, null); assert.equal(names.size, 3); assert.equal(route, null);
});

test('empty or incompatible requests never submit; model lookup exposes no identity', async () => {
	const h = await fixture({ signedIn: false });
	const catalog = await h.run(0, {});
	assert.equal(catalog.defaultModel, model); assert.equal(catalog.signedIn, false);
	assert.doesNotMatch(JSON.stringify(catalog), /private-account|cookie/);
	await assert.rejects(h.run(1, { prompt: 'valid' }), /登录/);
	assert.equal(h.calls.length, 0);
	const live = await fixture();
	for (const args of [{ prompt: ' ' }, { prompt: 'p', model: 'video_hunyuan' }, { prompt: 'p', url }]) { await assert.rejects(live.run(1, args)); }
	await assert.rejects(live.run(2, { prompts: Array(11).fill('p') }), /1–10/);
	await assert.rejects(live.run(2, { prompts: ['p', ' '] }), /提示词/);
	await assert.rejects(live.run(3, { ...edit, model: 'picture_midjourney_8_2' }, execFor(imageBlock(ref))), /改图/);
	assert.deepEqual(live.calls, []);
	await assert.rejects((await fixture({ lightAI: false })).run(0, {}), /LightAI.*服务/);
	const noStore = await fixture({ store: false });
	await assert.rejects(noStore.run(1, { prompt: 'p' }), /附件服务/);
	assert.deepEqual(noStore.calls, []);
});

test('only a current session image reference authorizes editing, including an unambiguous short handle', async () => {
	const h = await fixture();
	for (const [args, exec] of [
		[edit, execFor({ type: 'text', text: ref.attachmentId }, { type: 'file', attachment: ref }, imageBlock(otherRef))],
		[{ ...edit, attachmentId: 'sha256:aaaaaaaa' }, execFor(imageBlock(ref), imageBlock(otherRef))],
		[{ ...edit, attachmentId: url }, execFor(imageBlock(ref))],
		[{ ...edit, attachmentId: 'C:/photo.png' }, execFor(imageBlock(ref))],
		[{ ...edit, attachmentId: 'data:image/png;base64,abcd' }, execFor(imageBlock(ref))],
	]) { await assert.rejects(h.run(3, args, exec), /附件|会话/); }
	assert.deepEqual(h.reads, []); assert.deepEqual(h.calls, []);
	const exec = execFor(imageBlock(ref), imageBlock(ref));
	const result = await h.run(3, { ...edit, attachmentId: 'sha256:aaaaaaaa' }, exec);
	assert.deepEqual(h.reads, [{ value: ref, signal: exec.signal }]);
	assert.deepEqual(h.calls, [{ kind: 'image', args: { prompt: 'recolor', modelId: model, imageInput: 'data:image/png;base64,' + png.toString('base64') }, opts: { signal: exec.signal } }]);
	assert.deepEqual(result, { modelId: model, images: [{ attachment: ref }] });
	assert.doesNotMatch(JSON.stringify(result), /signature|data:/);
});

test('archive failure is not success and batch preserves order and isolation', async () => {
	const h = await fixture({
		generate: args => ({ modelId: model, images: args.prompt === 'empty' ? [] : [{ url }] }),
		save: value => { if (value === undefined) { throw Error('unexpected input'); } return ref; },
	});
	const batch = await h.run(2, { prompts: [' first ', 'empty', 'third'] });
	assert.deepEqual(batch.results.map(x => [x.index, x.ok]), [[0, true], [1, false], [2, true]]);
	assert.match(batch.results[1].error, /没有返回/);
	assert.equal(batch.cancelled, false);
	assert.deepEqual(h.calls.map(c => c.args.prompt), ['first', 'empty', 'third']);
	const badStore = await fixture({ save: () => { throw Error('C:/private/path'); } });
	await assert.rejects(badStore.run(1, { prompt: 'p' }), e => /保存.*失败/.test(e.message) && !e.message.includes('C:/private'));
	const def = h.defs.find(d => d.name === tools[2]);
	assert.equal(def.output.render({}, batch).filter(x => x.type === 'image').length, 2);
	assert.deepEqual(def.output.presentationMeta({}, batch), batch);
});

test('batch cancels during generation without submitting subsequent prompts', async () => {
	const controller = new AbortController();
	const h = await fixture({ generate: (args, opts) => { assert.equal(opts.signal, controller.signal); controller.abort(); return { modelId: model, images: [{ url }] }; } });
	const result = await h.run(2, { prompts: ['a', 'b'] }, { ...execFor(), signal: controller.signal });
	assert.equal(result.cancelled, true); assert.deepEqual(result.results, []);
	assert.equal(h.calls.length, 1); assert.equal(h.download.length, 0);
});

async function networkFixture({ addresses = [{ address: '8.8.8.8', family: 4 }], status = 200, headers = { 'content-type': 'image/png' }, chunks = [png] } = {}) {
	const { downloadLightAIImage } = await plugin();
	const socketCalls = []; const dnsCalls = [];
	const resolve = async (hostname, signal) => { dnsCalls.push({ hostname, signal }); return addresses; };
	const request = (target, options, response) => {
		socketCalls.push({ target, options });
		const req = new Readable({ read() {} });
		req.end = () => queueMicrotask(() => response(Object.assign(Readable.from(chunks), { statusCode: status, headers })));
		return req;
	};
	return { dnsCalls, socketCalls, run: (value = url, options = {}) => downloadLightAIImage(value, { resolve, request, ...options }) };
}

test('result download pins the verified destination, strips credentials, and refuses redirect', async () => {
	const h = await networkFixture();
	assert.deepEqual(await h.run(), { data: png, mediaType: 'image/png' });
	assert.equal(h.dnsCalls[0].hostname, 'images.example.com');
	const { target, options } = h.socketCalls[0];
	assert.equal(target.hostname, 'images.example.com'); assert.equal(options.agent, false);
	assert.equal(options.signal instanceof AbortSignal, true);
	options.lookup(target.hostname, {}, (e, address, family) => { assert.ifError(e); assert.equal(address, '8.8.8.8'); assert.equal(family, 4); });
	assert.equal(Object.hasOwn(options.headers, 'cookie'), false);
	const redirected = await networkFixture({ status: 302, headers: { location: 'https://127.0.0.1/internal' } });
	await assert.rejects(redirected.run(), /重定向/); assert.equal(redirected.socketCalls.length, 1);
});

test('download refuses unsupported URLs or any non-public address before connecting', async () => {
	const h = await networkFixture();
	for (const value of ['http://images.example.com/a', 'https://u:p@images.example.com/a', 'https://images.example.com:8443/a', 'https://127.0.0.1/a', 'https://2130706433/a', 'https://singlelabel/a', 'file:///C:/secret']) { await assert.rejects(h.run(value), /下载地址/); }
	assert.deepEqual(h.dnsCalls, []); assert.deepEqual(h.socketCalls, []);
	for (const entry of [{ address: '10.1.2.3', family: 4 }, { address: '100.64.1.1', family: 4 }, { address: '::ffff:127.0.0.1', family: 6 }, { address: 'fc00::1', family: 6 }]) {
		const mixed = await networkFixture({ addresses: [{ address: '8.8.8.8', family: 4 }, entry] });
		await assert.rejects(mixed.run(), /公网/); assert.deepEqual(mixed.socketCalls, []);
	}
});

test('download enforces MIME, magic bytes, size while streaming, and a deadline', async () => {
	for (const [opts, re] of [
		[{ headers: { 'content-type': 'image/svg+xml' } }, /格式/],
		[{ chunks: [Buffer.from('not PNG')] }, /格式/],
		[{ headers: { 'content-type': 'image/png', 'content-length': '9' } }, /大小/],
		[{ chunks: [png, Buffer.from('!')] }, /大小/],
		[{ chunks: [] }, /空/],
	]) { await assert.rejects((await networkFixture(opts)).run(url, { maxBytes: png.length }), re); }
	const h = await networkFixture();
	await assert.rejects(h.run(url, { timeoutMs: 5, resolve: (_host, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) }), /超时/);
	assert.deepEqual(h.socketCalls, []);
});

test('downloads supported image bytes served as application/octet-stream', async () => {
	const realPng = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([255, 0, 0, 255]) });
	const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
	for (const [data, mediaType] of [[realPng, 'image/png'], [gif, 'image/gif'], [Buffer.from('ffd8ff', 'hex'), 'image/jpeg'], [Buffer.from('RIFF0000WEBP'), 'image/webp']]) {
		const h = await networkFixture({ headers: { 'content-type': 'Application/Octet-Stream; x=opaque' }, chunks: [data.subarray(0, 2), data.subarray(2)] });
		const logs = [];
		assert.deepEqual(await h.run('https://images.example.com/no-extension?signature=secret', { log: line => logs.push(line) }), { data, mediaType });
		assert.deepEqual(logs, []);
	}
});

test('generated generic binary PNG reaches attachment storage with the detected image type', async () => {
	const data = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([255, 0, 0, 255]) });
	const network = await networkFixture({ headers: { 'content-type': 'application/octet-stream' }, chunks: [data] });
	const { createToolDefinitions } = await plugin();
	let saved;
	const services = {
		vssarosLightAI: { status: async () => ({ signedIn: true }), models: async () => ({ models: [{ id: model }], defaultModel: model }),
			generate: async () => ({ modelId: model, images: [{ url }] }) },
		attachments: { saveImage: async input => {
			saved = input;
			const { width, height } = PNG.sync.read(input.data);
			return { ...ref, width, height, bytes: input.data.length };
		} },
	};
	const generate = createToolDefinitions(name => services[name], network.run).find(def => def.name === tools[1]);
	const value = await generate.execute({ prompt: 'fixture' }, execFor());
	assert.deepEqual(saved, { data, mediaType: 'image/png', name: 'lightai-1.png' });
	assert.deepEqual(generate.output.render({}, value)[1], imageBlock(value.images[0].attachment));
});

test('generic binary compatibility still rejects unknown bytes, encodings, oversized bodies and private DNS', async () => {
	const generic = { 'content-type': 'application/octet-stream' };
	const fail = async (fixture, error, options = {}) => {
		const h = await networkFixture({ headers: generic, ...fixture });
		return assert.rejects(h.run(url, { log() {}, ...options }), error);
	};
	await fail({ chunks: [Buffer.from('<html>not an image</html>')] }, /图片格式/);
	await fail({ headers: { ...generic, 'content-encoding': 'gzip' } }, /图片格式/);
	await fail({ headers: { ...generic, 'content-length': '9' } }, /大小/, { maxBytes: 8 });
	await fail({ chunks: [png, Buffer.from('!')] }, /大小/, { maxBytes: 8 });
	await fail({ status: 302, headers: { ...generic, location: 'https://images.example.com/next' } }, /重定向/);
	await fail({ headers: { 'content-type': 'image/jpeg' } }, /声明的图片格式不符/);
	await fail({ headers: {} }, /图片格式/);
	const h = await networkFixture({ headers: generic, addresses: [{ address: '127.0.0.1', family: 4 }] });
	await assert.rejects(h.run(url, { log() {} }), /没有可验证/);
	assert.equal(h.socketCalls.length, 0);
});

test('download diagnosis distinguishes MIME and encoding without logging raw response data', async () => {
	const logs = [];
	const sentinels = ['fixture-header-secret', 'fixture-response-secret', 'signature=secret', 'fixture-cookie-secret'];
	const raw = { 'set-cookie': sentinels[3], location: url };
	const run = async (headers, expected, stage = 'response', reason = 'response-format') => {
		const h = await networkFixture({ headers: { ...raw, ...headers }, chunks: [Buffer.from(sentinels[1])] });
		await assert.rejects(h.run(url, { log: line => logs.push(line) }), { message: 'LightAI 产物不是支持的图片格式' });
		const prefix = '[vssaros-images-gen] download-failed ';
		assert.ok(logs.at(-1)?.startsWith(prefix));
		assert.deepEqual(JSON.parse(logs.at(-1).slice(prefix.length)), { stage, reason, httpStatus: 200, ...expected });
	};
	await run({ 'content-type': 'application/octet-stream; secret=' + sentinels[0] }, { contentType: 'application/octet-stream', contentEncoding: 'missing' }, 'body', 'unknown-binary-format');
	await run({ 'content-type': 'image/png', 'content-encoding': 'gzip' }, { contentType: 'image/png', contentEncoding: 'gzip', mimeRejected: false, encodingRejected: true });
	await run({ 'content-type': 'image/' + sentinels[0], 'content-encoding': sentinels[0] }, { contentType: 'other', contentEncoding: 'other', mimeRejected: true, encodingRejected: true });
	assert.equal(logs.length, 3);
	for (const item of sentinels) { assert.ok(!logs.join('\n').includes(item)); }
	assert.ok(!logs.join('\n').includes('images.example.com'));
});

test('download diagnosis is silent on success and exposes no DNS addresses or logger failures', async () => {
	const logs = [];
	assert.deepEqual(await (await networkFixture()).run(url, { log: line => logs.push(line) }), { data: png, mediaType: 'image/png' });
	assert.deepEqual(logs, []);
	const h = await networkFixture({ addresses: [{ address: '10.1.2.3', family: 4 }] });
	await assert.rejects(h.run(url, { log: line => logs.push(line) }), /没有可验证/);
	assert.deepEqual(logs, ['[vssaros-images-gen] download-failed {"stage":"dns","reason":"non-public-address"}']);
	assert.equal(h.socketCalls.length, 0);
	await assert.rejects(h.run(url, { log() { throw new Error('broken logger'); } }), /没有可验证/);
});

const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];
const rgba = color => Uint8ClampedArray.from([...color, ...color, ...color, ...color]);
const sampleGif = Buffer.from(encodeGif({ width: 2, height: 2, loopCount: 3,
	frames: colors.slice(0, 3).map((color, i) => ({ delayMs: [40, 130, 70][i], rgba: rgba(color) })),
}));
const replacement = PNG.sync.write({ width: 2, height: 2, data: Buffer.from(rgba(colors[3])) });
const fileRef = (data, name = 'lightai-1.gif') => ({ attachmentId: `sha256:${createHash('sha256').update(data).digest('hex')}`, bytes: data.length, name });
const original = fileRef(sampleGif);
const gifEdit = { attachmentId: original.attachmentId, frame: 2, prompt: ' recolor selected frame ' };
const owner = { principal: { kind: 'owner' } };

function nativeReceipt(content, meta, name = tools[1]) {
	return [
		{ seq: 0, type: 'tool/call', data: { turn: 1, step: 1, callId: 'call', name } },
		{ seq: 1, type: 'tool/result', sourceEventSeqs: [0], data: { turn: 1, step: 1, meta,
			message: { role: 'tool', source: { kind: 'tool', callId: 'call' }, toolCallId: 'call', isError: false, content },
		} },
	];
}

function ptcReceipt(content, meta) {
	return [
		{ seq: 0, type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'call', name: 'run_code', arguments: '{}' }] } } },
		{ seq: 1, type: 'tool/call', data: { turn: 1, step: 1, callId: 'call', name: 'run_code' } },
		{ seq: 2, type: 'tool/ptc-dispatch-start', data: { rootCallId: 'call', parentCallId: 'call', subCallId: 'call:ptc:1', name: tools[1], arguments: {} } },
		{ seq: 3, type: 'tool/ptc-dispatch', data: { rootCallId: 'call', parentCallId: 'call', subCallId: 'call:ptc:1', name: tools[1], arguments: {}, isError: false, content, meta } },
	];
}

function originalReceipt(ref = original) {
	const meta = { modelId: model, images: [{ attachment: otherRef, originalGif: ref }] };
	return { meta, content: [{ type: 'text', text: JSON.stringify(meta) }, imageBlock(otherRef), { type: 'file', attachment: ref }] };
}

async function gifFixture({ input = sampleGif, response = { mediaType: 'image/png', data: replacement }, useCodec, bytes, inherited = 0, events, surface, mismatch, invalidFileRef = false } = {}) {
	const source = originalReceipt(fileRef(input));
	events ??= nativeReceipt(source.content, source.meta);
	surface ??= events.filter(event => ['assistant/message', 'tool/result', 'user/message'].includes(event.type));
	const logs = [];
	const files = [];
	const previews = [];
	const reads = [];
	const calls = [];
	const downloads = [];
	const svc = {
		sessionQuery: {
			async readSurface(id) { logs.push(['surface', id]); return { session: { id }, inheritedEventCount: id === 'origin' ? inherited : 0, capturedThroughSeq: events.length - 1, events: id === 'origin' ? surface : [] }; },
			async readSession(id) { logs.push(['raw', id]); return { session: { id: mismatch ?? id }, inheritedEventCount: inherited, events }; },
		},
		vssarosLightAI: {
			async status() { return { signedIn: true }; },
			async models() { return { models: [{ id: model }], defaultModel: model }; },
			async generate(kind, args, options) { calls.push({ kind, args, options }); return { images: [{ url }] }; },
		},
		attachments: {
			async saveImage(value) { previews.push(value); return { ...ref, name: value.name }; },
			async saveFile({ data, name }) { files.push({ data: Buffer.from(data), name }); return invalidFileRef ? original : fileRef(data, name); },
			async *readFileStream(ref, signal) { reads.push({ ref, signal }); const data = bytes ?? input; yield data.subarray(0, 5); yield data.subarray(5); },
		},
	};
	const { createToolDefinitions } = await plugin();
	const download = async (value, options) => { downloads.push({ value, options }); return response; };
	const defs = createToolDefinitions(name => svc[name], download, useCodec);
	const exec = (id = 'origin') => ({ signal: new AbortController().signal, agent: { session: { id } } });
	return { files, previews, reads, calls, logs, downloads, exec, svc, defs, route: createGifRoute(svc),
		run: (i, args, execution = exec()) => defs.find(def => def.name === tools[i]).execute(args, execution) };
}

test('GIF generation saves exact validated file bytes with a standard FileBlock and durable metadata', async () => {
	const h = await gifFixture({ response: { mediaType: 'image/gif', data: sampleGif } });
	const value = await h.run(1, { prompt: 'animate' });
	assert.deepEqual(h.files, [{ name: 'lightai-1.gif', data: sampleGif }]);
	assert.deepEqual(value.images[0].originalGif, original);
	assert.equal(value.images[0].attachment.mediaType, 'image/png');
	const def = h.defs.find(item => item.name === tools[1]);
	const blocks = def.output.render({}, value);
	assert.deepEqual(JSON.parse(blocks[0].text), value);
	assert.deepEqual(blocks.slice(1), [imageBlock(value.images[0].attachment), { type: 'file', attachment: original }]);
	assert.deepEqual(def.output.presentationMeta({}, value), value);
	for (const data of [sampleGif.subarray(0, -5), Buffer.concat([sampleGif, Buffer.from('invalid trailer data')])]) {
		const corrupt = await gifFixture({ response: { mediaType: 'image/gif', data } });
		await assert.rejects(corrupt.run(1, { prompt: 'animate' }), /GIF 原件无效/);
		assert.deepEqual([corrupt.files, corrupt.previews], [[], []]);
	}
	const forged = await gifFixture({ useCodec: pngFixtureCodec, invalidFileRef: true });
	await assert.rejects(forged.run(4, gifEdit), /保存 GIF/);
});

test('generation keeps preexisting static previews for GIFs over the editing budget or on image-only hosts', async () => {
	const overDimension = Buffer.from(sampleGif);
	overDimension.writeUInt16LE(GIF_LIMITS.maxDimension + 1, 6);
	for (const [data, unsupported] of [[sampleGif, 'missing'], [sampleGif, 'service'], [overDimension, false]]) {
		const h = await gifFixture({ response: { mediaType: 'image/gif', data } });
		if (unsupported === 'missing') { delete h.svc.attachments.saveFile; }
		if (unsupported === 'service') { h.svc.attachments.saveFile = async () => { throw Object.assign(new Error('unsupported'), { code: 'ATTACHMENT_FILES_UNSUPPORTED' }); }; }
		const result = await h.run(1, { prompt: 'animate' });
		assert.equal(result.images[0].attachment.mediaType, 'image/png');
		assert.equal(Object.hasOwn(result.images[0], 'originalGif'), false);
		assert.equal(h.files.length, 0);
		assert.deepEqual(h.previews.map(image => image.data), [data]);
	}
	const editing = await gifFixture({ useCodec: pngFixtureCodec });
	editing.svc.attachments.saveFile = async () => { throw Object.assign(new Error('unsupported'), { code: 'ATTACHMENT_FILES_UNSUPPORTED' }); };
	await assert.rejects(editing.run(4, gifEdit), /保存 GIF/);
});

// Deterministic test codec keeps the portable suite independent of an installed DSH.
const pngFixtureCodec = () => ({
	async encodePng(gif, frame) { return PNG.sync.write({ width: gif.width, height: gif.height, data: Buffer.from(frame.rgba) }); },
	async decodeReplacement(input) { return PNG.sync.read(input.data).data; },
});

test('works for a native or PTC receipt; uploads one PNG and rebuilds only the selected frame', async () => {
	for (const ptc of [false, true]) {
		const { content, meta } = originalReceipt();
		const events = ptc ? ptcReceipt(content, meta) : nativeReceipt(content, meta);
		const h = await gifFixture({ events, useCodec: pngFixtureCodec });
		const execution = h.exec();
		const result = await h.run(4, gifEdit, execution);
		assert.deepEqual(h.reads, [{ ref: original, signal: execution.signal }]);
		assert.equal(h.calls.length, 1);
		assert.equal(h.calls[0].args.prompt, gifEdit.prompt.trim());
		assert.equal(h.calls[0].args.modelId, model);
		assert.equal(h.calls[0].options.signal, execution.signal);
		const { imageInput } = h.calls[0].args;
		assert.match(imageInput, /^data:image\/png;base64,/);
		assert.deepEqual(PNG.sync.read(Buffer.from(imageInput.split(',')[1], 'base64')).data, Buffer.from(rgba(colors[1])));
		assert.deepEqual(h.files.map(item => item.name), ['lightai-frame-2-edit.gif']);
		const [{ data }] = h.files;
		assert.notEqual(result.images[0].originalGif.attachmentId, original.attachmentId);
		assert.equal(result.images[0].originalGif.attachmentId, fileRef(data).attachmentId);
		const originalGif = decodeGif(sampleGif);
		const outputGif = decodeGif(data);
		assert.equal(outputGif.loopCount, originalGif.loopCount);
		assert.deepEqual(outputGif.frames.map(frame => frame.delayMs), originalGif.frames.map(frame => frame.delayMs));
		assert.deepEqual(outputGif.frames.map(frame => frame.rgba), [rgba(colors[0]), rgba(colors[3]), rgba(colors[2])]);
	}
});

test('GIF edit validates full ID, provenance, frame bounds, cancellation and stream integrity before model submission', async () => {
	const { content, meta } = originalReceipt();
	const wrongName = nativeReceipt(content, meta, 'other_edit');
	const failed = nativeReceipt(content, meta);
	failed[1].data.message.isError = true;
	const noFileBlock = nativeReceipt(content.slice(0, 2), meta);
	const noMetadata = nativeReceipt(content, undefined);
	const userText = [{ seq: 0, type: 'user/message', data: { role: 'user', content } }];
	const wrongPtcRoot = ptcReceipt(content, meta);
	wrongPtcRoot[3].data.rootCallId = 'unrelated';
	const wrongPtcStart = ptcReceipt(content, meta);
	wrongPtcStart[2].data.parentCallId = 'unrelated';
	const ptcNotOnSurface = ptcReceipt(content, meta);
	for (const settings of [{ events: wrongName }, { events: failed }, { events: noFileBlock }, { events: noMetadata },
		{ events: userText }, { events: wrongPtcRoot }, { events: wrongPtcStart }, { events: ptcNotOnSurface, surface: [] },
		{ inherited: 2 }, { surface: [] }, { mismatch: 'other' }]) {
		const test = await gifFixture({ ...settings, useCodec: pngFixtureCodec });
		await assert.rejects(test.run(4, gifEdit), /未获当前会话授权/);
		assert.deepEqual([test.reads, test.calls], [[], []]);
	}
	const h = await gifFixture({ useCodec: pngFixtureCodec });
	for (const invalid of [url, original.attachmentId.slice(0, 20), 'C:/private.gif']) {
		await assert.rejects(h.run(4, { ...gifEdit, attachmentId: invalid }), /完整 sha256/);
	}
	await assert.rejects(h.run(4, gifEdit, h.exec('other')), /未获当前会话授权/);
	await assert.rejects(h.run(4, { ...gifEdit, frame: 0 }), /从 1 开始/);
	await assert.rejects(h.run(4, { ...gifEdit, frame: 4 }), /共 3 帧/);
	await assert.rejects(h.run(4, { ...gifEdit, url }), /额外参数/);
	const signal = AbortSignal.abort(new Error('cancel fixture'));
	await assert.rejects(h.run(4, gifEdit, { ...h.exec(), signal }), /cancel fixture/);
	for (const bytes of [sampleGif.subarray(0, -1), Buffer.concat([sampleGif, Buffer.of(0)]), Buffer.alloc(sampleGif.length)]) {
		const corrupt = await gifFixture({ bytes, useCodec: pngFixtureCodec });
		await assert.rejects(corrupt.run(4, gifEdit), /无法读取或验证/);
		assert.deepEqual(corrupt.calls, []);
	}
	assert.deepEqual([h.calls, h.files], [[], []]);
});

async function requestGif(route, { peer = owner, method = 'GET', session = 'origin', id = original.attachmentId, headers = {}, query = '' } = {}) {
	const req = { method, headers, url: `${GIF_PATH}?sessionId=${encodeURIComponent(session)}&attachmentId=${encodeURIComponent(id)}${query}` };
	const res = new EventEmitter();
	res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
	res.end = body => { res.body = body; };
	await route.handler(req, res, peer);
	return res;
}

test('GIF GET is owner-only, read-only, same-session and non-navigable, with no upstream call', async () => {
	const h = await gifFixture();
	assert.equal(h.route.path, GIF_PATH);
	assert.equal(h.route.kind, 'exact');
	assert.equal(h.route.auth, 'required');
	for (const [request, status] of [
		[{ peer: null }, 401], [{ peer: { principal: { kind: 'guest' } } }, 403], [{ method: 'POST' }, 405],
		[{ peer: { ...owner, signal: AbortSignal.abort() } }, 403],
		[{ headers: { 'sec-fetch-mode': 'navigate' } }, 403], [{ headers: { 'sec-fetch-dest': 'iframe' } }, 403],
		[{ headers: { 'sec-fetch-site': 'cross-site' } }, 403], [{ session: '../other' }, 400],
		[{ query: '&attachmentId=other' }, 400], [{ query: '&extra=ignored' }, 400], [{ id: url }, 400],
		[{ session: 'other' }, 404], [{ id: fileRef(Buffer.of(1)).attachmentId }, 404],
	]) { assert.equal((await requestGif(h.route, request)).status, status); }
	assert.deepEqual(h.reads, []);
	const res = await requestGif(h.route, { headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' } });
	assert.equal(res.status, 200);
	assert.equal(res.headers['Content-Type'], 'image/gif');
	assert.equal(res.headers['Content-Length'], sampleGif.length);
	assert.equal(res.headers['Cache-Control'], 'private, no-store');
	assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
	assert.match(res.headers['Content-Security-Policy'], /sandbox/);
	assert.deepEqual(res.body, sampleGif);
	assert.deepEqual([h.calls, h.downloads, h.files], [[], [], []]);
});

test('GIF GET rejects verified but invalid GIF bytes, corrupt streams and over-limit refs', async () => {
	const nonGif = Buffer.from('<html></html>');
	const fixture = await gifFixture({ input: nonGif });
	assert.equal((await requestGif(fixture.route, { id: fileRef(nonGif).attachmentId })).status, 404);
	const { content, meta } = originalReceipt({ ...original, bytes: GIF_LIMITS.maxInputBytes + 1 });
	const big = await gifFixture({ events: nativeReceipt(content, meta) });
	assert.equal((await requestGif(big.route)).status, 404);
	assert.deepEqual(big.reads, []);
	const corrupt = await gifFixture({ bytes: Buffer.alloc(sampleGif.length) });
	assert.equal((await requestGif(corrupt.route)).status, 404);
});

test('mounted Host Sharp codec uploads PNG and accepts static PNG, JPEG and WebP replacements', async ctx => {
	let codec;
	try { codec = gifFrameCodec(); } catch { ctx.skip('Standalone unit environment has no DSH Sharp codec'); return; }
	const gif = decodeGif(sampleGif);
	const encoded = await codec.encodePng(gif, gif.frames[1]);
	assert.deepEqual(PNG.sync.read(encoded).data, Buffer.from(rgba(colors[1])));
	assert.deepEqual(await codec.decodeReplacement({ data: replacement, mediaType: 'image/png' }, gif), Buffer.from(rgba(colors[3])));
	const red = {
		jpeg: '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABykX//Z',
		webp: 'UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoDAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=',
	};
	for (const [format, data] of Object.entries(red)) {
		const pixels = await codec.decodeReplacement({ data: Buffer.from(data, 'base64'), mediaType: `image/${format}` }, gif);
		assert.equal(pixels.length, gif.width * gif.height * 4);
		for (let i = 0; i < pixels.length; i += 4) {
			assert.ok(pixels[i] >= 245 && pixels[i + 1] < 8 && pixels[i + 2] < 8 && pixels[i + 3] === 255);
		}
	}
	await assert.rejects(codec.decodeReplacement({ data: sampleGif, mediaType: 'image/gif' }, gif), /单张 PNG/);
	await assert.rejects(codec.decodeReplacement({ data: replacement, mediaType: 'image/jpeg' }, gif), /无法解码/);
});

test('authorized originals survive real Host SessionQuery replay for native and PTC events', async ctx => {
	const installation = process.env.DSH_INSTALL_DIR;
	if (!installation) { ctx.skip('Standalone unit environment has no DSH installation'); return; }
	const req = createRequire(join(installation, 'package.json'));
	const load = name => import(pathToFileURL(req.resolve(`@deepseek-ai/${name}`)).href);
	const [{ Context }, { checkSessionLog }, { Session }, { SessionQueryEngine }, { ArraySessionData }, { createAssistantMessage, createToolResultMessage }] = await Promise.all([
		load('cordis'), load('dsh-session'), load('dsh-session-store'), load('dsh-session-query'), load('dsh-session-data'), load('dsh-llm'),
	]);
	const sessions = new Map();
	const cordis = new Context();
	const cleanup = cordis.provide('sessions', sessions);
	try {
		// The in-memory corpus is the only fixture; readSurface/readSession run production replay and validation.
		const query = new SessionQueryEngine(cordis);
		const h = await gifFixture();
		const def = h.defs.find(item => item.name === tools[1]);
		const value = originalReceipt().meta;
		const content = def.output.render({}, value);
		const meta = def.output.presentationMeta({}, value);
		for (const mode of ['native', 'ptc']) {
			const session = Session.fromData(new ArraySessionData(checkSessionLog(mode, undefined, undefined, undefined, 'snapshot')), { mode: 'create' });
			sessions.set(mode, session);
			const turn = 1, step = 1;
			const callId = `${mode}-call`;
			const name = mode === 'native' ? tools[1] : 'run_code';
			session.append('turn/start', { turn });
			session.append('step/start', { turn, step });
			session.append('assistant/message', { turn, step, stream: [], message: createAssistantMessage({
				source: { provider: 'fixture', model: 'fixture' }, content: [{ type: 'tool-call', id: callId, name, arguments: '{}' }],
			}) }, { surfaceOp: 'append' });
			const call = session.append('tool/call', { turn, step, callId, name, arguments: '{}' });
			if (mode === 'ptc') {
				const subcall = { rootCallId: callId, parentCallId: callId, subCallId: `${callId}:ptc:1`, name: tools[1], arguments: {} };
				session.append('tool/ptc-dispatch-start', subcall);
				session.append('tool/ptc-dispatch', { ...subcall, content, meta, isError: false });
			}
			session.append('tool/result', { turn, step, ...(mode === 'native' ? { meta } : {}),
				message: createToolResultMessage({ callId, content: mode === 'native' ? content : [{ type: 'text', text: 'done' }], isError: false }),
			}, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
			session.append('step/end', { turn, step });
			session.append('turn/end', { turn, reason: { kind: 'completed' } });
			const surface = await query.readSurface(mode);
			assert.deepEqual(surface.events.map(event => event.type), ['assistant/message', 'tool/result']);
			const route = createGifRoute({ sessionQuery: query, attachments: h.svc.attachments });
			const res = await requestGif(route, { session: mode });
			assert.equal(res.status, 200);
			assert.deepEqual(res.body, sampleGif);
			assert.equal((await requestGif(route, { session: 'missing' })).status, 404);
		}
	} finally { await cleanup(); }
});
