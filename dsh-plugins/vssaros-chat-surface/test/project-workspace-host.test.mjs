/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { apply } from '../lib/index.js';
import { createProjectWorkspaces } from '../lib/projectWorkspace.js';

const postPath = '/x/chat-surface/api/projects';
const oldPostPath = '/x/chat-surface/api/create-project';
const eventsPath = '/x/chat-surface/api/projects/events';
const workspaceExt = '.code-workspace';
const auth = { 'x-test-auth': 'authenticated' };

async function host(t, persistedHome, usePeerAuth = false) {
	const home = persistedHome ?? await mkdtemp(join(tmpdir(), 'project-workspace-host-'));
	const projectDir = join(home, 'projects');
	await mkdir(projectDir, { recursive: true });
	const registered = [];
	const effects = [];
	const registry = {
		async create(path) {
			assert.equal(typeof path, 'string');
			registered.push(path);
			if (basename(path) === 'reject') { throw new Error('registry refused root'); }
			const resultPath = basename(path) === 'registry-alias' ? join(home, 'first') : path;
			return { path: resultPath, id: resultPath, title: basename(resultPath) };
		},
	};
	let handler;
	const services = {
		workspaceRegistry: registry,
		webServer: {
			register(route) {
				if (usePeerAuth) { assert.equal(route.auth, 'required'); }
				handler = route.handler;
				return () => { handler = undefined; };
			},
		},
		connection: usePeerAuth ? {} : { requestRejection: req => req.headers['x-test-auth'] === auth['x-test-auth'] ? null : 401 },
	};
	const ctx = {
		...services,
		get: name => services[name],
		reflect: { get: name => services[name] },
		inject: (_services, callback) => callback(ctx),
		effect: callback => { const dispose = callback(); effects.push(dispose); return dispose; },
	};
	apply(ctx, { dshHome: home });
	const server = createServer((req, res) => {
		const peer = usePeerAuth && req.headers['x-test-auth'] === auth['x-test-auth'] ? { principal: { kind: 'owner' } } : undefined;
		return Promise.resolve(handler(req, res, peer)).catch(error => res.destroy(error));
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const url = 'http://127.0.0.1:' + server.address().port;
	const streams = [];
	const dispose = () => {
		for (const cleanup of effects.splice(0).reverse()) { cleanup?.(); }
	};
	t.after(async () => {
		for (const cancel of streams) { cancel(); }
		dispose();
		server.closeAllConnections();
		await new Promise(resolve => server.close(resolve));
		if (!persistedHome) { await rm(home, { force: true, recursive: true }); }
	});
	return {
		home, projectDir, registered, registry, dispose, url,
		async root(name) { const path = join(home, name); await mkdir(path); return path; },
		async post(body, authenticated = true) {
			const res = await fetch(url + postPath, { method: 'POST', headers: { ...(authenticated ? auth : {}), 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(2500) });
			return { status: res.status, body: authenticated ? await res.json() : await res.text() };
		},
		async events() {
			const abort = new AbortController();
			const cancel = () => abort.abort();
			streams.push(cancel);
			const res = await fetch(url + eventsPath, { headers: { ...auth, accept: 'text/event-stream' }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]) });
			assert.equal(res.status, 200);
			assert.match(res.headers.get('content-type'), /^text\/event-stream/);
			const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
			let buffer = '';
			return {
				cancel,
				async next() {
					for (;;) {
						const boundary = buffer.indexOf('\n\n');
						if (boundary === -1) {
							const { done, value } = await reader.read();
							if (done) { return undefined; }
							buffer += value;
							continue;
						}
						const frame = buffer.slice(0, boundary);
						buffer = buffer.slice(boundary + 2);
						if (frame.startsWith(':')) { continue; }
						assert.match(frame, /^data: /);
						return JSON.parse(frame.slice(6));
					}
				},
			};
		},
	};
}

function projectFrom(result) {
	assert.equal(result.status, 200, JSON.stringify(result.body));
	assert.deepEqual(Object.keys(result.body).sort(), ['ok', 'project']);
	assert.equal(result.body.ok, true);
	const { project } = result.body;
	assert.equal(typeof project.id, 'string');
	assert.equal(typeof project.revision, 'string');
	assert.deepEqual(Object.keys(project).sort(), ['codeWorkspacePath', 'id', 'name', 'revision', 'roots']);
	return project;
}

test('create registers canonical roots, keeps exact display names, and does not overwrite on collisions', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const alias = await h.root('registry-alias');
	const second = await h.root('second');
	const a = projectFrom(await h.post({ name: '  目录 / 特殊?  ', folders: [first, first + '/', alias, second] }));
	const oldPost = await fetch(h.url + oldPostPath, { method: 'POST', headers: auth, body: JSON.stringify({ name: a.name, folders: [second] }) });
	const b = projectFrom({ status: oldPost.status, body: await oldPost.json() });
	assert.equal(a.name, '  目录 / 特殊?  ');
	assert.equal(b.name, a.name);
	assert.notEqual(a.id, b.id);
	assert.notEqual(a.codeWorkspacePath, b.codeWorkspacePath);
	assert.deepEqual(h.registered, [first, alias, second, second]);
	assert.deepEqual(a.roots, [{ path: first, name: 'first', isPrimary: true }, { path: second, name: 'second', isPrimary: false }]);
	assert.equal(b.roots[0].path, second);
	assert.equal((await readdir(h.projectDir)).length, 2);
	assert.deepEqual((await (await h.events()).next()).projects.sort((x, y) => x.id.localeCompare(y.id)), [a, b].sort((x, y) => x.id.localeCompare(y.id)));
});

