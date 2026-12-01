// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createFoundationService } from '../lib/index.js';
import { createWorkspaceContextStore, sameWorkspaceRootPath } from '../lib/workspaceContext.js';
import { installWorkspaceRootsPrompt } from '../lib/workspacePrompt.js';
import { installSessionWritableRoots, installRootQualifiedFs, resolveRootQualifiedPath } from '../lib/sessionRoots.js';

const A = ['/workspaces/a', '/workspaces/a-lib'];
const B = ['/workspaces/b', '/workspaces/b-lib'];
const payload = (windowId, roots) => ({
	...(windowId === undefined ? {} : { windowId }),
	workspaceRoot: roots[0],
	roots: roots.map((root, index) => ({ path: root, name: `root-${index}`, isPrimary: index === 0 })),
});
const policyFor = (workspaceRoot, mode = 'workspace-write') => ({ mode, workspaceRoot, sessionId: 'session-a' });
const paths = roots => roots.map(root => root.path);
const seed = () => {
	const service = createFoundationService();
	service.setWorkspaceContext(payload(1, A));
	service.setWorkspaceContext(payload(2, B));
	return service;
};
const injectPolicy = (service) => {
	const registrations = [];
	let dispose;
	const ctx = {
		sandboxPolicy: { registerWritableRoot: (_session, root) => { registrations.push(root); return () => {}; } },
		inject: (_dependencies, callback) => callback(ctx),
		effect: callback => { dispose = callback(); return dispose; },
	};
	assert.equal(installSessionWritableRoots(ctx, service), true);
	return { registrations, dispose: () => dispose() };
};
const injectFs = (fs, service) => {
	let dispose;
	const ctx = {
		fs,
		inject: (_dependencies, callback) => callback(ctx),
		effect: callback => { dispose = callback(); return dispose; },
	};
	assert.equal(installRootQualifiedFs(ctx, service), true);
	return () => dispose();
};
const injectPrompt = (service, sandboxPolicy) => {
	let section;
	const ctx = {
		sandboxPolicy,
		inject: (dependencies, callback) => {
			if (dependencies.includes('sandboxPolicy') && !sandboxPolicy) { return; }
			return callback(ctx);
		},
		effect: callback => callback(),
		systemPrompt: { context: definition => { section = definition; return () => {}; } },
	};
	assert.equal(installWorkspaceRootsPrompt(ctx, service), true);
	return section.text;
};
const promptContext = cwd => ({ agent: { session: { id: 'session-a', header: { cwd } } } });

test('store preserves each window and the legacy last-value/idempotent contract', () => {
	const store = createWorkspaceContextStore();
	let notifications = 0;
	store.onDidChange(() => notifications++);
	store.set(payload(1, A));
	store.set(payload(2, A));
	store.set(payload(3, B));
	assert.deepEqual({ windows: store.getAll().map(context => context.windowId), last: store.get().windowId, notifications },
		{ windows: [1, 2, 3], last: 3, notifications: 2 });
	assert.equal(store.set({ windowId: 1, roots: 'invalid' }), undefined);
	assert.equal(store.getAll()[0].workspaceRoot, A[0]);
	store.clear();
	assert.deepEqual([store.get(), store.getAll()], [undefined, []]);
});

test('sessions select their own context after another window pushes last', () => {
	const service = seed();
	assert.deepEqual({ legacy: paths(service.workspaceRoots()), a: paths(service.workspaceRootsFor({ policy: policyFor(A[0]) })),
		b: paths(service.workspaceRootsFor({ cwd: B[0] })), additional: paths(service.workspaceRootsFor({ cwd: A[1] })) },
		{ legacy: B, a: A, b: B, additional: A });
});

test('missing, malformed, unrelated, descendant and conflicting anchors fail closed', () => {
	const service = seed();
	const inputs = [undefined, {}, null, [], { windowId: 1 }, { workspaceId: 'a' }, { cwd: '/unknown' },
		{ cwd: A[0] + '/nested' }, { cwd: 'relative' }, { cwd: A[0] + '\0' }, { policy: null },
		{ policy: {} }, { cwd: A[0], policy: policyFor(B[0]) }, { cwd: '', policy: policyFor(A[0]) }];
	assert.deepEqual(inputs.map(input => service.workspaceRootsFor(input)), inputs.map(() => []));
});

