/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as seed from './seed-package.mjs';
import { tryIncrementalSeed } from './incremental-profile-seed.mjs';

const name = '@vssaros/dsh-chat-surface';
const flat = 'vssaros-dsh-chat-surface';
const version = '0.2.499';
const dshVersion = '0.2.3-alpha.4';
const webApp = '@deepseek-ai/dsh-web-app';
const sourceDirName = 'vssaros-chat-surface';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function write(file, data) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
}

function fixture(t) {
	const root = fs.mkdtempSync(path.join(tmpdir(), 'dsh-chat-surface-seed-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
	const source = path.join(root, 'dsh-plugins', sourceDirName);
	const runtimeDir = path.join(root, 'dsh-runtime', dshVersion);
	const seedDir = path.join(runtimeDir, 'profile-seed');
	const profile = path.join(seedDir, 'profiles', 'vssaros');
	const archives = path.join(profile, '.vssaros', 'plugins');
	const installed = path.join(profile, 'node_modules', '@vssaros', 'dsh-chat-surface');
	const seedMarker = path.join(seedDir, 'seed.json');
	write(path.join(source, 'package.json'), { name, version, main: 'lib/index.js' });
	write(path.join(source, 'lib/index.js'), 'export const value = 1;');
	write(path.join(source, 'lib/chunk.js'), 'export const chunk = 1;');
	write(path.join(source, 'assets/options.json'), '{"value":1}');
	fs.cpSync(source, installed, { recursive: true });
	write(path.join(source, 'node_modules/dev/index.js'), 'not shipped');
	for (const modules of [path.join(runtimeDir, 'node_modules'), path.join(profile, 'node_modules')]) {
		write(path.join(modules, webApp, 'package.json'), { name: webApp, version: dshVersion });
	}
	const webAppSource = path.join(runtimeDir, 'node_modules', ...webApp.split('/'));
	write(seedMarker, {
		dsh: dshVersion,
		generatorRevision: seed.SEED_GENERATOR_REVISION,
		plugins: { [name]: version, [webApp]: dshVersion },
		pluginContentHashes: {
			[name]: seed.computePluginContentHash(source),
			[webApp]: seed.computePluginContentHash(webAppSource),
		},
	});
	write(path.join(profile, 'pnpm-workspace.yaml'), 'nodeLinker: hoisted\n');
	const reference = archive => {
		const spec = 'file:.vssaros/plugins/' + path.basename(archive);
		write(path.join(profile, 'package.json'), { dependencies: { [name]: spec } });
		write(path.join(profile, 'pnpm-lock.yaml'), '  ' + name + ':\n    specifier: ' + spec + '\n    version: ' + spec + '\n');
		return spec;
	};
	return { root, source, runtimeDir, seedDir, profile, archives, installed, seedMarker, reference };
}

async function makeArchive(f, legacy = false) {
	const oldPath = path.join(f.archives, flat + '-' + version + '.tgz');
	await seed.archiveSeedPlugin(f.source, oldPath);
	const archive = legacy ? oldPath : path.join(f.archives, flat + '-' + version + '-' + sha256(fs.readFileSync(oldPath)) + '.tgz');
	if (!legacy) { fs.renameSync(oldPath, archive); }
	f.reference(archive);
	return archive;
}

test('chat-surface archives under the full SHA-256 filename without changing legacy archive callers', async t => {
	const f = fixture(t);
	assert.equal(typeof seed.archiveChatSurfaceSeedPlugin, 'function', 'full seed needs a chat-surface archive publisher');
	const archive = await seed.archiveChatSurfaceSeedPlugin(f.source, f.profile);
	const digest = sha256(fs.readFileSync(archive));
	assert.equal(archive, path.join(f.archives, flat + '-' + version + '-' + digest + '.tgz'));
	assert.deepEqual(fs.readdirSync(f.archives), [path.basename(archive)]);
	const other = path.join(f.root, 'other');
	write(path.join(other, 'package.json'), { name: '@vssaros/demo', version: '1.0.0' });
	const legacy = path.join(f.archives, 'vssaros-demo-1.0.0.tgz');
	assert.equal(await seed.archiveSeedPlugin(other, legacy), legacy);
});

test('chat-surface seed validates the actual packed payload and installed content against the repo', async t => {
	const f = fixture(t);
	const archive = await makeArchive(f);
	assert.equal(typeof seed.validateChatSurfaceSeed, 'function', 'build and release need to verify the actual archive');
	assert.deepEqual(await seed.validateChatSurfaceSeed(f.profile, f.source), { archive, sha256: sha256(fs.readFileSync(archive)) });
	write(path.join(f.source, 'node_modules/dev/index.js'), 'still not shipped');
	await seed.validateChatSurfaceSeed(f.profile, f.source);
	write(path.join(f.source, 'assets/options.json'), '{"value":2}');
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /archive payload.*assets\/options\.json/i);
	write(path.join(f.source, 'assets/options.json'), '{"value":1}');
	write(path.join(f.installed, 'lib/chunk.js'), 'wrong installed chunk');
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /installed payload.*lib\/chunk\.js/i);
});