test('legacy JSON resolves relative roots and explicit edits preserve unrelated members and retained folder metadata', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const second = await h.root('second');
	const file = join(h.projectDir, 'Legacy' + workspaceExt);
	const data = { folders: [{ path: '../first', name: 'custom label', extra: { owner: 'kept' } }], settings: { 'editor.fontSize': 21 }, launch: { version: '0.2' } };
	const original = '\ufeff' + JSON.stringify(data);
	await writeFile(file, original);
	const stream = await h.events();
	const [legacy] = (await stream.next()).projects;
	assert.equal(legacy.name, 'Legacy');
	assert.deepEqual(legacy.roots, [{ path: first, name: 'custom label', isPrimary: true }]);
	assert.equal(await readFile(file, 'utf8'), original);
	const edited = projectFrom(await h.post({ projectId: legacy.id, revision: legacy.revision, name: 'Renamed / not moved', folders: [second, first] }));
	assert.equal(edited.codeWorkspacePath, file);
	assert.equal(edited.id, legacy.id);
	assert.notEqual(edited.revision, legacy.revision);
	assert.deepEqual(edited.roots.map(root => [root.name, root.isPrimary]), [['second', true], ['custom label', false]]);
	const persisted = JSON.parse(await readFile(file, 'utf8'));
	assert.deepEqual(persisted.settings, data.settings);
	assert.deepEqual(persisted.launch, data.launch);
	assert.deepEqual(persisted.folders[1], data.folders[0]);
	assert.deepEqual(await stream.next(), { projects: [edited] });
	assert.equal((await h.post({ projectId: legacy.id, revision: legacy.revision, name: 'Stale edit', folders: [first] })).status, 409);
	assert.deepEqual(await readdir(h.projectDir), ['Legacy' + workspaceExt]);
});

test('auth, method, malformed requests, and client-supplied project filenames cannot bypass validation', async t => {
	const h = await host(t);
	const first = await h.root('first');
	assert.equal((await h.post({ name: 'unauthorized', folders: [first] }, false)).status, 401);
	assert.equal((await fetch(h.url + eventsPath)).status, 401);
	assert.equal((await fetch(h.url + eventsPath, { method: 'POST', headers: auth })).status, 405);
	const raw = input => fetch(h.url + postPath, { method: 'POST', headers: auth, body: input, signal: AbortSignal.timeout(2500) });
	const badJson = await raw('{');
	assert.equal(badJson.status, 400);
	await badJson.text();
	const tooLarge = await raw('x'.repeat(65 * 1024));
	assert.equal(tooLarge.status, 413);
	await tooLarge.text();
	for (const input of [
		{ name: 'n', folders: [first], projectId: first, revision: 'unknown' },
		{ name: 'n', folders: [first], revision: 'unknown' },
		{ name: 'n', folders: [first], codeWorkspacePath: join(h.home, 'overwrite' + workspaceExt) },
		{ name: 'n', folders: ['relative/dir'] },
		{ name: 'n', folders: [process.platform === 'win32' ? 'C:relative' : 'C:/foreign'] },
		{ name: 'n', folders: [process.platform === 'win32' ? '\\?\C:\device' : '\\server\share'] },
	]) {
		assert.equal((await h.post(input)).status, 400, JSON.stringify(input));
	}
	assert.deepEqual(h.registered, []);
	assert.deepEqual(await readdir(h.projectDir), []);
});

