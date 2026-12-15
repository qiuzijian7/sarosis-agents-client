/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_INSTALLED_PATH, INSTALL_ROOT_BUDGET, WIN_APP_SUB, installedPathLength, withinInstalledPathBudget } from './installed-path-budget.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const strip = fs.readFileSync(path.join(ROOT, 'build/saros/strip-before-pack.mjs'), 'utf8');
const gate = fs.readFileSync(path.join(ROOT, 'build/saros/check-pack-contents.mjs'), 'utf8');
const VERSION = '0.3.0-rc.1';
const LONG_DESCRIPTION = 'profile-seed/profiles/vssaros/node_modules/@deepseek-ai/dsh-experimental-inspector/lib/devtools/models/issues_manager/descriptions/selectElementAccessibilityInteractiveContentAttributesSelectDescendant.md';

function shippedFilter() {
	const start = strip.indexOf('function shippedDshRuntimePath(');
	const end = strip.indexOf('\n}', start) + 2;
	assert.ok(start > 0 && end > start);
	return vm.runInNewContext(strip.slice(start, end) + '\nshippedDshRuntimePath', {
		withinInstalledPathBudget, WIN_APP_SUB, bundledVersion: VERSION,
	});
}

function staged(rel) {
	return `${WIN_APP_SUB}/dsh-runtime/${VERSION}/${rel}`;
}

test('installed path budget has one source and a hard 250 limit', () => {
	assert.equal(MAX_INSTALLED_PATH, 250);
	assert.equal(WIN_APP_SUB, 'resources/app');
	assert.equal(installedPathLength('a'), INSTALL_ROOT_BUDGET.length + 2);
	assert.equal(withinInstalledPathBudget('a'.repeat(250 - INSTALL_ROOT_BUDGET.length - 1)), true);
	assert.equal(withinInstalledPathBudget('a'.repeat(250 - INSTALL_ROOT_BUDGET.length)), false);
	assert.equal(installedPathLength(staged(LONG_DESCRIPTION)) > 250, true);
	assert.match(gate, /import \{ MAX_INSTALLED_PATH, INSTALL_ROOT_BUDGET, WIN_APP_SUB \} from '\.\/installed-path-budget\.mjs'/);
	assert.doesNotMatch(gate, /const MAX_INSTALLED_PATH = 250/);
});

test('shipped runtime filter skips over-budget devtools resources but keeps runtime files', () => {
	const filter = shippedFilter();
	assert.equal(filter(staged(LONG_DESCRIPTION).replace(`${WIN_APP_SUB}/dsh-runtime/${VERSION}/`, '')), false);
	assert.equal(filter('node_modules/@deepseek-ai/dsh/lib/bin.js'), true);
	assert.equal(filter('profile-seed/profiles/vssaros/package.json'), true);
	assert.equal(filter('profile-seed.deleting-123/profiles/vssaros/package.json'), false);
});

test('strip syncs the devtools resource manifest with the filter', () => {
	assert.match(strip, /import \{ withinInstalledPathBudget, MAX_INSTALLED_PATH \} from '\.\/installed-path-budget\.mjs'/);
	assert.match(strip, /resource-manifest\.json/);
	assert.match(strip, /manifest\.files = \(manifest\.files \?\? \[\]\)\.filter\(entry => withinInstalledPathBudget/);
	assert.ok(strip.indexOf('resource-manifest.json') < strip.indexOf('// === 产物内容门禁'), 'manifest sync must run before the content gate');
});
