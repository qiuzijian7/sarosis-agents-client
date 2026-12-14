/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { patchDshSessionSurfaceSource } from './patch-dsh-session-surface.mjs';

const manifest = (version, exports = { '.': {} }) => JSON.stringify({ name: '@deepseek-ai/dsh-session', version, exports }, undefined, 2);
const bundledVersion = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;

test('adds ./surface export only for the reviewed version', () => {
	const result = patchDshSessionSurfaceSource(manifest(bundledVersion));
	assert.equal(result.patched, true);
	assert.equal(JSON.parse(result.text).exports['./surface'].default, './lib/types/surface-compat.js');
	assert.equal(patchDshSessionSurfaceSource(result.text).patched, false);
	assert.throws(() => patchDshSessionSurfaceSource(manifest('0.2.2-rc.5')), /requires reviewed/);
	assert.equal(patchDshSessionSurfaceSource(manifest(bundledVersion, { '.': {}, './surface': { default: './x.js' } })).patched, false);
});

test('build reuse and fresh paths both call it', () => {
	const prepack = readFileSync(new URL('../prepack-dsh-runtime.mjs', import.meta.url), 'utf8');
	assert.equal(prepack.match(/patchDshSessionSurface\(target\);/g)?.length, 2);
});
