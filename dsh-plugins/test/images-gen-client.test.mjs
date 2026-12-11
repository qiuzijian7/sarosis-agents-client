import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';

const clientPath = new URL('../vssaros-images-gen/lib/client.js', import.meta.url);
const namespace = 'vssaros-images-gen';
const toolview = 'tool.call.toolview';
const creativeSlot = 'conversation.input.right';
const gallerySlot = 'conversation.view';
const chatSlot = 'conversation.chat.node';
const resultKind = 'vssaros-image-result';

function loadClient(browser = {}) {
	let entry;
	const window = Object.freeze({ __ModuleLoader__: { load(value) { entry = value; } } });
	const sandbox = { window, ...browser };
	// These previews must not use fetch or write to the page/global object.
	runInNewContext(readFileSync(clientPath, 'utf8'), sandbox, { filename: clientPath.pathname });
	assert.deepEqual(Object.keys(sandbox), ['window', ...Object.keys(browser)]);
	assert.equal(entry.id, namespace);
	return entry.factory(name => {
		assert.ok(['react', 'react-dom'].includes(name));
		return name === 'react-dom' ? { createPortal } : React;
	});
}

function register(browser, getService, entriesOfSlot) {
	const client = loadClient(browser);
	const views = new Map();
	let dictionaries;
	const cleanups = [];
	client.apply({
		get: getService,
		effect(start) { cleanups.push(start()); },
		locale: { register(key, value) {
			assert.equal(key, namespace);
			dictionaries = value;
			return () => { dictionaries = undefined; };
		} },
		slots: {
			entriesOfSlot,
			inject(name, mount) {
				assert.ok([toolview, creativeSlot, gallerySlot, chatSlot].includes(name));
				return mount();
			},
			register(options, view) {
				assert.equal(options.locale, namespace);
				const key = options.key ?? options.id;
				assert.ok(!views.has(key));
				views.set(key, options.inject ? props => React.createElement(view, { ...props, ...options.inject(props.sessionId) }) : view);
				return () => views.delete(key);
			},
		},
	});
	return { client, views, t: (key, args) => dictionaries.en[key].replace(/[{]([a-z]+)[}]/gi, (_, name) => args[name]), cleanups };
}

test('registers the original previews, frame edit preview, gallery and one composer shortcut', () => {
	const { client, views, cleanups } = register();
	assert.deepEqual(Array.from(client.inject).sort(), ['locale', 'slots']);
	assert.deepEqual([...views.keys()].sort(), [
		'vssaros-creative', 'vssaros-creative-gallery', 'vssaros_images_batch', 'vssaros_images_edit', 'vssaros_images_edit_gif_frame', 'vssaros_images_generate',
	]);
	cleanups.reverse().forEach(dispose => dispose());
	assert.equal(views.size, 0);
});

function setup(testContext, browser, getService, entriesOfSlot) {
	const { views, t, cleanups } = register(browser, getService, entriesOfSlot);
	const dom = new JSDOM('<main></main>', { url: 'http://localhost/?token=fixture-token' });
	const container = dom.window.document.querySelector('main');
	const previousWindow = globalThis.window;
	const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	globalThis.window = dom.window;
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const root = createRoot(container);
	testContext.after(async () => {
		await act(() => root.unmount());
		cleanups.reverse().forEach(dispose => dispose());
		globalThis.window = previousWindow;
		globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
		dom.window.close();
	});
	return { container, document: dom.window.document, renderBody: props => act(() => root.render(React.createElement(views.get(resultKind), { t, ...props }))), renderCreative: () => act(() => root.render(React.createElement(views.get('vssaros-creative'), { t }))), render: props => act(() => {
		const toolName = props.toolName ?? 'vssaros_images_generate';
		root.render(React.createElement(views.get(toolName), { callId: 'call-1', toolName, t, ...props }));
	}) };
}

const attachment = (attachmentId, name) => ({
	attachmentId, name, mimeType: 'image/png', sizeBytes: 1, width: 1, height: 1,
});
const image = attachment => ({ type: 'image', attachment });
const text = text => ({ type: 'text', text });
const result = (content, extra) => ({ phase: 'result', block: { kind: 'tool-result', content, isError: false, ...extra } });

