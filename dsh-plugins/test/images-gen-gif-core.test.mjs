import assert from 'node:assert/strict';
import { test } from 'node:test';
import gifCodec from 'omggif';

const core = () => import('../vssaros-images-gen/src/gif-media.js');

// Produced independently by Pillow from RGBA: four frames, partial rectangles,
// transparency, disposal=restore-previous / restore-background, and a finite loop.
const animated = Buffer.from('R0lGODlhBAAEAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwECAAAh+QQFBQAAACwAAAAABAAEAAAICQADABhIsKDBgAAh+QQNBwAAACwBAAEAAQABAIEAAAD/AAAA/wAAAAAIBAAFBAQAIfkECQkAAAAsAQABAAIAAgCBAAAA/wAAAAD/AAAACAYAAQgUEBAAIfkEBQsAAAAsAAAAAAQABACBAAAA/wAA//8AAAAACAsAAwAYSLBgQQEBAQA7', 'base64');
// Independently encoded GIF87a with interlace and a global color table.
const interlaced = Buffer.from('R0lGODdhEAAQAIEAAAAAAP8AAAD/AAAA/ywAAAAAEAAQAEAIOQABCBxIsKDBgwgTKkwooKHDhxAjSpxIsSLFABgzatwYYIDHjyBDDuBIMqPIkx9LlkSJUiVJlicDAgA7', 'base64');
const red = [255, 0, 0, 255];
const green = [0, 255, 0, 255];
const blue = [0, 0, 255, 255];
const yellow = [255, 255, 0, 255];
const transparent = [0, 0, 0, 0];

function pixels(rgba) {
	return Array.from({ length: rgba.length / 4 }, (_, index) => Array.from(rgba.subarray(index * 4, index * 4 + 4)));
}

function patchPixel(index, color) {
	const rgba = new Uint8ClampedArray(4 * 4 * 4);
	rgba.set(red, 0);
	if (index !== undefined) { rgba.set(color, index * 4); }
	return rgba;
}

test('decodes composited transparent frames, LZW, local palettes, disposal, and timing from Pillow bytes', async () => {
	const { decodeGif } = await core();
	const { width, height, loopCount, frames } = decodeGif(animated);
	assert.deepEqual([width, height, loopCount], [4, 4, 2]);
	assert.deepEqual(frames.map(frame => frame.delayMs), [50, 70, 90, 110]);
	assert.deepEqual(frames.map(frame => frame.rgba), [patchPixel(), patchPixel(5, green), patchPixel(10, blue), patchPixel(15, yellow)]);
	assert.equal(pixels(frames[3].rgba)[10][3], 0);
	assert.notEqual(frames[0].rgba.buffer, frames[1].rgba.buffer);
});

test('deinterlaces GIF87a scanlines and preserves a missing loop extension', async () => {
	const { decodeGif } = await core();
	const animation = decodeGif(interlaced.buffer.slice(interlaced.byteOffset, interlaced.byteOffset + interlaced.byteLength));
	assert.equal(animation.frames.length, 1);
	assert.equal(animation.frames[0].delayMs, 0);
	assert.equal(animation.loopCount, null);
	const palette = [[0, 0, 0, 255], red, green, blue];
	const rgb = pixels(animation.frames[0].rgba);
	for (let row = 0; row < 16; row++) {
		assert.deepEqual(rgb.slice(row * 16, row * 16 + 16), Array.from({ length: 16 }, () => palette[row % 4]));
	}
});

test('replaces only the selected frame and re-encodes a standalone trimmed animation', async () => {
	const { decodeGif, encodeGif, replaceGifFrame } = await core();
	const originalBytes = Buffer.from(animated);
	const original = decodeGif(originalBytes);
	const replacement = patchPixel(8, yellow);
	const edited = replaceGifFrame(original, 1, replacement);
	replacement.fill(0);
	assert.deepEqual(original.frames[1].rgba, patchPixel(5, green));
	assert.deepEqual(edited.frames[1].rgba, patchPixel(8, yellow));
	assert.equal(edited.frames[1].delayMs, 70);
	const bytes = encodeGif({ ...edited, frames: edited.frames.slice(1, 3) });
	assert.ok(bytes instanceof Uint8Array);
	assert.deepEqual(originalBytes, animated);
	assert.deepEqual(decodeGif(bytes), { ...edited, frames: edited.frames.slice(1, 3) });
	const independent = new gifCodec.GifReader(bytes);
	assert.equal(independent.numFrames(), 2);
	assert.equal(independent.loopCount(), 2);
	for (let index = 0; index < 2; index++) {
		const rgba = new Uint8ClampedArray(4 * 4 * 4);
		independent.decodeAndBlitFrameRGBA(index, rgba);
		assert.deepEqual(rgba, edited.frames[index + 1].rgba);
	}
});

test('encodes RGB photos within the GIF palette and retains an infinite loop and binary alpha', async () => {
	const { decodeGif, encodeGif } = await core();
	const rgba = new Uint8ClampedArray(32 * 16 * 4);
	for (let pixel = 0; pixel < rgba.length / 4; pixel++) {
		rgba.set([pixel & 255, pixel * 13 & 255, pixel > 255 ? 255 : 0, pixel === 0 ? 127 : pixel === 1 ? 128 : 255], pixel * 4);
	}
	const bytes = encodeGif({ width: 32, height: 16, loopCount: 0, frames: [{ rgba, delayMs: 72 }] });
	const { frames, loopCount } = decodeGif(bytes);
	assert.equal(loopCount, 0);
	assert.equal(frames[0].delayMs, 70);
	assert.deepEqual(pixels(frames[0].rgba)[0], transparent);
	assert.equal(frames[0].rgba[7], 255);
	assert.ok(new Set(pixels(frames[0].rgba).map(pixel => pixel.join(','))).size <= 256);
	assert.ok(new Set(pixels(frames[0].rgba).map(pixel => pixel.join(','))).size > 32);
});

