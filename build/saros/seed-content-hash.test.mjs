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
import { checkSeedIntegrity, comparePluginContentHashes, computeBundledPluginsContentHashes, computePluginContentHash } from './seed-package.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function write(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, data);
}

function tempDir(t, prefix = 'dsh-seed-content-') {
	const dir = fs.mkdtempSync(path.join(tmpdir(), prefix));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
	return dir;
}

function makePlugin(dir, name = '@vssaros/demo', version = '1.0.0') {
	write(path.join(dir, 'package.json'), JSON.stringify({ name, version, main: 'lib/index.js' }, undefined, 2));
	write(path.join(dir, 'lib/index.js'), 'export const value = 1;\n');
	write(path.join(dir, 'skills/foo.md'), '# skill\n');
	write(path.join(dir, 'locale/zh.json'), '{"hello":"world"}\n');
	write(path.join(dir, 'cordis.vssaros.yml'), 'plugins: {}\n');
	return dir;
}

test('computePluginContentHash changes when the main entry JS changes', t => {
	const plugin = makePlugin(path.join(tempDir(t), 'demo'));
	const before = computePluginContentHash(plugin);
	assert.match(before, /^[0-9a-f]{64}$/);
	write(path.join(plugin, 'lib/index.js'), 'export const value = 2;\n');
	const after = computePluginContentHash(plugin);
	assert.notEqual(after, before, 'same-version main JS edits must change the content hash');
	assert.match(after, /^[0-9a-f]{64}$/);
});

test('computePluginContentHash covers non-JS resources and excludes development-only files', t => {
	const plugin = makePlugin(path.join(tempDir(t), 'demo'));
	const baseline = computePluginContentHash(plugin);
	for (const [relative, content] of [
		['skills/foo.md', '# changed skill\n'],
		['locale/zh.json', '{"hello":"changed"}\n'],
		['cordis.vssaros.yml', 'plugins: { changed: true }\n'],
	]) {
		const previous = computePluginContentHash(plugin);
		write(path.join(plugin, relative), content);
		const changed = computePluginContentHash(plugin);
		assert.notEqual(changed, previous, `${relative} changes must change the content hash`);
		write(path.join(plugin, relative), relative === 'skills/foo.md' ? '# skill\n' : relative === 'locale/zh.json' ? '{"hello":"world"}\n' : 'plugins: {}\n');
		assert.equal(computePluginContentHash(plugin), previous);
	}
	assert.equal(computePluginContentHash(plugin), baseline);
	const ignored = [
		'node_modules/dev/index.js',
		'.git/HEAD',
		'test/entry.test.mjs',
		'tests/extra.js',
		'__tests__/extra.js',
		'e2e/flow.spec.js',
		'dist.e2e/output.js',
		'lib/index.test.js',
		'.DS_Store',
	];
	for (const relative of ignored) { write(path.join(plugin, relative), 'ignored'); }
	write(path.join(plugin, 'dev/package.json'), '{}');
	write(path.join(plugin, 'dev/ignored.js'), 'development only');
	assert.equal(computePluginContentHash(plugin), baseline, 'development/test/node_modules files stay outside the payload digest');
	assert.deepEqual(computeBundledPluginsContentHashes(path.dirname(plugin)), { '@vssaros/demo': baseline });
});

test('computePluginContentHash ignores CRLF/LF and BOM differences', t => {
	const plugin = makePlugin(path.join(tempDir(t), 'demo'));
	const lf = computePluginContentHash(plugin);
	write(path.join(plugin, 'lib/index.js'), 'export const value = 1;\r\n');
	assert.equal(computePluginContentHash(plugin), lf, 'CRLF must hash the same as LF');
	write(path.join(plugin, 'lib/index.js'), '\uFEFFexport const value = 1;\r\n');
	assert.equal(computePluginContentHash(plugin), lf, 'a UTF-8 BOM plus CRLF must hash the same');
});