const archived = { attachmentId: 'sha256:' + 'a'.repeat(64), name: 'Archived.png', bytes: 20, width: 1, height: 1, mediaType: 'image/png' };
const bodyNode = seq => ({ kind: resultKind, visibility: 'visible', data: { seq, media: [{ attachment: archived, mediaKey: `${archived.attachmentId}:` }] } });

function projectionFixture({ failRegistration = false } = {}) {
	const registrations = new Map();
	const sessions = new Map();
	function state(sessionId) {
		if (!sessions.has(sessionId)) {
			const listeners = new Set();
			const data = { value: undefined, listeners };
			data.source = { getSnapshot: () => data.value, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
			sessions.set(sessionId, data);
		}
		return sessions.get(sessionId);
	}
	const service = {
		events: { register(definition) {
			if (failRegistration) { throw new Error('unsupported'); }
			registrations.set(definition.kind, definition);
			return () => registrations.delete(definition.kind);
		} },
		binding: sessionId => ({ target: () => state(sessionId).source }),
	};
	return { registrations, get: name => name === 'uiConversation' ? service : undefined, publish(sessionId, nodes) {
		const data = state(sessionId);
		data.value = { nodes: { values: () => nodes } };
		for (const listener of data.listeners) { listener(); }
	} };
}

test('registers and disposes the chat image node with its renderer', () => {
	const fixture = projectionFixture();
	const { views, cleanups } = register(undefined, fixture.get);
	assert.ok(views.has(resultKind));
	assert.equal(fixture.registrations.get(resultKind)?.target, 'chat');
	cleanups.reverse().forEach(dispose => dispose());
	assert.equal(views.size, 0);
	assert.equal(fixture.registrations.size, 0);
});

test('renders a standalone image card with the host image loader and download', async t => {
	const fixture = projectionFixture();
	const { container, renderBody } = setup(t, undefined, fixture.get);
	await renderBody({ sessionId: 's1', node: bodyNode(42), async loadImage(ref) { assert.equal(ref, archived); return 'blob:archived'; } });
	assert.equal(container.querySelector('img')?.alt, 'Archived.png');
	assert.equal(container.querySelector('a[download]')?.getAttribute('href'), 'blob:archived');
});

test('chat image cards put icon actions over the image and open a lightbox', async t => {
	const { container, document, render } = setup(t);
	const dialog = window.HTMLDialogElement.prototype;
	dialog.showModal = function () { this.setAttribute('open', ''); };
	dialog.close = function () { this.removeAttribute('open'); this.dispatchEvent(new window.Event('close')); };
	await render({ ...result([image(archived)]), loadImage: async () => 'blob:archived' });
	const frame = container.querySelector('.vssaros-image-frame');
	assert.ok(frame);
	assert.equal(container.querySelector('figcaption'), null);
	const toolbar = frame.querySelector('.vssaros-image-toolbar');
	assert.equal(toolbar.querySelector('a[download]').getAttribute('href'), 'blob:archived');
	assert.equal(toolbar.querySelector('a[target=_blank]').rel, 'noopener noreferrer');
	assert.ok(toolbar.querySelector('button[aria-label="Copy image"] svg'));
	assert.ok(toolbar.querySelector('a[download] svg'));
	const opener = frame.querySelector('button[aria-haspopup=dialog]');
	await act(() => opener.click());
	const modal = document.querySelector('dialog[open]');
	assert.equal(modal.querySelector('img').getAttribute('src'), 'blob:archived');
	await act(() => modal.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
	assert.equal(document.querySelector('dialog[open]'), null);
});

test('GIF card keeps the original download behind its authenticated frame viewer', async t => {
	const { container, render } = setup(t, { URLSearchParams });
	const originalGif = { attachmentId: 'sha256:' + 'b'.repeat(64), bytes: 44, name: 'original.gif' };
	await render({ ...result([], { meta: { images: [{ attachment: archived, originalGif }] } }), sessionId: 'session-fixture', loadImage: async () => 'blob:poster' });
	assert.ok(container.querySelector('button[aria-expanded=false]'));
	assert.equal(container.querySelector('.vssaros-image-toolbar a[download]'), null);
	assert.equal(container.querySelector('a[href^="/x/vssaros-images-gen/gif"]'), null);
});

test('copies displayed pixels as PNG and reports clipboard denial without losing download', async t => {
	const { container, render } = setup(t);
	const seen = [];
	let denied = false;
	window.ClipboardItem = class { constructor(data) { this.data = data; } };
	Object.defineProperty(window.navigator, 'clipboard', { value: { async write([item]) {
		seen.push(await item.data['image/png']);
		if (denied) { throw new Error('Clipboard denied'); }
	} } });
	const blob = new window.Blob(['test'], { type: 'image/png' });
	window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage(source) { assert.equal(source, container.querySelector('img')); } });
	window.HTMLCanvasElement.prototype.toBlob = callback => callback(blob);
	await render({ ...result([image(archived)]), loadImage: async () => 'blob:archived' });
	Object.defineProperty(container.querySelector('img'), 'naturalWidth', { value: 1 });
	Object.defineProperty(container.querySelector('img'), 'naturalHeight', { value: 1 });
	const copy = container.querySelector('button[aria-label="Copy image"]');
	await act(() => copy.click());
	assert.equal(seen[0], blob);
	assert.match(container.textContent, /Image copied/);
	denied = true;
	await act(() => copy.click());
	assert.match(container.textContent, /Could not copy image/);
	assert.equal(container.querySelector('a[download]').getAttribute('href'), 'blob:archived');
});

