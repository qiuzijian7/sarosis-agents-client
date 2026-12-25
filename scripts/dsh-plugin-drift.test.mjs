/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { collectThreeWayPluginDrift, formatThreeWayPluginDrift } from './dsh-plugin-deploy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function write(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, data);
}

function tempDir(t, prefix = 'dsh-plugin-drift-') {
	const dir = fs.mkdtempSync(path.join(tmpdir(), prefix));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
	return dir;
}

function makePlugin(dir, name, version = '1.0.0', body = 'export const value = 1;\n') {
	write(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'lib/index.js' }, undefined, 2));
	write(path.join(dir, 'lib/index.js'), body);
	write(path.join(dir, 'skills/foo.md'), '# skill\n');
	return dir;
}

function installPlugin(profileDir, name, sourceDir) {
	const target = path.join(profileDir, 'node_modules', ...name.split('/'));
	fs.cpSync(sourceDir, target, { recursive: true });
	return target;
}

function makeFixture(t) {
	const root = tempDir(t);
	const repoRoot = path.join(root, 'repo');
	const devProfileDir = path.join(root, 'dev-profile');
	const seedProfileDir = path.join(root, 'seed-profile');
	const pluginsRoot = path.join(repoRoot, 'dsh-plugins');
	const a = makePlugin(path.join(pluginsRoot, 'vssaros-a'), '@vssaros/demo-a');
	const b = makePlugin(path.join(pluginsRoot, 'vssaros-b'), '@vssaros/demo-b');
	for (const profile of [devProfileDir, seedProfileDir]) {
		installPlugin(profile, '@vssaros/demo-a', a);
		installPlugin(profile, '@vssaros/demo-b', b);
	}
	return { root, repoRoot, devProfileDir, seedProfileDir, pluginsRoot, a, b };
}

test('collectThreeWayPluginDrift reports ok when repo, dev profile and seed match', t => {
	const { repoRoot, devProfileDir, seedProfileDir } = makeFixture(t);
	const report = collectThreeWayPluginDrift({ repoRoot, devProfileDir, seedProfileDir });
	assert.deepEqual(report, {
		ok: true,
		checked: 2,
		devLagging: [],
		seedLagging: [],
		devMissingDir: false,
		seedMissingDir: false,
	});
	assert.match(formatThreeWayPluginDrift(report), /一致/);
});

test('collectThreeWayPluginDrift lists plugins where the dev profile lags behind repo', t => {
	const { repoRoot, devProfileDir, seedProfileDir, pluginsRoot } = makeFixture(t);
	write(path.join(pluginsRoot, 'vssaros-a/lib/index.js'), 'export const value = 2;\n');
	write(path.join(seedProfileDir, 'node_modules/@vssaros/demo-a/lib/index.js'), 'export const value = 2;\n');
	fs.rmSync(path.join(devProfileDir, 'node_modules/@vssaros/demo-b'), { recursive: true, force: true });
	const report = collectThreeWayPluginDrift({ repoRoot, devProfileDir, seedProfileDir });
	assert.equal(report.ok, false);
	assert.equal(report.checked, 2);
	assert.deepEqual(report.seedLagging, []);
	const reasons = new Map(report.devLagging.map(item => [item.name, item.reason]));
	assert.equal(reasons.get('@vssaros/demo-a'), 'content-mismatch');
	assert.equal(reasons.get('@vssaros/demo-b'), 'missing-in-target');
	const text = formatThreeWayPluginDrift(report);
	assert.match(text, /@vssaros\/demo-a/);
	assert.match(text, /@vssaros\/demo-b/);
});

test('collectThreeWayPluginDrift lists plugins where profile-seed lags behind repo', t => {
	const { repoRoot, devProfileDir, seedProfileDir, pluginsRoot } = makeFixture(t);
	write(path.join(pluginsRoot, 'vssaros-b/skills/foo.md'), '# changed skill\n');
	write(path.join(devProfileDir, 'node_modules/@vssaros/demo-b/skills/foo.md'), '# changed skill\n');
	write(path.join(seedProfileDir, 'node_modules/@vssaros/demo-b/skills/foo.md'), '# stale seed\n');
	const report = collectThreeWayPluginDrift({ repoRoot, devProfileDir, seedProfileDir });
	assert.equal(report.ok, false);
	assert.equal(report.checked, 2);
	assert.deepEqual(report.devLagging, []);
	assert.equal(report.seedLagging.length, 1);
	assert.equal(report.seedLagging[0].name, '@vssaros/demo-b');
	assert.equal(report.seedLagging[0].reason, 'content-mismatch');
	assert.match(formatThreeWayPluginDrift(report), /profile-seed/);
});

test('collectThreeWayPluginDrift aligns excluded dirs (e2e / dist.e2e ignored) (M-4)', t => {
	const { repoRoot, devProfileDir, seedProfileDir, pluginsRoot } = makeFixture(t);
	write(path.join(pluginsRoot, 'vssaros-a/e2e/flow.spec.mjs'), 'export const e2e = 1;\n');
	write(path.join(pluginsRoot, 'vssaros-a/dist.e2e/out.js'), 'export const dist = 1;\n');
	const report = collectThreeWayPluginDrift({ repoRoot, devProfileDir, seedProfileDir });
	assert.equal(report.ok, true, 'e2e / dist.e2e 差异不应被算作漂移');
});

test('collectThreeWayPluginDrift marks missing profile directories without throwing', t => {
	const { repoRoot, devProfileDir, seedProfileDir } = makeFixture(t);
	fs.rmSync(path.join(devProfileDir, 'node_modules'), { recursive: true, force: true });
	fs.rmSync(seedProfileDir, { recursive: true, force: true });
	const report = collectThreeWayPluginDrift({ repoRoot, devProfileDir, seedProfileDir });
	assert.equal(report.ok, false);
	assert.equal(report.checked, 2);
	assert.equal(report.devMissingDir, true);
	assert.equal(report.seedMissingDir, true);
	assert.deepEqual(report.devLagging.map(item => item.name).sort(), ['@vssaros/demo-a', '@vssaros/demo-b']);
	assert.deepEqual(report.seedLagging.map(item => item.name).sort(), ['@vssaros/demo-a', '@vssaros/demo-b']);
	const text = formatThreeWayPluginDrift(report);
	assert.match(text, /Dev profile/);
	assert.match(text, /profile-seed/);
});

test('dsh-plugin-deploy --check-drift exits 0 without --strict', () => {
	const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dsh-plugin-deploy.mjs'), '--check-drift'], {
		cwd: ROOT, encoding: 'utf8', timeout: 60000,
	});
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /三方差值检查/);
});