test('chat-surface seed rejects nonportable references, duplicate archives, stale locks and a digest mismatch', async t => {
	const f = fixture(t);
	const archive = await makeArchive(f);
	assert.equal(typeof seed.validateChatSurfaceSeed, 'function');
	const legacy = path.join(f.archives, flat + '-' + version + '.tgz');
	fs.copyFileSync(archive, legacy);
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /exactly one/i);
	fs.rmSync(legacy);
	write(path.join(f.profile, 'package.json'), { dependencies: { [name]: 'file:' + archive.replaceAll('\\', '/') } });
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /relative|portable/i);
	f.reference(archive);
	write(path.join(f.profile, 'pnpm-lock.yaml'), 'old ref: file:.vssaros/plugins/' + path.basename(legacy));
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /lock/i);
	f.reference(archive);
	fs.appendFileSync(archive, 'tampered');
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /SHA-256/i);
});

test('chat-surface seed rejects a lockfile integrity that no longer matches the archive', async t => {
	const f = fixture(t);
	const archive = await makeArchive(f);
	const spec = f.reference(archive);
	const integrity = 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
	for (const lock of seed.SEED_PATH_FILES.slice(1)) {
		write(path.join(f.profile, lock), "  '" + name + '@' + spec + "':\n    resolution: {integrity: " + integrity + ', tarball: ' + spec + '}\n');
	}
	await seed.validateChatSurfaceSeed(f.profile, f.source);
	const stale = 'sha512-' + createHash('sha512').update('stale archive').digest('base64');
	write(path.join(f.profile, 'pnpm-lock.yaml'), "  '" + name + '@' + spec + "':\n    resolution: {integrity: " + stale + ', tarball: ' + spec + '}\n');
	await assert.rejects(seed.validateChatSurfaceSeed(f.profile, f.source), /integrity.*does not match the seed archive/i);
});

test('only chat-surface lockfile aliases that resolve to its archive are normalized', async t => {
	const f = fixture(t);
	const archive = await makeArchive(f);
	const spec = f.reference(archive);
	const realProfile = fs.realpathSync(f.profile);
	const alias = path.join(f.root, 'profile with spaces');
	fs.symlinkSync(realProfile, alias, 'junction');
	const alternateSpec = 'file:' + path.relative(realProfile, path.join(alias, path.relative(f.profile, archive))).split(path.sep).join('/');
	const otherSpec = 'file:' + path.relative(realProfile, path.join(f.root, 'other/vssaros-other-1.0.0.tgz')).split(path.sep).join('/');
	for (const lock of seed.SEED_PATH_FILES.slice(1)) {
		write(path.join(f.profile, lock), "  '" + name + "@" + alternateSpec + "':\n    resolution: {tarball: " + alternateSpec + "}\n  other: " + otherSpec + "\n");
	}
	seed.relativizeSeedPaths(f.profile);
	for (const lock of seed.SEED_PATH_FILES.slice(1)) {
		const text = fs.readFileSync(path.join(f.profile, lock), 'utf8');
		assert.ok(text.includes(spec) && !text.includes(alternateSpec));
		assert.ok(text.includes(otherSpec));
	}
	await seed.validateChatSurfaceSeed(f.profile, f.source);
});

