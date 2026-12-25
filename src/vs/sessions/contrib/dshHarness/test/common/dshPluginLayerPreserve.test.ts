/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * N-1 / N-3 守卫：整层种子同步时保护应保留的 marketplace / hot-patch 插件，首启补初始来源账本。
 *
 * 运行：node src/vs/sessions/contrib/dshHarness/test/common/run-all-common-tests.mjs dshPluginLayerPreserve
 */

import assert from 'assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectPreservedPluginNames, protectPreservedPluginLayer } from '../../electron-main/dshPluginLayerPreserve.js';
import { copyProfileSeed, syncProfilePluginLayer } from '../../electron-main/dshProfileRuntimeSync.js';
import { readPluginSourcesLedger } from '../../electron-main/dshPluginSourcesStore.js';
import { DshHostSupervisor } from '../../electron-main/dshHostSupervisor.js';

const A = '@vssaros/dsh-alpha';
const B = '@vssaros/dsh-beta';
const SEED_A_SPEC = 'file:.vssaros/plugins/alpha-1.0.0.tgz';
const SEED_B_SPEC = 'file:.vssaros/plugins/beta-1.0.0.tgz';
const MARKET_A_SPEC = 'file:.vssaros/plugins/alpha-1.1.0.tgz';
const SUPERVISOR = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts';

const write = (file: string, data: string | Buffer): void => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, data);
};
const pluginDir = (root: string, name: string): string => path.join(root, 'node_modules', ...name.split('/'));
const installedVersion = (root: string, name: string): string | undefined => {
	try {
		return JSON.parse(fs.readFileSync(path.join(pluginDir(root, name), 'package.json'), 'utf8')).version;
	} catch {
		return undefined;
	}
};

function lockText(entries: readonly [string, string][]): string {
	return [
		"lockfileVersion: '9.0'", '', 'importers:', '  .:', '    dependencies:',
		...entries.flatMap(([name, spec]) => [
			"      '" + name + "':", '        specifier: ' + spec, '        version: ' + spec,
		]),
		'packages:',
		...entries.map(([name, spec]) => "  '" + name + '@' + spec + "':\n    resolution: {tarball: " + spec + '}'),
		'snapshots:',
		...entries.map(([name, spec]) => "  '" + name + '@' + spec + "': {}"),
		'',
	].join('\n');
}

function ledger(entries: Record<string, Record<string, string>>): string {
	return JSON.stringify({ schemaVersion: 1, plugins: entries }, undefined, 2) + '\n';
}

/** 构造与 keep 分支整层同步同形的种子 / profile 夹具。 */
function fixture(options: { aVersion?: string; aSource?: string; aSpec?: string; aPayload?: string; withLedger?: boolean } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-preserve-'));
	const seed = path.join(root, 'seed');
	const profile = path.join(root, 'profile');
	const aVersion = options.aVersion ?? '1.1.0';
	const aSource = options.aSource ?? 'marketplace';
	const aSpec = options.aSpec ?? MARKET_A_SPEC;
	const aPayload = options.aPayload ?? 'market-A';
	for (const name of [A, B]) {
		write(path.join(pluginDir(seed, name), 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'client.js' }));
		write(path.join(pluginDir(seed, name), 'client.js'), name === A ? 'seed-A' : 'seed-B');
	}
	write(path.join(seed, 'package.json'), JSON.stringify({ dependencies: { [A]: SEED_A_SPEC, [B]: SEED_B_SPEC } }, undefined, 2) + '\n');
	write(path.join(seed, 'pnpm-lock.yaml'), lockText([[A, SEED_A_SPEC], [B, SEED_B_SPEC]]));
	write(path.join(pluginDir(profile, A), 'package.json'), JSON.stringify({ name: A, version: aVersion, main: 'client.js' }));
	write(path.join(pluginDir(profile, A), 'client.js'), aPayload);
	write(path.join(pluginDir(profile, B), 'package.json'), JSON.stringify({ name: B, version: '0.9.0', main: 'client.js' }));
	write(path.join(pluginDir(profile, B), 'client.js'), 'drift-B'); // B 漂移 ⇒ 触发整层同步
	write(path.join(profile, 'package.json'), JSON.stringify({ dependencies: { [A]: aSpec, [B]: SEED_B_SPEC } }, undefined, 2) + '\n');
	write(path.join(profile, 'pnpm-lock.yaml'), lockText([[A, aSpec], [B, SEED_B_SPEC]]));
	if (options.withLedger !== false) {
		write(path.join(profile, '.vssaros', 'plugin-sources.json'), ledger({
			[A]: { source: aSource, version: aVersion, contentHash: 'hash-A', archiveSha256: 'arc-A', updatedAt: '2026-12-25T00:00:00.000Z' },
			[B]: { source: 'hot-patch', version: '0.9.0', updatedAt: '2026-12-25T00:00:00.000Z' },
		}));
	}
	return { root, seed, profile };
}

