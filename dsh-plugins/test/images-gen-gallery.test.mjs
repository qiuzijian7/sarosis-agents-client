import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';

const galleryPath = '../vssaros-images-gen/src/gallery.js';
const PNG = { attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', bytes: 12, width: 5, height: 6, name: 'View.png' };
const WEBP = { ...PNG, attachmentId: `sha256:${'b'.repeat(64)}`, mediaType: 'image/webp', name: 'Older.webp' };
const GIF = { attachmentId: `sha256:${'c'.repeat(64)}`, bytes: 44, name: 'Original.gif' };
const VIDEO = '81a66ad7-5fb4-4db5-8c03-734332f97645';
const TOOL = 'vssaros_images_generate';
const asImage = attachment => ({ type: 'image', attachment });
const event = (seq, type, data, extra) => ({ type: 'event', event: { seq, type, data, ...extra } });
const call = (seq, callId, name = TOOL) => event(seq, 'tool/call', { callId, name, turn: 1, step: 1 });
const result = (seq, callId, sourceSeq, content, meta, isError) => event(seq, 'tool/result', {
	turn: 1, step: 1, message: { role: 'tool', toolCallId: callId, content, isError }, meta,
}, { sourceEventSeqs: [sourceSeq] });
const nested = (seq, name, content, meta, isError = false) => event(seq, 'tool/ptc-dispatch', {
	name, subCallId: `run:ptc:${seq}`, rootCallId: 'run', parentCallId: 'run', content, meta, isError,
});
const videoMeta = (...assetIds) => ({ videoPreview: { version: 1, total: assetIds.length, assetIds } });

function store(initial) {
	let current = initial;
	const listeners = new Set();
	return {
		getSnapshot() { return current; },
		subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
		publish(value) { current = value; for (const listener of listeners) { listener(); } },
		subscribers() { return listeners.size; },
	};
}

async function setup(t, overrides = {}) {
	const { createGalleryView } = await import(galleryPath);
	assert.equal(typeof createGalleryView, 'function');
	const dom = new JSDOM('<main></main>', { url: 'http://localhost/' });
	const container = dom.window.document.querySelector('main');
	const previousWindow = globalThis.window;
	const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	globalThis.window = dom.window;
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const root = createRoot(container);
	const renderedImages = [];
	const View = createGalleryView(React, { ImagePreview(props) {
		renderedImages.push(props);
		return React.createElement('img', { alt: props.attachment.name, 'data-session-id': props.sessionId });
	} });
	const lifecycle = store({ openState: 'open', hasMore: false, loadingOlder: false, historyLoadStatus: 'idle' });
	const eventSource = store({ entries: [], hasMore: false });
	const loadImage = () => Promise.resolve('blob:fixture');
	const defaultProps = {
		sessionId: 'one', eventSource, loadImage,
		useSession: select => select(useSyncExternalStore(lifecycle.subscribe, lifecycle.getSnapshot)),
		t: (key, values) => values ? `${key} ${values.number}` : key,
		...overrides,
	};
	t.after(async () => {
		await act(() => root.unmount());
		globalThis.window = previousWindow;
		globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
		dom.window.close();
	});
	return {
		container, eventSource, lifecycle, loadImage, renderedImages,
		render: (props = {}) => act(() => root.render(React.createElement(View, { ...defaultProps, ...props }))),
		click: label => act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === label).click()),
		imageNames: () => [...container.querySelectorAll('img')].map(image => image.alt),
		videoSources: () => [...container.querySelectorAll('video')].map(video => video.getAttribute('src')),
	};
}

