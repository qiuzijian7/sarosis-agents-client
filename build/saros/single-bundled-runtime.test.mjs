/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { VERSION_DIR_RE, pruneOtherRuntimeVersions } from './single-bundled-runtime.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const roots = [];
afterEach(() => {
	for (const root of roots.splice(0)) { rmSync(root, { recursive: true, force: true }); }
});

function fixture(entries) {
	const root = mkdtempSync(join(tmpdir(), 'single-runtime-'));
	roots.push(root);
	for (const name of entries) {
		if (name.endsWith('.json')) { writeFileSync(join(root, name), '{}'); }
		else { mkdirSync(join(root, name), { recursive: true }); }
	}
	return root;
}

test('pruneOtherRuntimeVersions removes stale versions and rename-aside leftovers, keeps others', () => {
	const root = fixture(['0.3.0-rc.1', '0.2.3-alpha.4', '0.2.2-rc.5', 'state.json', 'not-a-version', '0.3.0-rc.1.deleting-123']);
	const removed = [];
	const stale = pruneOtherRuntimeVersions(root, '0.3.0-rc.1', dir => removed.push(dir));
	assert.deepEqual(stale, ['0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-rc.1.deleting-123']);
	assert.deepEqual(removed, ['0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-rc.1.deleting-123'].map(name => join(root, name)));
});

test('pruneOtherRuntimeVersions keeps the bundled directory and tolerates a missing root', () => {
	const root = fixture(['0.3.0-rc.1', '0.2.3-alpha.4']);
	pruneOtherRuntimeVersions(root, '0.3.0-rc.1', dir => rmSync(dir, { recursive: true, force: true }));
	assert.deepEqual(pruneOtherRuntimeVersions(root, '0.3.0-rc.1', () => {}), []);
	assert.deepEqual(pruneOtherRuntimeVersions(join(root, 'missing'), '0.3.0-rc.1', () => { throw new Error('should not remove'); }), []);
});

test('version directory shape matches the single-version gate', () => {
	const guard = readFileSync(join(ROOT, 'build/saros/check-dsh-release.mjs'), 'utf8');
	assert.match(guard, /const VERSION_DIR_RE = \/\^\\d\+\\\.\\d\+\\\.\\d\+\(\?:-\[0-9A-Za-z.\-\]\+\)\?\$\//);
	assert.equal(VERSION_DIR_RE.test('0.3.0-rc.1'), true);
	assert.equal(VERSION_DIR_RE.test('0.2.3-alpha.4'), true);
	assert.equal(VERSION_DIR_RE.test('state.json'), false);
	assert.equal(VERSION_DIR_RE.test('not-a-version'), false);
	// Same shape as the gate: removeTree's rename-aside leftovers are matched (and cleaned).
	assert.equal(VERSION_DIR_RE.test('0.3.0-rc.1.deleting-123'), true);
});

test('prepack prunes stale runtime directories before any install branch', () => {
	const prepack = readFileSync(join(ROOT, 'build/prepack-dsh-runtime.mjs'), 'utf8');
	assert.match(prepack, /import \{ pruneOtherRuntimeVersions \} from '\.\/saros\/single-bundled-runtime\.mjs'/);
	assert.ok(prepack.indexOf('pruneOtherRuntimeVersions(') < prepack.indexOf('if (existsSync(bin) && !force)'),
		'pruning must run before the skip-install and full-install branches');
});
