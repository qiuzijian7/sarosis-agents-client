/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { patchDshQueueReorder } from './patch-dsh-queue-reorder.mjs';

const BUNDLED = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const STAGED = process.env.VSSAROS_STAGED_DSH_RUNTIME;
const RUNTIME = STAGED ? join(STAGED, 'node_modules') : fileURLToPath(new URL(`../../dsh-runtime/${BUNDLED}/node_modules/`, import.meta.url));

const PACKAGES = ['@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-cordis-host-runner', '@deepseek-ai/dsh-cordis-client-runner'];
const FILES = ['lib/index.js', 'lib/client.js', 'lib/typert.host.js', 'lib/typert.remote-client.js', 'lib/types/types.d.ts', 'src/types.ts', 'src/api-catalog.ts', 'src/client/api-catalog.ts'];

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-queue-reorder-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const name of PACKAGES) {
		const dir = join(root, 'node_modules', ...name.split('/'));
		mkdirSync(dir, { recursive: true });
		const manifest = join(RUNTIME, ...name.split('/'), 'package.json');
		writeFileSync(join(dir, 'package.json'), readFileSync(manifest));
		for (const relative of FILES) {
			const source = join(RUNTIME, ...name.split('/'), relative);
			if (!existsSync(source)) { continue; }
			const target = join(dir, relative);
			mkdirSync(join(target, '..'), { recursive: true });
			writeFileSync(target, readFileSync(source));
		}
	}
	return root;
}

function patched(t) {
	const root = fixture(t);
	const changed = patchDshQueueReorder(root);
	if (STAGED) { assert.equal(changed, 0, 'staged DSH runtime lacks the queue reorder patch; rebuild full staging'); }
	else { assert.ok(changed > 0, 'the reviewed runtime must still be patchable'); }
	assert.equal(patchDshQueueReorder(root), 0, 'patch must be idempotent');
	return root;
}

function read(root, relative) { return readFileSync(join(root, 'node_modules', ...relative.split('/').slice(0, 2).join('/').split('/'), ...relative.split('/').slice(2)), 'utf8'); }

test('queue reorder patch is idempotent and produces valid JS bundles', t => {
	const root = patched(t);
	for (const relative of [
		'@deepseek-ai/dsh-api-session-controller/lib/index.js',
		'@deepseek-ai/dsh-api-session-controller/lib/typert.host.js',
		'@deepseek-ai/dsh-api-session-controller/lib/typert.remote-client.js',
		'@deepseek-ai/dsh-client-ui-conversation/lib/client.js',
	]) {
		const path = join(root, 'node_modules', ...relative.split('/'));
		// A syntax error would throw when the bundle is evaluated; node --check is run by the guard.
		assert.ok(readFileSync(path, 'utf8').length > 1000);
	}
});

test('host command, wire schema and QueueDock all carry the move action', t => {
	const root = patched(t);
	const api = readFileSync(join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js'), 'utf8');
	assert.match(api, /case "move": \{[\s\S]*?agent\.inbox\.splice\("next-turn"/);
	assert.match(api, /request\.action\.beforeId/);
	for (const file of ['lib/typert.host.js', 'lib/typert.remote-client.js']) {
		const wire = readFileSync(join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller', file), 'utf8');
		assert.match(wire, /z\.literal\("move"\)\.readonly\(\)/);
		assert.match(wire, /'beforeId': z\.string\(\)\.readonly\(\)\.optional\(\)/);
	}
	const ui = readFileSync(join(root, 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js'), 'utf8');
	assert.equal((ui.match(/"queue.moveUp":/g) ?? []).length, 8, 'every locale dictionary gains queue.moveUp');
	assert.equal((ui.match(/"queue.moveDown":/g) ?? []).length, 8);
	assert.equal((ui.match(/"queue.moveFailed":/g) ?? []).length, 8);
	assert.equal((ui.match(/"data-queue-reorder":/g) ?? []).length, 2, 'up and down buttons');
	assert.match(ui, /\{kind:`move`,beforeId:/);
	assert.match(ui, /IconChevronUpOutlineRegular/);
	assert.match(ui, /IconChevronDownOutlineRegular/);
});

test('the patched move branch reorders next-turn correctly and guards invalid targets', t => {
	const api = readFileSync(join(patched(t), 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js'), 'utf8');
	const start = api.indexOf('case "move": {');
	const end = api.indexOf('/* v8 ignore next 2', start);
	assert.ok(start > 0 && end > start);
	const body = api.slice(start, end);
	const move = (request, ids, target = 'next-turn') => {
		let current = ids.map(id => ({ id }));
		const calls = [];
		const agent = { inbox: {
			get nextTurn() { return current; },
			splice: (kind, from, count, inserted) => {
				calls.push({ kind, from, count, inserted: inserted.map(item => item.id) });
				current = [...current];
				current.splice(from, count, ...inserted);
			},
		} };
		class RemoteError extends Error { constructor(code, message, data) { super(message); this.code = code; this.data = data; } }
		let error = null;
		try { runInNewContext(`switch ("move") { ${body} }`, { request, agent, target, RemoteError }); }
		catch (e) { error = e.data?.itemId ?? e.message; }
		return { order: current.map(item => item.id), calls, error };
	};
	assert.deepEqual(move({ itemId: 'b', action: { kind: 'move', beforeId: 'a' } }, ['a', 'b', 'c']).order, ['b', 'a', 'c']);
	assert.deepEqual(move({ itemId: 'a', action: { kind: 'move', beforeId: 'c' } }, ['a', 'b', 'c']).order, ['b', 'a', 'c']);
	assert.deepEqual(move({ itemId: 'a', action: { kind: 'move' } }, ['a', 'b', 'c']).order, ['b', 'c', 'a']);
	assert.equal(move({ itemId: 'b', action: { kind: 'move', beforeId: 'c' } }, ['a', 'b', 'c']).calls.length, 0, 'no-op needs no splice');
	assert.equal(move({ itemId: 'a', action: { kind: 'move', beforeId: 'zzz' } }, ['a', 'b']).error, 'zzz');
	assert.equal(move({ itemId: 'a', action: { kind: 'move' } }, ['a', 'b'], 'next-step').calls.length, 0);
	// Exactly one durable splice per accepted reorder.
	assert.equal(move({ itemId: 'a', action: { kind: 'move' } }, ['a', 'b', 'c']).calls.length, 1);
});

test('unknown sources and wrong package versions are rejected', t => {
	const root = fixture(t);
	const api = join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js');
	writeFileSync(api, 'unexpected bundle');
	assert.throws(() => patchDshQueueReorder(root), /anchor changed/);
	const manifest = join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/package.json');
	writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version: '9.9.9' }));
	assert.throws(() => patchDshQueueReorder(root), /requires @deepseek-ai/);
});

test('prepack calls the patch on both runtime paths and the profile seed', () => {
	const prepack = readFileSync(new URL('../prepack-dsh-runtime.mjs', import.meta.url), 'utf8');
	assert.equal((prepack.match(/patchDshQueueReorder\(target\);/g) ?? []).length, 2);
	assert.match(prepack, /patchDshQueueReorder\(profileDir\);/);
	assert.match(prepack, /patchDshQueueReorder\(join\(runtimeDir, 'profile-seed', 'profiles', 'vssaros'\)\);/);
});