test('declares a transparent background from the first frame when later frames use transparency', async () => {
	const { decodeGif, encodeGif } = await core();
	const frames = [
		{ rgba: new Uint8Array([...red, ...red]), delayMs: 80 },
		{ rgba: new Uint8Array([...green, ...transparent]), delayMs: 90 },
		{ rgba: new Uint8Array([...transparent, ...transparent]), delayMs: 100 },
	];
	const bytes = encodeGif({ width: 2, height: 1, loopCount: null, frames });
	// Pillow initializes animation alpha from frame one. Each full-canvas
	// disposal must use the same transparent index as the global background.
	const independent = new gifCodec.GifReader(bytes);
	const backgroundIndex = bytes[11];
	assert.ok(bytes[10] & 0x80);
	for (let index = 0; index < frames.length; index++) {
		const info = independent.frameInfo(index);
		assert.equal(info.disposal, 2);
		assert.equal(info.transparent_index, backgroundIndex);
	}
	assert.deepEqual(decodeGif(bytes).frames.map(({ rgba }) => [...rgba]), frames.map(({ rgba }) => [...rgba]));
});

test('rejects invalid, truncated, overflowing, and underflowing GIF image data', async () => {
	const { decodeGif } = await core();
	assert.throws(() => decodeGif(new Uint8Array([0])), { code: 'GIF_INVALID' });
	assert.throws(() => decodeGif(animated.subarray(0, animated.length - 1)), { code: 'GIF_INVALID' });
	assert.throws(() => decodeGif(Buffer.concat([animated, Buffer.from([0])])), { code: 'GIF_INVALID' });
	assert.throws(() => decodeGif(animated.subarray(0, animated.length - 6)), { code: 'GIF_INVALID' });
	const widened = Buffer.from(interlaced);
	widened[6] = 17;
	widened[30] = 17;
	assert.throws(() => decodeGif(widened), { code: 'GIF_INVALID' });
	const narrowed = Buffer.from(interlaced);
	narrowed[30] = 15;
	assert.throws(() => decodeGif(narrowed), { code: 'GIF_INVALID' });
	const badCode = Buffer.from(interlaced);
	badCode[37] = 0xff;
	assert.throws(() => decodeGif(badCode), { code: 'GIF_INVALID' });
});

test('enforces byte, dimension, frame and accumulated canvas limits', async () => {
	const { decodeGif, encodeGif, GIF_LIMITS } = await core();
	assert.throws(() => decodeGif(animated, { limits: { maxInputBytes: animated.length - 1 } }), { code: 'GIF_LIMIT' });
	assert.throws(() => decodeGif(animated, { limits: { maxDimension: 3 } }), { code: 'GIF_LIMIT' });
	assert.throws(() => decodeGif(animated, { limits: { maxFrames: 3 } }), { code: 'GIF_LIMIT' });
	assert.throws(() => decodeGif(animated, { limits: { maxTotalPixels: 63 } }), { code: 'GIF_LIMIT' });
	const oversized = Buffer.from(animated);
	oversized.writeUInt16LE(GIF_LIMITS.maxDimension + 1, 6);
	assert.throws(() => decodeGif(oversized), { code: 'GIF_LIMIT' });
	const gif = decodeGif(animated);
	const bytes = encodeGif(gif);
	assert.deepEqual(encodeGif(gif, { limits: { maxOutputBytes: bytes.length } }), bytes);
	assert.throws(() => encodeGif(gif, { limits: { maxOutputBytes: bytes.length - 1 } }), { code: 'GIF_LIMIT' });
	assert.throws(() => encodeGif(gif, { limits: { maxFrames: 3 } }), { code: 'GIF_LIMIT' });
	assert.throws(() => encodeGif(gif, { limits: { maxTotalPixels: 63 } }), { code: 'GIF_LIMIT' });
	assert.throws(() => encodeGif(gif, { limits: { maxDimension: -1 } }), { code: 'GIF_INVALID' });
});

test('rejects malformed output frames and replacement indices without altering the animation', async () => {
	const { decodeGif, encodeGif, replaceGifFrame } = await core();
	const gif = decodeGif(animated);
	assert.throws(() => encodeGif({ ...gif, frames: [] }), { code: 'GIF_INVALID' });
	assert.throws(() => encodeGif({ ...gif, loopCount: -1 }), { code: 'GIF_INVALID' });
	assert.throws(() => encodeGif({ ...gif, frames: [{ rgba: gif.frames[0].rgba, delayMs: Infinity }] }), { code: 'GIF_INVALID' });
	assert.throws(() => replaceGifFrame(gif, 4, gif.frames[0].rgba), { code: 'GIF_INVALID' });
	assert.throws(() => replaceGifFrame(gif, 0, new Uint8Array(4)), { code: 'GIF_INVALID' });
	assert.deepEqual(gif, decodeGif(animated));
});