/** 复刻 supervisor 的 `_syncProfilePluginLayerFromSeed` 中的保护 / 同步 / 记账顺序。 */
async function wholeLayerSync(seed: string, profile: string): Promise<{ names: Set<string>; logs: string[] }> {
	const logs: string[] = [];
	const state = readPluginSourcesLedger(profile);
	const preservation = await protectPreservedPluginLayer(profile, seed, state.ledger, state.missingOrCorrupt, line => logs.push(line));
	const proto = Object.create(DshHostSupervisor.prototype) as {
		_appendLog(line: string): void;
		_recordSeedPluginSources(profileDir: string, seedDir: string, exclude?: ReadonlySet<string>): void;
	};
	proto._appendLog = line => logs.push(line);
	try {
		await syncProfilePluginLayer(seed, profile);
		proto._recordSeedPluginSources(profile, seed, preservation.names);
	} finally {
		await preservation.restore();
	}
	return { names: new Set(preservation.names), logs };
}

suite('N-1 / N-3 整层种子同步的来源保留与首启账本', () => {
	test('collectPreservedPluginNames 严格按 shouldPreserveNewerInstalled 口径', () => {
		const { root, seed, profile } = fixture();
		try {
			const state = readPluginSourcesLedger(profile);
			assert.deepStrictEqual([...collectPreservedPluginNames(profile, seed, state.ledger, state.missingOrCorrupt)], [A]);

			// A 已装版本低于随包 ⇒ 不保留（允许应用升级）
			write(path.join(pluginDir(profile, A), 'package.json'), JSON.stringify({ name: A, version: '0.9.0' }));
			assert.strictEqual(collectPreservedPluginNames(profile, seed, state.ledger, state.missingOrCorrupt).has(A), false);

			// A 已装缺失 ⇒ 不保留（允许自愈）
			fs.rmSync(pluginDir(profile, A), { recursive: true, force: true });
			assert.strictEqual(collectPreservedPluginNames(profile, seed, state.ledger, state.missingOrCorrupt).has(A), false);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('★ keep 分支整层同步：A（marketplace/hot-patch，>= 随包）全状态不变，B 被同步并记 bundled-seed', async () => {
		const { root, seed, profile } = fixture();
		try {
			const before = readPluginSourcesLedger(profile).ledger.plugins[A];
			const beforeLock = fs.readFileSync(path.join(profile, 'pnpm-lock.yaml'), 'utf8');
			const { names, logs } = await wholeLayerSync(seed, profile);
			assert.deepStrictEqual([...names], [A]);

			// A 的已装副本 / 账本 / dependency spec / lock 记录全部保持同步前状态
			assert.strictEqual(installedVersion(profile, A), '1.1.0');
			assert.strictEqual(fs.readFileSync(path.join(pluginDir(profile, A), 'client.js'), 'utf8'), 'market-A');
			assert.deepStrictEqual(readPluginSourcesLedger(profile).ledger.plugins[A], before);
			assert.strictEqual(JSON.parse(fs.readFileSync(path.join(profile, 'package.json'), 'utf8')).dependencies[A], MARKET_A_SPEC);
			const afterLock = fs.readFileSync(path.join(profile, 'pnpm-lock.yaml'), 'utf8');
			assert.ok(afterLock.includes("        version: " + MARKET_A_SPEC), 'A 的 lock 记录不得被种子覆盖');
			assert.ok(!afterLock.includes("        version: " + SEED_A_SPEC), 'A 不得残留种子版本');
			assert.ok(beforeLock.includes(MARKET_A_SPEC));

			// B 被同步为种子并记 bundled-seed（含全目录 contentHash）
			assert.strictEqual(installedVersion(profile, B), '1.0.0');
			assert.strictEqual(fs.readFileSync(path.join(pluginDir(profile, B), 'client.js'), 'utf8'), 'seed-B');
			const entryB = readPluginSourcesLedger(profile).ledger.plugins[B];
			assert.strictEqual(entryB.source, 'bundled-seed');
			assert.strictEqual(entryB.version, '1.0.0');
			assert.match(entryB.contentHash ?? '', /^[0-9a-f]{64}$/);
			assert.ok(logs.join('\n').includes('已保留 1 个 marketplace / hot-patch 插件'));
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('hot-patch 且已装版本高于随包同样保留（口径与 marketplace 一致）', async () => {
		const { root, seed, profile } = fixture({ aSource: 'hot-patch' });
		try {
			const before = readPluginSourcesLedger(profile).ledger.plugins[A];
			const { names } = await wholeLayerSync(seed, profile);
			assert.deepStrictEqual([...names], [A]);
			assert.strictEqual(fs.readFileSync(path.join(pluginDir(profile, A), 'client.js'), 'utf8'), 'market-A');
			assert.deepStrictEqual(readPluginSourcesLedger(profile).ledger.plugins[A], before);
			assert.strictEqual(readPluginSourcesLedger(profile).ledger.plugins[B].source, 'bundled-seed');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('A 已装版本低于随包时不保留：随包覆盖并回写 bundled-seed', async () => {
		const { root, seed, profile } = fixture({ aVersion: '0.9.0', aSpec: SEED_A_SPEC, aPayload: 'old-hotfix' });
		try {
			const { names } = await wholeLayerSync(seed, profile);
			assert.strictEqual(names.size, 0);
			assert.strictEqual(installedVersion(profile, A), '1.0.0');
			assert.strictEqual(fs.readFileSync(path.join(pluginDir(profile, A), 'client.js'), 'utf8'), 'seed-A');
			assert.strictEqual(readPluginSourcesLedger(profile).ledger.plugins[A].source, 'bundled-seed');
			assert.strictEqual(readPluginSourcesLedger(profile).ledger.plugins[B].source, 'bundled-seed');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('账本缺失时按随包口径，不启用保护', async () => {
		const { root, seed, profile } = fixture({ withLedger: false });
		try {
			const { names } = await wholeLayerSync(seed, profile);
			assert.strictEqual(names.size, 0);
			assert.strictEqual(readPluginSourcesLedger(profile).ledger.plugins[A].source, 'bundled-seed');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('N-3 首启复制种子后写入 bundled-seed 初始账本（种子自带账本也被校准）', async () => {
		const { root, seed } = fixture();
		const dest = path.join(root, 'fresh-profile');
		try {
			write(path.join(seed, '.vssaros', 'plugin-sources.json'), ledger({ [A]: { source: 'marketplace', version: '9.9.9', updatedAt: 'x' } }));
			await copyProfileSeed(seed, dest);
			const proto = Object.create(DshHostSupervisor.prototype) as {
				_appendLog(line: string): void;
				_recordSeedPluginSources(profileDir: string, seedDir: string): void;
			};
			proto._appendLog = () => undefined;
			proto._recordSeedPluginSources(dest, seed);
			const state = readPluginSourcesLedger(dest);
			assert.strictEqual(state.missingOrCorrupt, false);
			assert.strictEqual(state.ledger.plugins[A].source, 'bundled-seed', '种子自带的错误来源必须被校准');
			assert.strictEqual(state.ledger.plugins[A].version, '1.0.0');
			assert.strictEqual(state.ledger.plugins[B].source, 'bundled-seed');
			assert.strictEqual(state.ledger.plugins[B].version, '1.0.0');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('N-1 接线：keep 不收敛与 rebuild 两条整层同步链都带保护与恢复', () => {
		const body = fs.readFileSync(path.join(process.cwd(), SUPERVISOR), 'utf8')
			.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter(l => !/^\s*\/\//.test(l)).join('\n');
		const at = body.indexOf('private async _syncProfilePluginLayerFromSeed(');
		assert.ok(at > 0);
		const sync = body.slice(at, body.indexOf('private async _ensureProfile(', at));
		assert.match(sync, /protectPreservedPluginLayer\(/, '整层同步前必须快照应保留插件');
		assert.match(sync, /try \{[\s\S]*syncProfilePluginLayer\(seedDir, dir\)/, '同步必须在 try 内');
		assert.match(sync, /\} finally \{\s*await preservation\.restore\(\);/, '同步失败也必须恢复受保护状态');
		assert.match(sync, /_recordSeedPluginSources\(dir, seedDir, preservation\.names\)/, 'bundled-seed 记账必须排除应保留插件');
		assert.match(body, /if \(plan\.kind === 'rebuild'\) \{\s*await this\._syncProfilePluginLayerFromSeed\(/, 'rebuild 复用同一条带保护的同步链');
		assert.match(body, /归档状态收敛/, 'keep 分支不收敛走同一条链');
	});

	test('N-3 接线：init 的 createSharedProfile / copyProfileSeed 成功后都必须写初始账本', () => {
		const body = fs.readFileSync(path.join(process.cwd(), SUPERVISOR), 'utf8')
			.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter(l => !/^\s*\/\//.test(l)).join('\n');
		for (const anchor of ['await createSharedProfile(plan.seedDir, dir);', 'await copyProfileSeed(plan.seedDir, dir);']) {
			const at = body.indexOf(anchor);
			assert.ok(at > 0, '缺少 ' + anchor);
			assert.match(body.slice(at, at + 400), /_recordSeedPluginSources\(dir, plan\.seedDir\)/, anchor + ' 成功后必须登记初始账本');
		}
	});
});
