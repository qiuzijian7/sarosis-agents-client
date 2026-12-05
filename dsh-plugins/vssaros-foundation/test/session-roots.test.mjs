// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFoundationService } from '../lib/index.js';
import { createWorkspaceContextStore, rootSetVersionOf } from '../lib/workspaceContext.js';
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	normalizeSessionRoots, resolveRootQualifiedPath, installRootQualifiedFs, installSessionWritableRoots,
	physicalRootPath,
} from '../lib/sessionRoots.js';

const ROOTS = [
	{ path: '/ws/app', name: 'frontend', isPrimary: true },
	{ path: '/ws/lib', name: 'backend' },
	{ path: '/ws/docs', name: 'contracts' },
];

test('session roots normalize structured and legacy payloads without duplicating the primary root', () => {
	assert.deepEqual(normalizeSessionRoots({ roots: ROOTS }).map(r => r.path), ['/ws/app', '/ws/lib', '/ws/docs']);
	assert.deepEqual(normalizeSessionRoots({ workspaceRoot: '/ws/app', relatedRoots: ['/ws/app', '/ws/lib'] }).map(r => r.path), ['/ws/app', '/ws/lib']);
	assert.equal(normalizeSessionRoots({ roots: ROOTS })[0].isPrimary, true);
	assert.equal(normalizeSessionRoots({ roots: ROOTS })[1].isPrimary, false);
});

test('root set version ignores names and changes when the ordered paths change', () => {
	const renamed = ROOTS.map(r => ({ ...r, name: 'x' }));
	assert.equal(rootSetVersionOf(ROOTS), rootSetVersionOf(renamed));
	assert.notEqual(rootSetVersionOf(ROOTS), rootSetVersionOf(ROOTS.slice(0, 2)));
	assert.match(rootSetVersionOf(ROOTS), /^1:[0-9a-f]{16}$/);
});

test('foundation binds Session roots and notifies official writable-root registration once', () => {
	const service = createFoundationService();
	const session = { id: 's1', header: { cwd: '/ws/app' } };
	const events = [];
	const off = service.onDidChangeSessionRoots((id, _context, version) => events.push([id, version]));
	const bound = service.bindSessionWorkspaceRoots('s1', { workspaceId: 'ws-a', workspaceRoots: ROOTS }, session);
	assert.match(bound.rootSetVersion, /^1:[0-9a-f]{16}$/);
	assert.deepEqual(service.workspaceRootsForSession('s1').map(r => r.path), ROOTS.map(r => r.path));
	assert.deepEqual(events, [['s1', bound.rootSetVersion]]);
	off();
});

test('legacy last-window roots do not authorize a different Session', () => {
	const store = createWorkspaceContextStore();
	store.set({ windowId: 1, workspaceRoot: '/ws/other', relatedRoots: ['/ws/other'] });
	store.bindSession('s1', { workspaceRoots: ROOTS }, { id: 's1', header: { cwd: '/ws/app' } });
	assert.deepEqual(store.getForSession('s1').workspaceRoots.map(r => r.path), ROOTS.map(r => r.path));
	assert.equal(store.getForSession('unknown'), undefined);
});

test('@root path resolves against the named root and rejects escapes or ambiguity', () => {
	const resolved = resolveRootQualifiedPath('@backend:src/a.ts', ROOTS);
	assert.equal(resolved.absolutePath, '/ws/lib/src/a.ts');
	assert.equal(resolved.root.name, 'backend');
	assert.equal(resolveRootQualifiedPath('src/a.ts', ROOTS), undefined);
	assert.match(resolveRootQualifiedPath('@backend:../a.ts', ROOTS).error, /escape/);
	assert.match(resolveRootQualifiedPath('@same:a.ts', [
		{ path: '/ws/a', name: 'same' }, { path: '/ws/b', name: 'same' },
	]).error, /ambiguous/);
});

test('fs resolve wrapper routes @root paths through the Session root set', async () => {
	const service = createFoundationService();
	service.bindSessionWorkspaceRoots('s1', { workspaceRoots: ROOTS }, { id: 's1', header: { cwd: '/ws/app' } });
	const fs = { async resolve(path) { return { displayPath: path }; } };
	const original = fs.resolve;
	let dispose = () => {};
	const ctx = {
		fs,
		inject: (_deps, callback) => callback(ctx),
		effect: fn => { dispose = fn(); return dispose; },
	};
	assert.equal(installRootQualifiedFs(ctx, service), true);
	assert.notEqual(fs.resolve, original);
	assert.equal((await fs.resolve('@contracts:readme.md', { sessionId: 's1' })).displayPath, '/ws/docs/readme.md');
	assert.equal((await fs.resolve('plain.md', {})).displayPath, 'plain.md');
	await assert.rejects(() => fs.resolve('@missing:x.md', { sessionId: 's1' }), /unknown workspace root/);
	dispose();
	assert.equal(fs.resolve, original);
});

test('physicalRootPath grants Windows drive-letter roots instead of dropping them', { skip: process.platform !== 'win32' ? 'Windows-only path semantics' : false }, () => {
	const base = mkdtempSync(join(tmpdir(), 'session-roots-'));
	const real = join(base, 'real');
	mkdirSync(real);

	// The regression: a drive-letter second root used to resolve to undefined, so Windows
	// multi-root workspaces never reached registerWritableRoot(). The grant is returned as the
	// physical directory, which may differ from the spelling only by 8.3 short-name expansion.
	const physical = physicalRootPath(real);
	assert.ok(physical, 'an existing drive-letter directory must be granted');
	assert.equal(realpathSync.native(real), physical);
	// Spelling variants of the same directory stay grants.
	assert.equal(physicalRootPath(real.replace(/\\/g, '/')), physical);
	assert.equal(physicalRootPath(real.toLowerCase()), physical);
});

test('physicalRootPath rejects non-grants: relative, missing, files and symlinks', { skip: process.platform !== 'win32' ? 'Windows-only path semantics' : false }, () => {
	const base = mkdtempSync(join(tmpdir(), 'session-roots-'));
	const real = join(base, 'real');
	mkdirSync(real);
	const file = join(base, 'file.txt');
	const link = join(base, 'link');
	symlinkSync(real, link, 'junction');
	writeFileSync(file, 'x');

	assert.equal(physicalRootPath('rel/path'), undefined);
	assert.equal(physicalRootPath(join(base, 'missing')), undefined);
	assert.equal(physicalRootPath(file), undefined);
	// A symlink/junction grant would widen the authorization to its target; official roots reject it.
	assert.equal(physicalRootPath(link), undefined);
});

test('official sandboxPolicy receives every non-primary physical root', () => {
	const service = createFoundationService();
	const registrations = [];
	const policyService = {
		registerWritableRoot: (session, directory) => {
			registrations.push(directory);
			return () => {};
		},
	};
	let dispose = () => {};
	const ctx = {
		sandboxPolicy: policyService,
		inject: (_deps, callback) => callback(ctx),
		effect: fn => { dispose = fn(); return dispose; },
	};
	assert.equal(installSessionWritableRoots(ctx, service), true);
	const session = { id: 's1', header: { cwd: process.cwd() } };
	service.bindSessionWorkspaceRoots('s1', { workspaceRoots: [
		{ path: process.cwd(), name: 'primary', isPrimary: true },
		{ path: process.cwd(), name: 'duplicate' },
	] }, session);
	assert.deepEqual(registrations, []);
	dispose();
});