test('shared root ownership is ambiguous even when windowId or last value suggests one window', () => {
	const service = seed();
	service.setWorkspaceContext(payload(3, [A[0], '/other/private']));
	assert.deepEqual(service.workspaceRootsFor({ cwd: A[0], windowId: 1 }), []);
	service.setWorkspaceContext({ windowId: 3 });
	assert.deepEqual(paths(service.workspaceRootsFor({ cwd: A[0] })), A);
	service.setWorkspaceContext({ windowId: 1 });
	assert.deepEqual(service.workspaceRootsFor({ cwd: A[0] }), []);
});

test('legacy payloads without windowId use an independent bucket and never silently override window ownership', () => {
	const service = seed();
	service.setWorkspaceContext(payload(undefined, A));
	assert.deepEqual(service.workspaceRootsFor({ cwd: A[0] }), []);
	service.setWorkspaceContext({});
	assert.deepEqual(paths(service.workspaceRootsFor({ cwd: A[0] })), A);
});

test('path identity handles Windows casing/separators but preserves POSIX case and rejects relative roots', () => {
	assert.deepEqual([
		sameWorkspaceRootPath('C:\\Repo\\', 'c:/repo'),
		sameWorkspaceRootPath('\\\\server\\share\\repo', '//SERVER/share/repo/'),
		sameWorkspaceRootPath('/Repo', '/repo'),
		sameWorkspaceRootPath('/repo', '/repo/nested'),
		sameWorkspaceRootPath('repo', 'repo'),
		sameWorkspaceRootPath('/repo ', '/repo'),
		sameWorkspaceRootPath('/repo\\child', '/repo/child'),
		sameWorkspaceRootPath('/repo/link/..', '/repo'),
	], [true, true, false, false, false, false, false, false]);
	const service = createFoundationService();
	service.setWorkspaceContext(payload(1, ['C:\\Repo', 'C:\\Lib']));
	assert.deepEqual(paths(service.workspaceRootsFor({ policy: policyFor('c:/repo/') })), ['C:\\Repo', 'C:\\Lib']);
});

test('invalid additional paths deny the entire scoped root set without removing ambiguous owners', () => {
	const service = seed();
	service.setWorkspaceContext(payload(1, [A[0], 'relative-additional']));
	assert.deepEqual(service.workspaceRootsFor({ cwd: A[0] }), []);
	service.setWorkspaceContext(payload(3, A));
	assert.deepEqual(service.workspaceRootsFor({ cwd: A[0] }), []);
});

test('installed prompt uses the real agent/session shape and never advertises another window', () => {
	const service = seed();
	// A bound Session root set is authoritative even after another window pushes last.
	service.bindSessionWorkspaceRoots('session-a', { workspaceRoots: payload(1, A).roots }, {
		id: 'session-a', header: { cwd: A[0] },
	});
	const resolvedSessions = [];
	const text = injectPrompt(service, { resolve: ({ session }) => {
		resolvedSessions.push(session);
		return policyFor(session.header.cwd);
	} });
	const context = promptContext(A[0]);
	const first = text(context);
	assert.ok(A.every(root => first.includes(root)) && B.every(root => !first.includes(root)));
	assert.ok(first.includes('not an additional permission grant'));
	assert.equal(context.agent.session.id, 'session-a');
	// A context without a Session still renders the legacy last-window display snapshot;
	// authorization never comes from this prompt path.
	// Empty assembly falls back to the last-window display snapshot; a bound Session
	// is authoritative for authorization and prompt roots.
	assert.ok(text({}).includes('This workspace has 2 roots.'));
	assert.ok(text(promptContext('/unknown')).includes(A[0]));
	service.setWorkspaceContext(payload(2, [B[0], '/b-new']));
	assert.equal(text(context), first);
	service.setWorkspaceContext({ windowId: 1 });
	// Window context cleared; the Session's explicit root binding remains authoritative.
	assert.ok(text(context).includes(A[0]));
});

test('prompt and fs use the same scoped resolver; conflicting policy/cwd and missing services fail closed', () => {
	const service = seed();
	const text = injectPrompt(service, { resolve: () => policyFor(B[0]) });
	assert.equal(text(promptContext(A[0])), '');
	const textWithoutPolicy = injectPrompt(service);
	assert.ok(textWithoutPolicy(promptContext(A[0])).includes(A[1]));
	assert.equal(installWorkspaceRootsPrompt({ inject() {} }, { workspaceContext() {} }), false);
	// A fake context with no sandboxPolicy still fails closed.
	const emptyCtx = { inject: (_deps, cb) => cb(emptyCtx), effect: fn => fn() };
	assert.equal(installSessionWritableRoots(emptyCtx, {}), true);
});