test('a root failure reports the partial registration and never publishes a new or changed project', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const second = await h.root('second');
	const reject = await h.root('reject');
	const stream = await h.events();
	assert.deepEqual(await stream.next(), { projects: [] });
	const failed = await h.post({ name: 'Will not be published', folders: [first, reject, second] });
	assert.equal(failed.status, 422);
	assert.equal(failed.body.ok, false);
	assert.equal(failed.body.project, undefined);
	assert.deepEqual(failed.body.registeredRoots.map(root => root.path), [first]);
	assert.deepEqual(failed.body.failedRoot, { path: reject, error: 'registry refused root' });
	assert.deepEqual(h.registered, [first, reject]);
	assert.deepEqual(await readdir(h.projectDir), []);
	const created = projectFrom(await h.post({ name: 'Old', folders: [first] }));
	assert.deepEqual(await stream.next(), { projects: [created] });
	const saved = await readFile(created.codeWorkspacePath, 'utf8');
	assert.equal((await h.post({ projectId: created.id, revision: created.revision, name: 'New', folders: [second, reject] })).status, 422);
	assert.equal(await readFile(created.codeWorkspacePath, 'utf8'), saved);
	const final = projectFrom(await h.post({ projectId: created.id, revision: created.revision, name: 'Applied', folders: [second] }));
	assert.deepEqual(await stream.next(), { projects: [final] });
});

test('streams reconnect from disk and skip malformed, unsupported, oversized, and symlinked files', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const old = await h.events();
	assert.deepEqual(await old.next(), { projects: [] });
	old.cancel();
	const a = join(h.projectDir, 'One [A]' + workspaceExt);
	const b = join(h.projectDir, 'One [B]' + workspaceExt);
	const valid = JSON.stringify({ folders: [{ path: first }] });
	await writeFile(a, valid);
	await writeFile(b, valid);
	await writeFile(join(h.projectDir, 'broken' + workspaceExt), 'not JSON');
	await writeFile(join(h.projectDir, 'deep' + workspaceExt), valid.slice(0, -1) + ',"deep":' + '['.repeat(10_000) + '0' + ']'.repeat(10_000) + '}');
	await writeFile(join(h.projectDir, 'comments' + workspaceExt), '// JSONC\n' + valid);
	await writeFile(join(h.projectDir, 'unsupported' + workspaceExt), JSON.stringify({ folders: [{ path: first }, { uri: 'vscode-remote://opaque/data' }] }));
	await writeFile(join(h.projectDir, 'big' + workspaceExt), valid + ' '.repeat(2 * 1024 * 1024));
	const outside = join(h.home, 'outside' + workspaceExt);
	await writeFile(outside, valid);
	const link = join(h.projectDir, 'link' + workspaceExt);
	try { await symlink(outside, link, 'file'); }
	catch (error) {
		if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) { throw error; }
		// Windows may disallow file links but permit directory junctions without elevation.
		await symlink(h.home, link, 'junction');
	}
	const stream = await h.events();
	const { projects } = await stream.next();
	assert.deepEqual(projects.map(p => p.codeWorkspacePath).sort(), [a, b]);
	assert.equal(new Set(projects.map(p => p.id)).size, 2);
	const created = projectFrom(await h.post({ name: 'link', folders: [first] }));
	assert.notEqual(created.codeWorkspacePath, link);
	assert.equal(await readFile(outside, 'utf8'), valid);
	h.dispose();
	await stream.next(); // Last committed frame may already be queued before disposal.
	assert.equal(await stream.next(), undefined);
});

test('upgrading to a Host that authorizes routes by peer restores the multi-root project', async t => {
	const before = await host(t);
	const first = await before.root('root-a');
	const second = await before.root('root-b');
	const saved = projectFrom(await before.post({ name: '恢复 / 两个根', folders: [first, second] }));
	before.dispose();
	const after = await host(t, before.home, true);
	assert.equal((await fetch(after.url + eventsPath)).status, 401);
	assert.equal((await after.post({ name: 'unauthorized', folders: [first] }, false)).status, 401);
	const stream = await after.events();
	assert.deepEqual(await stream.next(), { projects: [saved] });
	assert.deepEqual(after.registered, []);
});

