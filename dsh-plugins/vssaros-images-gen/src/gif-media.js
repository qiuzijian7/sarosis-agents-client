import omggif from 'omggif';

// omggif 1.0.10 (Dean McNamee, MIT) is already locked by the workspace.
// Bundle its writer into the consumer; the installed plugin needs no codec package.
const { GifWriter } = omggif;

export const GIF_LIMITS = Object.freeze({
	maxInputBytes: 16 * 1024 * 1024,
	maxOutputBytes: 16 * 1024 * 1024,
	maxDimension: 2048,
	maxFrames: 120,
	maxTotalPixels: 12 * 1024 * 1024,
});

function fail(message, code = 'GIF_INVALID') {
	throw Object.assign(new Error(message), { name: 'GifMediaError', code });
}

function budget(value, max, message) {
	if (value > max) { fail(message, 'GIF_LIMIT'); }
}

function resolveLimits(options) {
	const limits = { ...GIF_LIMITS };
	for (const key of Object.keys(limits)) {
		const value = options?.limits?.[key];
		if (value !== undefined) {
			if (!Number.isSafeInteger(value) || value < 1) { fail(`Invalid GIF limit: ${key}`); }
			// Requests may tighten but never bypass the shipped synchronous work limits.
			limits[key] = Math.min(value, limits[key]);
		}
	}
	return limits;
}

function checkDimensions(width, height, limits) {
	if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
		fail('Invalid GIF dimensions.');
	}
	budget(Math.max(width, height), limits.maxDimension, 'GIF dimensions exceed the limit.');
	return width * height;
}

function checkFrames(frameCount, pixels, limits) {
	budget(frameCount, limits.maxFrames, 'Too many GIF frames.');
	budget(frameCount * pixels, limits.maxTotalPixels, 'GIF frames exceed the total pixel limit.');
}

function bytesView(value) {
	if (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1) {
		if (Object.prototype.toString.call(value.buffer) !== '[object ArrayBuffer]') {
			fail('Expected unshared GIF bytes.');
		}
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') {
		return new Uint8Array(value);
	}
	fail('Expected GIF bytes.');
}

function readGifBlocks(bytes) {
	let offset = 0;
	return {
		take(length) {
			if (length > bytes.length - offset) { fail('Truncated GIF data.'); }
			const start = offset;
			offset += length;
			return bytes.subarray(start, offset);
		},
		byte() {
			if (offset >= bytes.length) { fail('Truncated GIF data.'); }
			return bytes[offset++];
		},
		word() {
			return this.byte() | this.byte() << 8;
		},
		position() { return offset; },
		skipBlocks() {
			let size;
			while ((size = this.byte()) !== 0) {
				if (size > bytes.length - offset) { fail('Truncated GIF sub-block.'); }
				offset += size;
			}
		},
	};
}

// GifReader warns and returns partial pixels for invalid LZW. Decode from the
// validated sub-blocks instead, requiring the exact rectangle length and EOI.
function readLzw(bytes, offset, minBits, length) {
	const indices = new Uint8Array(length);
	const prefixes = new Uint16Array(4096);
	const suffixes = new Uint8Array(4096);
	const stack = new Uint8Array(4096);
	const clear = 1 << minBits;
	const end = clear + 1;
	let bits = minBits + 1;
	let next = end + 1;
	let previous = -1;
	let output = 0;
	let available = 0;
	let accumulator = 0;
	let remaining = 0;
	let initialized = false;
	while (true) {
		while (available < bits) {
			if (remaining === 0) {
				remaining = bytes[offset++];
				if (remaining === 0) { fail('GIF image data has no end code.'); }
			}
			accumulator |= bytes[offset++] << available;
			available += 8;
			remaining--;
		}
		const code = accumulator & ((1 << bits) - 1);
		accumulator >>>= bits;
		available -= bits;
		if (code === clear) {
			initialized = true;
			bits = minBits + 1;
			next = end + 1;
			previous = -1;
			continue;
		}
		if (!initialized) { fail('GIF image data has no initial clear code.'); }
		if (code === end) {
			if (output !== length) { fail('GIF image data has too few pixels.'); }
			return indices;
		}
		if (code > next || (previous < 0 && code >= clear)) { fail('Invalid GIF dictionary code.'); }

		// The next as-yet-undefined entry is the previous sequence plus its first byte.
		let cursor = code === next ? previous : code;
		let size = 0;
		while (cursor >= clear) {
			stack[size++] = suffixes[cursor];
			cursor = prefixes[cursor];
		}
		const first = cursor;
		const extra = code === next;
		if (output + size + 1 + Number(extra) > length) { fail('GIF image data has too many pixels.'); }
		indices[output++] = first;
		while (size > 0) { indices[output++] = stack[--size]; }
		if (extra) { indices[output++] = first; }
		if (previous >= 0 && next < 4096) {
			prefixes[next] = previous;
			suffixes[next++] = first;
			if (next === 1 << bits && bits < 12) { bits++; }
		}
		previous = code;
	}
}