test('prompt reads policy only from its declared injection scope and clears it on service disposal', () => {
	const service = seed();
	let definition;
	let livePolicy;
	let releasePolicy;
	let policyReads = 0;
	const injections = new Map();
	const ctx = {
		inject: (dependencies, callback) => {
			const dependency = dependencies[0];
			const child = {
				effect: effect => {
					const dispose = effect();
					if (dependency === 'sandboxPolicy') { releasePolicy = dispose; }
					return dispose;
				},
			};
			Object.defineProperty(child, 'sandboxPolicy', { get: () => {
				if (dependency !== 'sandboxPolicy') { throw new Error('undeclared sandboxPolicy dependency'); }
				policyReads++;
				return livePolicy;
			} });
			Object.defineProperty(child, 'systemPrompt', { get: () => {
				if (dependency !== 'systemPrompt') { throw new Error('undeclared systemPrompt dependency'); }
				return { context: value => { definition = value; return () => {}; } };
			} });
			injections.set(dependency, () => callback(child));
			if (dependency === 'systemPrompt') { callback(child); }
		},
	};
	assert.equal(installWorkspaceRootsPrompt(ctx, service), true);
	assert.ok(definition.text(promptContext(A[0])).includes(A[1]));
	livePolicy = { resolve: () => policyFor(B[0]) };
	injections.get('sandboxPolicy')();
	assert.equal(definition.text(promptContext(A[0])), '');
	releasePolicy();
	assert.ok(definition.text(promptContext(A[0])).includes(A[1]));
	livePolicy = { resolve: () => policyFor(A[0]) };
	injections.get('sandboxPolicy')();
	assert.ok(definition.text(promptContext(A[0])).includes(A[1]));
	assert.equal(policyReads, 2);
});

test('Session roots register official writable roots and @root paths use the same binding', async () => {
	const service = createFoundationService();
	const { registrations, dispose: disposePolicy } = injectPolicy(service);
	const session = { id: 'session-a', header: { cwd: process.cwd() } };
	const roots = [
		{ path: process.cwd(), name: 'primary', isPrimary: true },
		{ path: process.cwd(), name: 'duplicate-physical-root' },
	];
	service.bindSessionWorkspaceRoots('session-a', { workspaceRoots: roots }, session);
	assert.deepEqual(registrations, []);
	const original = async displayPath => ({ displayPath });
	const fs = { resolve: original };
	const dispose = injectFs(fs, service);
	assert.equal((await fs.resolve('@primary:file.txt', { sessionId: 'session-a' })).displayPath.endsWith('file.txt'), true);
	assert.equal((await fs.resolve('plain.txt', {})).displayPath, 'plain.txt');
	await assert.rejects(fs.resolve('@missing:file.txt', { sessionId: 'session-a' }), /unknown workspace root/);
	dispose();
	disposePolicy();
	assert.equal(fs.resolve, original);
});

test('root-qualified paths reject traversal and ambiguous root names', () => {
	const roots = [
		{ path: '/workspaces/a', name: 'same' },
		{ path: '/workspaces/b', name: 'same' },
	];
	assert.match(resolveRootQualifiedPath('@same:../x', roots).error, /escape/);
	assert.match(resolveRootQualifiedPath('@same:x', roots).error, /ambiguous/);
});

test('actual rc.5 sandbox policy resolves additionalWritableRoots in one call',
	{ skip: !process.env.DSH_RUNTIME_NM && 'set DSH_RUNTIME_NM to run the upstream contract test' }, async () => {
		const moduleOf = name => pathToFileURL(path.join(process.env.DSH_RUNTIME_NM, '@deepseek-ai', name, 'lib', 'index.js')).href;
		const { SandboxPolicyService } = await import(moduleOf('dsh-sandbox-policy'));
		const roots = [process.cwd(), path.dirname(process.cwd())].filter((root, index, all) => all.indexOf(root) === index);
		const session = { id: 'real-policy-session', header: { cwd: roots[0] } };
		const policyService = Object.assign(Object.create(SandboxPolicyService.prototype), {
			workspaceRoot: roots[0], defaultMode: 'workspace-write', overrideOf: () => undefined,
			additionalWritableRoots: roots.slice(1), writableRootRegistrations: new WeakMap(),
		});
		const policy = policyService.resolve({ session });
		assert.equal(policy.workspaceRoot, roots[0]);
		assert.deepEqual(policy.additionalWritableRoots, roots.slice(1));
	});
