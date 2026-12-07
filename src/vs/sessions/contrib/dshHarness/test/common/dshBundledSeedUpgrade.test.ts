/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { promises as fs, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as tar from 'tar';
import { upgradeBundledPluginFromSeed } from '../../electron-main/dshBundledSeedUpgrade.js';
import { stagePluginDir } from '../../electron-main/dshPluginStaging.js';

suite('dshBundledSeedUpgrade', () => {
	const name = '@vssaros/dsh-example';
	const archive = '.vssaros/plugins/vssaros-dsh-example-1.0.0.tgz';
	const oldSpec = 'file:.vssaros/plugins/vssaros-dsh-example-1.0.0-old';
	const seedSpec = 'file:' + archive;
	const nested = 'node_modules/dep/package.json';
	const installedPath = 'node_modules/' + name;
	let root: string;
	let seed: string;
	let profile: string;
	let source: string;

	setup(async () => {
		root = await fs.mkdtemp(join(tmpdir(), 'dsh-bundled-upgrade-'));
		seed = join(root, 'seed');
		profile = join(root, 'profile');
		source = join(seed, installedPath);
		for (const base of [seed, profile]) {
			await fs.mkdir(join(base, installedPath, 'node_modules', 'dep'), { recursive: true });
			await fs.mkdir(join(base, '.vssaros', 'plugins'), { recursive: true });
			await fs.writeFile(join(base, installedPath, 'package.json'), JSON.stringify({ name, version: '1.0.0', dependencies: { dep: '^1' } }));
			await fs.writeFile(join(base, installedPath, nested), JSON.stringify({ version: '1.0.1', name: 'dep' }));
		}
		await fs.writeFile(join(source, 'entry.js'), 'new code');
		await tar.c({ cwd: source, file: join(seed, archive), gzip: true, prefix: 'package' }, ['package.json', 'entry.js']);
		const bytes = await fs.readFile(join(seed, archive));
		const bundledSource = join(root, 'app-plugin');
		await fs.cp(source, bundledSource, { recursive: true });
		await fs.writeFile(join(source, 'entry.js'), 'old registry copy');
		source = bundledSource;
		const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
		const lock = (specifier: string, resolution: string) => [
			"lockfileVersion: '9.0'", '', 'importers:', '  .:', '    dependencies:', `      '${name}':`,
			`        specifier: ${specifier}`, `        version: ${specifier}(peer@2.0.0)`,
			'      user-plugin:', '        specifier: ^9', '        version: 9.0.0', '', 'packages:',
			`  '${name}@${specifier}':`, `    resolution: ${resolution}`, '    version: 1.0.0',
			'  user-plugin@9.0.0: {}', '', 'snapshots:', `  '${name}@${specifier}(peer@2.0.0)':`,
			'    dependencies:', '      dep: 1.0.1', '  user-plugin@9.0.0: {}', '',
		].join('\n');
		await fs.writeFile(join(seed, 'pnpm-lock.yaml'), lock(seedSpec, `{integrity: ${integrity}, tarball: ${seedSpec}}`));
		await fs.writeFile(join(profile, 'pnpm-lock.yaml'), lock(oldSpec, '{directory: .vssaros/plugins/vssaros-dsh-example-1.0.0-old, type: directory}'));
		await fs.writeFile(join(seed, 'package.json'), JSON.stringify({ dependencies: { [name]: seedSpec } }));
		await fs.writeFile(join(profile, 'package.json'), JSON.stringify({ dependencies: { [name]: oldSpec, 'user-plugin': '^9' } }));
		await fs.writeFile(join(profile, 'node_modules', '.modules.yaml'), 'nodeLinker: hoisted\n');
		await fs.writeFile(join(profile, 'cordis.patch.yml'), 'user patch');
		await fs.writeFile(join(profile, installedPath, 'entry.js'), 'old code');
	});
	teardown(async () => fs.rm(root, { recursive: true, force: true }));

	const matches = (from: string, to: string) => {
		return readFileSync(join(from, 'entry.js'), 'utf8') === readFileSync(join(to, 'entry.js'), 'utf8');
	};
	const upgrade = () => upgradeBundledPluginFromSeed(seed, profile, { name, dir: source, installed: '1.0.0', bundled: '1.0.0' }, matches);

	test('replaces a same-version payload while preserving profile resolutions and user settings', async () => {
		assert.strictEqual(await upgrade(), true);
		const installed = join(profile, installedPath);
		assert.strictEqual(await fs.readFile(join(installed, 'entry.js'), 'utf8'), 'new code');
		assert.strictEqual(JSON.parse(await fs.readFile(join(installed, nested), 'utf8')).version, '1.0.1');
		const user = JSON.parse(await fs.readFile(join(profile, 'package.json'), 'utf8'));
		const spec = user.dependencies[name] as string;
		assert.match(spec, /1\.0\.0-[a-f0-9]{64}\.tgz$/);
		assert.strictEqual(user.dependencies['user-plugin'], '^9');
		assert.deepStrictEqual(await fs.readFile(join(profile, spec.slice(5))), await fs.readFile(join(seed, archive)));
		const lock = await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8');
		assert.ok(lock.includes(`version: '${spec}(peer@2.0.0)'`));
		assert.ok(lock.includes(`'${name}@${spec}(peer@2.0.0)':\n    dependencies:\n      dep: 1.0.1`));
		assert.ok(lock.includes("      user-plugin:\n        specifier: ^9\n        version: 9.0.0"));
		assert.strictEqual(await fs.readFile(join(profile, 'cordis.patch.yml'), 'utf8'), 'user patch');
	});

	test('declines an incompatible installed dependency without changing the profile', async () => {
		await fs.writeFile(join(profile, installedPath, nested), '{"name":"dep","version":"2.0.0"}');
		const lock = await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8');
		assert.strictEqual(await upgrade(), false);
		assert.strictEqual(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), lock);
		assert.strictEqual(await fs.readFile(join(profile, installedPath, 'entry.js'), 'utf8'), 'old code');
	});

	test('failed metadata/payload transaction restores the prior lock and manifest', async () => {
		const lock = await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8');
		await assert.rejects(upgradeBundledPluginFromSeed(seed, profile, { name, dir: source, installed: '1.0.0', bundled: '1.0.0' }, (_from, to) => to !== join(profile, installedPath)), /staging|verification/i);
		assert.strictEqual(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), lock);
		assert.strictEqual(JSON.parse(await fs.readFile(join(profile, 'package.json'), 'utf8')).dependencies[name], oldSpec);
		assert.strictEqual(await fs.readFile(join(profile, installedPath, 'entry.js'), 'utf8'), 'old code');
		await assert.doesNotReject(fs.access(join(profile, installedPath, nested)));
	});

	test('stage keeps nested dependencies on a failed post-swap verification', async () => {
		const destDir = join(profile, installedPath);
		await assert.rejects(stagePluginDir({ sourceDir: source, destDir, preserveNodeModules: true, verify: directory => directory !== destDir }), /verification/);
		await assert.doesNotReject(fs.access(join(destDir, nested)));
		assert.strictEqual(await fs.readFile(join(destDir, 'entry.js'), 'utf8'), 'old code');
	});
});