test('replays direct and PTC archived images, preserving the original GIF association', async t => {
	const view = await setup(t);
	view.eventSource.publish({ entries: [
		call(1, 'direct'), result(2, 'direct', 1, [asImage(WEBP)]),
		nested(3, 'vssaros_images_batch', [], { results: [
			{ ok: false, images: [{ attachment: WEBP }] },
			{ ok: true, images: [{ attachment: PNG, originalGif: GIF }] },
		] }),
	] });
	await view.render();
	assert.deepEqual(view.imageNames(), ['View.png', 'Older.webp']);
	const [latest, older] = view.renderedImages;
	assert.equal(latest.callId, 'run:ptc:3');
	assert.equal(latest.originalGif, GIF);
	assert.equal(latest.loadImage, view.loadImage);
	assert.equal(latest.sessionId, 'one');
	assert.equal(older.originalGif, undefined);
});

test('ignores non-generation media, unsuccessful results and untrusted image references', async t => {
	const view = await setup(t);
	view.eventSource.publish({ entries: [
		call(1, 'read', 'read'), result(2, 'read', 1, [asImage(PNG)]),
		call(3, 'catalog', 'vssaros_images_models'), result(4, 'catalog', 3, [asImage(PNG)]),
		call(5, 'failed'), result(6, 'failed', 5, [asImage(PNG)], { images: [{ attachment: PNG }] }, true),
		nested(7, TOOL, [asImage(PNG)], undefined, true),
		nested(8, TOOL, [{ type: 'image', url: 'https://cdn.invalid/leak' }, asImage({ ...PNG, attachmentId: '../outside' }), asImage({ ...PNG, mediaType: 'image/svg+xml' })]),
		result(9, 'unpaired', 77, [asImage(PNG)]),
		nested(10, 'video_generate', [{ type: 'text', text: 'https://cdn.invalid/private.mp4' }], { videos: [{ url: 'https://cdn.invalid/private.mp4' }] }),
		nested(11, 'video_generate', [], videoMeta('../outside', 'https://cdn.invalid/private.mp4')),
		nested(12, 'video_generate', [], videoMeta(VIDEO), true),
		nested(13, 'video_generate', [], { videoPreview: { version: 3, total: 1, assetIds: [VIDEO] } }),
		{ ...nested(14, TOOL, [asImage(PNG)]), type: 'transient' },
		nested(15, 'video_generate', [], videoMeta(VIDEO, '../outside')),
		nested(16, 'video_generate', [], { videoPreview: { version: 1, total: 0, assetIds: [VIDEO] } }),
		nested(17, 'video_generate', [], { ...videoMeta(VIDEO), stopped: true }),
	] });
	await view.render();
	assert.deepEqual(view.imageNames(), []);
	assert.deepEqual(view.videoSources(), []);
	assert.match(view.container.querySelector('[role=status]').textContent, /galleryEmpty/);
	assert.doesNotMatch(view.container.innerHTML, /cdn\.invalid|outside/);
});

test('uses the cited direct call across repeated call IDs and picks up a live finalized result', async t => {
	const view = await setup(t);
	const initial = [call(1, 'reused'), call(2, 'reused', 'read'), result(3, 'reused', 1, [asImage(PNG)])];
	view.eventSource.publish({ entries: initial });
	await view.render();
	assert.deepEqual(view.imageNames(), ['View.png']);
	await act(() => view.eventSource.publish({ entries: [
		...initial, result(4, 'reused', 2, [asImage(WEBP)]), nested(5, 'vssaros_images_edit', [asImage(WEBP)]),
	] }));
	assert.deepEqual(view.imageNames(), ['Older.webp', 'View.png']);
});