test('incremental seed validates official bundle pluginContentHashes, not only version (M-2)', async t => {
	const f = fixture(t);
	await makeArchive(f);
	const options = { root: f.root, runtimeDir: f.runtimeDir, dshBin: path.join(f.root, 'must-not-run.js'), dshVersion };
	assert.deepEqual(await tryIncrementalSeed(options), { ok: true, changed: [] });
	const webAppSource = path.join(f.runtimeDir, 'node_modules', ...webApp.split('/'));
	write(path.join(webAppSource, 'lib/index.js'), 'export const patched = true;\n');
	const result = await tryIncrementalSeed(options);
	assert.equal(result.ok, false, 'official bundle content change with same version must not be reused');
	assert.match(result.reason, /official bundle content drift/i);
});

test('incremental seed falls back before installing if a same-version payload is stale', async t => {
	const f = fixture(t);
	await makeArchive(f);
	const options = { root: f.root, runtimeDir: f.runtimeDir, dshBin: path.join(f.root, 'must-not-run.js'), dshVersion };
	const oldMarker = fs.readFileSync(f.seedMarker, 'utf8');
	assert.deepEqual(await tryIncrementalSeed(options), { ok: true, changed: [] });
	write(path.join(f.source, 'assets/options.json'), '{"value":2}');
	const result = await tryIncrementalSeed(options);
	assert.equal(result.ok, false, 'same plugin version must not let stale archive contents pass as unchanged');
	assert.match(result.reason, /chat-surface/);
	assert.equal(fs.readFileSync(f.seedMarker, 'utf8'), oldMarker);
});

test('incremental seed refuses a revision 5 marker before reusing its legacy archive', async t => {
	const f = fixture(t);
	await makeArchive(f, true);
	write(f.seedMarker, { dsh: dshVersion, generatorRevision: 5, plugins: { [name]: version, [webApp]: dshVersion } });
	const result = await tryIncrementalSeed({ root: f.root, runtimeDir: f.runtimeDir, dshBin: path.join(f.root, 'must-not-run.js'), dshVersion });
	assert.equal(result.ok, false);
	assert.match(result.reason, /marker/);
});

test('incremental seed must not reuse an ordinary stale entry with the same version', async t => {
	const f = fixture(t);
	await makeArchive(f);
	const pkg = { name: '@vssaros/demo', version: '1.0.0', main: 'lib/index.js' };
	const source = path.join(f.root, 'dsh-plugins/demo');
	const installed = path.join(f.profile, 'node_modules', pkg.name);
	write(path.join(source, 'package.json'), pkg);
	write(path.join(source, 'lib/index.js'), 'export const value = 2;');
	write(path.join(installed, 'package.json'), pkg);
	write(path.join(installed, 'lib/index.js'), 'export const value = 1;');
	const marker = JSON.parse(fs.readFileSync(f.seedMarker, 'utf8'));
	marker.plugins[pkg.name] = pkg.version;
	marker.fingerprints = { [pkg.name]: seed.pluginEntryFingerprint(installed) };
	marker.pluginContentHashes = { ...marker.pluginContentHashes, [pkg.name]: seed.computePluginContentHash(source) };
	write(f.seedMarker, marker);
	const result = await tryIncrementalSeed({ root: f.root, runtimeDir: f.runtimeDir, dshBin: path.join(f.root, 'must-not-run.js'), dshVersion });
	assert.equal(result.ok, false);
	assert.match(result.reason, /same-version.*@vssaros\/demo/i);
	assert.deepEqual(JSON.parse(fs.readFileSync(f.seedMarker, 'utf8')), marker);
});

test('incremental seed ignores retired source and rejects stale desktop bundles before reuse', async t => {
	const f = fixture(t);
	await makeArchive(f);
	write(path.join(f.root, 'dsh-plugins/retired-computer/package.json'), { name: '@vssaros/dsh-computer', version: '1.0.0' });
	const options = { root: f.root, runtimeDir: f.runtimeDir, dshBin: path.join(f.root, 'must-not-run.js'), dshVersion };
	assert.deepEqual(await tryIncrementalSeed(options), { ok: true, changed: [] });
	const manifestFile = path.join(f.profile, 'package.json');
	const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
	for (const bundle of ['@vssaros/dsh-computer', '@deepseek-ai/dsh-cua-bundle']) {
		write(manifestFile, { ...manifest, dsh: { profile: { bundles: [bundle] } } });
		const result = await tryIncrementalSeed(options);
		assert.equal(result.ok, false);
		assert.match(result.reason, /computer-use policy/);
	}
});