function restoreBackground(canvas, width, rect, background) {
	const { left, top, w, h } = rect;
	for (let y = top; y < top + h; y++) {
		const start = (y * width + left) * 4;
		if (!background) {
			canvas.fill(0, start, start + w * 4);
		} else {
			for (let x = start; x < start + w * 4; x += 4) { canvas.set(background, x); }
		}
	}
}

function drawFrame(canvas, width, rect, indices, palette, transparentIndex, interlaced) {
	let pixel = 0;
	for (const [first, step] of (interlaced ? [[0, 8], [4, 8], [2, 4], [1, 2]] : [[0, 1]])) {
		for (let row = first; row < rect.h; row += step) {
			let target = ((rect.top + row) * width + rect.left) * 4;
			for (let x = 0; x < rect.w; x++, target += 4) {
				const index = indices[pixel++];
				if (index === transparentIndex) { continue; }
				const color = index * 3;
				if (color >= palette.length) { fail('GIF pixel is outside its color table.'); }
				canvas[target] = palette[color];
				canvas[target + 1] = palette[color + 1];
				canvas[target + 2] = palette[color + 2];
				canvas[target + 3] = 255;
			}
		}
	}
}

/** Return independent, full-canvas RGBA snapshots; delays are raw milliseconds and loop 0 means infinite. */
export function decodeGif(source, options) {
	const limits = resolveLimits(options);
	const bytes = bytesView(source);
	budget(bytes.length, limits.maxInputBytes, 'GIF input exceeds the byte limit.');
	const reader = readGifBlocks(bytes);
	const header = String.fromCharCode(...reader.take(6));
	if (header !== 'GIF87a' && header !== 'GIF89a') { fail('Not a GIF image.'); }
	const width = reader.word();
	const height = reader.word();
	const pixels = checkDimensions(width, height, limits);
	checkFrames(1, pixels, limits);
	const flags = reader.byte();
	const backgroundIndex = reader.byte();
	reader.byte(); // Pixel aspect ratio; the returned coordinates are logical pixels.
	const globalPalette = (flags & 128) ? reader.take(3 << ((flags & 7) + 1)) : null;
	const backgroundOffset = backgroundIndex * 3;
	const background = globalPalette && backgroundOffset < globalPalette.length
		? [globalPalette[backgroundOffset], globalPalette[backgroundOffset + 1], globalPalette[backgroundOffset + 2], 255] : null;
	const emptyControl = { disposal: 0, delayMs: 0, transparentIndex: -1 };
	let control = emptyControl;
	let loopCount = null;
	let canvas = null;
	const frames = [];
	while (true) {
		const block = reader.byte();
		if (block === 0x3b) {
			if (frames.length === 0) { fail('GIF contains no image frames.'); }
			if (reader.position() !== bytes.length) { fail('Unexpected bytes after the GIF trailer.'); }
			return { width, height, loopCount, frames };
		}
		if (block === 0x21) {
			const label = reader.byte();
			if (label === 0xf9) {
				if (reader.byte() !== 4) { fail('Invalid GIF graphics extension.'); }
				const packed = reader.byte();
				const delayMs = reader.word() * 10;
				const colorIndex = reader.byte();
				if (reader.byte() !== 0) { fail('Invalid GIF graphics extension terminator.'); }
				control = { disposal: (packed >> 2) & 7, delayMs, transparentIndex: (packed & 1) ? colorIndex : -1 };
			} else if (label === 0xff) {
				const size = reader.byte();
				if (size === 0) { continue; }
				const app = String.fromCharCode(...reader.take(size));
				if (app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0') {
					const subSize = reader.byte();
					if (subSize === 0) { continue; }
					const loop = reader.take(subSize);
					if (loop.length === 3 && loop[0] === 1) { loopCount = loop[1] | loop[2] << 8; }
				}
				reader.skipBlocks();
			} else {
				reader.skipBlocks();
				if (label === 0x01) { control = emptyControl; } // Plain text is not rendered; it still consumes its GCE.
			}
			continue;
		}
		if (block !== 0x2c) { fail('Invalid GIF block.'); }
		checkFrames(frames.length + 1, pixels, limits);
		const rect = { left: reader.word(), top: reader.word(), w: reader.word(), h: reader.word() };
		if (!rect.w || !rect.h || rect.left + rect.w > width || rect.top + rect.h > height) {
			fail('GIF frame is outside the canvas.');
		}
		const imageFlags = reader.byte();
		const palette = (imageFlags & 128) ? reader.take(3 << ((imageFlags & 7) + 1)) : globalPalette;
		if (!palette || control.transparentIndex * 3 >= palette.length) { fail('Invalid GIF color table.'); }
		const minBits = reader.byte();
		if (minBits < 2 || minBits > 8) { fail('Invalid GIF LZW code size.'); }
		const start = reader.position();
		reader.skipBlocks();
		const indices = readLzw(bytes, start, minBits, rect.w * rect.h);

		if (!canvas) {
			canvas = new Uint8ClampedArray(pixels * 4);
			if (control.transparentIndex < 0 && background) {
				restoreBackground(canvas, width, { left: 0, top: 0, w: width, h: height }, background);
			}
		}
		const previous = control.disposal === 3 ? canvas.slice() : null;
		drawFrame(canvas, width, rect, indices, palette, control.transparentIndex, Boolean(imageFlags & 64));
		frames.push({ rgba: canvas.slice(), delayMs: control.delayMs });
		if (previous) { canvas = previous; }
		if (control.disposal === 2) {
			restoreBackground(canvas, width, rect, control.transparentIndex >= 0 ? null : background);
		}
		control = emptyControl;
	}
}

