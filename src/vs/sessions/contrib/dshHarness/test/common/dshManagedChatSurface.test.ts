/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../../base/common/path.js';
import { computePluginContentHash } from '../../common/dshPluginContentHash.js';
import { managedChatSurfaceMatches, readManagedChatSurface, reconcileManagedChatSurface, shouldPreserveManagedChatSurface } from '../../electron-main/dshManagedChatSurface.js';
import { readPluginSourcesLedger } from '../../electron-main/dshPluginSourcesStore.js';

suite('Managed chat-surface', () => {
	const pkg = '@vssaros/dsh-chat-surface';
	const bytes = Buffer.from('archive transport fixture');
	const digest = createHash('sha256').update(bytes).digest('hex');
	const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
	const rel = '.vssaros/plugins/vssaros-dsh-chat-surface-0.2.499-' + digest + '.tgz';
	const spec = 'file:' + rel;
	const oldSpec = 'file:.vssaros/plugins/vssaros-dsh-chat-surface-0.2.475.tgz';
	const installed = (at: string) => join(at, 'node_modules', '@vssaros', 'dsh-chat-surface');
	let root: string;
	let seed: string;
	let profile: string;

	function lock(resolution: string, importer = '.') {
		return ["lockfileVersion: '9.0'", '', 'importers:', '  ' + importer + ':', '    dependencies:', '      ' + "'" + pkg + "':", '        specifier: ' + spec,
			'        version: ' + resolution, 'packages:', "  '" + pkg + '@' + spec + "':", '    resolution: {integrity: ' + integrity + ', tarball: ' + spec + '}',
			'snapshots:', "  '" + pkg + '@' + resolution + "': {}", ''].join('\n');
	}

	async function writeManifest(at: string, dependency: string) {
		await fs.writeFile(join(at, 'package.json'), JSON.stringify({ dependencies: { [pkg]: dependency, 'fixture-other': '1.0.0' } }));
	}

	setup(async () => {
		root = await fs.mkdtemp(join(tmpdir(), 'managed-chat-surface-test-'));
		seed = join(root, 'seed');
		profile = join(root, 'profile');
		for (const dir of [seed, profile]) {
			await fs.mkdir(join(dir, '.vssaros', 'plugins'), { recursive: true });
			await fs.mkdir(installed(dir), { recursive: true });
			await fs.writeFile(join(installed(dir), 'package.json'), JSON.stringify({ name: pkg, version: '0.2.499' }));
			await fs.writeFile(join(installed(dir), 'client.js'), 'pinned-zone');
		}
		await fs.writeFile(join(seed, rel), bytes);
		await writeManifest(seed, spec);
		await fs.writeFile(join(seed, 'pnpm-lock.yaml'), lock(spec));
		await writeManifest(profile, spec);
		await fs.writeFile(join(profile, 'pnpm-lock.yaml'), lock(oldSpec));
	});

	teardown(async () => {
		await fs.rm(root, { recursive: true, force: true });
	});

	test('converges a drifted lock even with the same installed version, then is idempotent', async () => {
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		await fs.writeFile(join(installed(profile), 'client.js'), 'old');
		const extra = '\n  unrelated@1.0.0: {}\n';
		await fs.appendFile(join(profile, 'pnpm-lock.yaml'), extra);
		assert.strictEqual(await managedChatSurfaceMatches(profile, artifact), false);
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), true);
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), false);
		assert.ok((await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8')).includes(extra.trim()));
		assert.deepStrictEqual(await fs.readFile(join(profile, rel)), bytes);
		assert.strictEqual(JSON.parse(await fs.readFile(join(profile, 'package.json'), 'utf8')).dependencies['fixture-other'], '1.0.0');
	});

	test('repairs non-JavaScript drift even when dependency, lock and JavaScript already match', async () => {
		await fs.writeFile(join(profile, rel), bytes);
		await fs.writeFile(join(profile, 'pnpm-lock.yaml'), lock(spec));
		await fs.writeFile(join(installed(seed), 'asset.css'), 'new-style');
		await fs.writeFile(join(installed(profile), 'asset.css'), 'old-style');
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		assert.strictEqual(await managedChatSurfaceMatches(profile, artifact), false);
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), true);
		assert.strictEqual(await fs.readFile(join(installed(profile), 'asset.css'), 'utf8'), 'new-style');
		assert.strictEqual(await managedChatSurfaceMatches(profile, artifact), true);
	});

	test('does not accept a correct tarball entry belonging only to another importer', async () => {
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		await fs.writeFile(join(profile, rel), bytes);
		await fs.writeFile(join(profile, 'pnpm-lock.yaml'), lock(spec, 'another-project'));
		assert.strictEqual(await managedChatSurfaceMatches(profile, artifact), false);
	});

	test('ignores legacy seeds but rejects a damaged managed archive', async () => {
		await writeManifest(seed, oldSpec);
		assert.strictEqual(await readManagedChatSurface(seed), undefined);
		await writeManifest(seed, spec);
		await fs.writeFile(join(seed, rel), 'damaged');
		await assert.rejects(readManagedChatSurface(seed), /archive and seed do not match/);
	});

	test('rolls back metadata when the staged payload differs from the verified seed', async () => {
		await writeManifest(profile, oldSpec);
		const manifestFile = join(profile, 'package.json');
		const lockFile = join(profile, 'pnpm-lock.yaml');
		const oldClient = join(installed(profile), 'client.js');
		await fs.writeFile(oldClient, 'old');
		const [manifestBefore, lockBefore, artifact] = await Promise.all([
			fs.readFile(manifestFile), fs.readFile(lockFile), readManagedChatSurface(seed),
		]);
		assert.ok(artifact);
		await fs.writeFile(join(installed(seed), 'client.js'), 'changed after verification');
		await assert.rejects(reconcileManagedChatSurface(profile, artifact), /Plugin staging content verification failed/);
		assert.deepStrictEqual(await fs.readFile(manifestFile), manifestBefore);
		assert.deepStrictEqual(await fs.readFile(lockFile), lockBefore);
		assert.strictEqual(await fs.readFile(oldClient, 'utf8'), 'old');
		assert.deepStrictEqual(await fs.readdir(join(profile, 'node_modules', '@vssaros')), ['dsh-chat-surface']);
	});

	test('converges a profile lockfile polluted with duplicate managed records', async () => {
		await writeManifest(profile, spec);
		await fs.writeFile(join(profile, rel), bytes);
		const clean = lock(spec);
		const duplicated = clean.replace(
			"  '" + pkg + '@' + spec + "': {}",
			"  '" + pkg + '@' + spec + "': {}\n  '" + pkg + '@' + spec + "': {}");
		const polluted = duplicated.replace(
			"  '" + pkg + '@' + spec + "':\n    resolution: {integrity: " + integrity + ', tarball: ' + spec + '}',
			"  '" + pkg + '@' + spec + "':\n    resolution: {integrity: " + integrity + ', tarball: ' + spec + "}\n  '" + pkg + '@' + spec + "':\n    resolution: {integrity: " + integrity + ', tarball: ' + spec + '}');
		await fs.writeFile(join(profile, 'pnpm-lock.yaml'), polluted);
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		assert.strictEqual(await managedChatSurfaceMatches(profile, artifact), false);
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), true);
		assert.strictEqual(await managedChatSurfaceMatches(profile, artifact), true);
	});

	test('rolls back metadata without rematerializing dependencies when lock resolution fails', async () => {
		await writeManifest(profile, oldSpec);
		await fs.writeFile(join(installed(profile), 'client.js'), 'old');
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		const before = await fs.readFile(join(profile, 'package.json'), 'utf8');
		await fs.writeFile(join(seed, 'pnpm-lock.yaml'), 'malformed seed lock');
		await assert.rejects(reconcileManagedChatSurface(profile, artifact), /invalid managed chat-surface seed records/);
		assert.strictEqual(await fs.readFile(join(profile, 'package.json'), 'utf8'), before);
		assert.strictEqual(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), lock(oldSpec));
		assert.strictEqual(await fs.readFile(join(installed(profile), 'client.js'), 'utf8'), 'old');
	});

	// ── N-2：managed chat-surface 接入来源账本 ───────────────────────────────
	async function ledger(source: 'marketplace' | 'hot-patch' | 'bundled-seed', version: string) {
		await fs.writeFile(join(profile, '.vssaros', 'plugin-sources.json'),
			JSON.stringify({ schemaVersion: 1, plugins: { [pkg]: { source, version, updatedAt: '2026-12-25T00:00:00.000Z' } } }, undefined, 2) + '\n');
	}

	test('N-2 marketplace / hot-patch 且已装版本不低于随包时保留，跳过对账', async () => {
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		await fs.writeFile(join(installed(profile), 'client.js'), 'marketplace-build');
		for (const [source, version] of [['hot-patch', '0.2.499'], ['marketplace', '0.2.500']] as const) {
			await fs.writeFile(join(installed(profile), 'package.json'), JSON.stringify({ name: pkg, version }));
			await ledger(source, version);
			const decision = await shouldPreserveManagedChatSurface(profile, artifact);
			assert.strictEqual(decision.preserve, true, `应保留 ${source}@${version}`);
			assert.strictEqual(decision.source, source);
			const logs: string[] = [];
			assert.strictEqual(await reconcileManagedChatSurface(profile, artifact, line => logs.push(line)), false);
			assert.match(logs.join('\n'), /跳过随包对账/);
			assert.strictEqual(await fs.readFile(join(installed(profile), 'client.js'), 'utf8'), 'marketplace-build', '已装副本不得被覆盖');
			assert.strictEqual(readPluginSourcesLedger(profile).ledger.plugins[pkg].source, source, '账本来源不得被改回 bundled-seed');
		}
	});

	test('N-2 已装版本低于随包时被覆盖，并回写 bundled-seed（版本 + 全目录 contentHash）', async () => {
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		await fs.writeFile(join(installed(profile), 'package.json'), JSON.stringify({ name: pkg, version: '0.2.498' }));
		await fs.writeFile(join(installed(profile), 'client.js'), 'hotfix-old');
		await ledger('hot-patch', '0.2.498');
		const decision = await shouldPreserveManagedChatSurface(profile, artifact);
		assert.strictEqual(decision.preserve, false, '随包更高必须放行升级');
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), true);
		assert.strictEqual(await fs.readFile(join(installed(profile), 'client.js'), 'utf8'), 'pinned-zone');
		const entry = readPluginSourcesLedger(profile).ledger.plugins[pkg];
		assert.strictEqual(entry.source, 'bundled-seed');
		assert.strictEqual(entry.version, '0.2.499');
		assert.strictEqual(entry.contentHash, computePluginContentHash(installed(profile)));
	});

	test('N-2 账本缺失时按随包口径覆盖并回写 bundled-seed', async () => {
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		await fs.writeFile(join(installed(profile), 'client.js'), 'unknown-source');
		assert.strictEqual((await shouldPreserveManagedChatSurface(profile, artifact)).preserve, false);
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), true);
		const entry = readPluginSourcesLedger(profile).ledger.plugins[pkg];
		assert.strictEqual(entry.source, 'bundled-seed');
		assert.strictEqual(entry.version, '0.2.499');
	});

	test('N-2 已装副本缺失时仍允许随包自愈，不受 hot-patch 账本阻断', async () => {
		const artifact = await readManagedChatSurface(seed);
		assert.ok(artifact);
		await ledger('hot-patch', '0.2.500');
		await fs.rm(installed(profile), { recursive: true, force: true });
		assert.strictEqual((await shouldPreserveManagedChatSurface(profile, artifact)).preserve, false);
		assert.strictEqual(await reconcileManagedChatSurface(profile, artifact), true);
		assert.strictEqual(await fs.readFile(join(installed(profile), 'client.js'), 'utf8'), 'pinned-zone');
	});
});