function addCreativeSeedFixture(f) {
	const name = seed.IMAGES_GEN_SEED_PACKAGE;
	const source = path.join(f.root, 'dsh-plugins', name);
	const pkg = { name, version: '0.2.0', main: 'lib/index.js' };
	write(path.join(source, 'package.json'), pkg);
	write(path.join(source, 'lib/index.js'), 'export const value = 1;');
	write(path.join(f.profile, 'node_modules', name, 'package.json'), pkg);
	write(path.join(f.profile, 'node_modules', name, 'lib/index.js'), 'export const value = 1;');
	const marker = JSON.parse(fs.readFileSync(f.seedMarker, 'utf8'));
	marker.plugins[name] = pkg.version;
	marker.fingerprints = { [name]: seed.pluginEntryFingerprint(source) };
	marker.pluginContentHashes = { ...marker.pluginContentHashes, [name]: seed.computePluginContentHash(source) };
	write(f.seedMarker, marker);
	return source;
}

test('incremental seed recognizes the creative bundle and rebuilds on changes', async t => {
	const f = fixture(t);
	await makeArchive(f);
	const source = addCreativeSeedFixture(f);
	const options = { root: f.root, runtimeDir: f.runtimeDir, dshBin: path.join(f.root, 'must-not-run.js'), dshVersion };
	assert.deepEqual(await tryIncrementalSeed(options), { ok: true, changed: [] });
	write(path.join(source, 'lib/index.js'), 'export const value = 2;');
	const result = await tryIncrementalSeed(options);
	assert.equal(result.ok, false);
	assert.match(result.reason, /创作插件/);
});

test('seed deactivation removes only creative bundle registration, retaining its archive dependency', t => {
	const f = fixture(t);
	const creative = seed.IMAGES_GEN_SEED_PACKAGE;
	const file = path.join(f.profile, 'package.json');
	const manifest = { dependencies: { [creative]: 'file:.vssaros/plugins/creative.tgz' }, dsh: { profile: { bundles: [name, creative, webApp] } } };
	write(file, manifest);
	assert.throws(() => seed.assertSeedImagesGenInactive(f.profile), /must not activate/);
	seed.leaveSeedImagesGenInactive(f.profile);
	assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...manifest, dsh: { profile: { bundles: [name, webApp] } } });
	seed.assertSeedImagesGenInactive(f.profile);
});