test('deduplicates only images shown for the same original result and session and restores fallback', async t => {
	const fixture = projectionFixture();
	const { container, render } = setup(t, undefined, fixture.get);
	const other = { ...archived, attachmentId: 'sha256:' + 'b'.repeat(64), name: 'Other.png' };
	const props = { ...result([text('Item 2 failed'), image(archived), image(other)], { seq: 42 }), sessionId: 's1', loadImage: async ref => `blob:${ref.name}` };
	fixture.publish('s1', [bodyNode(41)]);
	await render(props);
	assert.equal(container.querySelectorAll('img').length, 2);
	await act(() => fixture.publish('s1', [bodyNode(42)]));
	assert.deepEqual([...container.querySelectorAll('img')].map(img => img.alt), ['Other.png']);
	assert.match(container.textContent, /Item 2 failed/);
	await render({ ...props, sessionId: 's2' });
	assert.equal(container.querySelectorAll('img').length, 2);
	await render(props);
	await act(() => fixture.publish('s1', []));
	assert.equal(container.querySelectorAll('img').length, 2);
});

test('failed image projection registration does not suppress the tool preview', async t => {
	const fixture = projectionFixture({ failRegistration: true });
	fixture.publish('s1', [bodyNode(42)]);
	const { container, render } = setup(t, undefined, fixture.get);
	await render({ ...result([image(archived)], { seq: 42 }), sessionId: 's1', loadImage: async () => 'blob:fallback' });
	assert.equal(container.querySelector('img')?.getAttribute('src'), 'blob:fallback');
});

function pending() {
	let resolve, reject;
	const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

test('distinguishes preparing, executing, failed, and settled empty calls', async t => {
	const { container, render } = setup(t);
	await render({ phase: 'preparing', block: {} });
	assert.match(container.querySelector('[role=status]').textContent, /preparing/i);
	await render({ phase: 'start', block: {} });
	assert.match(container.querySelector('[role=status]').textContent, /generating/i);
	await render(result([], { isError: true, error: { reason: 'LightAI sign-in expired' } }));
	assert.match(container.querySelector('[role=alert]').textContent, /LightAI sign-in expired/);
	await render(result([text('The provider returned no images.')]));
	assert.match(container.textContent, /The provider returned no images/);
	assert.match(container.querySelector('[role=status]').textContent, /no images/i);
	assert.doesNotMatch(container.textContent, /generating/i);
});

test('preserves the host interruption state and its output text', async t => {
	const { container, render } = setup(t);
	await render(result([text('Cancelled by the user')], { isError: true, error: { code: 'interrupted' } }));
	assert.match(container.querySelector('[role=status]')?.textContent ?? '', /stopped/i);
	assert.match(container.textContent, /Cancelled by the user/);
	assert.equal(container.querySelector('[role=alert]'), null);
});

test('loads standard image blocks in order and keeps partial batch errors readable', async t => {
	const { container, render } = setup(t);
	const first = attachment('one', 'Portrait.png');
	const second = attachment('two', 'Landscape.png');
	const one = pending();
	const two = pending();
	const seen = [];
	await render({
		...result([text('Item 2 failed: unavailable'), image(first),
			{ type: 'image', url: 'https://not-an-attachment.invalid/image.png' }, image(second)]),
		toolName: 'vssaros_images_batch', loadImage(ref) { seen.push(ref); return ref === first ? one.promise : two.promise; },
	});
	assert.deepEqual(seen, [first, second]);
	assert.equal(container.querySelectorAll('[role=status]').length, 2);
	await act(() => two.resolve('blob:second'));
	await act(() => one.resolve('blob:first'));
	assert.match(container.textContent, /Item 2 failed: unavailable/);
	assert.deepEqual([...container.querySelectorAll('img')].map(img => [img.getAttribute('src'), img.alt]), [
		['blob:first', 'Portrait.png'], ['blob:second', 'Landscape.png'],
	]);
});

test('replays an image from valid structured metadata when PTC omits its content block', async t => {
	const { container, render } = setup(t);
	const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), bytes: 20, width: 1, height: 1, mediaType: 'image/png' };
	const seen = [];
	await render({ ...result([text('Archived')], { meta: { images: [{ attachment: ref }, { attachment: { ...ref, attachmentId: 'https://example.invalid' } }] } }),
		async loadImage(value) { seen.push(value); return 'blob:archived'; },
	});
	assert.deepEqual(seen, [ref]);
	assert.equal(container.querySelector('img').getAttribute('src'), 'blob:archived');
});