test('computePluginContentHash hashes binary payloads raw (no BOM strip / CRLF fold)', t => {
	const plugin = makePlugin(path.join(tempDir(t), 'demo'));
	const wasm = path.join(plugin, 'assets', 'demo.wasm');
	write(wasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x0d, 0x0a, 0x01]));
	const first = computePluginContentHash(plugin);
	write(wasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x0a, 0x01]));
	assert.notEqual(computePluginContentHash(plugin), first, 'binary CRLF/CR bytes must not be normalized away');
	const png = path.join(plugin, 'assets', 'demo.png');
	write(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
	const pngHash = computePluginContentHash(plugin);
	// 未知扩展名但含 NUL 也按原始字节处理，不剥 BOM / 不折叠换行
	write(path.join(plugin, 'assets', 'blob.dat2'), Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0x0d, 0x0a]));
	const withBlob = computePluginContentHash(plugin);
	write(path.join(plugin, 'assets', 'blob.dat2'), Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0x0a]));
	assert.notEqual(computePluginContentHash(plugin), withBlob, 'NUL-containing binary must hash raw bytes');
	assert.notEqual(pngHash, computePluginContentHash(plugin));
});

test('computePluginContentHash rejects symlink payload entries explicitly (M-2)', t => {
	const plugin = makePlugin(path.join(tempDir(t), 'demo'));
	try {
		fs.symlinkSync(path.join(plugin, 'lib/index.js'), path.join(plugin, 'lib/linked.js'), 'file');
	} catch {
		return; // Windows without developer mode / privileges: nothing to assert
	}
	assert.throws(() => computePluginContentHash(plugin), /symlink/i);
});

test('an excluded directory that is itself a junction is skipped, not an error (N-4)', t => {
	const root = tempDir(t);
	const plugin = makePlugin(path.join(root, 'demo'));
	const baseline = computePluginContentHash(plugin);
	const outside = path.join(root, 'outside-e2e');
	fs.mkdirSync(outside, { recursive: true });
	write(path.join(outside, 'ignored.js'), 'ignored');
	try {
		fs.symlinkSync(outside, path.join(plugin, 'e2e'), 'junction');
	} catch {
		return; // junction/symlink creation requires privileges on some platforms
	}
	assert.equal(computePluginContentHash(plugin), baseline, 'excluded symlink dir must not change the digest');
	try {
		fs.symlinkSync(path.join(plugin, 'lib/index.js'), path.join(plugin, 'lib/linked.js'), 'file');
	} catch {
		return;
	}
	assert.throws(() => computePluginContentHash(plugin), /symlink/i, 'non-excluded symlinks still fail explicitly');
});

test('checkSeedIntegrity single-arg seedDir without resolvable pluginsRoot returns structured mismatch (L-2)', t => {
	const root = tempDir(t);
	const seedDir = path.join(root, 'standalone-seed');
	write(path.join(seedDir, 'seed.json'), JSON.stringify({ dsh: '0.0.0', plugins: {}, pluginContentHashes: {} }));
	const result = checkSeedIntegrity(seedDir);
	assert.equal(result.ok, false);
	assert.equal(result.checked, 0);
	assert.equal(result.mismatches[0].reason, 'missing-plugins-root');
});

