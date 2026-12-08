import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { decodeGif, encodeGif, GIF_LIMITS, replaceGifFrame } from './gif-media.js';

export const GIF_PATH = '/x/vssaros-images-gen/gif';
export const GIF_EDIT = 'vssaros_images_edit_gif_frame';
export const GIF_MIME = 'image/gif';
const WRITE_TOOLS = new Set(['vssaros_images_generate', 'vssaros_images_batch', 'vssaros_images_edit', GIF_EDIT]);
const FULL_ID = /^sha256:[a-f0-9]{64}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,160}$/;

export function readGifId(value) {
	if (typeof value !== 'string' || !FULL_ID.test(value)) {
		throw new Error('只接受本会话 GIF 原件的完整 sha256 附件 ID，不接受前缀、URL、路径或 Base64');
	}
	return value;
}

function usableFileRef(ref) {
	return typeof ref?.attachmentId === 'string' && FULL_ID.test(ref.attachmentId)
		&& typeof ref.name === 'string' && /^[a-z0-9-]+\.gif$/.test(ref.name)
		&& Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= GIF_LIMITS.maxInputBytes;
}

function matchingFile(content, meta, wanted) {
	if (!Array.isArray(content)) { return undefined; }
	for (const row of Array.isArray(meta?.results) ? meta.results : [meta]) {
		if (row?.ok === false || !Array.isArray(row?.images)) { continue; }
		for (const image of row.images) {
			const expected = image?.originalGif;
			if (!usableFileRef(expected) || expected.attachmentId !== wanted) { continue; }
			const file = content.find(block => block?.type === 'file' && block.attachment?.attachmentId === wanted
				&& block.attachment?.bytes === expected.bytes && block.attachment?.name === expected.name);
			if (file) { return file.attachment; } // Return only the store-owned FileBlock ref, never build one from the ID.
		}
	}
	return undefined;
}

/** Authenticate persisted native results and PTC sub-results of a current, same-session call. */
export async function findGifRef(sessionQuery, sessionId, wanted) {
	if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || !FULL_ID.test(wanted)
		|| typeof sessionQuery?.readSurface !== 'function' || typeof sessionQuery?.readSession !== 'function') { return undefined; }
	const surface = await sessionQuery.readSurface(sessionId);
	if (surface?.session?.id !== sessionId || !Number.isSafeInteger(surface.inheritedEventCount)
		|| surface.inheritedEventCount < 0 || !Number.isSafeInteger(surface.capturedThroughSeq) || !Array.isArray(surface.events)) { return undefined; }
	const { inheritedEventCount, capturedThroughSeq } = surface;
	const owns = event => Number.isSafeInteger(event?.seq) && event.seq >= inheritedEventCount && event.seq <= capturedThroughSeq;
	const visible = surface.events.filter(owns);
	const native = visible.filter(event => event.type === 'tool/result' && event.data?.message?.role === 'tool'
		&& event.data.message.source?.kind === 'tool' && typeof event.data.message.toolCallId === 'string'
		&& event.data.message.source.callId === event.data.message.toolCallId);
	const rootCalls = new Map();
	for (const event of visible) {
		const message = event.type === 'assistant/message' && event.data?.message;
		if (message?.role !== 'assistant' || !Array.isArray(message.content)) { continue; }
		for (const block of message.content) {
			if (block?.type === 'tool-call' && block.name === 'run_code' && typeof block.id === 'string') { rootCalls.set(block.id, event); }
		}
	}
	const candidates = native.flatMap(event => {
		const { message, meta } = event.data;
		const file = message.isError === false ? matchingFile(message.content, meta, wanted) : undefined;
		return file ? [{ event, file }] : [];
	});
	if (!candidates.length && !rootCalls.size) { return undefined; }
	// readSurface omits log-only tool/call and tool/ptc-dispatch. Correlate them
	// with the surface and ignore events appended after that observation.
	const log = await sessionQuery.readSession(sessionId);
	if (log?.session?.id !== sessionId || log.inheritedEventCount !== inheritedEventCount || !Array.isArray(log.events)) { return undefined; }
	for (const { event, file } of candidates) {
		if (!Array.isArray(event.sourceEventSeqs)) { continue; }
		for (const seq of event.sourceEventSeqs) {
			const call = log.events[seq];
			if (owns(call) && call.seq === seq && call.seq < event.seq && call.type === 'tool/call' && WRITE_TOOLS.has(call.data?.name)
				&& call.data.callId === event.data.message.toolCallId && call.data.turn === event.data.turn && call.data.step === event.data.step) { return file; }
		}
	}
	if (!rootCalls.size) { return undefined; }
	const roots = new Map();
	const starts = new Map();
	const logEnd = Math.min(capturedThroughSeq, log.events.length - 1);
	for (let seq = inheritedEventCount; seq <= logEnd; seq++) {
		const event = log.events[seq];
		if (!owns(event) || event.seq !== seq) { continue; }
		const data = event.data;
		if (event.type === 'tool/call' && data?.name === 'run_code') {
			const source = rootCalls.get(data.callId);
			if (source && seq > source.seq && data.turn === source.data.turn && data.step === source.data.step) { roots.set(data.callId, seq); }
		}
		if (event.type === 'tool/ptc-dispatch-start' && WRITE_TOOLS.has(data?.name) && typeof data.subCallId === 'string'
			&& roots.get(data.rootCallId) < seq) { starts.set(data.subCallId, event); }
	}
	for (let seq = logEnd; seq >= inheritedEventCount; seq--) {
		const event = log.events[seq];
		if (!owns(event) || event.seq !== seq || event.type !== 'tool/ptc-dispatch') { continue; }
		const data = event.data;
		if (data?.isError !== false || !WRITE_TOOLS.has(data.name)) { continue; }
		const start = starts.get(data.subCallId);
		if (!start || start.seq >= seq || start.data.name !== data.name || start.data.rootCallId !== data.rootCallId
			|| start.data.parentCallId !== data.parentCallId) { continue; }
		const file = matchingFile(data.content, data.meta, wanted);
		if (file) { return file; }
	}
	return undefined;
}