test('reports a failed attachment without hiding the usable image', async t => {
	const { container, render } = setup(t);
	await render({ ...result([image(attachment('bad')), image(attachment('good'))]),
		async loadImage(ref) { if (ref.attachmentId === 'bad') { throw new Error('Not authorized'); } return 'blob:good'; },
	});
	assert.match(container.querySelector('[role=alert]').textContent, /could not load image 1/i);
	const good = container.querySelector('img');
	assert.equal(good.getAttribute('src'), 'blob:good');
	assert.match(good.alt, /generated image 2/i);
	await act(() => good.dispatchEvent(new window.Event('error')));
	assert.equal(container.querySelectorAll('[role=alert]').length, 2);
});

test('does not expose an old image while a newer loader resolves', async t => {
	const { container, render } = setup(t);
	const props = { ...result([image(attachment('same'))]), toolName: 'vssaros_images_edit' };
	const old = pending();
	const current = pending();
	await render({ ...props, loadImage: () => old.promise });
	await render({ ...props, loadImage: () => current.promise });
	await act(() => current.resolve('blob:current'));
	await act(() => old.resolve('blob:old'));
	assert.equal(container.querySelector('img').getAttribute('src'), 'blob:current');
	await render({ ...props, loadImage: () => pending().promise });
	assert.equal(container.querySelector('img'), null);
	assert.match(container.querySelector('[role=status]').textContent, /loading image 1/i);
});

const mediaPath = '/x/vssaros-bridge/api/media/';
const model = (id, name, routable = true) => ({ id, name, routable });
const catalog = (video = 'video-basic', status = { signedIn: true }, kinds = {}) => ({
	ok: true, defaults: { image: { provider: 'lightai', model: 'image-basic' }, video: { provider: 'lightai', model: video },
		model3d: { provider: 'lightai', model: 'hunyuan-3d' }, audio: { provider: 'lightai', model: 'voice' } },
	providers: [{ id: 'lightai', name: 'LightAI', route: 'direct', status, kinds: {
		image: [model('image-basic', 'Image Basic'), model('image-pending', 'Image Pending', false), null],
		video: [model('video-basic', 'Video Basic'), model('video-pro', 'Video Pro')],
		model3d: [model('hunyuan-3d', 'Hunyuan 3D')],
		audio: [model('voice', 'Voice Reader')],
		...kinds,
	} }],
});
const reply = (body, status = 200, type = 'application/json') => ({ ok: status < 300, status, headers: { get: () => type }, async json() { return body; } });
const button = (root, name) => [...root.querySelectorAll('button')].find(item => item.textContent.trim() === name);
const click = item => act(() => { assert.ok(item); item.click(); });
function setupCreative(t, fetch, getService, entriesOfSlot) {
	const fixture = setup(t, { fetch, AbortController, URLSearchParams }, getService, entriesOfSlot);
	return { ...fixture, chip: () => button(fixture.container, 'Create'), dialog: () => fixture.document.querySelector('[role=dialog]') };
}