function validateFrame(rgba, pixels) {
	if (!ArrayBuffer.isView(rgba) || rgba.BYTES_PER_ELEMENT !== 1 || rgba.byteLength !== pixels * 4) {
		fail('GIF frame does not match the canvas RGBA dimensions.');
	}
	return bytesView(rgba);
}

function paletteFrame(rgba, pixels, hasTransparency) {
	const indices = new Uint8Array(pixels);
	const palette = hasTransparency ? [0] : [];
	const colors = new Map(hasTransparency ? [[-1, 0]] : []);
	let quantized = false;
	for (let n = 0, p = 0; n < pixels; n++, p += 4) {
		const rgb = rgba[p + 3] < 128 ? -1 : (rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2];
		let index = colors.get(rgb);
		if (index === undefined) {
			if (palette.length === 256) { quantized = true; break; }
			index = palette.length;
			colors.set(rgb, index);
			palette.push(rgb);
		}
		indices[n] = index;
	}
	if (quantized) {
		// Bucket by a 6×7×6 RGB grid (252 opaque colors). Use each occupied
		// bucket's mean rather than its center to retain the frame's own colors.
		const sums = new Uint32Array(253 * 4);
		const remap = new Uint8Array(253);
		for (let n = 0, p = 0; n < pixels; n++, p += 4) {
			const r = rgba[p];
			const g = rgba[p + 1];
			const b = rgba[p + 2];
			const bin = rgba[p + 3] < 128 ? 252 : ((r * 6 >> 8) * 7 + (g * 7 >> 8)) * 6 + (b * 6 >> 8);
			indices[n] = bin;
			const at = bin * 4;
			sums[at] += r;
			sums[at + 1] += g;
			sums[at + 2] += b;
			sums[at + 3]++;
		}
		palette.length = Number(hasTransparency);
		for (let bin = 0; bin < 252; bin++) {
			const at = bin * 4;
			const count = sums[at + 3];
			if (!count) { continue; }
			remap[bin] = palette.length;
			palette.push((Math.round(sums[at] / count) << 16)
				| (Math.round(sums[at + 1] / count) << 8) | Math.round(sums[at + 2] / count));
		}
		for (let n = 0; n < pixels; n++) { indices[n] = remap[indices[n]]; }
	}
	let paletteSize = 2;
	while (paletteSize < palette.length) { paletteSize *= 2; }
	while (palette.length < paletteSize) { palette.push(0); }
	return { palette, indices };
}

