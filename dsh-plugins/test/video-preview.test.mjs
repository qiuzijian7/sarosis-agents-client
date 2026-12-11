import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const plugin = new URL('../vssaros-media/lib/index.js', import.meta.url);
const client = new URL('../vssaros-media/lib/client.js', import.meta.url);
const model3dClient = new URL('../vssaros-media/lib/client.js', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('../vssaros-media/package.json', import.meta.url)));
const slotName = 'tool.call.toolview';
const firstId = '79b101bb-d236-49ab-b01a-28649e599051';
const secondId = '27c84b90-9911-42b3-a5c0-90ed2a39a12b';
const external = 'https://example.invalid/private.mp4?signature=secret';
const modelExternal = 'https://example.invalid/private.glb?signature=secret';
const modelPoster = 'https://example.invalid/private.jpg?signature=secret';
const bytes = Buffer.from('fixture video bytes');
const glbBytes = Buffer.from('glTF fixture bytes');

const bytesPath = id => `/x/media/api/bytes/${id}`;
const playbackPath = id => `${bytesPath(id)}?preview=video`;

async function fixture(t, options = {}) {
	const home = await mkdtemp(join(tmpdir(), 'vssaros-video-test-'));
	// SQLite lives for the Host process; only remove its directory after that process exits.
	const child = fork(fileURLToPath(import.meta.url), ['host-fixture', home, JSON.stringify(options)], { execArgv: [] });
	const exited = once(child, 'exit');
	t.after(async () => {
		if (child.connected) { child.disconnect(); }
		await exited;
		await rm(home, { recursive: true, force: true });
	});
	const [ready] = await Promise.race([once(child, 'message'), exited.then(([code]) => { throw new Error(`Fixture exited: ${code}`); })]);
	assert.equal(ready.ready, true);
	return async (method, ...args) => {
		const response = once(child, 'message');
		child.send({ method, args });
		const [result] = await Promise.race([response, exited.then(([code]) => { throw new Error(`Fixture exited: ${code}`); })]);
		if (result.error) { throw new Error(result.error); }
		return result.value;
	};
}

async function serveFixture(home, options) {
	await mkdir(join(home, 'agents', 'media-librarian'), { recursive: true });
	// Prevent the existing startup task from writing at all; use its own file-exists branch.
	const agent = join(home, 'agents', 'media-librarian', '.agent.md');
	await writeFile(agent, 'test fixture');
	const { apply } = await import(plugin.href);
	const definitions = new Map();
	let route, lightaiCalls = 0;
	const services = {
		vssarosFoundation: { dataRootOf: config => config.dataRoot },
		vssarosLightAI: {
			status: async () => ({ signedIn: true }),
			generate: async kind => {
				assert.ok(['video', 'model3d'].includes(kind));
				lightaiCalls++;
				if (kind === 'model3d') {
					return { modelId: 'model_hunyuan_3_5', models: (options.models ?? []).map(m => ({ ...m })) };
				}
				// The real LightAI video service includes the optional poster property even when absent.
				return { modelId: 'video_fixture', videos: (options.videos ?? []).map(v => ({ ...v, posterUrl: v.posterUrl })) };
			},
		},
		webServer: { register(def) { route = def; return () => {}; } },
		connection: { requestRejection: req => req.headers.cookie === 'fixture=owner' ? undefined : 401 },
		tools: { register(def) { definitions.set(def.name, def); return () => {}; } },
	};
	const ctx = {
		...services, get: name => services[name], provide: () => {}, effect: mount => mount(),
		inject(deps, mount) { if (deps.every(name => services[name])) { mount(ctx); } },
	};
	if (options.invalidDataRoot) { await writeFile(join(home, 'media-store'), 'not a directory'); }
	apply(ctx, { dataRoot: home, archiveDir: '' });
	const tool = definitions.get(options.tool ?? 'video_generate');
	const downloads = [];
	globalThis.fetch = async url => {
		downloads.push(url);
		assert.ok(!options.invalidDataRoot, 'unavailable store must not download');
		if (url === modelExternal) { return new Response(glbBytes, { headers: { 'content-type': 'model/gltf-binary' } }); }
		if (url === modelPoster) { return new Response(Buffer.from('jpeg bytes'), { headers: { 'content-type': 'image/jpeg' } }); }
		return url === external ? new Response(bytes, { headers: { 'content-type': 'video/mp4' } }) : new Response(null, { status: 404 });
	};
	const handlers = {
		async execute(args) {
			const value = await tool.execute(args);
			// Alpha.4 snapshots tool output losslessly before invoking presentationMeta.
			assert.deepEqual(value, JSON.parse(JSON.stringify(value)));
			return { value, downloads, lightaiCalls, text: tool.output.render(args, value)[0].text };
		},
		project: value => tool.output.presentationMeta({}, value),
		auth: () => route.auth,
		async request(url, { authorized = true, method = 'GET', body } = {}) {
			let status, headers, response;
			const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { url, method, headers: authorized ? { cookie: 'fixture=owner' } : {} });
			await route.handler(req, { writeHead(code, values) { status = code; headers = values; }, end(value) { response = value; } });
			return { status, headers, response: Buffer.isBuffer(response) ? response.toString('utf8') : response };
		},
	};
	process.on('message', async ({ method, args }) => {
		try { process.send({ value: await handlers[method](...args) }); }
		catch (error) { process.send({ error: error.stack }); }
	});
	process.send({ ready: true });
}