test('opens a separate portal; lists four modalities including 3D and saves the confirmed server default', async t => {
	const calls = [];
	let persisted = 'video-basic';
	const fixture = setupCreative(t, async (path, options) => {
		calls.push({ path, options });
		if (options.method === 'POST') { persisted = JSON.parse(options.body).model; }
		return reply(catalog(persisted));
	});
	await fixture.renderCreative();
	assert.equal(calls.length, 0, 'the catalog is lazy');
	await click(fixture.chip());
	const dialog = fixture.dialog();
	assert.equal(dialog.parentElement, fixture.document.body);
	assert.deepEqual([...dialog.querySelectorAll('[role=group] button')].map(item => item.textContent), ['Image', 'Video', '3D', 'Audio']);
	assert.match(dialog.textContent, /Current: Image Basic/);
	assert.doesNotMatch(dialog.textContent, /Image Pending|Not connected yet/);
	assert.match(dialog.textContent, /1 available · 1 unavailable/);
	await click(button(dialog, 'Audio'));
	assert.match(dialog.textContent, /Voice Reader/);
	await click(button(dialog, '3D'));
	assert.match(dialog.textContent, /Hunyuan 3D/);
	assert.match(dialog.textContent, /Current: Hunyuan 3D/);
	await click(button(dialog, 'Video'));
	assert.match(dialog.textContent, /Current: Video Basic/);
	const pro = [...dialog.querySelectorAll('button')].find(item => item.textContent.startsWith('Video Pro'));
	await click(pro);
	assert.equal(fixture.dialog(), null);
	assert.equal(fixture.document.activeElement, fixture.chip());
	assert.deepEqual(calls.map(call => call.path), [mediaPath + 'catalog', mediaPath + 'default']);
	assert.equal(calls[0].options.headers.authorization, 'Bearer fixture-token');
	assert.equal(calls[1].options.headers['content-type'], 'application/json');
	assert.deepEqual(JSON.parse(calls[1].options.body), { kind: 'video', provider: 'lightai', model: 'video-pro' });
	await click(fixture.chip());
	assert.match(fixture.dialog().textContent, /Current: Video Pro/);
});

test('hides 3D tools without generation parameters from the picker', async t => {
	const fixture = setupCreative(t, async () => reply(catalog(undefined, { signedIn: true }, { model3d: [model('model_tripo', 'Tripo', false), model('model_hunyuan_3_5', 'Hunyuan 3D')] })));
	await fixture.renderCreative();
	await click(fixture.chip());
	await click(button(fixture.dialog(), '3D'));
	const rows = [...fixture.dialog().querySelectorAll('.vssaros-create-model')];
	assert.ok(rows.some(item => item.textContent.includes('Hunyuan 3D') && !item.disabled));
	assert.ok(!rows.some(item => item.textContent.includes('Tripo')));
	assert.doesNotMatch(fixture.dialog().textContent, /Not connected yet/);
	assert.match(fixture.dialog().textContent, /1 available · 1 unavailable/);
});

test('saves a selected 3D default with the model3d kind', async t => {
	const calls = [];
	const fixture = setupCreative(t, async (path, options) => {
		calls.push({ path, options });
		return reply(catalog());
	});
	await fixture.renderCreative();
	await click(fixture.chip());
	const dialog = fixture.dialog();
	await click(button(dialog, '3D'));
	assert.match(dialog.textContent, /Current: Hunyuan 3D/);
	await click([...dialog.querySelectorAll('.vssaros-create-model')].find(item => item.textContent.includes('Hunyuan 3D')));
	assert.deepEqual(calls.map(call => call.path), [mediaPath + 'catalog', mediaPath + 'default']);
	assert.deepEqual(JSON.parse(calls[1].options.body), { kind: 'model3d', provider: 'lightai', model: 'hunyuan-3d' });
	await click(fixture.chip());
	assert.match(fixture.dialog().textContent, /Current: Hunyuan 3D/);
});