function runReleaseGuard(f, args) {
	addCreativeSeedFixture(f);
	const scripts = path.join(f.root, 'build/saros');
	fs.mkdirSync(scripts, { recursive: true });
	for (const script of ['check-dsh-release.mjs', 'official-experimental-bundles.mjs', 'prune-list.mjs', 'seed-package.mjs', 'strip-before-pack.mjs']) {
		fs.copyFileSync(new URL(script, import.meta.url), path.join(scripts, script));
	}
	const require = createRequire(import.meta.url);
	const tar = path.dirname(require.resolve('tar/package.json'));
	const fixtureTar = path.join(f.root, 'node_modules', 'tar');
	write(path.join(f.root, 'dsh-plugins', 'dsh-compat.json'), { bundled: dshVersion, versions: [{ version: dshVersion }] });
	write(path.join(f.root, 'package.json'), { packageManager: 'pnpm@11.28.5', devDependencies: { pnpm: '11.28.5' } });
	write(path.join(f.root, 'node_modules/pnpm/package.json'), { version: '11.28.5' });
	if (!fs.existsSync(fixtureTar)) { fs.symlinkSync(tar, fixtureTar, 'junction'); }
	write(path.join(f.runtimeDir, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '');
	const proc = spawnSync(process.execPath, [path.join(scripts, 'check-dsh-release.mjs'), ...args], { encoding: 'utf8' });
	assert.ifError(proc.error);
	return proc;
}

test('release guard rejects a legacy archive and accepts the current seed including its payload', async t => {
	const f = fixture(t);
	const old = await makeArchive(f, true);
	const red = runReleaseGuard(f, ['--require-runtime']);
	assert.equal(red.status, 1, red.stdout + red.stderr);
	assert.match(red.stderr, /chat-surface/);
	fs.rmSync(old);
	await makeArchive(f);
	const green = runReleaseGuard(f, ['--require-runtime']);
	assert.equal(green.status, 0, green.stdout + green.stderr);
});

test('artifacts-only release guard skips git versions but still rejects a bogus archive', async t => {
	const f = fixture(t);
	const archive = await makeArchive(f);
	const git = args => {
		const result = spawnSync('git', ['-C', f.root, ...args], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stdout + result.stderr);
	};
	const other = path.join(f.root, 'dsh-plugins/vssaros-other');
	write(path.join(other, 'package.json'), { name: '@vssaros/other', version: '1.0.0', main: 'lib/index.js' });
	write(path.join(other, 'lib/index.js'), 'export {};');
	write(path.join(other, 'lib/chunk.js'), 'export const value = 1;');
	git(['init', '-q']);
	git(['add', 'dsh-plugins']);
	git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'fixture']);
	write(path.join(other, 'lib/chunk.js'), 'export const value = 2;');
	const normal = runReleaseGuard(f, ['--require-runtime']);
	assert.equal(normal.status, 1, normal.stdout + normal.stderr);
	assert.match(normal.stderr, /@vssaros\/other/);
	const artifacts = runReleaseGuard(f, ['--require-runtime', '--artifacts-only']);
	assert.equal(artifacts.status, 0, artifacts.stdout + artifacts.stderr);
	fs.appendFileSync(archive, 'tampered');
	const corrupt = runReleaseGuard(f, ['--require-runtime', '--artifacts-only']);
	assert.equal(corrupt.status, 1, corrupt.stdout + corrupt.stderr);
	assert.match(corrupt.stderr, /chat-surface.*SHA-256/);
});

test('release guard rejects missing chat-surface archive in the staged app even when the local seed is valid', async t => {
	const f = fixture(t);
	await makeArchive(f);
	addCreativeSeedFixture(f);
	const dist = path.join(f.root, 'dist');
	fs.cpSync(path.join(f.root, 'dsh-plugins'), path.join(dist, 'dsh-plugins'), { recursive: true });
	const distRuntime = path.join(dist, 'dsh-runtime', dshVersion);
	fs.cpSync(f.runtimeDir, distRuntime, { recursive: true });
	write(path.join(distRuntime, 'node_modules/@deepseek-ai/dsh/lib/bin.js'), '');
	write(path.join(dist, 'tools/pnpm/package.json'), { version: '11.28.5' });
	write(path.join(dist, 'tools/pnpm/bin/pnpm.mjs'), '');
	write(path.join(dist, 'tools/pnpm/dist/pnpm.mjs'), Buffer.alloc(1024 * 1024));
	write(path.join(dist, 'node_modules/@vscode/deviceid/dist/index.js'), '');
	const green = runReleaseGuard(f, ['--dist=' + dist]);
	assert.equal(green.status, 0, green.stdout + green.stderr);
	const distProfile = path.join(distRuntime, path.relative(f.runtimeDir, f.profile));
	const distManifest = path.join(distProfile, 'package.json');
	const profile = JSON.parse(fs.readFileSync(distManifest, 'utf8'));
	write(distManifest, { ...profile, dsh: { profile: { bundles: [seed.IMAGES_GEN_SEED_PACKAGE] } } });
	const activated = runReleaseGuard(f, ['--dist=' + dist]);
	assert.equal(activated.status, 1, activated.stdout + activated.stderr);
	assert.match(activated.stderr, /产物种子.*must not activate vssaros-images-gen/);
	write(distManifest, profile);
	fs.rmSync(path.join(distRuntime, path.relative(f.runtimeDir, f.archives)), { recursive: true });
	const red = runReleaseGuard(f, ['--dist=' + dist]);
	assert.equal(red.status, 1, red.stdout + red.stderr);
	assert.match(red.stderr, /chat-surface/);
});