export function validatedGif(data) {
	try { return decodeGif(data); } catch (error) {
		throw Object.assign(new Error(error?.code === 'GIF_LIMIT' ? 'GIF 超过允许的帧数、尺寸或字节限制' : 'GIF 原件无效或已损坏'),
			{ code: error?.code });
	}
}

export async function saveGifFile(attachments, data, name) {
	const ref = await attachments.saveFile({ data, name });
	if (!usableFileRef(ref) || ref.name !== name || ref.bytes !== data.byteLength
		|| ref.attachmentId !== `sha256:${createHash('sha256').update(data).digest('hex')}`) { throw new Error('Invalid GIF file reference'); }
	return ref;
}

export async function readGifFile(attachments, ref, signal) {
	if (!usableFileRef(ref) || typeof attachments?.readFileStream !== 'function') { throw new Error('无法读取当前会话 GIF 原件'); }
	const data = Buffer.allocUnsafe(ref.bytes);
	let total = 0;
	for await (const chunk of attachments.readFileStream(ref, signal)) {
		signal?.throwIfAborted();
		if (!(chunk instanceof Uint8Array) || total + chunk.byteLength > ref.bytes) { throw new Error('GIF 原件字节数无效'); }
		data.set(chunk, total);
		total += chunk.byteLength;
	}
	signal?.throwIfAborted();
	if (total !== ref.bytes || ref.attachmentId !== `sha256:${createHash('sha256').update(data).digest('hex')}`) { throw new Error('GIF 原件校验失败'); }
	return data;
}

let loadedSharp;
function requireHostSharp() {
	if (loadedSharp) { return loadedSharp; }
	// Resolve the native codec from the mounted Host’s attachment package; its
	// private dependency is not in the optional plugin/profile’s node_modules.
	const entry = process.argv[1];
	const install = process.env.DSH_INSTALL_DIR;
	const anchors = [entry, install && join(install, 'package.json'), import.meta.url];
	for (const anchor of anchors) {
		if (!anchor || !(anchor === import.meta.url || isAbsolute(anchor))) { continue; }
		try {
			const resolveHost = createRequire(anchor);
			const attachmentPackage = resolveHost.resolve('@deepseek-ai/dsh-attachment-local/package.json');
			loadedSharp = createRequire(attachmentPackage)('sharp');
			return loadedSharp;
		} catch { /* Try the next trusted runtime anchor. */ }
	}
	throw new Error('当前宿主未提供 GIF 帧编辑所需的图像编解码器');
}

