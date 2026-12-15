/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 「单版本 bundled + 用户数据永不覆盖 / 插件层随版本同步」守卫（2026-11-09 / 11-12 修订）。
 *
 * 产品口径：dsh 版本由 `dsh-compat.json` 的 `bundled` 在构建期 pin 死，版本升级 = 应用发版；
 * **应用升级不替换 workspace / session / model 配置等用户数据**。
 *
 * ★★ 2026-11-12 修订（真机 `2.2.26237` / dsh `0.2.2-rc.2` 的「控制桥不可用」）：
 *   11-09 曾把口径收紧成「profile 已存在就原样返回、一个字节都不改」，但 bundled 从
 *   `0.2.1-rc.2` 升级后，dev 的旧 profile 里 `cordis.patch.yml` / `package.json` 仍指向
 *   `@deepseek-ai/dsh-web-app@0.2.1-rc.2` ⇒ 被判 incompatible 而禁用 ⇒ `webStartup` 缺失
 *   ⇒ Host `code 1`。打包版新机器首启用同版本种子不会踩，只有复用旧 profile 会踩。
 *   ⇒ 现在：**用户数据永不覆盖，但随包插件层（种子顶层条目）必须随 bundled 版本同步**。
 *
 * 运行：node src/vs/sessions/contrib/dshHarness/test/common/run-all-common-tests.mjs dshProfileRuntimeSync
 */

import assert from 'assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { DSH_BROWSER_PLUGIN_NAME, DSH_DEFAULT_PROFILE, DSH_IMAGES_GEN_PLUGIN_NAME } from '../../common/dshHarness.js';
import { DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES, DSH_OFFICIAL_SESSION_SEARCH_BUNDLE, parseProfileBundles, setBundleEnabled } from '../../common/dshPluginActivation.js';
import { DshHostSupervisor } from '../../electron-main/dshHostSupervisor.js';
import { DshRuntimeManager } from '../../electron-main/dshRuntimeManager.js';

import {
	copyProfileSeed, detectBundledLockDrift, planProfileRuntimeSync, PROFILE_RUNTIME_MARKER_REL, profileSeedDirFor,
	readProfileRuntimeVersion, syncProfilePluginLayer, writeProfileRuntimeMarker,
} from '../../electron-main/dshProfileRuntimeSync.js';

const SUPERVISOR = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts';
const MANAGER = 'src/vs/sessions/contrib/dshHarness/electron-main/dshRuntimeManager.ts';
const CHANNEL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts';

function read(rel: string): string {
	const abs = path.join(process.cwd(), rel);
	assert.ok(fs.existsSync(abs), 'source missing (cwd changed?): ' + abs);
	return fs.readFileSync(abs, 'utf8');
}