if (process.argv[2] === 'host-fixture') {
	await serveFixture(process.argv[3], JSON.parse(process.argv[4]));
} else {

test('video tool projects only durable IDs; failed downloads do not shift a URL association', async t => {
	const videos = [{ url: external + '&missing=1' }, { url: external, posterUrl: external + '&poster=1' }];
	const h = await fixture(t, { videos });
	const { value, downloads, text } = await h('execute', { prompt: 'test video' });
	assert.deepEqual(downloads, videos.map(video => video.url));
	assert.deepEqual(value.videos, videos);
	assert.equal(value.media.length, 1);
	assert.match(text, /2.*1/);
	const meta = await h('project', value);
	assert.deepEqual(meta, { videoPreview: { version: 1, total: 2, assetIds: [value.media[0].id] } });
	assert.doesNotMatch(JSON.stringify(meta), /signature|http|archivePath|poster/);
	assert.deepEqual(await h('project', { ok: false, videos, media: value.media }), null);
	assert.deepEqual(await h('project', { ok: true, videos }), { videoPreview: { version: 1, total: 2, assetIds: [] } });
	assert.deepEqual(await h('project', { ok: true, videos, media: [{ id: external }, { id: '../audio' }] }), { videoPreview: { version: 1, total: 2, assetIds: [] } });
});

test('generation succeeds with the existing URL result when the media library cannot open', async t => {
	const videos = [{ url: external }];
	const h = await fixture(t, { videos, invalidDataRoot: true });
	const { value: result, downloads, lightaiCalls } = await h('execute', { prompt: 'test' });
	assert.equal(result.ok, true);
	assert.deepEqual(result.videos, videos);
	assert.equal(result.media, undefined);
	assert.deepEqual(downloads, []);
	assert.equal(lightaiCalls, 1);
});

test('same-origin playback is authenticated, MIME-gated, and preserves library deletion policy', async t => {
	const h = await fixture(t);
	assert.equal(await h('auth'), 'required');
	const request = (...args) => h('request', ...args);
	async function insert(kind, mime, base64 = bytes.toString('base64')) {
		const response = await request('/x/media/api/import', { method: 'POST', body: { kind, mime, base64, ext: 'mp4' } });
		assert.equal(response.status, 200);
		return JSON.parse(response.response).asset.id;
	}
	const video = await insert('video', 'video/mp4');
	const webm = await insert('video', 'video/webm');
	const image = await insert('image', 'video/mp4');
	const html = await insert('video', 'text/html');
	const unrecognized = await insert('video', 'video/x-unknown');
	assert.equal((await request(playbackPath(video), { authorized: false })).status, 401);
	for (const [id, mime] of [[video, 'video/mp4'], [webm, 'video/webm']]) {
		const res = await request(playbackPath(id));
		assert.equal(res.status, 200);
		assert.equal(res.headers['content-type'], mime);
		assert.equal(res.headers['x-content-type-options'], 'nosniff');
		assert.equal(res.headers['cache-control'], 'no-store');
		assert.equal(res.response, bytes.toString('utf8'));
	}
	for (const id of [image, html, unrecognized]) {
		assert.equal((await request(playbackPath(id))).status, 415);
		assert.equal((await request(bytesPath(id))).status, 200);
	}
	assert.equal((await request('/x/media/api/delete', { method: 'POST', body: { id: video } })).status, 200);
	assert.equal((await request(playbackPath(video))).status, 200);
	assert.equal((await request('/x/media/api/purge-deleted', { method: 'POST' })).status, 200);
	assert.equal((await request(playbackPath(video))).status, 404);
});

function mountVideoCard(t) {
	const dom = new JSDOM('<main></main>', { url: 'http://localhost/?token=not-for-media' });
	const container = dom.window.document.querySelector('main');
	const savedWindow = globalThis.window;
	const savedAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	globalThis.window = dom.window;
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const root = createRoot(container);
	const cleanups = [];
	t.after(async () => {
		await act(() => root.unmount());
		for (const dispose of cleanups.reverse()) { dispose?.(); }
		globalThis.window = savedWindow;
		globalThis.IS_REACT_ACT_ENVIRONMENT = savedAct;
		dom.window.close();
	});
	let entry, view, dictionary, model3dView, model3dDictionary;
	const sandbox = { window: { location: dom.window.location, __ModuleLoader__: { load(value) { entry = value; } } } };
	runInNewContext(readFileSync(client, 'utf8'), sandbox, { filename: client.pathname });
	assert.equal(entry.id, manifest.name);
	const module = entry.factory(name => { assert.equal(name, 'react'); return React; });
	module.apply({
		inject() {}, // Workbench is optional; preview still mounts in its absence.
		effect(mount) { cleanups.push(mount()); },
		locale: { register(namespace, dictionaries) {
			if (namespace === 'vssaros-media-model3d') { model3dDictionary = dictionaries.en; }
			else { dictionary = dictionaries.en; }
			return () => {};
		} },
		slots: {
			inject(name, mount) { assert.equal(name, slotName); return mount(); },
			register(options, component) {
				assert.equal(options.name, slotName);
				assert.ok(['video_generate', 'generate_3d'].includes(options.key));
				assert.ok(options.locale);
				if (options.key === 'generate_3d') {
					model3dView = component;
					return () => { model3dView = undefined; };
				}
				view = component;
				return () => { view = undefined; };
			},
		},
	});
	assert.ok(view, 'registers an official keyed video tool view');
	assert.ok(model3dView, 'registers an official keyed 3D tool view');
	const translator = (dict, args) => (key, values) => dict[key].replace(/[{]([a-z]+)[}]/gi, (_, name) => values[name]);
	return { container, model3dView, model3dT: translator(model3dDictionary),
		renderModel3d: props => act(() => root.render(React.createElement(model3dView, {
			callId: 'call-1', toolName: 'generate_3d', t: translator(model3dDictionary),
			...props,
		}))),
		render: props => act(() => root.render(React.createElement(view, {
		callId: 'call-1', toolName: 'video_generate', t: (key, args) => dictionary[key].replace(/[{]([a-z]+)[}]/gi, (_, name) => args[name]),
		...props,
	}))), dom };
}

const settled = (meta, rest = {}, content = 'The recorded result.') => ({ phase: 'result', block: {
	kind: 'tool-result', content: [{ type: 'text', text: content }], meta, ...rest,
} });
const preview = (total, ...assetIds) => ({ videoPreview: { version: 1, total, assetIds } });

test('keyed player renders archived results only, keeps partial status, and isolates failed previews', async t => {
	const h = mountVideoCard(t);
	for (const phase of ['preparing', 'start']) {
		await h.render({ phase, block: { meta: preview(2, firstId) } });
		assert.equal(h.container.querySelector('video'), null);
		assert.match(h.container.querySelector('[role=status]').textContent, /video/i);
	}
	await h.render(settled({ ...preview(3, firstId, secondId), posterUrl: external, url: external }));
	const players = [...h.container.querySelectorAll('video')];
	assert.deepEqual(players.map(player => player.getAttribute('src')), [playbackPath(firstId), playbackPath(secondId)]);
	for (const player of players) {
		assert.ok(player.hasAttribute('controls') && player.hasAttribute('playsinline'));
		assert.equal(player.getAttribute('preload'), 'none');
		assert.ok(!player.hasAttribute('autoplay') && !player.hasAttribute('poster'));
	}
	assert.match(h.container.textContent, /recorded result/);
	assert.match(h.container.textContent, /1.*not.*media library/i);
	await act(() => players[0].dispatchEvent(new h.dom.window.Event('error')));
	assert.equal(h.container.querySelectorAll('video').length, 1);
	assert.equal(h.container.querySelector('video').getAttribute('src'), playbackPath(secondId));
	assert.match(h.container.querySelector('[role=status]').textContent, /unavailable/i);
	assert.equal(h.container.querySelector('a[href], img[src], iframe[src]'), null);
	await h.render({ ...settled(preview(1, firstId)), callId: 'new-call' });
	assert.equal(h.container.querySelector('video').getAttribute('src'), playbackPath(firstId));
});

test('old, malformed, failed, and unarchived results retain safe host text without a player', async t => {
	const h = mountVideoCard(t);
	const cases = [
		[undefined, {}, `Historical result: ${external}`],
		[preview(1, external), {}, 'Unsafe metadata'],
		[preview(1, firstId, secondId), {}, 'Invalid count'],
		[{ videoPreview: { version: 2, total: 1, assetIds: [firstId] } }, {}, 'Unsupported metadata version'],
		[preview(1, firstId), { isError: true, error: { reason: 'Provider denied this call' } }, 'Tool failed'],
		[preview(1, firstId), { error: { code: 'interrupted', reason: 'Network disconnected' } }, 'Interrupted call'],
		[{ ...preview(1, firstId), stopped: true }, {}, 'Stopped call'],
		[preview(2), {}, 'No video was archived'],
	];
	for (const [meta, block, content] of cases) {
		await h.render(settled(meta, block, content));
		assert.equal(h.container.querySelector('video, a[href], img[src]'), null);
		assert.ok(h.container.textContent.includes(content));
		if (block.error?.reason) { assert.ok(h.container.textContent.includes(block.error.reason)); }
	}
});

const model3dPath = id => `/x/media/api/bytes/${id}?preview=model3d`;

test('generate_3d projects only durable media IDs and serves GLB through the authenticated MIME-gated route', async t => {
	const models = [{ url: modelExternal, previewUrl: modelPoster }];
	const h = await fixture(t, { tool: 'generate_3d', models });
	const { value, downloads, lightaiCalls, text } = await h('execute', { prompt: '一把椅子' });
	assert.equal(value.ok, true);
	assert.equal(value.models.length, 1);
	assert.equal(value.media.length, 1);
	assert.equal(lightaiCalls, 1);
	assert.deepEqual(downloads, [modelExternal, modelPoster]);
	assert.match(text, /1 个 3D 模型/);
	const meta = await h('project', value);
	assert.equal(meta.model3dPreview.version, 1);
	assert.equal(meta.model3dPreview.total, 1);
	assert.deepEqual(meta.model3dPreview.assetIds, [value.media[0].id]);
	assert.doesNotMatch(JSON.stringify(meta), /signature|https?:|archivePath|previewUrl|modelExternal|modelPoster/);
	assert.deepEqual(meta.model3dPreview.posters, [value.media[0].posterId]);
	assert.equal(await h('auth'), 'required');
	const request = (...args) => h('request', ...args);
	const glbId = value.media[0].id;
	assert.equal((await request(model3dPath(glbId), { authorized: false })).status, 401);
	const glb = await request(model3dPath(glbId));
	assert.equal(glb.status, 200);
	assert.equal(glb.headers['content-type'], 'model/gltf-binary');
	assert.equal(glb.headers['x-content-type-options'], 'nosniff');
	assert.equal(glb.headers['cache-control'], 'no-store');
	assert.equal(glb.response, glbBytes.toString('utf8'));
	// A video asset must not be readable through the 3D preview gate.
	const videoId = (await request('/x/media/api/import', { method: 'POST', body: { kind: 'video', mime: 'video/mp4', base64: bytes.toString('base64'), ext: 'mp4' } })).response;
	assert.equal((await request(model3dPath(JSON.parse(videoId).asset.id))).status, 415);
});

test('keyed 3D card reads only projected asset IDs and never embeds provider URLs', async t => {
	const h = mountVideoCard(t);
	const render = h.renderModel3d;
	const card = (meta, rest = {}, content = '生成了 1 个 3D 模型') => ({
		phase: 'result', block: { kind: 'tool-result', content: [{ type: 'text', text: content }], meta, ...rest },
	});
	const meta = { model3dPreview: { version: 1, total: 1, assetIds: [firstId], posters: [secondId] } };
	await render({ ...card(meta), callId: 'call-3d' });
	assert.match(h.container.textContent, /Open interactive 3D preview/);
	assert.equal(h.container.querySelector('img').getAttribute('src'), `/x/media/api/bytes/${secondId}?preview=video`);
	assert.equal(h.container.querySelector('a[href], iframe[src], video'), null);
	assert.doesNotMatch(h.container.innerHTML, /signature|example\.invalid/);
	// Unsafe metadata keeps host text without any preview control.
	await render({ ...card({ model3dPreview: { version: 1, total: 1, assetIds: [external] } }), callId: 'call-3d-2' });
	assert.equal(h.container.querySelector('button, img, canvas'), null);
	assert.match(h.container.textContent, /生成了 1 个 3D 模型/);
});
}
