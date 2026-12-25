/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { bundledArchiveConverged, bundledArchiveDriftText, detectBundledArchiveDrift, readBundledArchiveReconcile } from '../../electron-main/dshBundledArchiveReconcile.js';
import { recordPluginSources } from '../../electron-main/dshPluginSourcesStore.js';
import { readPluginSourcesLedger } from '../../electron-main/dshPluginSourcesStore.js';

suite('dshBundledArchiveReconcile', () => {
	const name = 'dsh-deep-ptc-mode';
	const version = '2.3.5';
	const archive = '.vssaros/plugins/dsh-deep-ptc-mode-2.3.5.tgz';
	const spec = 'file:' + archive;
	let root: string;
	let seed: string;
	let profile: string;

	setup(async () => {
		root = await fs.mkdtemp(join(tmpdir(), 'dsh-archive-reconcile-'));
		seed = join(root, 'dsh-runtime', '0.2.3-alpha.4', 'profile-seed', 'profiles', 'vssaros');
		profile = join(root, 'profile');
		for (const base of [seed, profile]) { mkdirSync(join(base, '.vssaros', 'plugins'), { recursive: true }); }
		mkdirSync(join(seed, '..', '..'), { recursive: true });
		writeFileSync(join(seed, '..', '..', 'seed.json'), JSON.stringify({ dsh: '0.2.3-alpha.4', plugins: { [name]: version } }));
		writeFileSync(join(seed, 'package.json'), JSON.stringify({ dependencies: { [name]: spec } }));
		writeFileSync(join(seed, archive), 'archive');
	});
	teardown(async () => rmSync(root, { recursive: true, force: true }));

	const install = (installed: string, profileSpec = spec, lockSpec = spec) => {
		const dir = join(profile, 'node_modules', name);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: installed }));
		writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { [name]: profileSpec } }));
		writeFileSync(join(profile, 'pnpm-lock.yaml'), [
			"lockfileVersion: '9.0'", '', 'importers:', '  .:', '    dependencies:', `      '${name}':`,
			`        specifier: ${profileSpec}`, `        version: ${lockSpec}(peer@1.0.0)`, '', 'packages:', 'snapshots:', '',
		].join('\n'));
	};

	test('reads the seed manifest and reports a stale bundled archive', async () => {
		const reconcile = await readBundledArchiveReconcile(seed, '0.2.3-alpha.4');
		assert.ok(reconcile);
		assert.deepStrictEqual(reconcile.entries, [{ name, version, relativeArchive: archive }]);
		install('2.3.2', 'file:C:/old/dsh-deep-ptc-mode-2.3.2.tgz', 'file:.vssaros/plugins/dsh-deep-ptc-mode-2.3.2.tgz');
		const drift = await detectBundledArchiveDrift(profile, reconcile);
		assert.strictEqual(drift.length, 1);
		assert.strictEqual(drift[0].reason, 'spec');
		assert.strictEqual(drift[0].seedVersion, version);
		assert.strictEqual(drift[0].installedVersion, '2.3.2');
		assert.match(bundledArchiveDriftText(drift), /2\.3\.5/);
	});

	test('converged profile has no drift; newer installed version is never downgraded', async () => {
		const reconcile = await readBundledArchiveReconcile(seed, '0.2.3-alpha.4');
		assert.ok(reconcile);
		install(version);
		assert.deepStrictEqual(await detectBundledArchiveDrift(profile, reconcile), []);
		install('2.6.9', spec, spec);
		assert.deepStrictEqual(await detectBundledArchiveDrift(profile, reconcile), []);
	});

	test('missing install and lock drift are both reported', async () => {
		const reconcile = await readBundledArchiveReconcile(seed, '0.2.3-alpha.4');
		assert.ok(reconcile);
		writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: {} }));
		writeFileSync(join(profile, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
		assert.strictEqual((await detectBundledArchiveDrift(profile, reconcile))[0].reason, 'missing');
		install(version, spec, 'file:.vssaros/plugins/dsh-deep-ptc-mode-2.3.2.tgz');
		assert.strictEqual((await detectBundledArchiveDrift(profile, reconcile))[0].reason, 'lock');
	});

	test('ignores seeds without a matching dsh marker or a managed archive', async () => {
		assert.strictEqual(await readBundledArchiveReconcile(seed, 'other'), undefined);
		writeFileSync(join(seed, 'package.json'), JSON.stringify({ dependencies: { [name]: 'file:' + join(seed, archive) } }));
		assert.strictEqual(await readBundledArchiveReconcile(seed, '0.2.3-alpha.4'), undefined);
	});

	test('source-directory spec is converged; digest-named archives and newer installs are accepted', async () => {
		const digest = 'a'.repeat(64);
		const digestArchive = `.vssaros/plugins/dsh-deep-ptc-mode-2.3.5-${digest}.tgz`;
		writeFileSync(join(seed, digestArchive), 'archive');
		writeFileSync(join(seed, 'package.json'), JSON.stringify({ dependencies: { [name]: 'file:' + digestArchive } }));
		const reconcile = await readBundledArchiveReconcile(seed, '0.2.3-alpha.4');
		assert.ok(reconcile);
		assert.strictEqual(reconcile.entries[0].version, version);
		install(version, 'file:D:/Program Files/VsSaros/resources/app/dsh-plugins/dsh-deep-ptc-mode');
		assert.strictEqual((await bundledArchiveConverged(profile, reconcile)).converged, true, '源码直链同版 ⇒ 收敛');
		install('2.6.9', 'file:' + digestArchive, 'file:' + digestArchive);
		assert.strictEqual((await bundledArchiveConverged(profile, reconcile)).converged, true, '已装更新 ⇒ 不降级');
	});

	test('old archive spec is not converged and reported', async () => {
		const reconcile = await readBundledArchiveReconcile(seed, '0.2.3-alpha.4');
		assert.ok(reconcile);
		install('2.3.2', 'file:C:/old/dsh-deep-ptc-mode-2.3.2.tgz', 'file:.vssaros/plugins/dsh-deep-ptc-mode-2.3.2.tgz');
		const state = await bundledArchiveConverged(profile, reconcile);
		assert.strictEqual(state.converged, false);
		assert.strictEqual(state.drifts[0].name, name);
	});

	test('marketplace/hot-patch source is preserved only when installed >= bundled (no drift + log); bundled-seed still drifts', async () => {
		const reconcile = await readBundledArchiveReconcile(seed, '0.2.3-alpha.4');
		assert.ok(reconcile);
		// 同版本（installed === bundled）且来源 marketplace/hot-patch ⇒ 保留，不报漂移
		install(version, 'file:C:/old/dsh-deep-ptc-mode-2.3.2.tgz', 'file:.vssaros/plugins/dsh-deep-ptc-mode-2.3.2.tgz');
		for (const source of ['marketplace', 'hot-patch'] as const) {
			recordPluginSources(profile, {
				[name]: { source, version: '2.3.5', updatedAt: '2026-12-25T00:00:00.000Z' },
			});
			const state = readPluginSourcesLedger(profile);
			const logs: string[] = [];
			const drifts = await detectBundledArchiveDrift(profile, reconcile, {
				ledger: state.ledger,
				missingOrCorrupt: state.missingOrCorrupt,
				log: line => logs.push(line),
			});
			assert.deepStrictEqual(drifts, [], `${source}（同版本）必须保留已装、不报漂移`);
			assert.ok(logs.some(line => line.includes(`source=${source}`)), `${source} 跳过需留下日志`);
			assert.strictEqual((await bundledArchiveConverged(profile, reconcile, { ledger: state.ledger })).converged, true);
		}
		// B-1：bundled 更高（2.3.5 > 2.3.2）⇒ 不保留，允许整包升级
		install('2.3.2', 'file:C:/old/dsh-deep-ptc-mode-2.3.2.tgz', 'file:.vssaros/plugins/dsh-deep-ptc-mode-2.3.2.tgz');
		for (const source of ['marketplace', 'hot-patch'] as const) {
			recordPluginSources(profile, {
				[name]: { source, version: '2.3.2', updatedAt: '2026-12-25T00:00:00.000Z' },
			});
			const state = readPluginSourcesLedger(profile);
			const drifts = await detectBundledArchiveDrift(profile, reconcile, {
				ledger: state.ledger,
				missingOrCorrupt: state.missingOrCorrupt,
			});
			assert.strictEqual(drifts.length, 1, `${source}（随包更高）必须放行升级并报漂移`);
			assert.strictEqual(drifts[0].reason, 'spec');
		}
		// B-1：已装缺失时即使账本为 hot-patch 也必须报 missing（允许自愈重装）
		await fs.rm(join(profile, 'node_modules', name), { recursive: true, force: true });
		recordPluginSources(profile, {
			[name]: { source: 'hot-patch', version: '2.3.2', updatedAt: '2026-12-25T00:00:00.000Z' },
		});
		const missingState = readPluginSourcesLedger(profile);
		const missingDrifts = await detectBundledArchiveDrift(profile, reconcile, {
			ledger: missingState.ledger,
			missingOrCorrupt: missingState.missingOrCorrupt,
		});
		assert.strictEqual(missingDrifts.length, 1);
		assert.strictEqual(missingDrifts[0].reason, 'missing');
		// bundled-seed 继续按随包口径报漂移
		install('2.3.2', 'file:C:/old/dsh-deep-ptc-mode-2.3.2.tgz', 'file:.vssaros/plugins/dsh-deep-ptc-mode-2.3.2.tgz');
		recordPluginSources(profile, {
			[name]: { source: 'bundled-seed', version: '2.3.2', updatedAt: '2026-12-25T00:00:00.000Z' },
		});
		const seedState = readPluginSourcesLedger(profile);
		const drifts = await detectBundledArchiveDrift(profile, reconcile, {
			ledger: seedState.ledger,
			missingOrCorrupt: seedState.missingOrCorrupt,
		});
		assert.strictEqual(drifts.length, 1, 'bundled-seed 继续按随包口径报漂移');
	});
});