function boundedOutput(max) {
	let bytes = new Uint8Array(Math.min(max, 4096));
	// The codec writes byte offsets directly. Enforce the cap at every write,
	// including sub-block length backpatching, rather than after allocating or encoding.
	const sink = new Proxy({}, {
		set(_target, key, value) {
			const index = Number(key);
			budget(index + 1, max, 'GIF output exceeds the byte limit.');
			if (index >= bytes.length) {
				const next = new Uint8Array(Math.min(max, Math.max(index + 1, bytes.length * 2)));
				next.set(bytes);
				bytes = next;
			}
			bytes[index] = value;
			return true;
		},
	});
	return { sink, finish: length => bytes.slice(0, length) };
}

/** Encode selected or edited full-canvas frames. GIF has binary alpha and a 10 ms time unit. */
export function encodeGif(gif, options) {
	const limits = resolveLimits(options);
	const { width, height, loopCount = null, frames } = gif ?? {};
	const pixels = checkDimensions(width, height, limits);
	if (!Array.isArray(frames) || frames.length === 0) { fail('Expected at least one GIF frame.'); }
	checkFrames(frames.length, pixels, limits);
	if (loopCount !== null && (!Number.isInteger(loopCount) || loopCount < 0 || loopCount > 65535)) {
		fail('Invalid GIF loop count.');
	}
	let hasTransparency = false;
	for (const frame of frames) {
		const rgba = validateFrame(frame?.rgba, pixels);
		if (!Number.isFinite(frame.delayMs) || frame.delayMs < 0 || frame.delayMs > 655350) {
			fail('Invalid GIF frame delay.');
		}
		for (let alpha = 3; !hasTransparency && alpha < rgba.length; alpha += 4) {
			hasTransparency = rgba[alpha] < 128;
		}
	}
	const output = boundedOutput(limits.maxOutputBytes);
	// Declare transparency in frame one even if its pixels are opaque. Use the
	// global background index (0) as the local transparent index for each frame
	// so independent decoders clear to alpha before compositing the next frame.
	const writer = new GifWriter(output.sink, width, height, { loop: loopCount, palette: hasTransparency ? [0, 0] : undefined });
	for (const { rgba, delayMs } of frames) {
		const { palette, indices } = paletteFrame(bytesView(rgba), pixels, hasTransparency);
		writer.addFrame(0, 0, width, height, indices, {
			palette, transparent: hasTransparency ? 0 : undefined, delay: Math.round(delayMs / 10), disposal: 2,
		});
	}
	return output.finish(writer.end());
}

/** Copy the replacement pixels; unchanged frames remain shared and are not modified. */
export function replaceGifFrame(gif, index, rgba) {
	const pixels = checkDimensions(gif?.width, gif?.height, GIF_LIMITS);
	const frames = gif.frames;
	if (!Array.isArray(frames) || !Number.isInteger(index) || index < 0 || index >= frames.length || !frames[index]) {
		fail('GIF frame index is out of range.');
	}
	checkFrames(frames.length, pixels, GIF_LIMITS);
	const next = frames.slice();
	next[index] = { ...frames[index], rgba: new Uint8ClampedArray(validateFrame(rgba, pixels)) };
	return { ...gif, frames: next };
}
