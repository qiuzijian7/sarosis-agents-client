/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * P1-1 插件安装来源账本守卫：
 *  ① 缺失/损坏 JSON ⇒ 空账本 + missingOrCorrupt（不抛错）；
 *  ② 序列化稳定、LF、无 BOM；withPluginSource 不可变；
 *  ③ marketplace / hot-patch 必须保留已装，bundled-seed / 未知来源按随包口径处理；
 *  ④ store 原子落盘 `<profile>/.vssaros/plugin-sources.json` 且合并写入不丢旧条目。
 */

import assert from 'assert';
import { promises as fs, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
	IDshPluginSourcesLedger,
	parsePluginSourcesLedger,
	serializePluginSourcesLedger,
	shouldPreserveNewerInstalled,
	withPluginSource,
} from '../../common/dshPluginSources.js';
import { computePluginContentHash } from '../../common/dshPluginContentHash.js';
import {
	pluginSourcesLedgerPath,
	readPluginSourcesLedger,
	recordMarketplacePluginInstall,
	recordPluginSources,
} from '../../electron-main/dshPluginSourcesStore.js';

suite('dsh plugin sources ledger (P1-1)', () => {
	test('缺失或损坏的账本 ⇒ 空账本 + missingOrCorrupt，不抛错', () => {
		for (const raw of [undefined, '', 'not json', '[]', '{"schemaVersion":2,"plugins":{}}', '{"schemaVersion":1,"plugins":[]}']) {
			const parsed = parsePluginSourcesLedger(raw);
			assert.strictEqual(parsed.missingOrCorrupt, true, `raw=${String(raw)}`);
			assert.deepStrictEqual(parsed.ledger.plugins, {});
		}
	});

	test('序列化稳定、仅 LF、无 BOM；parse 往返一致', () => {
		const ledger: IDshPluginSourcesLedger = {
			schemaVersion: 1,
			plugins: {
				'@vssaros/dsh-memory': { source: 'bundled-seed', version: '0.3.83', contentHash: 'abc123', updatedAt: '2026-12-25T00:00:00.000Z' },
				'@vssaros/dsh-kb': { source: 'hot-patch', version: '0.5.38', updatedAt: '2026-12-25T00:00:01.000Z' },
			},
		};
		const text = serializePluginSourcesLedger(ledger);
		assert.ok(!text.startsWith('\uFEFF'), '不能带 BOM');
		assert.ok(!text.includes('\r'), '只能用 LF');
		assert.ok(text.endsWith('\n'));
		assert.ok(text.indexOf('@vssaros/dsh-kb') < text.indexOf('@vssaros/dsh-memory'), '键按字典序稳定输出');
		const parsed = parsePluginSourcesLedger(text);
		assert.strictEqual(parsed.missingOrCorrupt, false);
		assert.deepStrictEqual(parsed.ledger, ledger);
	});

	test('withPluginSource 返回新账本、不修改入参', () => {
		const base: IDshPluginSourcesLedger = { schemaVersion: 1, plugins: {} };
		const next = withPluginSource(base, '@vssaros/dsh-memory', {
			source: 'marketplace', version: '0.4.0', updatedAt: '2026-12-25T00:00:00.000Z',
		});
		assert.strictEqual(Object.keys(base.plugins).length, 0);
		assert.strictEqual(next.plugins['@vssaros/dsh-memory'].source, 'marketplace');
		assert.notStrictEqual(next, base);
	});

	test('parse 兼容带 UTF-8 BOM 的账本（L-3）', () => {
		const raw = serializePluginSourcesLedger({
			schemaVersion: 1,
			plugins: { '@vssaros/dsh-kb': { source: 'marketplace', version: '0.5.0', updatedAt: '2026-12-25T00:00:00.000Z' } },
		});
		const parsed = parsePluginSourcesLedger('\uFEFF' + raw);
		assert.strictEqual(parsed.missingOrCorrupt, false);
		assert.strictEqual(parsed.ledger.plugins['@vssaros/dsh-kb'].source, 'marketplace');
	});

	test('shouldPreserveNewerInstalled：版本比较与缺失自愈（B-1）', () => {
		const ledger: IDshPluginSourcesLedger = {
			schemaVersion: 1,
			plugins: {
				'marketplace-eq': { source: 'marketplace', version: '2.0.0', updatedAt: '2026-12-25T00:00:00.000Z' },
				'patch-eq': { source: 'hot-patch', version: '2.0.0', updatedAt: '2026-12-25T00:00:00.000Z' },
				'patch-older': { source: 'hot-patch', version: '1.0.1', updatedAt: '2026-12-25T00:00:00.000Z' },
				'from-seed': { source: 'bundled-seed', version: '2.2.0', updatedAt: '2026-12-25T00:00:00.000Z' },
			},
		};
		// installed === bundled：marketplace / hot-patch 保留
		for (const name of ['marketplace-eq', 'patch-eq']) {
			const decision = shouldPreserveNewerInstalled(name, ledger, false, '2.0.0', '2.0.0');
			assert.strictEqual(decision.preserve, true, name);
		}
		// installed > bundled：保留
		const newer = shouldPreserveNewerInstalled('marketplace-eq', ledger, false, '2.6.0', '2.0.0');
		assert.strictEqual(newer.preserve, true);
		// !installedVersion：必须不保留，允许随包自愈
		for (const source of ['marketplace-eq', 'patch-eq']) {
			const missing = shouldPreserveNewerInstalled(source, ledger, false, undefined, '2.0.0');
			assert.strictEqual(missing.preserve, false, `${source} 缺失必须放行自愈`);
			assert.match(missing.reason, /缺失/);
		}
		// bundled > installed：必须不保留，允许整包升级
		const upgrade = shouldPreserveNewerInstalled('patch-older', ledger, false, '1.0.1', '2.0.0');
		assert.strictEqual(upgrade.preserve, false);
		assert.strictEqual(upgrade.source, 'hot-patch');
		assert.match(upgrade.reason, /随包版本 2\.0\.0 高于已装 1\.0\.1/);
		// bundled-seed 永远不保留
		const seed = shouldPreserveNewerInstalled('from-seed', ledger, false, '2.2.0', '2.2.0');
		assert.strictEqual(seed.preserve, false);
		assert.strictEqual(seed.source, 'bundled-seed');
		assert.match(seed.reason, /bundled-seed/);
		// 未知来源 / 损坏账本：不保留
		const unknown = shouldPreserveNewerInstalled('missing', ledger, false, '1.0.0', '1.0.0');
		assert.strictEqual(unknown.preserve, false);
		const corrupt = shouldPreserveNewerInstalled('missing', undefined, true, '1.0.0', '1.0.0');
		assert.strictEqual(corrupt.preserve, false);
		assert.match(corrupt.reason, /缺失或损坏/);
	});

	test('市场安装通道（InstallPluginSpec / InstallMarketplaceWorkbench / InstallDshPlugin）均接入 marketplace 账本（H-2）', () => {
		const channel = readFileSync(join(process.cwd(), 'src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts'), 'utf8');
		const calls = channel.match(/this\._recordMarketplacePluginInstalled\(/g) ?? [];
		assert.ok(calls.length >= 3, `expected >=3 marketplace ledger writes in channel, got ${calls.length}`);
		assert.ok(channel.includes('recordMarketplacePluginInstall('), 'channel 必须调用 store 的 marketplace 记账入口');
	});

	test('recordMarketplacePluginInstall 写入 source=marketplace 与全目录 contentHash（H-2）', async () => {
		const profile = await fs.mkdtemp(join(tmpdir(), 'dsh-plugin-sources-market-'));
		try {
			const installed = join(profile, 'node_modules', '@vssaros', 'dsh-kb');
			await fs.mkdir(join(installed, 'lib'), { recursive: true });
			await fs.writeFile(join(installed, 'package.json'), JSON.stringify({ name: '@vssaros/dsh-kb', version: '0.5.0' }));
			await fs.writeFile(join(installed, 'lib', 'index.js'), 'export const installed = "marketplace";\n');
			const expectedHash = computePluginContentHash(installed);
			recordMarketplacePluginInstall(profile, '@vssaros/dsh-kb');
			const state = readPluginSourcesLedger(profile);
			assert.strictEqual(state.missingOrCorrupt, false);
			const entry = state.ledger.plugins['@vssaros/dsh-kb'];
			assert.strictEqual(entry.source, 'marketplace');
			assert.strictEqual(entry.version, '0.5.0');
			assert.strictEqual(entry.contentHash, expectedHash);
		} finally {
			await fs.rm(profile, { recursive: true, force: true });
		}
	});

	test('store：原子落盘 <profile>/.vssaros/plugin-sources.json，合并写入且 LF/无 BOM', async () => {
		const profile = await fs.mkdtemp(join(tmpdir(), 'dsh-plugin-sources-'));
		try {
			assert.strictEqual(pluginSourcesLedgerPath(profile), join(profile, '.vssaros', 'plugin-sources.json'));
			assert.strictEqual(readPluginSourcesLedger(profile).missingOrCorrupt, true);
			recordPluginSources(profile, {
				'@vssaros/dsh-memory': { source: 'hot-patch', version: '0.4.0', contentHash: 'h1', updatedAt: '2026-12-25T00:00:00.000Z' },
			});
			recordPluginSources(profile, {
				'@vssaros/dsh-kb': { source: 'marketplace', version: '0.5.0', updatedAt: '2026-12-25T00:00:01.000Z' },
			});
			const raw = readFileSync(pluginSourcesLedgerPath(profile), 'utf8');
			assert.ok(!raw.startsWith('\uFEFF'));
			assert.ok(!raw.includes('\r'));
			const state = readPluginSourcesLedger(profile);
			assert.strictEqual(state.missingOrCorrupt, false);
			assert.strictEqual(state.ledger.plugins['@vssaros/dsh-memory'].source, 'hot-patch');
			assert.strictEqual(state.ledger.plugins['@vssaros/dsh-kb'].source, 'marketplace');
			// M-1：连续快速写入不碰撞、不丢更新、不留 .tmp-* 垃圾
			for (let i = 0; i < 12; i++) {
				recordPluginSources(profile, {
					[`@vssaros/dsh-temp-${i}`]: { source: 'marketplace', version: `1.0.${i}`, updatedAt: '2026-12-25T00:00:02.000Z' },
				});
			}
			const afterLoop = readPluginSourcesLedger(profile);
			assert.strictEqual(afterLoop.missingOrCorrupt, false);
			assert.strictEqual(afterLoop.ledger.plugins['@vssaros/dsh-memory'].source, 'hot-patch');
			for (let i = 0; i < 12; i++) {
				assert.strictEqual(afterLoop.ledger.plugins[`@vssaros/dsh-temp-${i}`].version, `1.0.${i}`);
			}
			const leftovers = (await fs.readdir(join(profile, '.vssaros'))).filter(name => name.includes('.tmp-'));
			assert.deepStrictEqual(leftovers, [], '临时文件必须在 rename 成功/失败后清理');
		} finally {
			await fs.rm(profile, { recursive: true, force: true });
		}
	});
});
