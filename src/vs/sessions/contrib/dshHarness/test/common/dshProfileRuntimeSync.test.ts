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
import { parseProfileBundles, setBundleEnabled } from '../../common/dshPluginActivation.js';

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
		assert.match(body, /syncProfilePluginLayer\(/, '版本变化必须同步插件层');
		assert.match(body, /writeProfileRuntimeMarker\(/, 'init / stamp / rebuild 都要写 marker');
		assert.match(body, /plan\.kind === 'warn-no-seed'/, '没种子必须只警告');
		assert.ok(!/if \(existsSync\(manifest\)\) \{\s*\n\s*return;/.test(body),
			'★ 旧「存在即 return」不许回来（那正是 11-12 控制桥不可用的根因）');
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
		const rebuildAt = supervisor.indexOf("plan.kind === 'rebuild'");
		const copyAt = supervisor.indexOf('await syncProfilePluginLayer(', rebuildAt);
		const markerAt = supervisor.indexOf('await writeProfileRuntimeMarker(', rebuildAt);
		assert.ok(rebuildAt > 0 && copyAt > rebuildAt && markerAt > copyAt);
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
});