test('a missing bridge and failed reads leave the optional chip usable for retry', async t => {
	const outcomes = [reply(null, 404), reply(null, 200, 'text/html'), reply({ ok: false }, 500), reply(catalog(undefined, { expired: true }))];
	const fixture = setupCreative(t, async () => outcomes.shift());
	await fixture.renderCreative();
	await click(fixture.chip());
	assert.match(fixture.dialog().textContent, /compatible VsSaros Bridge/);
	await click(button(fixture.dialog(), 'Retry'));
	assert.match(fixture.dialog().textContent, /compatible VsSaros Bridge/);
	await click(button(fixture.dialog(), 'Retry'));
	assert.match(fixture.dialog().textContent, /Could not load creative models/);
	await click(button(fixture.dialog(), 'Retry'));
	assert.match(fixture.dialog().textContent, /LightAI sign-in expired/);
	assert.equal(fixture.dialog().querySelector('.vssaros-create-model'), null);
	assert.equal(outcomes.length, 0);
});

test('expired and signed-out LightAI open Models without saving or logging in', async t => {
	const calls = [];
	let status = { expired: true };
	const fixture = setupCreative(t, async (path, options) => {
		assert.equal(path, mediaPath + 'catalog');
		assert.notEqual(options.method, 'POST');
		return reply(catalog(undefined, status));
	}, undefined, name => {
		assert.equal(name, 'sidebar.settings');
		return [{ store: { create: () => ({ actions: { openSection(section) { calls.push(section); } } }) } }];
	});
	await fixture.renderCreative();
	for (const unavailable of [{ expired: true }, { signedIn: false }]) {
		status = unavailable;
		await click(fixture.chip());
		assert.equal(fixture.dialog().querySelector('input[type=search], footer'), null);
		assert.doesNotMatch(fixture.dialog().textContent, /No available models|Current:/i);
		await click(button(fixture.dialog(), 'Open model settings'));
		assert.equal(fixture.dialog(), null);
	}
	assert.deepEqual(calls, ['models', 'models']);
	for (const available of [{ signedIn: true }, { signingIn: true }]) {
		status = available;
		await click(fixture.chip());
		assert.equal(button(fixture.dialog(), 'Open model settings'), undefined);
		await click(button(fixture.dialog(), 'Close'));
	}
});

test('missing navigation leaves the dialog open with a manual settings path', async t => {
	const fixture = setupCreative(t, async () => reply(catalog(undefined, { expired: true })));
	await fixture.renderCreative();
	await click(fixture.chip());
	await click(button(fixture.dialog(), 'Open model settings'));
	assert.match(fixture.dialog().querySelector('[role=alert]').textContent, /Settings → Models → LightAI/i);
});

test('closing the composer popup cancels a pending catalog without replacing a later result', async t => {
	const old = pending();
	const signals = [];
	const fixture = setupCreative(t, async (_, options) => {
		signals.push(options.signal);
		return signals.length === 1 ? old.promise : reply(catalog());
	});
	await fixture.renderCreative();
	await click(fixture.chip());
	assert.match(fixture.dialog().textContent, /Loading creative models/);
	await click(button(fixture.dialog(), 'Close'));
	assert.equal(signals[0].aborted, true);
	await click(fixture.chip());
	assert.match(fixture.dialog().textContent, /Image Basic/);
	await act(() => old.resolve(reply(null, 404)));
	assert.match(fixture.dialog().textContent, /Image Basic/);
});

test('failed or unconfirmed saves cannot replace the current model or close the dialog', async t => {
	const save = pending();
	let postCount = 0;
	const fixture = setupCreative(t, async (path) => {
		if (path === mediaPath + 'catalog') { return reply(catalog()); }
		return ++postCount === 1 ? save.promise : reply(catalog());
	});
	await fixture.renderCreative();
	await click(fixture.chip());
	const dialog = fixture.dialog();
	await click(button(dialog, 'Video'));
	const pro = [...dialog.querySelectorAll('button')].find(item => item.textContent.startsWith('Video Pro'));
	await act(() => { pro.click(); pro.click(); });
	assert.equal(postCount, 1);
	assert.match(dialog.textContent, /Saving default model/);
	await act(() => save.resolve(reply({ ok: false, error: 'server said no' }, 400)));
	assert.match(dialog.querySelector('[role=alert]').textContent, /server said no/);
	assert.match(dialog.textContent, /Current: Video Basic/);
	await click(pro);
	assert.equal(postCount, 2);
	assert.match(dialog.querySelector('[role=alert]').textContent, /Could not save/);
	assert.match(dialog.textContent, /Current: Video Basic/);
	await act(() => button(dialog, 'Close').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
	assert.equal(fixture.dialog(), null);
});
