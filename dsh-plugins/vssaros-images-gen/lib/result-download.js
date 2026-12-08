import { Resolver } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const genericBinaryType = 'application/octet-stream';
// Do not echo arbitrary header tokens or parameters, even when syntactically valid.
const diagnosticMimeTypes = new Set([...IMAGE_TYPES, genericBinaryType, 'binary/octet-stream',
	'application/json', 'text/html', 'text/plain', 'image/avif', 'image/svg+xml', 'image/bmp', 'image/tiff']);
const diagnosticEncodings = new Set(['identity', 'gzip', 'br', 'deflate', 'zstd', 'compress']);
const headerLabel = (value, allowed) => value == null || value === '' ? 'missing' : allowed.has(value) ? value : 'other';

function logDownloadFailure(log, fields) {
	try { log(`[vssaros-images-gen] download-failed ${JSON.stringify(fields)}`); } catch { /* Diagnostics must not replace the original failure. */ }
}

const blockedV4 = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
	['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
	['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) { blockedV4.addSubnet(network, prefix, 'ipv4'); }
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
for (const [network, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
	blockedV6.addSubnet(network, prefix, 'ipv6');
}

function isPublicAddress({ address, family }) {
	if (family === 4 && isIP(address) === 4) { return !blockedV4.check(address, 'ipv4'); }
	return family === 6 && isIP(address) === 6 && globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
}

async function resolvePublicDns(hostname, signal) {
	const resolver = new Resolver();
	const cancel = () => resolver.cancel();
	signal.throwIfAborted();
	signal.addEventListener('abort', cancel, { once: true });
	try {
		// The trailing dot forbids DNS search suffixes. Each concurrent lookup owns
		// no work beyond this request; cancel and await both before returning.
		const replies = await Promise.allSettled([resolver.resolve4(hostname + '.'), resolver.resolve6(hostname + '.')]);
		signal.throwIfAborted();
		return replies.flatMap((reply, index) => {
			if (reply.status === 'fulfilled') { return reply.value.map(address => ({ address, family: index ? 6 : 4 })); }
			if (reply.reason?.code === 'ENODATA' || reply.reason?.code === 'ENOTFOUND') { return []; }
			throw new Error('无法解析 LightAI 产物下载地址');
		});
	} finally { signal.removeEventListener('abort', cancel); }
}

function verifiedUrl(value) {
	let target;
	try { if (typeof value === 'string' && value.length <= 8192) { target = new URL(value); } } catch { /* invalid */ }
	const host = target?.hostname ?? '';
	if (!target || target.protocol !== 'https:' || target.port || target.username || target.password || target.hash || isIP(host)
		|| !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)
		|| /\.(?:localhost|local|lan|test|invalid|internal|onion|home)$/.test(host)) {
		throw new Error('LightAI 产物下载地址必须是公网 HTTPS 域名');
	}
	return target;
}

function receive(target, pinned, signal, request) {
	return new Promise((resolve, reject) => {
		const req = request(target, {
			method: 'GET', agent: false, signal, family: pinned.family, autoSelectFamily: false,
			rejectUnauthorized: true, headers: { accept: IMAGE_TYPES.join(', '), 'accept-encoding': 'identity' },
			// Retain the original hostname for TLS/SNI, but never resolve it again
			// at connection time (otherwise DNS rebinding could bypass validation).
			lookup(host, options, callback) {
				if (host !== target.hostname) { callback(new Error('下载主机与已校验的域名不一致')); }
				else if (options.all) { callback(null, [pinned]); }
				else { callback(null, pinned.address, pinned.family); }
			},
		}, resolve);
		req.on('error', reject);
		req.end();
	});
}

function matchesMagic(data, mediaType) {
	switch (mediaType) {
		case 'image/png': return data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
		case 'image/jpeg': return data.subarray(0, 3).toString('hex') === 'ffd8ff';
		case 'image/webp': return data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
		case 'image/gif': return /^(?:GIF87a|GIF89a)$/.test(data.subarray(0, 6).toString('ascii'));
		default: return false;
	}
}

// The bridge's LightFlood contract returns a URL from a matched result key,
// but does not specify a fixed CDN hostname. Only consume service-owned
// results, verify every DNS answer (not a caller-supplied URL), and pin TLS.
export async function downloadLightAIImage(value, { signal, maxBytes = MAX_IMAGE_BYTES, timeoutMs = 20_000, resolve = resolvePublicDns, request = httpsRequest, log = console.warn } = {}) {
	let target;
	try { target = verifiedUrl(value); } catch (error) {
		if (!signal?.aborted) { logDownloadFailure(log, { stage: 'url', reason: 'invalid-url' }); }
		throw error;
	}
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(new Error('下载 LightAI 生成图片超时')), timeoutMs);
	const downloadSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
	let stage = 'dns';
	let reason = 'lookup-error';
	let responseFields;
	try {
		downloadSignal.throwIfAborted();
		const addresses = await resolve(target.hostname, downloadSignal);
		downloadSignal.throwIfAborted();
		reason = addresses.length ? 'non-public-address' : 'no-address';
		if (!addresses.length || !addresses.every(isPublicAddress)) { throw new Error('LightAI 产物没有可验证的公网下载地址'); }
		const pinned = addresses.find(entry => entry.family === 4) ?? addresses[0];
		stage = 'connect';
		reason = 'connection-error';
		const response = await receive(target, pinned, downloadSignal, request).catch(() => {
			downloadSignal.throwIfAborted();
			throw new Error('连接 LightAI 产物下载地址失败');
		});
		try {
			const { statusCode, headers } = response;
			stage = 'response';
			const mediaType = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
			const genericBinary = mediaType === genericBinaryType;
			const encoding = headers['content-encoding'];
			const mimeRejected = !genericBinary && !IMAGE_TYPES.includes(mediaType);
			const encodingRejected = Boolean(encoding && encoding !== 'identity');
			responseFields = { httpStatus: Number.isInteger(statusCode) && statusCode >= 100 && statusCode < 600 ? statusCode : null,
				contentType: headerLabel(mediaType, diagnosticMimeTypes), contentEncoding: headerLabel(encoding, diagnosticEncodings) };
			reason = statusCode >= 300 && statusCode < 400 ? 'redirect' : 'http-error';
			if (statusCode >= 300 && statusCode < 400) { throw new Error('LightAI 产物下载不接受重定向'); }
			if (statusCode !== 200) { throw new Error(`LightAI 产物下载失败（HTTP ${statusCode}）`); }
			if (mimeRejected || encodingRejected) {
				reason = 'response-format';
				responseFields = { ...responseFields, mimeRejected, encodingRejected };
				throw new Error('LightAI 产物不是支持的图片格式');
			}
			reason = 'size-limit';
			if (Number(headers['content-length']) > maxBytes) { throw new Error('LightAI 产物超过允许的图片大小'); }
			stage = 'body';
			reason = 'read-error';
			const chunks = [];
			let bytes = 0;
			for await (const chunk of response) {
				downloadSignal.throwIfAborted();
				bytes += chunk.length;
				if (bytes > maxBytes) { reason = 'size-limit'; throw new Error('LightAI 产物超过允许的图片大小'); }
				chunks.push(chunk);
			}
			downloadSignal.throwIfAborted();
			reason = 'empty-body';
			if (bytes === 0) { throw new Error('LightAI 产物为空'); }
			const data = Buffer.concat(chunks, bytes);
			if (genericBinary) {
				// Some LightAI artifacts carry only a generic download MIME. Never infer from the URL.
				const detected = IMAGE_TYPES.find(type => matchesMagic(data, type));
				if (detected) { return { data, mediaType: detected }; }
				reason = 'unknown-binary-format';
				throw new Error('LightAI 产物不是支持的图片格式');
			}
			reason = 'signature-mismatch';
			if (!matchesMagic(data, mediaType)) { throw new Error('LightAI 产物与声明的图片格式不符'); }
			return { data, mediaType };
		} finally { response.destroy(); }
	} catch (error) {
		if (!signal?.aborted) { logDownloadFailure(log, { stage, reason: deadline.signal.aborted ? 'timeout' : reason, ...responseFields }); }
		downloadSignal.throwIfAborted();
		throw error;
	} finally { clearTimeout(timer); }
}