test('filters local archived media and degrades a failed video without removing images', async t => {
	const view = await setup(t);
	view.eventSource.publish({ entries: [
		nested(1, 'vssaros_images_edit', [asImage(PNG), asImage(PNG)], { images: [{ attachment: PNG, originalGif: { ...GIF, name: '../evil.gif' } }] }),
		call(2, 'video', 'video_generate'), result(3, 'video', 2, [], videoMeta(VIDEO)),
	] });
	await view.render();
	assert.deepEqual(view.imageNames(), ['View.png']);
	assert.equal(view.renderedImages[0].originalGif, undefined);
	const expectedUrl = `/x/media/api/bytes/${VIDEO}?preview=video`;
	assert.deepEqual(view.videoSources(), [expectedUrl]);
	await view.click('galleryImages');
	assert.deepEqual(view.videoSources(), []);
	await view.click('galleryVideos');
	assert.deepEqual(view.imageNames(), []);
	assert.equal(view.container.querySelector('button[aria-pressed=true]').textContent, 'galleryVideos');
	await view.click('galleryAll');
	const video = view.container.querySelector('video');
	assert.equal(video.preload, 'none');
	assert.ok(video.controls && video.playsInline && !video.autoplay);
	await act(() => video.dispatchEvent(new video.ownerDocument.defaultView.Event('error')));
	assert.deepEqual(view.videoSources(), []);
	assert.deepEqual(view.imageNames(), ['View.png']);
	assert.match(view.container.querySelector('[role=status]').textContent, /galleryVideoUnavailable/);
});

test('renders older pages through the host store and keeps the newest result first', async t => {
	const view = await setup(t);
	const latest = nested(4, TOOL, [asImage(PNG)]);
	view.eventSource.publish({ entries: [latest], hasMore: true });
	let finishPage;
	let attempts = 0;
	await view.render({ loadOlder() {
		attempts++;
		return new Promise(resolve => { finishPage = resolve; });
	} });
	await view.click('galleryLoadOlder');
	await view.click('galleryLoading');
	assert.equal(attempts, 1);
	assert.equal(view.container.querySelector('button[disabled]').textContent, 'galleryLoading');
	assert.deepEqual(view.imageNames(), ['View.png']);
	await act(async () => {
		view.eventSource.publish({ entries: [nested(1, TOOL, [asImage(WEBP)]), latest], hasMore: false });
		finishPage();
	});
	assert.deepEqual(view.imageNames(), ['View.png', 'Older.webp']);
	assert.doesNotMatch(view.container.textContent, /galleryLoadOlder/);
});

test('reports loading, partially loaded empty history and host page failures', async t => {
	const view = await setup(t);
	view.eventSource.publish({ entries: [], hasMore: true });
	view.lifecycle.publish({ openState: 'loading' });
	await view.render({ loadOlder: async () => { throw new Error('internal failure'); } });
	assert.match(view.container.querySelector('[role=status]').textContent, /galleryLoading/);
	assert.doesNotMatch(view.container.textContent, /galleryEmpty/);
	await act(() => view.lifecycle.publish({ openState: 'open' }));
	assert.match(view.container.querySelector('[role=status]').textContent, /galleryEmptyLoaded/);
	await view.click('galleryLoadOlder');
	assert.match(view.container.querySelector('[role=alert]').textContent, /galleryHistoryError/);
	assert.doesNotMatch(view.container.textContent, /internal failure/);
	assert.ok([...view.container.querySelectorAll('button')].some(button => button.textContent === 'galleryLoadOlder' && !button.disabled));
});

test('resubscribes on session changes without retaining old media or filter state', async t => {
	const view = await setup(t);
	view.eventSource.publish({ entries: [nested(1, TOOL, [asImage(PNG)])], hasMore: false });
	await view.render();
	await view.click('galleryVideos');
	assert.match(view.container.querySelector('[role=status]').textContent, /galleryEmptyVideos/);
	const next = store({ entries: [nested(1, TOOL, [asImage(WEBP)])], hasMore: false });
	await view.render({ sessionId: 'two', eventSource: next });
	assert.deepEqual(view.imageNames(), ['Older.webp']);
	assert.equal(view.container.querySelector('img').dataset.sessionId, 'two');
	assert.equal(view.eventSource.subscribers(), 0);
	await act(() => view.eventSource.publish({ entries: [] }));
	assert.deepEqual(view.imageNames(), ['Older.webp']);
	await view.render({ sessionId: 'three', eventSource: undefined });
	assert.match(view.container.querySelector('[role=status]').textContent, /galleryUnavailable/);
	assert.equal(next.subscribers(), 0);
});