export function gifFrameCodec() {
	const sharp = requireHostSharp();
	const limitInputPixels = 16 * 1024 * 1024;
	return {
		async encodePng(gif, frame) {
			const { width, height } = gif;
			const data = Buffer.from(frame.rgba.buffer, frame.rgba.byteOffset, frame.rgba.byteLength);
			return sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels }).png().toBuffer();
		},
		async decodeReplacement(input, { width, height }) {
			const expectedFormat = new Map([['image/png', 'png'], ['image/jpeg', 'jpeg'], ['image/webp', 'webp']]).get(input.mediaType);
			if (!expectedFormat) { throw new Error('改图服务须返回单张 PNG、JPEG 或 WebP 图片'); }
			try {
				const image = sharp(input.data, { failOn: 'warning', limitInputPixels });
				const metadata = await image.metadata();
				if (metadata.format !== expectedFormat || (metadata.pages ?? 1) !== 1) { throw new Error('Not a matching still image'); }
				const { data, info } = await image.autoOrient().resize(width, height, { fit: 'cover' })
					.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
				if (info.width !== width || info.height !== height || info.channels !== 4) { throw new Error('Invalid edited raster'); }
				return data;
			} catch { throw new Error('无法解码或缩放改图服务返回的静态图片'); }
		},
	};
}

export function makeEditedGif(gif, index, rgba) {
	try { return encodeGif(replaceGifFrame(gif, index, rgba)); } catch (error) {
		throw new Error(error?.code === 'GIF_LIMIT' ? '编辑后 GIF 超过允许的大小' : '无法编码编辑后的 GIF');
	}
}

export function createGifRoute({ sessionQuery, attachments }) {
	const headers = {
		'Cache-Control': 'private, no-store',
		'X-Content-Type-Options': 'nosniff',
		'Cross-Origin-Resource-Policy': 'same-origin',
		'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
		'X-Frame-Options': 'DENY',
	};
	return {
		path: GIF_PATH, kind: 'exact', auth: 'required',
		async handler(req, res, peer) {
			const empty = (status, extra) => { res.writeHead(status, { ...headers, ...extra }); res.end(); };
			if (!peer) { empty(401); return; }
			if (peer.principal?.kind !== 'owner') { empty(403); return; }
			if (req.method !== 'GET') { empty(405, { Allow: 'GET' }); return; }
			const { 'sec-fetch-site': site, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest } = req.headers;
			if ((site && site !== 'same-origin') || mode === 'navigate' || (dest && dest !== 'empty' && dest !== 'image')) { empty(403); return; }
			let sessionId, wanted;
			try {
				const url = new URL(req.url, 'http://dsh.invalid');
				if (url.pathname !== GIF_PATH || url.searchParams.size !== 2
					|| url.searchParams.getAll('sessionId').length !== 1 || url.searchParams.getAll('attachmentId').length !== 1) { empty(400); return; }
				sessionId = url.searchParams.get('sessionId');
				if (!SESSION_ID.test(sessionId)) { empty(400); return; }
				wanted = readGifId(url.searchParams.get('attachmentId'));
			} catch { empty(400); return; }
			const abort = new AbortController();
			const signal = peer.signal ? AbortSignal.any([abort.signal, peer.signal]) : abort.signal;
			const onClose = () => abort.abort();
			res.once('close', onClose);
			try {
				signal.throwIfAborted();
				const ref = await findGifRef(sessionQuery, sessionId, wanted);
				signal.throwIfAborted();
				if (!ref) { empty(404); return; }
				const data = await readGifFile(attachments, ref, signal);
				validatedGif(data);
				signal.throwIfAborted();
				res.writeHead(200, { ...headers, 'Content-Type': GIF_MIME, 'Content-Length': data.length });
				res.end(data);
			} catch {
				if (!abort.signal.aborted) { empty(peer.signal?.aborted ? 403 : 404); }
			} finally { res.off('close', onClose); }
		},
	};
}