test('parallel edits serialize and the losing revision does not register its roots', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const second = await h.root('second');
	const third = await h.root('third');
	const project = projectFrom(await h.post({ name: 'Concurrency', folders: [first] }));
	const input = { projectId: project.id, revision: project.revision, name: project.name };
	const results = await Promise.all([h.post({ ...input, folders: [second] }), h.post({ ...input, folders: [third] })]);
	assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
	const winner = projectFrom(results.find(r => r.status === 200));
	assert.deepEqual(h.registered, [first, winner.roots[0].path]);
});

test('explicit editing rejects legacy roots which collapse with different metadata', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const file = join(h.projectDir, 'duplicate' + workspaceExt);
	const original = JSON.stringify({ folders: [{ path: '../first', name: 'A' }, { path: first, name: 'B' }] });
	await writeFile(file, original);
	assert.deepEqual(await (await h.events()).next(), { projects: [] });
	assert.equal(await readFile(file, 'utf8'), original);
});

test('a concurrent external edit is not overwritten, even after registry success', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const second = await h.root('second');
	const project = projectFrom(await h.post({ name: 'Race', folders: [first] }));
	const registryCreate = h.registry.create;
	const external = JSON.stringify({ folders: [{ path: first }], settings: { new: true } });
	h.registry.create = async path => {
		const result = await registryCreate(path);
		await writeFile(project.codeWorkspacePath, external);
		return result;
	};
	const result = await h.post({ projectId: project.id, revision: project.revision, name: 'Edit', folders: [second] });
	assert.equal(result.status, 409);
	assert.equal(result.body.code, 'PROJECT_CONFLICT');
	assert.deepEqual(result.body.registeredRoots.map(root => root.path), [second]);
	assert.equal(await readFile(project.codeWorkspacePath, 'utf8'), external);
	assert.deepEqual(await readdir(h.projectDir), [basename(project.codeWorkspacePath)]);
});

test('unavailable or nonconfirming registry never creates a project', async t => {
	const h = await host(t);
	const first = await h.root('first');
	h.registry.create = undefined;
	const unavailable = await h.post({ name: 'Missing service', folders: [first] });
	assert.equal(unavailable.status, 503);
	assert.equal(unavailable.body.code, 'WORKSPACE_REGISTRY_UNAVAILABLE');
	h.registry.create = async () => undefined;
	const refused = await h.post({ name: 'No workspace record', folders: [first] });
	assert.equal(refused.status, 422);
	assert.equal(refused.body.failedRoot.path, first);
	assert.deepEqual(await readdir(h.projectDir), []);
});

test('edits preserve unrelated JSON numbers without JavaScript numeric coercion', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const file = join(h.projectDir, 'Large number' + workspaceExt);
	const source = '{"folders":[{"path":' + JSON.stringify(first) + '}],"settings":{"number":9012345678901234567890}}';
	await writeFile(file, source);
	const { projects } = await (await h.events()).next();
	if (typeof JSON.rawJSON !== 'function') {
		assert.deepEqual(projects, []);
		assert.equal(await readFile(file, 'utf8'), source);
		return;
	}
	const [project] = projects;
	projectFrom(await h.post({ projectId: project.id, revision: project.revision, name: 'Edited', folders: [first] }));
	assert.match(await readFile(file, 'utf8'), /"number": 9012345678901234567890/);
});

test('a blocked SSE subscriber gets only the latest pending snapshot and removes its listeners', async t => {
	const h = await host(t);
	const first = await h.root('first');
	const projects = createProjectWorkspaces(h.home, () => h.registry);
	t.after(() => projects.dispose());
	const req = new EventEmitter();
	const res = new EventEmitter();
	const frames = [];
	let blocked = true;
	Object.assign(res, {
		writeHead() {},
		write(frame) { frames.push(frame); return !blocked; },
		end() { this.writableEnded = true; },
		destroy() { this.destroyed = true; },
	});
	await projects.subscribe(req, res);
	assert.equal(frames[0], 'data: {"projects":[]}\n\n');
	const a = await projects.save({ name: 'First', folders: [first] });
	const b = await projects.save({ name: 'Second', folders: [first] });
	assert.equal(frames.length, 1);
	blocked = false;
	res.emit('drain');
	assert.equal(frames.length, 2);
	assert.deepEqual(JSON.parse(frames[1].slice(6)), { projects: [a, b] });
	res.emit('close');
	assert.deepEqual(req.eventNames(), []);
	assert.deepEqual(res.eventNames(), []);
	await projects.save({ name: 'Third', folders: [first] });
	assert.equal(frames.length, 2);
});