test('comparePluginContentHashes reports missing, extra and drifted plugins', t => {
	const root = tempDir(t);
	const source = path.join(root, 'source');
	const target = path.join(root, 'target');
	makePlugin(path.join(source, 'a'), '@vssaros/a');
	makePlugin(path.join(source, 'b'), '@vssaros/b');
	makePlugin(path.join(target, 'a'), '@vssaros/a');
	makePlugin(path.join(target, 'c'), '@vssaros/c');
	write(path.join(target, 'a/skills/foo.md'), '# stale staging\n');

	const result = comparePluginContentHashes(source, target);
	assert.equal(result.ok, false);
	assert.equal(result.checked, 3);
	const mismatches = new Map(result.mismatches.map(item => [item.name, item]));
	assert.equal(mismatches.get('@vssaros/a').reason, 'content-mismatch');
	assert.match(mismatches.get('@vssaros/a').sourceHash, /^[0-9a-f]{64}$/);
	assert.match(mismatches.get('@vssaros/a').targetHash, /^[0-9a-f]{64}$/);
	assert.notEqual(mismatches.get('@vssaros/a').sourceHash, mismatches.get('@vssaros/a').targetHash);
	assert.equal(mismatches.get('@vssaros/b').reason, 'missing-in-target');
	assert.equal(mismatches.get('@vssaros/b').sourceHash, computePluginContentHash(path.join(source, 'b')));
	assert.equal(mismatches.get('@vssaros/b').targetHash, null);
	assert.equal(mismatches.get('@vssaros/c').reason, 'extra-in-target');
	assert.equal(mismatches.get('@vssaros/c').sourceHash, null);
	assert.match(mismatches.get('@vssaros/c').targetHash, /^[0-9a-f]{64}$/);

	const healthy = path.join(root, 'healthy');
	makePlugin(path.join(healthy, 'a'), '@vssaros/a');
	makePlugin(path.join(healthy, 'b'), '@vssaros/b');
	assert.deepEqual(comparePluginContentHashes(source, healthy), { ok: true, checked: 2, mismatches: [] });
});

test('pack-optimization --check-staging validates staged dsh-plugins content hashes', t => {
	const root = tempDir(t, 'saros-staging-hash-');
	const repo = path.join(root, 'repo');
	const staging = path.join(root, 'staging');
	for (const relative of ['build/saros/pack-optimization.mjs', 'build/saros/pack-policy.cjs', 'build/saros/seed-package.mjs',
		'dsh-plugins/vssaros-web-content-import/lib/whisperModel.js', 'dsh-plugins/vssaros-web-content-import/lib/lock.js',
		'dsh-plugins/vssaros-web-content-import/lib/foundationRef.js']) {
		write(path.join(repo, relative), fs.readFileSync(path.join(ROOT, relative)));
	}
	write(path.join(repo, 'product.json'), JSON.stringify({ version: '2.2.26241' }));
	const stagedPlugins = path.join(staging, 'resources/app/dsh-plugins');
	makePlugin(path.join(repo, 'dsh-plugins/demo'), '@vssaros/demo', '1.0.0');
	fs.cpSync(path.join(repo, 'dsh-plugins/demo'), path.join(stagedPlugins, 'demo'), { recursive: true });
	write(path.join(repo, 'dsh-plugins/dsh-compat.json'), JSON.stringify({ bundled: '0.3.0-rc.1' }));
	write(path.join(stagedPlugins, 'dsh-compat.json'), JSON.stringify({ bundled: '0.3.0-rc.1' }));
	for (const relative of ['resources/app/out/main.js', 'resources/app/out/vs/sessions/sessions.desktop.main.js',
		'resources/app/out/vs/sessions/electron-browser/dshDesktop.html', 'resources/app/out/vs/sessions/electron-browser/dshDesktop.js',
		'resources/app/extensions/agent-studio/out/extension.js']) {
		write(path.join(staging, relative), relative);
	}
	const git = (...args) => {
		const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stdout + result.stderr);
	};
	git('init', '-q');
	git('add', '.');
	git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'fixture');

	const cli = path.join(repo, 'build/saros/pack-optimization.mjs');
	const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: repo, encoding: 'utf8', timeout: 30000 });
	const recorded = run('--record-staging', staging);
	assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
	const green = run('--check-staging', staging);
	assert.equal(green.status, 0, green.stdout + green.stderr);
	assert.match(green.stdout, /dsh-plugins content verified/);

	write(path.join(stagedPlugins, 'demo/skills/foo.md'), '# stale staging copy\n');
	const red = run('--check-staging', staging);
	assert.notEqual(red.status, 0);
	assert.match(red.stderr, /dsh-plugins content differs.*@vssaros\/demo/i);
});