/** 源码断言必须基于**去掉注释**的代码：注释里会写出函数名/标记名，直接查文本会被骗成假绿。 */
function code(rel: string): string {
	return read(rel)
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.split(/\r?\n/)
		.filter(l => !/^\s*\/\//.test(l))
		.join('\n');
}

async function disposeStartupFixture(supervisor: DshHostSupervisor, root: string): Promise<void> {
	supervisor.dispose();
	// The supervisor writes diagnostics to runDir asynchronously, even after startup returns.
	await supervisor['_logWriteChain'];
	// Windows may still have delete-pending entries after the last handle is closed.
	await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

suite('dshHarness / 单版本 bundled + 插件层版本同步', () => {

	// ── ① 首启种子复制 ────────────────────────────────────────────────────────
	test('1) ★ 种子复制必须解引用 symlink（Windows 非管理员下裸 fsp.cp 会 EPERM ⇒ 首启崩溃）', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-seed-links-'));
		const src = path.join(root, 'seed');
		const dest = path.join(root, 'dest');
		try {
			fs.mkdirSync(path.join(src, 'real'), { recursive: true });
			fs.writeFileSync(path.join(src, 'real', 'a.txt'), 'FROM-REAL');
			fs.writeFileSync(path.join(src, 'package.json'), '{}');
			fs.symlinkSync(path.join(src, 'real'), path.join(src, 'link'), 'junction');
			await copyProfileSeed(src, dest);
			const linked = fs.lstatSync(path.join(dest, 'link'));
			assert.ok(linked.isDirectory() && !linked.isSymbolicLink(), '★ 链接必须被解引用成真实目录');
			assert.strictEqual(fs.readFileSync(path.join(dest, 'link', 'a.txt'), 'utf8'), 'FROM-REAL', '内容要真的复制过来');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
		const mod = code('src/vs/sessions/contrib/dshHarness/electron-main/dshProfileRuntimeSync.ts');
		assert.match(mod, /dereference: true/, 'copyProfileSeed 必须显式 dereference: true');
	});

	for (const manifest of [undefined, '{ broken json', 'null', '[]']) {
		test(`种子缺失或无效 manifest 不得落位：${manifest ?? '(缺失)'}`, async () => {
			const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-seed-invalid-'));
			try {
				const seed = path.join(root, 'seed'), dest = path.join(root, 'dest');
				fs.mkdirSync(seed);
				fs.writeFileSync(path.join(seed, 'copied.txt'), 'PARTIAL');
				if (manifest !== undefined) {
					fs.writeFileSync(path.join(seed, 'package.json'), manifest);
				}
				await assert.rejects(() => copyProfileSeed(seed, dest));
				assert.deepStrictEqual(fs.readdirSync(root), ['seed'], '不得留下可被 init/stamp 误认的目标或临时目录');
			} finally {
				fs.rmSync(root, { recursive: true, force: true });
			}
		});
	}

	test('种子复制不得合并或覆盖已有目标（包括空目录）', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-seed-existing-'));
		try {
			const seed = path.join(root, 'seed');
			fs.mkdirSync(seed);
			fs.writeFileSync(path.join(seed, 'package.json'), '{}');
			for (const name of ['empty', 'existing']) {
				const dest = path.join(root, name);
				fs.mkdirSync(dest);
				if (name === 'existing') {
					fs.writeFileSync(path.join(dest, 'package.json'), '{"user":true}');
				}
				await assert.rejects(() => copyProfileSeed(seed, dest));
				assert.deepStrictEqual(fs.readdirSync(dest), name === 'empty' ? [] : ['package.json']);
				if (name === 'existing') {
					assert.strictEqual(fs.readFileSync(path.join(dest, 'package.json'), 'utf8'), '{"user":true}');
				}
			}
			assert.deepStrictEqual(fs.readdirSync(root).sort(), ['empty', 'existing', 'seed']);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('并发复制只有一个原子落位，失败调用不得清理获胜者', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-seed-race-'));
		try {
			const seed = path.join(root, 'seed'), dest = path.join(root, 'dest');
			fs.mkdirSync(seed);
			fs.writeFileSync(path.join(seed, 'package.json'), '{}');
			fs.writeFileSync(path.join(seed, 'ready.txt'), 'COMPLETE');
			const results = await Promise.allSettled(Array.from({ length: 8 }, () => copyProfileSeed(seed, dest)));
			assert.strictEqual(results.filter(r => r.status === 'fulfilled').length, 1);
			assert.strictEqual(fs.readFileSync(path.join(dest, 'ready.txt'), 'utf8'), 'COMPLETE');
			assert.deepStrictEqual(fs.readdirSync(root).sort(), ['dest', 'seed']);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('种子校验失败时必须原样保留 profile，不产生备份/半成品', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-seed-rollback-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(seed);
			fs.writeFileSync(path.join(seed, 'package.json'), '{ broken json');
			fs.mkdirSync(profile);
			fs.writeFileSync(path.join(profile, 'keep.txt'), 'USER-DATA');
			await assert.rejects(() => syncProfilePluginLayer(seed, profile));
			assert.strictEqual(fs.readFileSync(path.join(profile, 'keep.txt'), 'utf8'), 'USER-DATA');
			assert.strictEqual(fs.existsSync(path.join(profile, 'package.json')), false, '坏种子不许写 profile');
			assert.deepStrictEqual(fs.readdirSync(root).sort(), ['profile', 'seed']);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('2) 种子按版本找：只有版本匹配且 package.json 存在才返回', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-runtime-seed-'));
		try {
			const seed = path.join(root, 'dsh-runtime', '0.2.1-rc.2', 'profile-seed', 'profiles', 'vssaros');
			fs.mkdirSync(seed, { recursive: true });
			fs.writeFileSync(path.join(seed, 'package.json'), '{}');
			const marker = path.join(seed, '..', '..', 'seed.json');
			assert.strictEqual(profileSeedDirFor(path.join(root, 'dsh-runtime'), '0.2.1-rc.2', 'vssaros'), undefined, '构建期间已写下清单但尚未发布完成标记');
			fs.writeFileSync(marker, '{');
			assert.strictEqual(profileSeedDirFor(path.join(root, 'dsh-runtime'), '0.2.1-rc.2', 'vssaros'), undefined, '写到一半的完成标记不可用');
			fs.writeFileSync(marker, JSON.stringify({ dsh: '0.2.1-rc.2' }));
			assert.strictEqual(profileSeedDirFor(path.join(root, 'dsh-runtime'), '0.2.1-rc.2', 'vssaros'), seed,
				'runtimeRoot 本身就是 dsh-runtime 目录，不许再拼一层');
			assert.strictEqual(profileSeedDirFor(path.join(root, 'dsh-runtime'), '0.2.1-alpha.3', 'vssaros'), undefined,
				'版本不匹配 ⇒ 绝不拿别的版本的种子');
			assert.strictEqual(profileSeedDirFor(undefined, '0.2.1-rc.2', 'vssaros'), undefined);
			fs.rmSync(path.join(seed, 'package.json'));
			assert.strictEqual(profileSeedDirFor(path.join(root, 'dsh-runtime'), '0.2.1-rc.2', 'vssaros'), undefined,
				'半成品种子不可用');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	// ── ② 用户数据永不覆盖 / 插件层随版本同步 ────────────────────────────────
	test('3) ★ planProfileRuntimeSync 的五种判定（含「无种子绝不重建」「无 marker 只 stamp」）', () => {
		const seed = '/seed/0.2.2-rc.2';
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: false, dshVersion: '0.2.2-rc.2', seedDir: seed }),
			{ kind: 'init', seedDir: seed }, '首次创建走种子');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: false, dshVersion: '0.2.2-rc.2' }),
			{ kind: 'init' }, '没种子就退回模板初始化');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2' }),
			{ kind: 'stamp' }, '★ 老 profile 无 marker：只登记，绝不动文件');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2', markerVersion: '0.2.2-rc.2' }),
			{ kind: 'keep' }, '同版本直接返回');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2', markerVersion: '0.2.1-rc.2', seedDir: seed }),
			{ kind: 'rebuild', seedDir: seed, from: '0.2.1-rc.2' }, '版本变了且有种子 ⇒ 同步插件层');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2', markerVersion: '0.2.1-rc.2' }),
			{ kind: 'warn-no-seed', from: '0.2.1-rc.2' }, '★ 没同版本种子时绝不重建（清空 profile ✗）');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2', markerVersion: '0.2.2-rc.2', seedDir: seed, seedFingerprint: 'new', markerSeedFingerprint: 'old' }),
			{ kind: 'rebuild', seedDir: seed, from: '0.2.2-rc.2' }, '★ 同 runtime 版本但随包归档指纹变了 ⇒ 轻量 rebuild');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2', markerVersion: '0.2.2-rc.2', seedDir: seed, seedFingerprint: 'same', markerSeedFingerprint: 'same' }),
			{ kind: 'keep' }, '指纹一致保持 keep');
		assert.deepStrictEqual(planProfileRuntimeSync({ profileExists: true, dshVersion: '0.2.2-rc.2', markerVersion: '0.2.2-rc.2', seedDir: seed, seedFingerprint: 'new' }),
			{ kind: 'keep' }, '老 marker 无指纹时不改变既有行为');
	});

	test('4) ★ marker 读写：老 profile / 坏标记都当成「没登记」', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-marker-'));
		try {
			assert.strictEqual(readProfileRuntimeVersion(root), undefined, '没有 marker ⇒ undefined');
			await writeProfileRuntimeMarker(root, '0.2.2-rc.2');
			assert.strictEqual(readProfileRuntimeVersion(root), '0.2.2-rc.2');
			const f = path.join(root, PROFILE_RUNTIME_MARKER_REL);
			assert.ok(fs.existsSync(f), 'marker 落在 .vssaros/ 下');
			fs.writeFileSync(f, '{ broken json');
			assert.strictEqual(readProfileRuntimeVersion(root), undefined, '坏标记不许抛，也不许误判成需要重建');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('5) ★ syncProfilePluginLayer：就地覆盖插件层，用户数据原样保留且不 rename 目录', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(path.join(seed, 'node_modules'), { recursive: true });
			fs.writeFileSync(path.join(seed, 'package.json'), '{"deps":"NEW"}');
			fs.writeFileSync(path.join(seed, 'node_modules', 'new.txt'), 'NEW-LAYER');
			fs.mkdirSync(profile, { recursive: true });
			fs.writeFileSync(path.join(profile, 'package.json'), '{"deps":"OLD"}');
			fs.writeFileSync(path.join(profile, 'my-session.json'), 'USER-DATA');
			fs.mkdirSync(path.join(profile, 'user-custom'), { recursive: true });
			fs.writeFileSync(path.join(profile, 'user-custom', 'a.txt'), 'KEEP-ME');

			const r = await syncProfilePluginLayer(seed, profile);
			assert.deepStrictEqual(r.restoredUserData.sort(), ['my-session.json', 'user-custom']);
			assert.strictEqual(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'), '{"deps":"NEW"}', '插件层已换');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'node_modules', 'new.txt'), 'utf8'), 'NEW-LAYER');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'my-session.json'), 'utf8'), 'USER-DATA', '★ 用户数据不许丢');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'user-custom', 'a.txt'), 'utf8'), 'KEEP-ME');
			assert.deepStrictEqual(fs.readdirSync(root).sort(), ['profile', 'seed'], '★ 不再生成 .bak-runtime 目录');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('runtime 换版对账保留官方 CUA 开关，不采纳种子的旧 bundle 或默认值', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-cua-'));
		try {
			const official = '@deepseek-ai/dsh-cua-bundle';
			const legacy = '@vssaros/dsh-computer';
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(seed);
			fs.mkdirSync(profile);
			const manifest = (bundles: string[]) => ({ dsh: { profile: { bundles } } });
			const current = { ...manifest(['old-base', official]), vssaros: { officialComputerUseDefaultApplied: true } };
			const profileManifest = path.join(profile, 'package.json');
			const seedManifest = path.join(seed, 'package.json');
			for (const enabled of [false, true]) {
				for (const seedBundles of [['new-base'], ['new-base', official, legacy]]) {
					const live = setBundleEnabled(current, official, enabled).packageJson;
					fs.writeFileSync(profileManifest, JSON.stringify(live));
					fs.writeFileSync(seedManifest, JSON.stringify(manifest(seedBundles)));
					await syncProfilePluginLayer(seed, profile);
					const upgraded = JSON.parse(fs.readFileSync(profileManifest, 'utf8'));
					assert.deepStrictEqual(parseProfileBundles(upgraded), enabled ? ['new-base', official] : ['new-base']);
					assert.strictEqual(upgraded.vssaros?.officialComputerUseDefaultApplied, true);
					assert.deepStrictEqual(parseProfileBundles(JSON.parse(fs.readFileSync(seedManifest, 'utf8'))), seedBundles);
				}
			}
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('6) ★ _ensureProfile 必须走 plan（不许退回「存在即 return」）', () => {
		const src = code(SUPERVISOR);
		const at = src.indexOf('private async _ensureProfile(');
		assert.ok(at > 0, '找不到 _ensureProfile');
		const next = src.indexOf('private async ', at + 30);
		const body = src.slice(at, next > 0 ? next : at + 7000);
		assert.match(body, /planProfileRuntimeSync\(\{/, '必须按版本判定，而不是看目录在不在');
		assert.match(body, /readProfileRuntimeVersion\(dir\)/, '必须读 marker');
		assert.match(body, /_syncProfilePluginLayerFromSeed\(/, '版本变化必须同步插件层');
		assert.match(body, /writeProfileRuntimeMarker\(/, 'init / stamp / rebuild 都要写 marker');
		assert.match(body, /plan\.kind === 'warn-no-seed'/, '没种子必须只警告');
		assert.ok(!/if \(existsSync\(manifest\)\) \{\s*\n\s*return;/.test(body),
			'★ 旧「存在即 return」不许回来（那正是 11-12 控制桥不可用的根因）');
	});

	test('runtime 换版保留创作插件的实际开关和独立默认标记', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-images-'));
		try {
			const images = 'vssaros-images-gen';
			const seed = path.join(root, 'seed');
			const profile = path.join(root, 'profile');
			fs.mkdirSync(seed);
			fs.mkdirSync(profile);
			const profileManifest = path.join(profile, 'package.json');
			const seedManifest = path.join(seed, 'package.json');
			for (const applied of [false, true]) {
				for (const enabled of [false, true]) {
					const live = {
						dsh: { profile: { bundles: enabled ? ['old-base', images] : ['old-base'] } },
						...(applied ? { vssaros: { imagesGenDefaultApplied: true } } : {}),
					};
					const seedJson = {
						dsh: { profile: { bundles: enabled ? ['new-base'] : ['new-base', images] } },
						vssaros: { imagesGenDefaultApplied: true, unrelated: 1 },
					};
					fs.writeFileSync(profileManifest, JSON.stringify(live));
					fs.writeFileSync(seedManifest, JSON.stringify(seedJson));
					await syncProfilePluginLayer(seed, profile);
					const upgraded = JSON.parse(fs.readFileSync(profileManifest, 'utf8'));
					assert.deepStrictEqual(parseProfileBundles(upgraded), enabled ? ['new-base', images] : ['new-base']);
					assert.strictEqual(upgraded.vssaros.imagesGenDefaultApplied, applied ? true : undefined);
					assert.strictEqual(upgraded.vssaros.unrelated, 1);
					assert.deepStrictEqual(JSON.parse(fs.readFileSync(seedManifest, 'utf8')), seedJson);
				}
			}
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('内置浏览器仅在受管配置第一次启动或升级时默认启用，换版后保留关闭', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-start-browser-'));
		const home = path.join(root, 'owned');
		const seed = path.join(root, 'seed');
		const name = DSH_BROWSER_PLUGIN_NAME;
		const supervisor = new DshHostSupervisor({
			runtime: new DshRuntimeManager(root, () => undefined), runDir: root,
			foundationPluginDir: undefined, bridgePluginDir: undefined, chatSurfacePluginDir: undefined,
			modulePluginDirs: [], defaultDshHome: home, instanceId: 'browser-default-test', log: () => undefined,
		});
		try {
			fs.mkdirSync(seed);
			const seeded = { dsh: { profile: { bundles: [DSH_OFFICIAL_SESSION_SEARCH_BUNDLE, name] } } };
			fs.writeFileSync(path.join(seed, 'package.json'), JSON.stringify(seeded));
			for (const scenario of ['fresh', 'upgrade', 'external'] as const) {
				const targetHome = scenario === 'external' ? path.join(root, 'external') : home;
				const dir = path.join(targetHome, 'profiles', DSH_DEFAULT_PROFILE);
				const manifest = path.join(dir, 'package.json');
				const dsh = { bin: path.join(root, 'runtime', 'bin.js'), version: '0.2.3-alpha.4', source: 'setting' } as const;
				const startup = () => supervisor['_ensureProfileBundles'](DSH_DEFAULT_PROFILE, dsh, { DSH_HOME: targetHome }, [[name, undefined, name]], dir);
				const readProfile = () => JSON.parse(fs.readFileSync(manifest, 'utf8'));
				fs.mkdirSync(dir, { recursive: true });
				const base = [DSH_OFFICIAL_SESSION_SEARCH_BUNDLE];
				fs.writeFileSync(manifest, JSON.stringify(scenario === 'fresh' ? { ...seeded, dsh: { profile: { bundles: base } } } : { dsh: { profile: { bundles: base } }, vssaros: { imagesGenDefaultApplied: true } }));
				await startup();
				assert.deepStrictEqual(parseProfileBundles(readProfile()), base);
				assert.strictEqual(readProfile().vssaros?.browserDefaultApplied, undefined);
				const installed = path.join(dir, 'node_modules', ...name.split('/'));
				fs.mkdirSync(installed, { recursive: true });
				fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name, version: '0.4.31', main: './index.js' }));
				fs.writeFileSync(path.join(installed, 'cordis.patch.yml'), '[]');
				fs.writeFileSync(path.join(installed, 'index.js'), 'export {};');
				await startup();
				const after = readProfile();
				const managed = scenario !== 'external';
				assert.strictEqual(parseProfileBundles(after).includes(name), managed);
				assert.strictEqual(after.vssaros?.browserDefaultApplied, managed ? true : undefined);
				if (managed) {
					fs.writeFileSync(manifest, JSON.stringify(setBundleEnabled(after, name, false).packageJson));
					await syncProfilePluginLayer(seed, dir);
					await startup();
					assert.deepStrictEqual(parseProfileBundles(readProfile()), base);
					assert.strictEqual(readProfile().vssaros.browserDefaultApplied, true);
				}
				// Leave the next scenario a clean installation fixture.
				fs.rmSync(installed, { recursive: true, force: true });
			}
		} finally {
			await disposeStartupFixture(supervisor, root);
		}
	});

	test('开发运行时仅给受管默认 profile 应用创作插件默认值，且不替换手装来源', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-start-images-'));
		const home = path.join(root, 'owned');
		const pluginRoot = path.join(root, 'dsh-plugins');
		const images = DSH_IMAGES_GEN_PLUGIN_NAME;
		const source = path.join(pluginRoot, images);
		const sourceManifest = { name: images, version: '0.2.0', main: './lib/index.js' };
		const supervisor = new DshHostSupervisor({
			runtime: new DshRuntimeManager(root, () => undefined),
			runDir: root,
			foundationPluginDir: undefined,
			bridgePluginDir: path.join(pluginRoot, 'vssaros-bridge'),
			chatSurfacePluginDir: undefined,
			modulePluginDirs: [],
			defaultDshHome: home,
			instanceId: 'creative-start-test',
			log: () => undefined,
		});
		try {
			fs.mkdirSync(source, { recursive: true });
			fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify(sourceManifest));
			for (const [dshHome, profile, enabled] of [
				[home, DSH_DEFAULT_PROFILE, true],
				[path.join(root, 'custom-home'), DSH_DEFAULT_PROFILE, false],
				[home, 'custom-profile', false],
			] as const) {
				const profileDir = path.join(dshHome, 'profiles', profile);
				const manifestPath = path.join(profileDir, 'package.json');
				const dsh = { bin: path.join(root, 'runtime', 'bin.js'), version: '0.2.3-alpha.4', source: 'setting' } as const;
				const env = { DSH_HOME: dshHome };
				const startup = () => supervisor['_ensureProfileBundles'](profile, dsh, env, [[images, source, images]], profileDir);
				const readProfile = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
				fs.mkdirSync(profileDir, { recursive: true });
				const initial = { dsh: { profile: { bundles: [DSH_OFFICIAL_SESSION_SEARCH_BUNDLE] } } };
				fs.writeFileSync(manifestPath, JSON.stringify(initial));
				assert.strictEqual(await supervisor['_managedImagesGenSource'](profile, env), enabled ? source : undefined);
				await startup();
				assert.deepStrictEqual(readProfile(), initial);

				const installed = path.join(profileDir, 'node_modules', images);
				fs.mkdirSync(path.join(installed, 'lib'), { recursive: true });
				fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify(sourceManifest));
				fs.writeFileSync(path.join(installed, 'cordis.patch.yml'), '[]');
				fs.writeFileSync(path.join(installed, 'lib', 'index.js'), 'export {};');
				const manual = { ...initial, dependencies: { [images]: '0.9.0' } };
				fs.writeFileSync(manifestPath, JSON.stringify(manual));
				assert.strictEqual(await supervisor['_managedImagesGenSource'](profile, env), undefined);
				await startup();
				const after = readProfile();
				assert.strictEqual(parseProfileBundles(after).includes(images), enabled);
				assert.strictEqual(after.vssaros?.imagesGenDefaultApplied, enabled ? true : undefined);
				assert.deepStrictEqual(after.dependencies, manual.dependencies);
				const disabled = setBundleEnabled(after, images, false).packageJson;
				fs.writeFileSync(manifestPath, JSON.stringify(disabled));
				await startup();
				assert.deepStrictEqual(readProfile(), disabled);
			}
		} finally {
			await disposeStartupFixture(supervisor, root);
		}
	});

	test('受管 profile 启动时一次性默认开启截图里的实验性插件；外部 profile 不动，用户关闭后保留', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-start-experimental-'));
		const home = path.join(root, 'owned');
		const binDir = path.join(root, 'runtime', 'node_modules', '@deepseek-ai', 'dsh', 'lib');
		fs.mkdirSync(binDir, { recursive: true });
		const dshBin = path.join(binDir, 'bin.js');
		fs.writeFileSync(dshBin, '');
		// 运行时随包的官方实验 bundle（resolveSiblingPackage 从 dsh.bin 推导兄弟目录）
		for (const name of DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES) {
			const dir = path.join(root, 'runtime', 'node_modules', '@deepseek-ai', name.replace('@deepseek-ai/', ''));
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '0.3.0-rc.1' }));
		}
		const supervisor = new DshHostSupervisor({
			runtime: new DshRuntimeManager(root, () => undefined), runDir: root,
			foundationPluginDir: undefined, bridgePluginDir: undefined, chatSurfacePluginDir: undefined,
			modulePluginDirs: [], defaultDshHome: home, instanceId: 'experimental-default-test', log: () => undefined,
		});
		try {
			for (const scenario of ['managed', 'external'] as const) {
				const targetHome = scenario === 'external' ? path.join(root, 'external') : home;
				const dir = path.join(targetHome, 'profiles', DSH_DEFAULT_PROFILE);
				const manifest = path.join(dir, 'package.json');
				const readProfile = () => JSON.parse(fs.readFileSync(manifest, 'utf8'));
				const dsh = { bin: dshBin, version: '0.3.0-rc.1', source: 'bundled' } as const;
				const startup = () => supervisor['_ensureProfileBundles'](DSH_DEFAULT_PROFILE, dsh, { DSH_HOME: targetHome }, [], dir);
				fs.mkdirSync(dir, { recursive: true });
				const base = [DSH_OFFICIAL_SESSION_SEARCH_BUNDLE];
				fs.writeFileSync(manifest, JSON.stringify({ dsh: { profile: { bundles: base } } }));
				await startup();
				const after = readProfile();
				const managed = scenario === 'managed';
				assert.deepStrictEqual(parseProfileBundles(after), managed ? [...base, ...DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES] : base);
				assert.strictEqual(after.vssaros?.officialExperimentalDefaultApplied, managed ? true : undefined);
				if (managed) {
					// 用户手动关闭任意一项后，重启/再次启动不得重新打开
					const off = setBundleEnabled(after, '@deepseek-ai/dsh-experimental-inspector-profile', false).packageJson;
					fs.writeFileSync(manifest, JSON.stringify(off));
					await startup();
					assert.deepStrictEqual(parseProfileBundles(readProfile()), [...base, ...DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES.filter(name => name !== '@deepseek-ai/dsh-experimental-inspector-profile')]);
					assert.strictEqual(readProfile().vssaros.officialExperimentalDefaultApplied, true);
				}
			}
		} finally {
			await disposeStartupFixture(supervisor, root);
		}
	});

	test('启动夹具在日志落盘后才删除临时目录', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-start-log-'));
		const supervisor = new DshHostSupervisor({
			runtime: new DshRuntimeManager(root, () => undefined), runDir: root,
			foundationPluginDir: undefined, bridgePluginDir: undefined, chatSurfacePluginDir: undefined,
			modulePluginDirs: [], defaultDshHome: root, instanceId: 'startup-log-test', log: () => undefined,
		});
		const releaseLogWrite = new DeferredPromise<void>();
		supervisor['_logWriteChain'] = releaseLogWrite.p;
		supervisor['_appendLog']('queued startup log');
		try {
			const cleanup = disposeStartupFixture(supervisor, root);
			try {
				assert.ok(fs.existsSync(root), 'fixture directory was removed while a log write was still queued');
			} finally {
				await releaseLogWrite.complete();
				await cleanup;
			}
			assert.ok(!fs.existsSync(root), 'fixture directory must be removed after the queued log write');
		} finally {
			await supervisor['_logWriteChain'];
			await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
		}
	});

	test('7) supervisor 仍不引用 state.json 指针语义（多版本机制没有复活）', () => {
		const src = code(SUPERVISOR);
		for (const banned of ['readState(', 'clearProfileRebuildPending(', 'profileRebuildPending', 'selectRuntimeVersion']) {
			assert.ok(!src.includes(banned), `supervisor 不该再有 ${banned}`);
		}
	});

	// ── ③ runtime 解析只认 bundled ───────────────────────────────────────────
	test('8) ★ manager 不再读写 state.json；resolveDsh 只走 setting / bundled', () => {
		const src = code(MANAGER);
		for (const banned of ['STATE_FILE', 'readState(', 'restoreState(', 'setCurrent(', 'listInstalled(', 'install(version', "source: 'global'", '_globalBin', 'distTags', '_selectBundled']) {
			assert.ok(!src.includes(banned), `manager 不该再有 ${banned}（managed 多版本已下线）`);
		}
		// ⚠ `IResolvedNode.source` 里仍有 'managed'（**托管 Node** 的来源，与 dsh 版本无关），
		//   不能拿它当 banned；要精确断言 `IResolvedDsh` 的 source 只允许 bundled + setting。
		assert.match(src, /readonly source: 'setting' \| 'bundled';/, 'IResolvedDsh 只认 bundled（+排障 setting）');
		assert.match(src, /_requireBundled\(\)/, '唯一版本必须由 bundled pin 严格校验');
		assert.match(src, /get bundledVersion\(\)/, 'bundledVersion 是唯一「当前版本」');
	});

	test('9) ★ 构建期硬门：dsh-compat.json 的 bundled + 单版本目录 + 种子同版本', () => {
		// 单版本模型下，构建期校验是**唯一的版本真源保障**：运行期只认 pin，
		// 包里多带一个版本 / 种子错版本都只能在出包前拦住。
		const src = code('build/saros/check-dsh-release.mjs');
		assert.match(src, /compat\?\.bundled/, '必须读 compat.bundled 作为唯一 pin');
		assert.match(src, /const extra = dirs\.filter\(v => v !== bundledRuntime\)/, '必须检查 dsh-runtime/ 里有没有多余版本目录');
		assert.match(src, /seedMarker/, '必须校验 profile-seed/seed.json 的版本');
		assert.match(src, /profile 种子不完整/, '必须校验每个 profile 的种子有 package.json');
		assert.match(src, /blocked/, 'bundled 不许同时被拉黑');
	});

	test('10) ★ 同步失败不得改名/清空 profile（Windows EPERM 回归）', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-fail-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			// 种子目录必须**存在**（否则 readdir 在复制之前就抛，测不到失败分支 ⇒ 假绿）
			fs.mkdirSync(seed, { recursive: true });
			fs.writeFileSync(path.join(seed, 'package.json'), '{}');
			fs.mkdirSync(profile, { recursive: true });
			fs.writeFileSync(path.join(profile, 'keep.txt'), 'OLD-PROFILE');
			await assert.rejects(() => syncProfilePluginLayer(seed, profile,
				async () => { throw new Error('copy failed'); }));
			assert.strictEqual(fs.readFileSync(path.join(profile, 'keep.txt'), 'utf8'), 'OLD-PROFILE', '★ 用户数据必须原样保留');
			assert.deepStrictEqual(fs.readdirSync(root).sort(), ['profile', 'seed'], '不许产生备份目录 / 半成品目录');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('复制部分成功后遇锁失败，旧 marker 保留；完整重试成功后才登记新版本', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-retry-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(path.join(seed, 'node_modules'), { recursive: true });
			fs.writeFileSync(path.join(seed, 'package.json'), '{"name":"new-profile"}');
			fs.writeFileSync(path.join(seed, 'node_modules', 'updated.js'), 'NEW');
			fs.mkdirSync(profile, { recursive: true });
			fs.writeFileSync(path.join(profile, 'package.json'), '{"name":"old-profile"}');
			fs.writeFileSync(path.join(profile, 'user.txt'), 'KEEP');
			await writeProfileRuntimeMarker(profile, '0.2.2-rc.2');
			const markerBefore = fs.readFileSync(path.join(profile, PROFILE_RUNTIME_MARKER_REL), 'utf8');
			const locked = Object.assign(new Error('persistent lock'), { code: 'EBUSY' });
			await assert.rejects(async () => {
				await syncProfilePluginLayer(seed, profile, async (from, to, isDirectory) => {
					if (!isDirectory) { throw locked; }
					await fs.promises.cp(from, to, { recursive: true });
				});
				await writeProfileRuntimeMarker(profile, '0.2.2-rc.5');
			}, error => error === locked);
			assert.strictEqual(fs.readFileSync(path.join(profile, 'node_modules', 'updated.js'), 'utf8'), 'NEW');
			assert.strictEqual(fs.readFileSync(path.join(profile, PROFILE_RUNTIME_MARKER_REL), 'utf8'), markerBefore);
			assert.strictEqual(planProfileRuntimeSync({
				profileExists: true, markerVersion: readProfileRuntimeVersion(profile), dshVersion: '0.2.2-rc.5', seedDir: seed,
			}).kind, 'rebuild', '半更新下次仍必须重试');
			await syncProfilePluginLayer(seed, profile);
			await writeProfileRuntimeMarker(profile, '0.2.2-rc.5');
			assert.strictEqual(readProfileRuntimeVersion(profile), '0.2.2-rc.5');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'), '{"name":"new-profile"}');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'user.txt'), 'utf8'), 'KEEP');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('升级摘除种子覆盖路径的旧core junction，不修改安装目录与用户额外文件', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-core-link-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile'), runtime = path.join(root, 'old-runtime');
			const relative = path.join('node_modules', '@deepseek-ai', 'dsh-core');
			fs.mkdirSync(path.join(seed, relative), { recursive: true });
			fs.mkdirSync(path.join(profile, 'node_modules', '@deepseek-ai'), { recursive: true });
			fs.mkdirSync(runtime);
			fs.writeFileSync(path.join(seed, 'package.json'), '{"name":"new-seed"}');
			fs.writeFileSync(path.join(seed, relative, 'index.js'), 'NEW CORE');
			fs.writeFileSync(path.join(runtime, 'index.js'), 'OLD INSTALLATION');
			fs.writeFileSync(path.join(profile, 'user.txt'), 'KEEP USER');
			fs.symlinkSync(runtime, path.join(profile, relative), 'junction');
			await syncProfilePluginLayer(seed, profile);
			assert.strictEqual(fs.lstatSync(path.join(profile, relative)).isSymbolicLink(), false);
			assert.strictEqual(fs.readFileSync(path.join(profile, relative, 'index.js'), 'utf8'), 'NEW CORE');
			assert.strictEqual(fs.readFileSync(path.join(runtime, 'index.js'), 'utf8'), 'OLD INSTALLATION');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'user.txt'), 'utf8'), 'KEEP USER');
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	test('同步期间源条目消失必须失败，旧marker不变', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-source-missing-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(seed); fs.mkdirSync(profile);
			fs.writeFileSync(path.join(seed, 'package.json'), '{"name":"seed"}');
			fs.writeFileSync(path.join(seed, '00-trigger.txt'), 'TRIGGER');
			fs.writeFileSync(path.join(seed, '01-required.txt'), 'REQUIRED');
			await writeProfileRuntimeMarker(profile, '0.2.2-rc.2');
			const before = fs.readFileSync(path.join(profile, PROFILE_RUNTIME_MARKER_REL), 'utf8');
			await assert.rejects(async () => {
				await syncProfilePluginLayer(seed, profile, async (from, to) => {
					await fs.promises.copyFile(from, to);
					if (path.basename(from) === '00-trigger.txt') { fs.unlinkSync(path.join(seed, '01-required.txt')); }
				});
				await writeProfileRuntimeMarker(profile, '0.2.2-rc.5');
			}, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
			assert.strictEqual(fs.readFileSync(path.join(profile, PROFILE_RUNTIME_MARKER_REL), 'utf8'), before);
		} finally { fs.rmSync(root, { recursive: true, force: true }); }
	});

	test('插件层普通文件与目录都用重试复制，marker 写入保持在成功同步之后', () => {
		const sync = code('src/vs/sessions/contrib/dshHarness/electron-main/dshProfileRuntimeSync.ts');
		const at = sync.indexOf('export async function syncProfilePluginLayer(');
		const end = sync.indexOf('export function profileSeedDirFor(', at);
		const layer = sync.slice(at, end);
		assert.match(layer, /await copyFileWithRetry\(from, to, \{ skipUnchanged: true, replaceLinkedTargets: true \}\)/);
		assert.match(layer, /await copyDirectoryConcurrently\(from, to, \{ dereference: true, skipUnchanged: true, replaceLinkedTargets: true \}\)/);
		assert.match(sync, /copyDirectoryConcurrently\(seedDir, destDir, \{ dereference: true \}\)/, '全新profile仍完整复制，不使用升级快路径');
		assert.doesNotMatch(layer, /await fsp\.copyFile\(from, to\)/);
		const supervisor = code(SUPERVISOR);
		const syncAt = supervisor.indexOf('private async _syncProfilePluginLayerFromSeed(');
		assert.ok(syncAt > 0, '整层同步必须是可复用方法');
		const body = supervisor.slice(syncAt, supervisor.indexOf('private async _ensureProfile(', syncAt));
		assert.match(body, /await syncProfilePluginLayer\(/);
		const copyAt = body.indexOf('await syncProfilePluginLayer(');
		const markerAt = body.indexOf('await writeProfileRuntimeMarker(');
		assert.ok(copyAt > 0 && markerAt > copyAt, 'marker 必须在同步成功之后写');
	});

	test('11) channel 不再有升级闸门 / 切版本 IPC；bundledRoot 必须在 dev 下向上回退', () => {
		const src = code(CHANNEL);
		for (const banned of ['DshUpgradeGate', 'SetCurrentRuntime', 'InstallRuntime', 'Command.Upgrade,', 'DiscoverUpdates', 'selectRuntimeVersion', 'listInstalled(', 'readState(', 'setCurrent(', '_upgrade(', '_discover(']) {
			assert.ok(!src.includes(banned), `channel 不该再有 ${banned}`);
		}
		const at = src.indexOf('const bundledRuntime = (() => {');
		assert.ok(at > 0, '找不到 bundledRuntime 的查找逻辑');
		const block = src.slice(at, at + 900);
		assert.match(block, /for \(let i = 0; i < 6; i\+\+\)/, 'dev 的 appPath 下没有 dsh-runtime ⇒ 必须逐级向上找到仓库根');
		assert.match(block, /existsSync\(join\(candidate, bundledPin, \.\.\.tail\)\)/, '只有 pin 版本 bin 真的存在才认');
	});

	test('12) ★ 无种子 / web 模板启动也必须登记随包源码依赖，避免定制 UI 被 pnpm 清掉', () => {
		// 这里读原文：该文件的注释里含 `/*` 片段，块注释剥离正则会吞掉后续代码造成假红。
		const src = read(SUPERVISOR);
		const syncAt = src.indexOf('private async _syncBundledPluginDirs(');
		const syncCallAt = src.indexOf('const result = await syncBundledPluginDirs(sources, profileDir', syncAt);
		const depsCallAt = src.indexOf('await this._writeBundledPluginDeps(profileDir, verifiedSources)', syncAt);
		assert.ok(syncAt > 0 && syncCallAt > syncAt && depsCallAt > syncCallAt, '成功落位并验收后才登记 dependencies，登记必须在返回/后续CLI之前');
		assert.match(src.slice(syncCallAt, depsCallAt), /result\.synced\.includes\(item\.name\)/, '失败包不能登记');

		const depsAt = src.indexOf('private async _writeBundledPluginDeps(');
		const depsEnd = src.indexOf('private _profileSeedDir(', depsAt);
		const deps = src.slice(depsAt, depsEnd > depsAt ? depsEnd : src.length);
		assert.match(deps, /isSharedProfile\(profileDir\)/, '共享 profile 不能写只读种子');
		assert.match(deps, /toFileSpec\(sourceDir\)/, '必须写入 file: 源码 spec');
		assert.match(deps, /json\.dependencies\[name\] = spec/, '必须登记到 dependencies');
		assert.match(deps, /await fsp\.rename\(tmp, pkgFile\)/, 'package.json 必须原子写');
	});

	test('13) ★ detectBundledLockDrift 只报随包白名单的 importer version 漂移', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lock-drift-'));
		try {
			const spec = 'file:D:/Program Files/VsSaros/resources/app/dsh-plugins/vssaros-chat-surface';
			fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: {
				'@vssaros/dsh-chat-surface': spec,
				'@deepseek-ai/dsh-web-app': 'file:.vssaros/plugins/deepseek-ai-dsh-web-app-0.2.2-rc.5.tgz',
			} }));
			fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), [
				"lockfileVersion: '9.0'",
				'importers:',
				'  .:',
				"      '@vssaros/dsh-chat-surface':",
				'        specifier: ' + spec,
				'        version: file:.vssaros/plugins/vssaros-dsh-chat-surface-0.2.475.tgz',
				"      '@deepseek-ai/dsh-web-app':",
				'        specifier: file:.vssaros/plugins/deepseek-ai-dsh-web-app-0.2.2-rc.5.tgz',
				'        version: file:.vssaros/plugins/deepseek-ai-dsh-web-app-0.2.1.tgz',
				'packages:',
				"  '@vssaros/dsh-chat-surface@file:.vssaros/plugins/vssaros-dsh-chat-surface-0.2.475.tgz':",
				"    version: '0.2.475'",
			].join('\n'));
			assert.deepStrictEqual(await detectBundledLockDrift(root), ['@vssaros/dsh-chat-surface']);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('14) ★ 无漂移 / 无 lock / 无 package.json 都返回空', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lock-clean-'));
		try {
			assert.deepStrictEqual(await detectBundledLockDrift(root), [], '新 profile 交给既有安装链');
			const spec = 'file:D:/Program Files/VsSaros/resources/app/dsh-plugins/vssaros-chat-surface';
			fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@vssaros/dsh-chat-surface': spec } }));
			assert.deepStrictEqual(await detectBundledLockDrift(root), [], '无 lock 交给既有安装链');
			fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), [
				'importers:', '  .:', "      '@vssaros/dsh-chat-surface':",
				'        specifier: ' + spec, '        version: ' + spec,
			].join('\n'));
			assert.deepStrictEqual(await detectBundledLockDrift(root), [], '已对齐时不得反复重算');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('15) ★ 启动插件计划之前必须检测漂移并重算 pnpm-lock', () => {
		const src = code(SUPERVISOR);
		const planAt = src.indexOf('_planPluginInstall(name, dir, label, profile, env');
		const detect = src.indexOf('await detectBundledLockDrift(');
		const refresh = src.indexOf('await this._refreshProfileLockfile(');
		assert.ok(planAt > 0, '找不到插件计划');
		assert.ok(detect > 0 && detect < planAt, '漂移检测必须在 _planPluginInstall 之前');
		assert.ok(refresh > detect && refresh < planAt, '重算必须紧跟检测且在插件计划之前');
		assert.match(src, /--lockfile-only/, '必须用 --lockfile-only（不装包）');
		assert.match(src, /--no-frozen-lockfile/, '漂移时必须允许重算');
	});

	test('16) ★ _refreshProfileLockfile 用随包 pnpm 且不装包', () => {
		const src = code(SUPERVISOR);
		const at = src.indexOf('private async _refreshProfileLockfile(');
		const end = src.indexOf('private async ', at + 40);
		const body = src.slice(at, end > at ? end : src.length);
		assert.match(body, /pnpm/, '必须用随包 pin 的 pnpm');
		assert.match(body, /--ignore-scripts/, '不得跑插件脚本');
		assert.match(body, /--dir/, '必须限定 profile 目录');
		assert.match(body, /_runDshChecked\(/, '复用既有 checked runner');
	});

	test('以同一份随包归档迁移 chat-surface，锁漂移也不可早退', () => {
		const src = read(SUPERVISOR);
		const start = src.indexOf("trace.mark('plugin-plan.begin')");
		const end = src.indexOf("trace.mark('profile-bundles.begin')", start);
		assert.ok(start > 0 && end > start);
		assert.match(src.slice(start, end), /await .*reconcileManagedChatSurface/, '在 Host 启动前对账受管归档');
		assert.match(src.slice(start, end), /if \(wants.length .*managedChatSurface/, '即使源码版本一致，归档漂移也必须进入 profile 写锁');
	});

	test('★ 同 runtime 版本换随包归档：种子指纹进入 marker/plan，keep 分支点名漂移', () => {
		const src = read(SUPERVISOR);
		const at = src.indexOf('private async _ensureProfile(');
		assert.ok(at > 0);
		const body = src.slice(at, at + 7000);
		assert.match(body, /readBundledArchiveReconcile\(/, '_ensureProfile 必须读种子归档清单');
		assert.match(body, /seedFingerprint: reconcile\.fingerprint/, '种子指纹必须进入 plan');
		assert.match(body, /markerSeedFingerprint/, 'profile marker 的指纹必须参与判定');
		assert.match(body, /bundledArchiveDriftText/, 'keep 分支也要点名归档漂移');
		assert.match(body, /bundledArchiveConverged/, 'keep 分支必须做状态收敛判定');
		assert.match(body, /_syncProfilePluginLayerFromSeed/, '不收敛必须走整层同步');
		assert.match(read(SUPERVISOR), /private async _syncProfilePluginLayerFromSeed\(/, '整层同步必须是可复用方法');
	});

	test('★ 升级同步插件层不得覆盖用户 cordis.patch.yml（自定义模型/供应商落在此文件）', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-user-patch-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(path.join(seed, 'node_modules'), { recursive: true });
			fs.mkdirSync(profile, { recursive: true });
			fs.writeFileSync(path.join(seed, 'package.json'), '{"deps":"NEW"}');
			fs.writeFileSync(path.join(seed, 'cordis.patch.yml'), '# template\n[]\n');
			const userPatch = [
				'- id: llm-pi-ai',
				'  name: "@deepseek-ai/dsh-llm-pi-ai"',
				'  config:',
				'    providers:',
				'      vssaros-switch:',
				'        api: openai-completions',
				'        baseURL: https://example.invalid/v1',
				'        models:',
				'          - id: claude-opus-5.5',
				'',
			].join('\n');
			fs.writeFileSync(path.join(profile, 'package.json'), '{"deps":"OLD"}');
			fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), userPatch);

			const r = await syncProfilePluginLayer(seed, profile);
			assert.strictEqual(fs.readFileSync(path.join(profile, 'cordis.patch.yml'), 'utf8'), userPatch, '用户自建的自定义模型供应商配置必须原样保留');
			assert.ok(r.restoredUserData.includes('cordis.patch.yml'), 'restoredUserData 应报告被保留的用户补丁文件');
			assert.strictEqual(fs.readFileSync(path.join(profile, 'package.json'), 'utf8'), '{"deps":"NEW"}', '其余插件层仍照常随版本更新');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('升级同步插件层时，仅含空模板的 cordis.patch.yml 可按种子刷新', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-layer-empty-patch-'));
		try {
			const seed = path.join(root, 'seed'), profile = path.join(root, 'profile');
			fs.mkdirSync(seed); fs.mkdirSync(profile);
			fs.writeFileSync(path.join(seed, 'package.json'), '{}');
			fs.writeFileSync(path.join(seed, 'cordis.patch.yml'), '# newer template\n[]\n');
			fs.writeFileSync(path.join(profile, 'package.json'), '{}');
			fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), '# old template\n[]\n');

			const r = await syncProfilePluginLayer(seed, profile);
			assert.strictEqual(fs.readFileSync(path.join(profile, 'cordis.patch.yml'), 'utf8'), '# newer template\n[]\n');
			assert.ok(!r.restoredUserData.includes('cordis.patch.yml'), '空模板不是用户数据');
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
