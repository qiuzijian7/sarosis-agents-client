/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { patchDshProfileMoves, patchDshProfileMovesSource } from './patch-dsh-profile-moves.mjs';

const bundledVersion = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;

const fixture = '\t\tthis.linkedTargets = new Map(resolution.linkedRoots.map((root) => [root.name, root.realPath]));\n\t\tfor (const { name, realPath } of successor.linkedRoots) targets.set(name, realPath);\n\t\t\tconst target = root?.realPath ?? (entry?.scope === "profile" ? canonicalPath(entry.packageDir) : void 0);';

test('runtime patch is idempotent and refuses drift or partially patched input', () => {
	const patched = patchDshProfileMovesSource(fixture);
	assert.equal(patchDshProfileMovesSource(patched), patched);
	for (const source of ['', fixture + fixture, fixture.replace('const target', 'let target'), patched.replace('for (const name of successor.localPackageNames)', 'for (const name of [])')]) {
		assert.throws(() => patchDshProfileMovesSource(source), /refusing a partial repair/);
	}
});

test('file repair is version guarded and build reuse and fresh paths both call it', t => {
	const runtime = mkdtempSync(join(tmpdir(), 'dsh-profile-moves-'));
	t.after(() => rmSync(runtime, { recursive: true, force: true }));
	const pkg = join(runtime, 'node_modules/@deepseek-ai/dsh-app-boot');
	mkdirSync(join(pkg, 'lib'), { recursive: true });
	const manifest = join(pkg, 'package.json');
	writeFileSync(manifest, JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.2.2-rc.5' }));
	writeFileSync(join(pkg, 'lib/index.js'), fixture);
	assert.deepEqual([patchDshProfileMoves(runtime), patchDshProfileMoves(runtime)], [{ patched: true, version: '0.2.2-rc.5' }, { patched: false, version: '0.2.2-rc.5' }]);
	writeFileSync(manifest, JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: bundledVersion }));
	assert.deepEqual(patchDshProfileMoves(runtime), { patched: false, version: bundledVersion });
	writeFileSync(manifest, JSON.stringify({ name: '@deepseek-ai/dsh-app-boot', version: '0.2.3' }));
	assert.throws(() => patchDshProfileMoves(runtime), /requires reviewed/);
	const prepack = readFileSync(new URL('../prepack-dsh-runtime.mjs', import.meta.url), 'utf8');
	assert.equal(prepack.match(/patchDshProfileMoves\(target\);/g)?.length, 2);
});

test('real upstream router follows repeated npm moves and restoration, retaining restart guards', t => {
	const runtime = process.env.DSH_NODE_MODULES;
	if (!runtime) { t.skip('Set DSH_NODE_MODULES to run the actual target-runtime router'); return; }
	const source = patchDshProfileMovesSource(readFileSync(join(runtime, '@deepseek-ai/dsh-app-boot/lib/index.js'), 'utf8'));
	const start = source.indexOf('var MovedDirectories = class');
	const end = source.indexOf('function internalModules()', start);
	assert.ok(start > 0 && end > start, 'Actual upstream router must be present');
	class RestartRequired extends Error {}
	const Router = new Function('compileResolution', 'canonicalPath', 'join', 'sep', 'spellings', 'sameResolution', 'existsSync', 'ResolutionRestartRequired', source.slice(start, end) + '\nreturn ResolutionRouter;')(
		resolution => ({ ...resolution, entries: new Map(resolution.entries.map(entry => [entry.name, { ...entry, realDir: realpathSync(entry.packageDir) }])), localPackageNames: new Set(resolution.localPackageNames) }),
		realpathSync, join, sep, dir => [dir + sep], (a, b) => a === b, existsSync, RestartRequired,
	);
	const root = mkdtempSync(join(tmpdir(), 'npm-profile-moves-'));
	const link = join(root, 'node_modules/qa-plugin');
	mkdirSync(join(root, 'node_modules'), { recursive: true });
	const dirs = ['1.0', '1.1', '1.2'].map(version => {
		const dir = join(root, 'store', version);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'index.js'), version);
		return dir;
	});
	t.after(() => { if (existsSync(link)) { unlinkSync(link); } rmSync(root, { recursive: true, force: true }); });
	const table = local => ({ profilesDir: root, profileDir: root, entries: [], linkedRoots: [], localPackageNames: local ? ['qa-plugin'] : [] });
	symlinkSync(dirs[0], link, 'junction');
	const router = new Router(table(true), () => []);
	const switchTo = dir => { router.replace(table(false)); unlinkSync(link); symlinkSync(dir, link, 'junction'); router.replace(table(true)); };
	const oldFile = join(dirs[0], 'index.js');
	for (const dir of [dirs[1], dirs[2], dirs[1], dirs[0]]) {
		switchTo(dir);
		assert.equal(router.relocate(oldFile, join(root, 'entry.js')), join(dir, 'index.js'));
	}
	assert.equal(router.relocate(oldFile, join(dirs[0], 'consumer.js')), oldFile, 'Existing importer retains its package');
	const entry = { name: 'carried', packageDir: dirs[0], scope: 'profile' };
	const carried = new Router({ ...table(false), entries: [entry] }, () => []);
	assert.throws(() => carried.replace({ ...table(false), entries: [{ ...entry, packageDir: dirs[1] }] }), RestartRequired);
});
