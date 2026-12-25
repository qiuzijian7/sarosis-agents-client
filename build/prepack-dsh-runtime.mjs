#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 构建期预装 dsh 运行时：把 `dsh-plugins/dsh-compat.json` 里 `bundled` 指定的版本
 * 安装到仓库根的 `dsh-runtime/<version>/`（npm install --prefix，与运行时托管安装同构），
 * 由 gulpfile.vscode.ts 的 dshRuntime 资源流原样打进安装包 `<appPath>/dsh-runtime/`。
 *
 * 效果：全新安装首启零下载——DshRuntimeManager.resolveDsh 的 bundled 档直接命中，
 * 不再依赖用户网络的 npm 源。缺失/损坏时运行时自动退回原有 npm 安装引导。
 *
 * 用法：node build/prepack-dsh-runtime.mjs [--force] [--incremental-seed]
 * 幂等：目标目录已有同版本 bin.js 时跳过安装（--force 重装）；裁剪与 profile 种子每次都会补跑
 * （各自幂等），保证旧产物升级清单/插件版本后不用重装运行时。
 *
 * --incremental-seed（插件级快包用）：只给「改了几个插件 + bump 补丁版本」的场景，尝试只重装
 * 变更的插件、跳过整树重建与 Host 冷启动；不适用时自动回退全量 buildProfileSeed。不带此参数
 * 时行为完全不变。实现见 build/saros/incremental-profile-seed.mjs。
 *
 * 注意：在 CodeBuddy IDE 里跑要净化 NODE_OPTIONS（注入的 safe-delete 会拦裁剪的批量删除）。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
// ★ 2026-11-07：裁剪清单抽成纯数据模块，prepack 与 check-dsh-release 共用同一份
//   （10-28 的守卫把"不许有 libreoffice 内核"硬编码，11-02 Office 路线把清单置空后守卫没跟上
//    ⇒ CI 全新构建会误报拦出包）。详见 build/saros/prune-list.mjs。
import { PRUNE_LIST, VIRTUAL_STORE_HEAVY_RE } from './saros/prune-list.mjs';
import { CHAT_SURFACE_SEED_PACKAGE, SEED_GENERATOR_REVISION, UNSCOPED_SEED_PLUGINS, archiveChatSurfaceSeedPlugin, archiveSeedPlugin, assertSeedComputerUsePolicy, assertSeedImagesGenInactive, computePluginContentHash, isRepoSeedPlugin, leaveSeedImagesGenInactive, matchesSeedPluginEntry, pluginEntryFingerprint, relativizeSeedPaths, validateChatSurfaceSeed } from './saros/seed-package.mjs';
import { patchPiAiUsage } from './saros/patch-pi-ai-usage.mjs';
import { patchDshProfileMoves } from './saros/patch-dsh-profile-moves.mjs';
import { patchDshMultiRootAcl } from './saros/patch-dsh-multi-root-acl.mjs';
import { patchDshSessionSurface } from './saros/patch-dsh-session-surface.mjs';
import { patchDshForgeGithub } from './saros/patch-dsh-forge-github.mjs';
import { patchDshFullAccessApproval } from './saros/patch-dsh-full-access-approval.mjs';
import { patchDshSkillMenu } from './saros/patch-dsh-skill-menu.mjs';
import { patchDshChatFileLinks } from './saros/patch-dsh-chat-file-links.mjs';
import { patchDshThinkingLabel } from './saros/patch-dsh-thinking-label.mjs';
import { patchDshModelEffort } from './saros/patch-dsh-model-effort.mjs';
import { patchDshSessionQueryStability } from './saros/patch-dsh-session-query-stability.mjs';
import { patchDshPluginTabs } from './saros/patch-dsh-plugin-tabs.mjs';
import { patchDshQueueReorder } from './saros/patch-dsh-queue-reorder.mjs';
import { assertOfficialExperimentalBundles, assertOfficialExperimentalNames } from './saros/official-experimental-bundles.mjs';
import { pruneOtherRuntimeVersions } from './saros/single-bundled-runtime.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const UNSCOPED_VENDORED = new Set(UNSCOPED_SEED_PLUGINS);
const manifestPath = join(root, 'dsh-plugins', 'dsh-compat.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const version = manifest.bundled;
if (!version) {
	console.log('[prepack-dsh] compat 清单没有 bundled 字段，跳过（安装包将不含内置运行时）');
	process.exit(0);
}
if (!manifest.versions?.some(v => v.version === version)) {
	console.error(`[prepack-dsh] bundled 版本 ${version} 不在清单 versions 里（未验证版本不许预装）`);
	process.exit(1);
}


const target = join(root, 'dsh-runtime', version);

// ★ 2026-12-14（Build #448）：升级 bundled 版本后，构建机复用的工作区仍留着上一版目录
//   （`dsh-runtime/` 被 .gitignore ⇒ git 检出不会清）。prepack 只管 target 那一版，
//   verify-staging 的单版本硬门就会报「还残留 0.2.3-alpha.4」并禁止出包。
//   ⇒ 在任何安装/种子分支之前先清掉非 bundled 的版本目录（幂等；删不掉时 removeTree
//   会挪成 *.deleting-<pid>，不符合版本正则，同样满足单版本模型）。
const staleRuntimeDirs = pruneOtherRuntimeVersions(join(root, 'dsh-runtime'), version, dir => removeTree(dir));
if (staleRuntimeDirs.length) {
	console.log(`[prepack-dsh] 单版本模型：已清掉旧运行时目录 ${staleRuntimeDirs.join(', ')}`);
}

/**
 * 首启**必装**的官方 bundle 清单（与 `dshHostSupervisor` 的伴生清单同源）。
 *
 * 2026-11-23（安装版首启太慢定位）：`@deepseek-ai/dsh-experimental-session-search` 是 2026-11-21
 * 方案 A 起必须显式装进 profile 的官方 bundle，但它一直没进这个清单 ⇒ 种子里没有 ⇒
 * 首启 `wants.length ≥ 1` ⇒ 共享只读 profile 立刻物化，shared 首启拿不到收益。
 * ⇒ 清单与「首启必装对账」共用同一份，漏一个都会在构建期报出来，而不是等用户首启再装。
 * 定义在主流程之前：`buildProfileSeed` 会被文件上方的主流程提前调用（TDZ 坑）。
 */
const OFFICIAL_BUNDLES = [
	'dsh-web-app',
	'dsh-experimental-session-search',
	'dsh-experimental-voice-input-bundle',
	'dsh-experimental-forge-bundle',
	'dsh-timeline',
	// 2026-12-14：截图里「实验性插件」开启的开发者工具、自动授权审查、持久终端、
	// 随对话更新的标题、Office 只读预览 —— 与 official-experimental-bundles.mjs 同源，
	// 装进种子并写进种子的 dsh.profile.bundles，安装版首次启动即默认开启。
	'dsh-experimental-inspector-profile',
	'dsh-experimental-auto-review',
	'dsh-experimental-terminal-bundle',
	'dsh-experimental-session-titles-bundle',
	'dsh-office-frame-forwarding-bundle',
	// ⚠ `dsh-experimental-schedule-bundle` 不属首启必装：2026-10-31 起已明确**不再安装**
	// （与自建 `vssaros-scheduler` 抢同一个 `schedule` 服务键），不能放进这张对账清单。
	'dsh-experimental-forge',
	'dsh-experimental-forge-github',
	'dsh-experimental-forge-session',
	'dsh-experimental-client-ui-forge',
	'dsh-experimental-worktree',
	'dsh-skill-office',
	'dsh-tool-workspace-dependencies',
	// 官方插件页的 `plugins.tab` 贡献者：缺它时 PluginManagerPage 的 `tabs.length > 0`
	// 不成立 ⇒ 连固定的「已安装」页签都不渲染（2026-12-11 dev 现场）。它随 runtime 分发，
	// 但官方把它列在 MORE_BUNDLES（默认不装）⇒ 由我们显式随包安装。
	'dsh-client-ui-connectors',
];

/** 构建期把「默认装配的官方实验 bundle」钉死，防止种子与发布产物漂移。 */
assertOfficialExperimentalNames(OFFICIAL_BUNDLES);
assertOfficialExperimentalBundles(OFFICIAL_BUNDLES.map(name => '@deepseek-ai/' + name));

/**
 * 随包安装的官方 **客户端 UI 包**（不是 bundle，也不在 profile 的 `dsh.profile.bundles` 里）。
 *
 * `@deepseek-ai/dsh-web-app/cordis.patch.yml` 会把它们逐个挂进 Loader；其中
 * `@deepseek-ai/dsh-client-ui-plugin-manager` 用 `settings.section` 注册设置页的
 * 「插件管理」页签（id=plugins, order=15）。它们由 npm 作为 web-app 的依赖装进
 * `<runtime>/node_modules`，**不由插件管理器单独安装**，所以一旦运行时目录被裁剪/污染，
 * 用户没有可点的「重新安装」入口：日志只剩 `ui-plugin-manager … failed to import`，设置页
 * 静默少一页（2026-12-11 dev 现场）。同版本的 profile 种子里有 pnpm 装出的完整副本，
 * 可作为离线、零网络的自愈来源 —— 这正是「随包安装」的落点。
 */
const REQUIRED_RUNTIME_CLIENT_PACKAGES = [
	'@deepseek-ai/dsh-client-ui-plugin-manager',
];

/** 判定一个 npm 包是否具备被 Node/Cordis 解析的最小形态。 */
function clientPackageFiles(packageDir) {
	const pkg = existsSync(join(packageDir, 'package.json'))
		? JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
		: undefined;
	const main = typeof pkg?.main === 'string' && pkg.main ? pkg.main : 'lib/index.js';
	const entry = join(packageDir, main.replace(/^\.\//, ''));
	return { pkg, entry, ok: !!pkg && existsSync(entry) };
}

/**
 * 从同版本的 profile 种子补齐运行时客户端包的缺失文件（只补、不覆盖、不删）。
 * 返回是否补过文件；没有种子或已经完整时是 no-op。
 */
function repairRuntimeClientPackages(runtimeDir, label = 'runtime') {
	const seedModules = join(runtimeDir, 'profile-seed', 'profiles', 'vssaros', 'node_modules');
	if (!existsSync(seedModules)) {
		return false;
	}
	let repaired = false;
	for (const name of REQUIRED_RUNTIME_CLIENT_PACKAGES) {
		const target = join(runtimeDir, 'node_modules', ...name.split('/'));
		const source = join(seedModules, ...name.split('/'));
		const before = clientPackageFiles(target);
		const seed = clientPackageFiles(source);
		if (before.ok && seed.ok) {
			continue;
		}
		if (!seed.ok) {
			console.log(`[prepack-dsh] ⚠ ${label}: 种子里的 ${name} 也不完整，无法自愈（缺 package.json 或 ${seed.pkg?.main ?? 'lib/index.js'}）`);
			continue;
		}
		mkdirSync(target, { recursive: true });
		let files = 0;
		const copyMissing = (from, to, rel = '') => {
			for (const entry of readdirSync(from, { withFileTypes: true })) {
				const src = join(from, entry.name);
				const dst = join(to, entry.name);
				const childRel = rel ? `${rel}/${entry.name}` : entry.name;
				if (entry.isDirectory()) {
					copyMissing(src, dst, childRel);
				} else if (!existsSync(dst)) {
					mkdirSync(dirname(dst), { recursive: true });
					// 只补缺失文件：目标已有的文件一律不动（保留构建期补丁/用户态）。
					writeFileSync(dst, readFileSync(src));
					files++;
				}
			}
		};
		copyMissing(source, target);
		const after = clientPackageFiles(target);
		if (!after.ok) {
			console.log(`[prepack-dsh] ⚠ ${label}: 补齐 ${files} 个文件后 ${name} 仍不可解析（${after.pkg?.main ?? 'lib/index.js'} 缺失）`);
			continue;
		}
		repaired = true;
		console.log(`[prepack-dsh] ${label}: 随包修复 ${name}（补 ${files} 个文件，来源 profile-seed）`);
	}
	return repaired;
}
const bin = join(target, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const force = process.argv.includes('--force');

/**
 * 建种子（**绝不让它拦住出包**）：`dsh plugin add` 是直接 spawn `pnpm`（运行时不自带，2026-10-16
 * CI 现场：`'pnpm' is not recognized` ⇒ 种子建不出来），而 seed 只是**首启加速项**：
 * 缺它 ⇒ 首启自己装 profile（慢 1-2 分钟，且有 pnpm 的机器才装得上）。运行时本体才是硬性要求，
 * 所以这里任何失败都只告警、不让 prepack 失败（对比：安装/版本不符是真失败，见上面 exit(1) ✓）。
 */
async function safeBuildProfileSeed(runtimeDir, dshBin, dshVersion) {
	// ⚠ `ensurePnpm()` 在 pin 不一致 / Node 版本不够时会抛（那是"绝不能建种子"的硬错误）。
	//   但 **prepack 不许崩**：2026-10-16 生产事故里 prepack 崩在 gulp 之前 ⇒ 打包链继续往下跑
	//   ⇒ 上传的是"上次残留的暂存目录"✗✗。⇒ 这里接住、大声报错、跳过种子，
	//   由 verify-staging 的种子硬门判这一包出不来（早于归档上传，安全）。
	let how;
	try {
		how = ensurePnpm();
	} catch (e) {
		console.error(`[prepack-dsh] ✗ pnpm 版本真源不可用：${String(e?.message ?? e)}`);
		console.error('[prepack-dsh]   ⇒ 本次不建 profile 种子；verify-staging 硬门会判这一包出不来（prepack 不崩，不会上传残留目录）');
		return;
	}
	if (!how) {
		console.log('[prepack-dsh] ⚠ 仓库里没有 pin 的 pnpm（node_modules/pnpm/bin/pnpm.mjs 缺失）⇒ **跳过** profile 种子。'
			+ '⚠ 2026-10-28 起种子是**硬门**（verify-staging 缺它就判出包失败）——'
			+ '所以这不是"可接受地降级"，而是"这一包出不来"。'
			+ '修法：先 `npm install`（根 package.json 的 devDependencies.pnpm 是精确版本），再重跑本脚本。');
		return;
	}
	console.log(`[prepack-dsh] pnpm OK（${how}；不读 PATH 上的版本）`);
	try {
		if (process.argv.includes('--incremental-seed')) {
			const { tryIncrementalSeed } = await import('./saros/incremental-profile-seed.mjs');
			const result = await tryIncrementalSeed({ root, runtimeDir, dshBin, dshVersion, pnpmShimDir: buildPnpmShimDir });
			if (result.ok) {
				patchDshForgeGithub(join(runtimeDir, 'profile-seed', 'profiles', 'vssaros'));
				patchDshQueueReorder(join(runtimeDir, 'profile-seed', 'profiles', 'vssaros'));
				scrubSeedSessions(join(runtimeDir, 'profile-seed'));
				console.log(result.changed.length
					? `[prepack-dsh] 增量 seed 完成（${result.changed.length} 个插件：${result.changed.join(', ')}），跳过整树重建与 Host 冷启动`
					: '[prepack-dsh] 增量 seed：插件版本无变化，跳过');
			} else {
				console.log(`[prepack-dsh] 增量 seed 不适用（${result.reason}）⇒ 回退全量重建`);
				await buildProfileSeed(runtimeDir, dshBin, dshVersion);
			}
		} else {
			await buildProfileSeed(runtimeDir, dshBin, dshVersion);
		}
	} catch (e) {
		const err = e;
		const first = String(err?.message ?? e).split('\n')[0];
		// ★ 2026-10-28：种子现在是**硬门**（verify-staging 缺它就判出包失败），所以失败必须能诊断。
		// 原写法只打第一行，而 `execFileSync` 的第一行是命令行，**真正原因在 stderr**（2026-10-28
		// CI 现场就只留下 `Command failed: … dsh plugin add file:…`，尾部的 pnpm 报错被吞了）。
		// ★ 2026-11-07：stderr 与 stdout **分开打**。之前把两者拼起来再 slice(-2000)，
		//   stdout 一多（pnpm 的 Progress 刷屏）就把 stderr 里的**真正错误**挤出窗口 ——
		//   CI/本地都只剩一句 `.../pnpm.log` 的尾巴，排查靠猜。
		const asText = (s) => typeof s === 'string' ? s : s ? String(s) : '';
		const errOut = asText(err?.stderr);
		const stdOut = asText(err?.stdout);
		console.log(`[prepack-dsh] ⚠ profile 种子构建失败：${first}`);
		console.log(`[prepack-dsh]   错误码=${err?.code ?? '?'} status=${err?.status ?? '?'} stderr=${errOut.length}B stdout=${stdOut.length}B`);
		if (errOut.trim()) {
			console.log(`[prepack-dsh]   stderr（末尾 3000 字符）：\n${errOut.slice(-3000)}`);
		}
		if (stdOut.trim()) {
			console.log(`[prepack-dsh]   stdout（末尾 1200 字符）：\n${stdOut.slice(-1200)}`);
		}
		if (!errOut.trim() && !stdOut.trim()) {
			console.log(`[prepack-dsh]   （没有 stderr/stdout；完整 message 末尾 1500 字符）\n${String(err?.message ?? '').slice(-1500)}`);
		}
		// ★ 2026-10-28：dsh 的**启动诊断**在 `<seed>/logs/startup-*.log` —— 那是唯一说清"为什么退出"
		//   的地方；而下面要把半成品种子整个删掉 ⇒ 先读出来打出来、再把日志目录拷到 runtime 下留痕
		//   （CI 上失败时这台机器上的日志会被清掉，没有留痕就永远查不了）。
		try {
			const logsDir = join(runtimeDir, 'profile-seed', 'logs');
			if (existsSync(logsDir)) {
				const logs = readdirSync(logsDir).filter(f => f.startsWith('startup-') && f.endsWith('.log')).sort();
				if (logs.length) {
					console.log(`[prepack-dsh]   启动诊断（${logs[logs.length - 1]} 末尾 4000 字符）：\n${readFileSync(join(logsDir, logs[logs.length - 1]), 'utf8').slice(-4000)}`);
					const { cpSync, mkdirSync } = await import('node:fs');
					const dst = join(runtimeDir, 'seed-build-fail-logs');
					mkdirSync(dst, { recursive: true });
					cpSync(logsDir, dst, { recursive: true, force: true });
					console.log(`[prepack-dsh]   失败诊断已留痕：${dst}`);
				}
			}
		} catch { /* 留痕失败也不拦出包 */ }
		console.log('[prepack-dsh]   ⇒ 种子缺失：**本次出包会被 verify-staging 判失败**（2026-10-28 起种子是硬门）。'
			+ '修好上面的原因后重跑本脚本即可（运行时本体已就绪 ✓，重跑只补种子）。');
		// ★ 必须清掉半成品：宿主侧判"种子可用"只看 `profile-seed/profiles/<p>/package.json` 在不在
		//（`_profileSeedDir`）——而它就创建在建种子的早期 ⇒ 半成品会被当成好种子整目录拷进 DSH_HOME，
		// 用户拿到一个"缺依赖的 profile"（比没有种子更糟 ✗✗）。清掉 = 干净的"没种子"回退 ✓。
		removeTree(join(runtimeDir, 'profile-seed'));
		console.log('[prepack-dsh]   已清掉半成品种子（宁可没有，也不给一个装不起来的 profile）');
	}
	// 种子来自上游包安装/复制，可能覆盖运行时里已打的补丁；seed 成功后必须重新应用，否则新装/升级用户的首启 profile 仍缺设置入口。
	patchDshPluginTabs(runtimeDir);
}

/**
 * pnpm 版本的**唯一真源**：根 `package.json` 的 `devDependencies.pnpm`（精确版本，无 ^/~）。
 * `packageManager` 字段与它同值，由 `check-dsh-release.mjs` / `install-deps.ps1` 交叉校验。
 *
 * ★ 2026-11-07：跟随上游 dsh（`deepseek-ai/deepseek-harness` 的 `packageManager: pnpm@11.28.5`）。
 */
function pinnedPnpmVersion() {
	const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
	const v = pkg?.devDependencies?.pnpm;
	const pm = typeof pkg?.packageManager === 'string' ? pkg.packageManager.replace(/^pnpm@/, '').trim() : '';
	if (typeof v !== 'string' || !/^\d+\.\d+\.\d+/.test(v) || v !== pm) {
		throw new Error(`根 package.json 的 pnpm 版本真源不一致/不精确：devDependencies.pnpm=${v}, packageManager=${pm}`);
	}
	return v;
}

/** 构建期 pnpm shim 目录：`dsh plugin add` spawn 的是裸 `pnpm` ⇒ 用 PATH 前置注入。 */
let buildPnpmShimDir;

/**
 * 构建期 pnpm：**只用仓库 pin 的那一份**，不读 PATH / corepack / npm -g。
 *
 * 为什么改（2026-11-07 两次 CI 事故）：旧写法"PATH 上有就用、没有就装 latest"让构建机预装的
 * pnpm 决定种子怎么装 —— CI 从 10.18.0 漂到 12.18.0 后：
 *   ① pnpm 12 忽略 package.json 的 `pnpm.onlyBuiltDependencies` ⇒ ERR_PNPM_IGNORED_BUILDS ⇒ 种子建不出来；
 *   ② pnpm 12 默认 `.pnpm` 虚拟店 ⇒ 种子体积翻倍、裁剪/元数据修复全失效。
 * ⇒ 与产物内置的那份共用同一个源（`node_modules/pnpm`），构建机 / 本机 / 用户机器三处同版本。
 *
 * 返回给日志用的描述；找不到仓库自带的那份 ⇒ undefined（调用方提示先跑 npm install）。
 */
function ensurePnpm() {
	const pin = pinnedPnpmVersion();
	const pkgDir = join(root, 'node_modules', 'pnpm');
	const entry = join(pkgDir, 'bin', 'pnpm.mjs');
	if (!existsSync(entry) || !existsSync(join(pkgDir, 'dist', 'pnpm.mjs'))) {
		return undefined;
	}
	const actual = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).version;
	if (actual !== pin) {
		// 硬失败：悄悄用错版本比不出包更糟（会出一个带坏种子的包）。
		throw new Error(`node_modules/pnpm 是 ${actual}，期望 pin ${pin} —— 不许用未 pin 的版本建 profile 种子（先 npm install）`);
	}
	// pnpm 11.28.5 的 bin/pnpm.mjs 自己会检查 Node ≥22.13；提前给出更可诊断的错误。
	const [maj, min] = process.versions.node.split('.').map(Number);
	if (maj < 22 || (maj === 22 && min < 13)) {
		throw new Error(`pnpm ${pin} 要求 Node ≥22.13，当前 ${process.versions.node}（构建机请升级 Node）`);
	}
	const shimDir = join(tmpdir(), `vssaros-build-pnpm-${process.pid}`);
	mkdirSync(shimDir, { recursive: true });
	if (process.platform === 'win32') {
		writeFileSync(join(shimDir, 'pnpm.cmd'), `@echo off\r\n"${process.execPath}" "${entry}" %*\r\n`, 'utf8');
	} else {
		writeFileSync(join(shimDir, 'pnpm'), `#!/bin/sh\n"${process.execPath}" "${entry}" "$@"\n`, { mode: 0o755 });
	}
	buildPnpmShimDir = shimDir;
	return `仓库自带 pnpm@${actual}（shim ${shimDir}）`;
}

if (existsSync(bin) && !force) {
	prune(target); // 已有安装也补跑裁剪（幂等），保证旧产物升级裁剪清单后不用重装
	repairRuntimeClientPackages(target); // 随包自带官方 UI 客户端包：残缺时从同版本种子补齐
	// ★ 2026-10-28：**目录在 ≠ 版本对**。2026-10-28 本机现场：`dsh-runtime/0.2.1-rc.2/` 里的引擎
	//   自报 `0.2.1-alpha.3`（上游 rc.2 包里的引擎版本串没跟上）⇒ 它自带的官方插件声明 rc.2、
	//   引擎却是 alpha.3 ⇒ 每次装插件都被「版本闸门」拦（"to accept the risk…"）⇒ 种子建不出来。
	//   旧写法直接「跳过安装」⇒ 一份**名不副实**的运行时被静默复用 ⇒ 种子链路的锅没人找得到。
	//   ⇒ 这里核对自报版本，对不上就重装（并把失败原因留在日志里）。
	const actual0 = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim().split(/\r?\n/).pop();
	if (actual0 === version) {
		patchPiAiUsage(target);
		patchDshProfileMoves(target);
		patchDshMultiRootAcl(target);
		patchDshSessionSurface(target);
		patchDshForgeGithub(target);
		patchDshFullAccessApproval(target);
		patchDshSkillMenu(target);
		patchDshChatFileLinks(target);
		patchDshThinkingLabel(target);
		patchDshModelEffort(target);
		patchDshSessionQueryStability(target);
		patchDshQueueReorder(target);
		patchDshPluginTabs(target);
		console.log(`[prepack-dsh] dsh ${version} 已在 ${target}，跳过安装（${Math.round(dirSize(target) / 1024 / 1024)} MB）`);
		await safeBuildProfileSeed(target, bin, version); // 种子缺失/过期时补建（失败不拦出包）
		process.exit(0);
	}
	console.log(`[prepack-dsh] ⚠ 已存在的安装自报版本 ${actual0} ≠ 期望 ${version} ⇒ 视为不可用，重装`);
	removeTreeOrThrow(target, '清掉版本不符的旧安装');
}
if (existsSync(target)) {
	// bin 缺失但目录还在 ⇒ 上次装到一半 ⇒ 删干净重来（否则 npm 会把它当已装）
	removeTreeOrThrow(target, '清掉不可用的旧安装');
}

console.log(`[prepack-dsh] installing @deepseek-ai/dsh@${version} → ${target}`);
// 优先用随 Node 的 npm-cli.js 直跑（Windows 下 execFile 直跑 npm.cmd 会被 EINVAL 拒绝）；
// 找不到才回退 PATH 里的 npm（Windows 需经 shell 起批处理）。
const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const npmArgs = ['install', '--prefix', target, `@deepseek-ai/dsh@${version}`, '--no-audit', '--no-fund', '--loglevel=error'];
if (existsSync(npmCli)) {
	execFileSync(process.execPath, [npmCli, ...npmArgs], { stdio: 'inherit', cwd: root });
} else {
	execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', npmArgs, { stdio: 'inherit', cwd: root, shell: process.platform === 'win32' });
}

if (!existsSync(bin)) {
	console.error(`[prepack-dsh] 安装后未找到 ${bin}`);
	process.exit(1);
}
const actual = execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }).trim().split(/\r?\n/).pop();
if (actual !== version) {
	removeTree(target);
	console.error(`[prepack-dsh] 版本不符：期望 ${version}，实际 ${actual}`);
	process.exit(1);
}

patchPiAiUsage(target);
patchDshProfileMoves(target);
patchDshMultiRootAcl(target);
patchDshSessionSurface(target);
patchDshForgeGithub(target);
patchDshFullAccessApproval(target);
patchDshSkillMenu(target);
patchDshChatFileLinks(target);
patchDshThinkingLabel(target);
patchDshModelEffort(target);
patchDshSessionQueryStability(target);
patchDshQueueReorder(target);
patchDshPluginTabs(target);
prune(target);
repairRuntimeClientPackages(target);
console.log(`[prepack-dsh] done: dsh ${actual} ready at ${target} (${Math.round(dirSize(target) / 1024 / 1024)} MB)`);

// ─── profile 种子（真正消掉首启等待）──────────────────────────────────────
// 冷启动的大头不是装 dsh，而是首启时 web 模板 + 伴生插件的 pnpm 下载。
// 这里在构建期把 profile 完整建好（copy 导入模式 → node_modules 是真实文件、可搬运），
// 首启时 supervisor 整目录复制到 DSH_HOME——秒级完成，零网络。
// ⚠ 失败只告警不拦出包（见 `safeBuildProfileSeed`：运行时本体才是硬性要求）。
await safeBuildProfileSeed(target, bin, actual);

/**
 * `dsh-plugins/` 下的**全部随包插件目录**（数量不硬编码：凡包名 `@vssaros/*` 或 `@tt-a1i/*` 的目录全收，
 * 外加下面 `UNSCOPED_VENDORED` 显式登记的无 scope 第三方包；2026-10-28 实测仓库 33 个，
 * 而旧种子里只有 26 个 —— 这类偏差现在会被 `seedPluginGaps` 点名）。
 *
 * ⚠ 判据不能只看 `vssaros.module`（2026-10-19 现场）：patch 型插件（`cordis.patch.yml` 插一行，
 *   **没有** `vssaros.module`）同样必须进种子 —— 尤其 `vssaros-foundation`：它是所有模块插件的
 *   共享服务（`dataRoot` / `dshHome` / `pageShell` / `lock` 的唯一真源），消费者的
 *   `lib/foundationRef.js` 在它缺席时**直接抛**"vssaros-foundation 服务未绑定"；`vssaros-kb-refs`
 *   缺席则聊天框没有「@知识库」，`vssaros-browser` / `vssaros-unreal` 缺席则那两族工具静默消失。
 *   而种子的意义就是**首启零下载**（首启走 `dsh plugin add` 需要 pnpm，用户机器上不一定有 ✗）。
 *
 * 宿主侧的权威清单在 `dshHostSupervisor`（`DSH_*_PLUGIN_NAME` + 模块插件自发现）；构建脚本不能
 * import TS ⇒ 这里按"仓库里自称 `@vssaros/*` / `@tt-a1i/*`（vendored）的插件目录"全收，
 * 宁可多带（装着但不被 patch 插入 ⇒ 不激活，无副作用）也**不许漏**。
 * `dshPluginPackages.test.ts` 有一条守卫把两边清单逐名对齐（漂移即红）。
 *
 * ★ 2026-11-19：产品要求**内置 `dsh-ego-browser`**（上游 `Fisfzy/dsh-ego-browser` v0.14.1，MIT）
 *   与 **`dsh-vision-router`**（上游 `ysr666/dsh-vision-router` v3.4.0，MIT）、
 *   **`dsh-better-sidebar`**（上游 `omdsh-dev/DSH-better-sidebar` v0.32.1，MIT）。
 *   三者都**不带 scope** 且包名必须保留上游名（用户另装一份不会变成两个 provider）
 *   ⇒ 按名字**显式放行**，
 *   不是放宽成"任何包名都收"（那会让漏命名静默进种子）。新增同类包必须同步这张表。
 */
function discoverRepoPluginDirs(baseDir) {
	const out = [];
	let entries;
	try {
		entries = readdirSync(baseDir, { withFileTypes: true });
	} catch {
		return out;
	}
	const skipped = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) {
			continue;
		}
		const dir = join(baseDir, entry.name);
		const packagePath = join(dir, 'package.json');
		if (!existsSync(packagePath)) { continue; }
		const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
		const name = typeof pkg?.name === 'string' ? pkg.name : '';
		if (name === '@vssaros/dsh-computer') { continue; } // Retired even if a local checkout still has the source.
		if (name === '@nanmicoder/dsh-agent-teams' || isRepoSeedPlugin(name)) {
			out.push(dir);
		} else {
			skipped.push(`${entry.name}（包名 ${name || '空'}）`);
		}
	}
	if (skipped.length) {
		console.log(`[prepack-dsh] ⚠ dsh-plugins 下这些目录有 package.json 但没进种子（包名须是 @vssaros/* / @tt-a1i/* / ${[...UNSCOPED_VENDORED].join(' / ')}）：${skipped.join(', ')}`);
	}
	// 确定性顺序（marker 比对用 JSON.stringify，必须稳定）。foundation 排第一：它是所有消费者的
	// 依赖（宿主安装清单里也刻意放在模块插件之前，见 `dshHostSupervisor` 的注释）。
	return out.sort((a, b) => {
		const fa = a.endsWith(`${sep}vssaros-foundation`) ? 0 : 1;
		const fb = b.endsWith(`${sep}vssaros-foundation`) ? 0 : 1;
		return fa - fb || a.localeCompare(b);
	});
}

/**
 * 种子**实际覆盖**核对：把 `wantPlugins`（= 仓库全部随包插件）与 `profileDir/node_modules` 里
 * 真实装上的 package.json 逐个对账，返回「缺 / 版本不符」的名字列表（空数组 = 全覆盖）。
 *
 * 为什么要它（2026-10-28）：种子只按 marker 判定"已是最新"时，**磁盘与 marker 可能不一致**
 * （本机实测：marker 26 个、仓库已 33 个；两个插件目录还曾被删空过）。种子少一个 ⇒ 用户首启
 * 走 `dsh plugin add` 补装 ⇒ 需要 pnpm（用户机器不一定有）⇒ 「首启零下载」直接破功，而且**没有任何报错**。
 * ⇒ 这里把它们变成构建期的显式失败/显式点名。
 */
function seedPluginGaps(profileDir, wantPlugins) {
	const gaps = [];
	for (const [name, version] of Object.entries(wantPlugins)) {
		const manifest = join(profileDir, 'node_modules', ...name.split('/'), 'package.json');
		let actual;
		try {
			actual = JSON.parse(readFileSync(manifest, 'utf8')).version;
		} catch { /* 缺文件 / 空白 */ }
		if (!actual) {
			gaps.push(`${name}（缺）`);
		} else if (String(actual) !== String(version)) {
			gaps.push(`${name}（应 ${version}，实为 ${actual}）`);
		}
	}
	return gaps;
}

/**
 * 首启 wants = 0 的构建期守卫：上面这些官方包必须**连包带版本**落在种子里。
 * 只按 `wantPlugins` 对账（seedPluginGaps）看不出「清单本身漏了首启必装项」，所以单列这一道。
 */
function assertSeedCoversStartupBundles(profileDir, runtimeDir) {
	const gaps = [];
	for (const name of OFFICIAL_BUNDLES) {
		const installed = join(profileDir, 'node_modules', '@deepseek-ai', name, 'package.json');
		if (!existsSync(installed)) {
			gaps.push(`${name}（种子里缺失）`);
			continue;
		}
		const runtime = join(runtimeDir, 'node_modules', '@deepseek-ai', name, 'package.json');
		if (existsSync(runtime)) {
			const want = JSON.parse(readFileSync(runtime, 'utf8')).version;
			const got = JSON.parse(readFileSync(installed, 'utf8')).version;
			if (want !== got) {
				gaps.push(`${name}（应 ${want}，实为 ${got}）`);
			}
		}
	}
	if (gaps.length) {
		throw new Error(`种子未覆盖首启必装官方包（首启 wants > 0，会触发物化/需要 pnpm）：${gaps.join('、')}`);
	}
}

/** 在 <target>/profile-seed 里建好 vssaros profile（含伴生插件 + 全部模块插件 + web 模板依赖）。 */
async function buildProfileSeed(runtimeDir, dshBin, dshVersion) {
	const { cpSync, mkdirSync, writeFileSync } = await import('node:fs');
	const seed = join(runtimeDir, 'profile-seed');
	const profileDir = join(seed, 'profiles', 'vssaros');
	const markerPath = join(seed, 'seed.json');
	const APPROVED_BUILD_DEPS = ['koffi', 'esbuild', 'better-sqlite3', 'sharp'];
	const writeShippedWorkspaceConfig = () => {
		const wsPath = join(profileDir, 'pnpm-workspace.yaml');
		writeFileSync(wsPath, [
			'# Shipped seed policy: explicit build-script whitelist and pinned official tool.',
			'# New third-party packages with build scripts still require pnpm approve-builds.',
			'autoInstallPeers: false',
			'strictPeerDependencies: false',
			'verifyDepsBeforeRun: false',
			'packageImportMethod: copy',
			// ★ 2026-11-23：seed 必须用 hoisted 布局。isolated 的
			//   `.pnpm/@vssaros+dsh-skill-bundle@<hash>/node_modules/...` 会把
			//   frontend-slides 模板路径推到 292 字符，安装器/长路径门禁直接失败。
			'nodeLinker: hoisted',
			'overrides:',
			`  "@deepseek-ai/dsh-tools": "${dshVersion}"`,
			'allowBuilds:',
			...APPROVED_BUILD_DEPS.map(name => `  ${name}: true`),
			''
		].join('\n'));
	};
	const pluginSources = [
		// 仓库侧**全部**随包插件（模块插件 + patch 型伴生插件 + vendored），foundation 已排第一 ✓。
		// ⚠ 2026-10-19：这里原先只收 `vssaros.module` ⇒ foundation / kb-refs / browser / unreal /
		//   archify 全漏（种子装上后那些插件一激活就抛"foundation 服务未绑定"✗）。
		...discoverRepoPluginDirs(join(root, 'dsh-plugins')),
		...OFFICIAL_BUNDLES.map(name => join(runtimeDir, 'node_modules', '@deepseek-ai', name)),
	].filter(p => existsSync(join(p, 'package.json')));
	const wantPlugins = {};
	const wantFingerprints = {};
	const wantContentHashes = {};
	const repoEntries = [];
	let chatSurfaceSource;
	for (const src of pluginSources) {
		const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
		wantPlugins[pkg.name] = pkg.version;
		wantFingerprints[pkg.name] = pluginEntryFingerprint(src);
		wantContentHashes[pkg.name] = computePluginContentHash(src);
		if (isRepoSeedPlugin(pkg.name)) {
			repoEntries.push([pkg.name, src]);
		}
		if (pkg.name === CHAT_SURFACE_SEED_PACKAGE) { chatSurfaceSource = src; }
	}
	if (!chatSurfaceSource) { throw new Error('Missing chat-surface source for profile seed'); }
	const entryGaps = () => repoEntries.filter(([name, src]) => !matchesSeedPluginEntry(src, join(profileDir, 'node_modules', ...name.split('/')), wantFingerprints[name])).map(([name]) => `${name}（入口内容不同）`);
	const contentGaps = () => Object.entries(wantContentHashes).filter(([name, hash]) => {
		const installed = join(profileDir, 'node_modules', ...name.split('/'));
		try { return computePluginContentHash(installed) !== hash; } catch { return true; }
	}).map(([name]) => `${name}（完整内容不同）`);
	if (existsSync(markerPath)) {
		const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
		// ★ 2026-11-30：版本相同但入口 JS 改了也必须重建 —— 否则安装包带着旧种子，
		//   用户更新后首启又要刷新一批插件（实测 11 个、约 12.5s）。
		// ★ P0-2：完整内容（skills/locale/assets/cordis.*.yml 等）也要进 marker，不能只看入口 JS。
		if (marker.generatorRevision === SEED_GENERATOR_REVISION && marker.dsh === dshVersion && JSON.stringify(marker.plugins) === JSON.stringify(wantPlugins) && JSON.stringify(marker.fingerprints) === JSON.stringify(wantFingerprints) && JSON.stringify(marker.pluginContentHashes) === JSON.stringify(wantContentHashes) && existsSync(join(profileDir, 'package.json'))) {
			// ★ 2026-10-28：marker 只说明"上次建的时候清单是这个"，**不说明磁盘上真有**。
			//   实测（本机 0.2.1-rc.1 种子）：marker 26 个插件、仓库已 33 个，两个插件目录曾被删空过，
			//   而 marker 与清单恰好一致 ⇒ 永不自愈 ⇒ 装机后首启还要 `dsh plugin add`（需 pnpm）✗。
			//   ⇒ 命中 marker 之后**仍要按磁盘对账**，缺一个/版本不符就重建（而不是"已是最新"）。
			const gaps = seedPluginGaps(profileDir, wantPlugins);
			gaps.push(...entryGaps(), ...contentGaps());
			try {
				assertSeedComputerUsePolicy(profileDir, marker.plugins);
				assertSeedImagesGenInactive(profileDir);
				await validateChatSurfaceSeed(profileDir, chatSurfaceSource);
			} catch (error) {
				gaps.push(String(error?.message ?? error));
			}
			if (gaps.length === 0) {
				// ★ 2026-11-07：marker 命中不代表产物是"干净"的 —— 旧种子里可能还留着上次裁剪
				//   造成的悬空 junction（gulp 拷贝时 stat ⇒ ENOENT ⇒ 整个打包任务崩）。
				//   ⇒ 幂等跳过之前也补跑一次断链清理（和 prune 一样是幂等自愈，秒级）。
				relativizeSeedPaths(profileDir);
				prune(profileDir, 'profile seed');
				const afterPruneGaps = [...seedPluginGaps(profileDir, wantPlugins), ...entryGaps(), ...contentGaps()];
				if (afterPruneGaps.length) {
					throw new Error(`cached profile seed lost required plugins after prune: ${afterPruneGaps.join(', ')}`);
				}
				patchDshForgeGithub(profileDir);
				patchDshQueueReorder(profileDir);
				scrubSeedSessions(seed);
				writeShippedWorkspaceConfig();
				console.log('[prepack-dsh] profile seed 已是最新，跳过');
				return;
			}
			console.log(`[prepack-dsh] seed marker 说已最新，但磁盘对不上 ${gaps.length} 个 ⇒ 重建：${gaps.join(', ')}`);
		}
	}
	console.log('[prepack-dsh] building profile seed（约 1–3 分钟，仅构建期一次性）…');
	removeTreeOrThrow(seed, 'dsh 要求 profile 目录不存在，由它自己创建'); // 种子里的 node_modules 很深 ⇒ 必须走扩展长度删除
	// pnpm 11 的通用配置只认 pnpm_config_*；npm_config_* 不保证 copy 导入生效。
	// 只复制包文件，保留 pnpm 的既有 isolated 布局和 Windows 默认虚拟店名长度。
	const env = {
		...process.env,
		DSH_HOME: seed,
		pnpm_config_package_import_method: 'copy',
		// 从 profile init 的第一笔 pnpm 安装就使用 hoisted，避免先建 isolated 树再转换。
		pnpm_config_node_linker: 'hoisted',
		pnpm_config_auto_install_peers: 'false',
		pnpm_config_strict_peer_dependencies: 'false',
		pnpm_config_verify_deps_before_run: 'false',
	};
	// ★ 2026-11-07：把**仓库 pin 的 pnpm** 前置到 dsh 子进程的 PATH（dsh plugin add spawn 裸 `pnpm`）。
	//   Windows 上 process.env 的键可能是 `Path` 而非 `PATH` ⇒ 找到真实的那个键再改，避免多出一个
	//   大小写不同的重复键（Node 在 Windows 上会合并，但子进程继承时行为不总一致）。
	if (buildPnpmShimDir) {
		const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH';
		env[pathKey] = buildPnpmShimDir + delimiter + (env[pathKey] ?? '');
	}
	/**
	 * dsh 的插件管理器有「版本闸门」：插件声明的 dsh 版本与运行时不一致时，`dsh plugin add` 会拒绝，
	 * 并在 stderr 里给出补救命令：
	 *   `dsh: to accept the risk, run: dsh plugin --profile <p> allow-version <pkg>@<ver> --dsh-version <v> --accept-risk`
	 * 2026-10-28 实测（本地与 CI 同一处）：我们自己的 `@vssaros/dsh-agents` 声明的
	 * `@deepseek-ai/dsh-agent-preset` 版本与 web 模板装出来的不一致 ⇒ 种子建不出来 ⇒ 整包出不来。
	 * ⇒ 自动接受并重试一次。**接受记录落在 profile 里**（DSH_HOME=seed）⇒ 随种子带到用户机器，
	 *    用户首启不会再撞这道闸门。
	 */
	const acceptVersionGate = (text) => {
		const m = /allow-version\s+(\S+)\s+--dsh-version\s+(\S+)/.exec(text ?? '');
		return m ? { pkg: m[1], dshVersion: m[2] } : undefined;
	};
	const dshRun = args => execFileSync(process.execPath, [dshBin, ...args], { env, stdio: 'pipe', encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
	/** 已接受的版本豁免（package@version → dsh 版本），用于日志与去重。 */
	const acceptedVersionGates = new Map();
	const dsh = args => {
		// 一个种子里有 35 个插件，而官方 bundle（web-app）会带进**几十个** dsh-* 包，
		// 它们各自声明的 dsh 版本（alpha.3）与运行时（rc.2）不一致 ⇒ 每装一个撞一道闸门。
		// ⇒ 循环「接受 → 重试」直到不再有闸门（上限 400，够覆盖整棵官方包树）。
		let lastErr;
		for (let attempt = 0; attempt < 400; attempt++) {
			try {
				return dshRun(args);
			} catch (e) {
				lastErr = e;
				const text = `${e?.stderr ?? ''}\n${e?.stdout ?? ''}\n${e?.message ?? ''}`;
				const gate = acceptVersionGate(text);
				if (!gate) {
					throw e;
				}
				if (acceptedVersionGates.has(gate.pkg)) {
					// 同一个包又撞了 ⇒ 再接受一次没有意义（多半是另一个原因），把原始错误抛出去
					throw e;
				}
				acceptedVersionGates.set(gate.pkg, gate.dshVersion);
				console.log(`[prepack-dsh] dsh 版本闸门：接受 ${gate.pkg}（--dsh-version ${gate.dshVersion}）后重试（第 ${acceptedVersionGates.size} 次）`);
				dshRun(['plugin', '--profile', 'vssaros', 'allow-version', gate.pkg, '--dsh-version', gate.dshVersion, '--accept-risk']);
			}
		}
		throw lastErr ?? new Error('dsh 调用失败（版本闸门重试次数用尽）');
	};

	dsh(['--profile', 'vssaros', '--from-default-profile', 'web', '--help']);
	if (!existsSync(join(profileDir, 'package.json'))) {
		throw new Error('profile 初始化失败（seed）');
	}
	// ★ 2026-10-29（CI 现场）：pnpm 10+ 默认**禁止依赖的 install 脚本**，并且把「有 build script
	//   但没 approve」当成**错误**（ERR_PNPM_IGNORED_BUILDS）⇒ `dsh plugin add` 直接失败
	//   ⇒ profile 种子建不出来（CI 实测卡在 koffi@3.1.1）⇒ 产物缺种子 ⇒ verify-staging 判死。
	//   ⇒ 在 profile 的 package.json 里显式列出允许构建的依赖。
	//   ★ 这个字段**随种子带到用户机器** ⇒ 用户在「插件中心/页面里装插件」时也不会再被这道闸门拦
	//     （用户侧的同类失败此前无人注意过：pnpm 只在报错时才提示）。
	// APPROVED_BUILD_DEPS 在函数开头定义，供构建期与随包配置共用。
	try {
		const pkgPath = join(profileDir, 'package.json');
		const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
		// ① pnpm 10.x：读 package.json 的 `pnpm.onlyBuiltDependencies`
		pkg.pnpm = { ...(pkg.pnpm ?? {}), onlyBuiltDependencies: APPROVED_BUILD_DEPS };
		writeFileSync(pkgPath, JSON.stringify(pkg, undefined, 2) + '\n');
		// ② pnpm ≥10.19 / 11 / 12：**package.json 里的 pnpm.* 被整个忽略**，设置搬到了
		//    `pnpm-workspace.yaml`，键名也从数组 `onlyBuiltDependencies` 变成了映射 `allowBuilds`。
		//    2026-11-07 CI 现场（pnpm 12.18.0）：
		//      "The following keys were ignored: \"pnpm.onlyBuiltDependencies\"" ⇒ 仍报
		//      ERR_PNPM_IGNORED_BUILDS (koffi@3.1.1) ⇒ 种子建不出来 ⇒ 打包被硬门判死。
		//    ⇒ 两个位置都写（新旧 pnpm 各自读自己认的那份）。**这个文件随种子带到用户机器**
		//      ⇒ 用户在插件中心装插件时也不会再被这道闸门拦。
		const ws = [
			'# Build-time seed policy: keep install inputs portable and do not auto-resolve',
			'# optional @deepseek-ai peers from npm. The bundled runtime provides them.',
			'# The exact dsh-tools override avoids registry ranges that have no stable 0.2.2 release.',
			'autoInstallPeers: false',
			'strictPeerDependencies: false',
			'verifyDepsBeforeRun: false',
			'packageImportMethod: copy',
			'nodeLinker: hoisted',
			'overrides:',
			`  "@deepseek-ai/dsh-tools": "${dshVersion}"`,
			'dangerouslyAllowAllBuilds: true',
			'allowBuilds:',
			...APPROVED_BUILD_DEPS.map(name => `  ${name}: true`),
			''
		].join('\n');
		writeFileSync(join(profileDir, 'pnpm-workspace.yaml'), ws);
		console.log(`[prepack-dsh] profile 已放行 ${APPROVED_BUILD_DEPS.length} 个依赖的 install 脚本（package.json + pnpm-workspace.yaml/allowBuilds）`);
	} catch (e) {
		console.log(`[prepack-dsh] ⚠ 写 pnpm build 审批失败（pnpm 10+ 可能因此拦下种子构建）：${String(e?.message ?? e).split('\n')[0]}`);
	}
	const packages = [];
	const specs = [];
	for (const src of pluginSources) {
		const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
		// 不可变 tgz 留在 profile 内；安装后把依赖和锁文件改写为可搬运的相对路径。
		const flat = pkg.name.replace(/^@/, '').replace(/\//g, '-');
		const archive = pkg.name === CHAT_SURFACE_SEED_PACKAGE
			? await archiveChatSurfaceSeedPlugin(src, profileDir)
			: await archiveSeedPlugin(src, join(profileDir, '.vssaros', 'plugins', `${flat}-${pkg.version}.tgz`));
		specs.push(`file:${archive.replace(/\\/g, '/')}`);
		packages.push({ name: pkg.name, version: pkg.version });
	}
	// The Windows pnpm shim runs through cmd.exe, which caps command lines at 8191 characters.
	// Leave room for the executable, quoting, and registry flags while avoiding per-plugin installs.
	const specBudget = 5_000;
	let batch = [];
	let batchLength = 0;
	for (const spec of specs) {
		const length = spec.length + 3;
		if (batch.length && batchLength + length > specBudget) {
			dsh(['plugin', '--profile', 'vssaros', 'add', ...batch]);
			batch = [];
			batchLength = 0;
		}
		batch.push(spec);
		batchLength += length;
	}
	if (batch.length) {
		dsh(['plugin', '--profile', 'vssaros', 'add', ...batch]);
	}
	for (const { name, version } of packages) {
		const installed = join(profileDir, 'node_modules', ...name.split('/'), 'package.json');
		if (!existsSync(installed) || JSON.parse(readFileSync(installed, 'utf8')).version !== version) {
			throw new Error(`seed 插件安装失败：${name}@${version}`);
		}
		console.log(`[prepack-dsh] seed plugin: ${name}@${version}`);
	}
	// Later pnpm batches can select the registry copy of an unchanged transitive package.
	patchDshForgeGithub(profileDir);
	patchDshQueueReorder(profileDir);
	leaveSeedImagesGenInactive(profileDir);
	// 起一次 Host 让 web 模板依赖全部落盘（首启的 pnpm 下载就发生在这步），看到 URL 行即杀。
	console.log('[prepack-dsh] booting Host once against the seed to materialize web-template deps…');
	const { spawn } = await import('node:child_process');
	await new Promise((resolveBoot, rejectBoot) => {
		const child = spawn(process.execPath, [dshBin, '--profile', 'vssaros', '--no-open', '--port', '0'], { env });
		let out = '';
		let ready = false;
		const timer = setTimeout(() => { child.kill('SIGKILL'); rejectBoot(new Error(`seed Host 5 分钟未就绪：${out.slice(-600)}`)); }, 300_000);
		const onData = d => {
			out = (out + d.toString()).slice(-64 * 1024);
			if (!ready && /dsh web: http:\/\/127\.0\.0\.1:\d+/.test(out)) {
				ready = true;
				clearTimeout(timer);
				child.kill('SIGTERM');
				setTimeout(() => { child.kill('SIGKILL'); }, 1_500);
			}
		};
		child.stdout.on('data', onData);
		child.stderr.on('data', onData);
		child.on('exit', () => {
			clearTimeout(timer);
			if (ready) {
				resolveBoot(); // 看到 URL 行后我们主动杀的，exit 是预期结果
			} else {
				rejectBoot(new Error(`seed Host 提前退出：${out.slice(-600)}`));
			}
		});
	});
	// 后处理：暂存插件的 file: 依赖是构建机绝对路径（pnpm 安装时写入 package.json / lockfile），
	// 搬到用户机器上会断。改写成 profile 相对路径——暂存目录就在 profile 里（.vssaros/plugins/），
	// 相对写法天然可搬运。
	const rewritten = relativizeSeedPaths(profileDir);
	console.log(`[prepack-dsh] seed path rewrite: ${rewritten} file(s) de-absolutized`);
	// ★ 安全（2026-10-17）：上面那次"试启动"会在种子里生成 `.credentials.yaml`
	// （`client-connection/browser-session` 的 kind=grant 记录）——**绝不能烘进安装包**：
	// 所有用户的种子会共用同一个 grant 密钥，且它是构建机的产物。
	// 实测（隔离副本）：删掉后 Host 照常启动、首启**自己重建**该文件 ✓ ⇒ 只删、不需要补。
	const seedCreds = join(seed, '.credentials.yaml');
	if (existsSync(seedCreds)) {
		rmSync(seedCreds, { force: true });
		console.log('[prepack-dsh] seed credentials scrubbed（首启自生成 ✓）');
	}
	// ★ 2026-10-28 / 11-02 / 11-07：种子里的 node_modules 是 pnpm **平铺**出来的依赖闭包
	//   ⇒ 官方包的 optional 依赖会被一起装进来 ⇒ 曾经种子 417MB ≈ 运行时 522MB（体积翻倍）。
	//   现在与运行时跑**同一份** `PRUNE_LIST`（口径一致），但 11-02 Office 全量路线已把它置空
	//   （LibreOffice 引擎随 dsh-runtime 本体分发）；种子里那份只是**依赖副本**，由 `prune()` 的
	//   `VIRTUAL_STORE_HEAVY_RE` 分支单独裁掉 `.pnpm/` 里的平台内核 ⇒ 两侧不冲突。
	//   清单在 `build/saros/prune-list.mjs`，发布守卫按同一份清单派生检查项。
	prune(profileDir, 'profile seed');
	for (const rel of PRUNE_LIST) {
		const p = join(profileDir, ...rel);
		if (existsSync(p)) {
			console.log(`[prepack-dsh] ⚠ 种子里的 ${rel.join('/')} 没裁掉（还在包里 ⇒ 包会大 ${Math.round(dirSize(p) / 1024 / 1024)} MB；`
				+ '发布守卫 check-dsh-release.mjs 会把它报成问题）');
		}
	}
	// ★ 2026-10-28：**先对账再写 marker** —— 写早了等于给一个残缺种子盖章"已是最新"。
	//   装不上的插件上面已经 throw；这里挡的是"装上了但数量/版本对不上清单"的那类（例如清单在
	//   构建中途变化、或 pnpm 把某个 file: 依赖当成没变化而跳过替换）。
	const seedGaps = [...seedPluginGaps(profileDir, wantPlugins), ...entryGaps(), ...contentGaps()];
	if (seedGaps.length) {
		throw new Error(`profile seed 不完整（${seedGaps.length}/${Object.keys(wantPlugins).length} 个插件没到位）：${seedGaps.join(', ')}`);
	}
	// ★ 2026-11-07：**不能把 dangerouslyAllowAllBuilds 烘进安装包**。
	//   这份 yaml 随种子带到用户机器 ⇒ 若保留该开关，用户以后在插件中心装任意第三方插件时，
	//   它的 install 脚本会被无条件跑（供应链风险）。⇒ 种子建成后降级为明确的最小白名单，
	//   之后用户装带 build script 的包时 pnpm 会提示 approve-builds，由用户自己决定 ✓。
	// ★ 2026-11-20：随包配置继续禁用可选 peer 自动安装，并保留 dsh-tools 精确覆盖，
	//   防止用户后续装插件时重新去 registry 解析没有稳定 0.2.2 的宽范围。
	writeShippedWorkspaceConfig();
	console.log('[prepack-dsh] pnpm-workspace.yaml 已降级为最小白名单（dangerouslyAllowAllBuilds 不随包）');
	// ★ 2026-11-08（Log 9 + Log 10 连续两次）：**写 marker 之前再验一遍断链**。
	//   断链是「产物坏了」，不是「加速项缺了」——放行等于让它在 4.6 分钟后崩掉整个 gulp 任务
	//   （staging 半截 ⇒ verify / generate-exe 连锁失败 ⇒ 0 个 exe）。⇒ 在这里就 throw：
	//   safeBuildProfileSeed 会接住（prepack 不崩），但日志会点名断链形态，且种子不会盖章"已是最新"。
	const remainingDangling = findDanglingLinks(profileDir);
	if (remainingDangling.length) {
		for (const d of remainingDangling.slice(0, 5)) {
			console.log(`[prepack-dsh] ✗ 残留断链: ${d.p} via=${d.via} isLink=${d.isLink ?? '?'} target=${d.target ?? '(readdir 捕获)'}`);
		}
		throw new Error(`profile 种子里还有 ${remainingDangling.length} 个悬空链接 ⇒ gulp 的 vinyl-fs stat 会 ENOENT（本次出包必须失败）`);
	}
	assertSeedCoversStartupBundles(profileDir, runtimeDir);
	assertSeedComputerUsePolicy(profileDir, wantPlugins);
	assertSeedImagesGenInactive(profileDir);
	await validateChatSurfaceSeed(profileDir, chatSurfaceSource);
	scrubSeedSessions(seed);
	writeFileSync(markerPath, JSON.stringify({ generatorRevision: SEED_GENERATOR_REVISION, dsh: dshVersion, plugins: wantPlugins, fingerprints: wantFingerprints, pluginContentHashes: wantContentHashes, createdAt: new Date().toISOString() }, undefined, 2));
	console.log(`[prepack-dsh] profile seed ready (${Math.round(dirSize(seed) / 1024 / 1024)} MB)；覆盖全部 ${Object.keys(wantPlugins).length} 个随包插件 ✓`);
	if (acceptedVersionGates.size) {
		// 这些豁免**落在 profile 里**（DSH_HOME=seed）⇒ 随种子带到用户机器，用户首启不再撞版本闸门。
		console.log(`[prepack-dsh] 版本豁免 ${acceptedVersionGates.size} 条（已写入 profile）：${[...acceptedVersionGates.keys()].slice(0, 8).join(', ')}${acceptedVersionGates.size > 8 ? ' …' : ''}`);
	}
}

/**
 * 裁剪重型可选负载（幂等：不存在即跳过）。
 *
 * ⚠ **裁剪失败绝不能拖垮构建**（2026-10-16 生产：CI 上删 LibreOffice 内核时 `ENOTEMPTY`
 * 未捕获抛出 ⇒ prepack 进程崩 ⇒ 打包链在 gulp 之前中止 ⇒ 上传出去的安装包仍是"上次残留的暂存目录"
 * 打出来的（不含 dsh 运行时）⇒ 用户装完还是「找不到 dsh」✗✗）。裁掉的只是 ~182MB 的可选内核：
 * 删不掉就让包大一点，**不许**因此不出包。
 *
 * ★ 2026-10-28：**运行时与 profile 种子要裁同一份清单**。种子里的 node_modules 是 pnpm
 *   **平铺**出来的依赖闭包 ⇒ 官方包的 optionalDependencies（libreoffice 内核 ≈182MB）会被装进
 *   种子 —— 而运行时那边我们明明裁掉了。不裁的后果实测：种子 417MB ≈ 运行时 522MB ⇒ 体积翻倍。
 */
/**
 * 清掉「裁剪 `.pnpm` 包」之后留下的**悬空链接**。
 *
 * ★ 2026-11-07 CI 事故（`VsSaros-Win-EXE-Package (9).log` L3428）：
 *   pnpm 虚拟店有个 hoist 区 `node_modules/.pnpm/node_modules/<scope>/<name>`，里面每个都是指向
 *   `.pnpm/<pkg>@<ver>/node_modules/<name>` 的 **junction / symlink**。裁掉重型内核后目标消失
 *   ⇒ 链接悬空；gulp 的 dshRuntime 资源流（vinyl-fs，`dot: true`）用 `stat` 跟随它们 ⇒
 *   `ENOENT: …\.pnpm\node_modules\@deepseek-ai\libreoffice-kit-win32-x64` ⇒ `vscode-win32-x64`
 *   整个任务崩 ⇒ staging 只拷一半 ⇒ verify-staging / generate-exe 连锁失败 ⇒ 0 个 exe。
 *   ⚠ `existsSync()` 对断链返回 **false** ⇒ 必须用 `lstatSync().isSymbolicLink()` 才能看见它
 *     （本地复核：530 个链接里正好 1 个悬空，就是这次崩的那个）。
 */
function findDanglingLinks(targetDir) {
	// ⚠ 不能只扫 `.pnpm/node_modules`（hoist 区）：实测 wrapper 包内部也有指向被裁内核的链接
	//   （`.pnpm/@deepseek-ai+libreoffice-kit@0.1.5/node_modules/@deepseek-ai/libreoffice-kit-win32-x64`），
	//   gulp 的 `profile-seed/**` 一样会遍历到 ⇒ 必须递归整个 node_modules。
	//
	// ★ 2026-11-08（Log 10，同一个 ENOENT 复发）：**不再依赖链接类型 / target 格式**。
	//   上一版用 `lstatSync().isSymbolicLink()` + `readlinkSync()` 目标必须含 `.pnpm/` 做双重过滤；
	//   CI（Windows Server 2016，Node 同为 22.22.1）上它一条都没删（日志里没有清理行），
	//   但 gulp 仍 stat 到断链 ⇒ 说明 CI 上 lstat 对 junction 的类型判定/路径形态与本机不同。
	//   ⇒ 判据统一为「**lstat 在、stat 跟随却 ENOENT**」——这正是 gulp/vinyl-fs 崩的那一步，
	//     与链接是 symlink / junction / 被 lstat 误判成目录统统无关。两条捕获路径：
	//       ① 条目自身 stat ENOENT；② 被当目录递归进去时 readdirSync ENOENT（断 junction）。
	const root = join(targetDir, 'node_modules');
	const found = [];
	const scan = (dir, depth) => {
		if (depth > 8) {
			return; // .pnpm/<pkg>/node_modules/<scope>/<name> 最多 5 层，留余量
		}
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch (err) {
			if (err?.code === 'ENOENT' && dir !== root) {
				found.push({ p: dir, via: 'readdir' });
			}
			return;
		}
		for (const e of entries) {
			const p = join(dir, e.name);
			let st;
			try {
				st = lstatSync(p);
			} catch {
				continue;
			}
			if (st.isSymbolicLink() || e.isSymbolicLink()) {
				try {
					statSync(p);
				} catch (err) {
					if (err?.code === 'ENOENT') {
						let target = '';
						try { target = readlinkSync(p); } catch { /* 诊断信息，拿不到就算了 */ }
						found.push({ p, via: 'stat', isLink: st.isSymbolicLink(), target });
						continue;
					}
				}
			}
			if (st.isDirectory()) {
				scan(p, depth + 1);
			}
		}
	};
	if (existsSync(root)) {
		scan(root, 0);
	}
	return found;
}

function pruneDanglingLinks(targetDir, label) {
	const found = findDanglingLinks(targetDir);
	let removed = 0;
	for (const f of found) {
		try {
			rmSync(f.p, { force: true }); // Windows junction / POSIX symlink 都适用（实测 ✓）
			removed++;
		} catch (err) {
			console.log(`[prepack-dsh] ⚠ 悬空链接删不掉（gulp 仍可能 ENOENT）：${f.p} ${String(err?.code ?? '')}`);
		}
	}
	if (found.length) {
		console.log(`[prepack-dsh] pruned ${label}: ${removed}/${found.length} 个悬空链接（防 gulp ENOENT）`);
		// 诊断形态：下一台机器上若又出现\"判据不匹配\"，日志里能直接看到是哪种链接
		for (const f of found.slice(0, 3)) {
			console.log(`[prepack-dsh]   · via=${f.via} isLink=${f.isLink ?? '?'} target=${f.target ?? '(readdir 捕获)'} ${f.p}`);
		}
	}
	return found.length - removed; // 没清掉的数量（>0 ⇒ 自检要拦）
}

function prune(targetDir, label = 'runtime') {
	let prunedMB = 0;
	for (const rel of PRUNE_LIST) {
		const p = join(targetDir, ...rel);
		if (!existsSync(p)) {
			continue;
		}
		const bytes = dirSize(p);
		if (removeTree(p)) {
			prunedMB += bytes / 1024 / 1024;
			console.log(`[prepack-dsh] pruned ${label}: ${rel.join('/')} (${Math.round(bytes / 1024 / 1024)} MB)`);
		} else {
			console.log(`[prepack-dsh] ⚠ 裁剪失败（保留原样，包会大约 ${Math.round(bytes / 1024 / 1024)} MB）：${label} ${rel.join('/')}`);
		}
	}
	// ★ 2026-11-07 防御：pnpm 12 的 `.pnpm` 虚拟店布局把平台内核放在
	//   `node_modules/.pnpm/@deepseek-ai+libreoffice-kit-win32-x64@<ver>/node_modules/...`，
	//   上面的 PRUNE_LIST（hoisted 路径）根本命不中 ⇒ 种子实测 755MB。
	//   即便 `nodeLinker: hoisted` 已写进 pnpm-workspace.yaml，也顺手把虚拟店里的内核裁掉。
	const virtualStore = join(targetDir, 'node_modules', '.pnpm');
	const isProfileSeed = label === 'profile seed' && /(?:^|[\\/])profile-seed[\\/]profiles[\\/][^\\/]+$/.test(targetDir);
	if (isProfileSeed && existsSync(virtualStore)) {
		for (const entry of readdirSync(virtualStore)) {
			if (!VIRTUAL_STORE_HEAVY_RE.test(entry)) {
				continue;
			}
			const p = join(virtualStore, entry);
			const bytes = dirSize(p);
			if (removeTree(p)) {
				prunedMB += bytes / 1024 / 1024;
				console.log(`[prepack-dsh] pruned ${label}: .pnpm/${entry} (${Math.round(bytes / 1024 / 1024)} MB)`);
			} else {
				console.log(`[prepack-dsh] ⚠ 虚拟店内核裁剪失败（包会大约 ${Math.round(bytes / 1024 / 1024)} MB）：${entry}`);
			}
		}
		// ★ 删掉包目录之后必须清掉指向它的悬空链接，否则 gulp 的 stat 会 ENOENT（见上）。
		//   即使这次没有裁任何包也跑一遍：上次裁剪留下的断链也在这里被兜底清掉（幂等）。
		pruneDanglingLinks(targetDir, label);
	}
	if (prunedMB > 0) {
		console.log(`[prepack-dsh] pruned total (${label}): ${Math.round(prunedMB)} MB`);
	}
}

/**
 * 删目录：**不抛**。返回是否删干净。三步兜底（Windows 上递归删的重灾区）：
 *   ① `rmSync(recursive)` 带重试（杀软/索引器短暂占用，重试常能过）；
 *   ② 加 `\\?\` 扩展长度前缀再删 —— CI（Windows Server 2016，未开 LongPathsEnabled）最深那层
 *      `…\libreoffice-kit-win32-x64\program\share\config\soffice.cfg\…` 会超 MAX_PATH，
 *      `rmdir` 直接 `ENOTEMPTY`（2026-10-16 那次崩溃的现场就是这个 ✗）；前缀绕过 260 上限 ✓；
 *   ③ 仍失败 ⇒ 尽力而为：**把整目录改名到 `*.deleting-<pid>` 挪开**（rename 只要目标同级就行，
 *      不受深层路径影响）——挪走后调用方看到的目标就不在了 ✓，残留目录由下次构建或人工清理。
 */
function removeTree(abs) {
	// ① 普通递归删（`maxRetries` 覆盖"杀软/索引器短暂占用"）
	try {
		rmSync(abs, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		if (!existsSync(abs)) {
			return true;
		}
	} catch { /* 落到 ② */ }
	// ② 扩展长度前缀（绕过 MAX_PATH；CI 上那层 soffice.cfg 超 260 字符 ⇒ 上面必然 ENOTEMPTY）
	try {
		const long = toExtendedLengthPath(abs);
		rmSync(long, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		if (!existsSync(abs)) {
			return true;
		}
	} catch { /* 落到 ③ */ }
	// ③ 删不掉就挪开（rename 不受深层路径影响）——对调用方来说"目标已不存在"就够了
	try {
		const aside = `${abs}.deleting-${process.pid}`;
		renameSync(abs, aside);
		console.log(`[prepack-dsh] 目录删不掉，已挪开：${aside}（可由下次构建或人工清理）`);
		return true;
	} catch {
		return false;
	}
}

/** 与 removeTree 同一套兜底，但**必须删干净**（目标不可用于调用方时用）。 */
function removeTreeOrThrow(abs, what) {
	if (!removeTree(abs)) {
		throw new Error(`无法删除 ${abs}（${what}）——请手工作业后重试`);
	}
}

/** Do not ship generated sessions or their build-machine workspace paths. */
function scrubSeedSessions(seed) {
	removeTreeOrThrow(join(seed, 'sessions'), 'profile seed 不应包含构建时会话');
}

/** Windows 扩展长度路径前缀（绕过 MAX_PATH；`\\?\` 只能用在**绝对**且已规范化**的路径上）。 */
function toExtendedLengthPath(abs) {
	if (process.platform !== 'win32') {
		return abs;
	}
	const resolved = resolve(abs);
	if (resolved.startsWith('\\\\?\\')) {
		return resolved;
	}
	if (resolved.startsWith('\\\\')) {
		return `\\\\?\\UNC${resolved.slice(1)}`;
	}
	return `\\\\?\\${resolved}`;
}

function dirSize(p) {
	let sum = 0;
	const stack = [p];
	while (stack.length) {
		const cur = stack.pop();
		for (const e of readdirSync(cur, { withFileTypes: true })) {
			const f = join(cur, e.name);
			if (e.isDirectory()) {
				stack.push(f);
			} else if (e.isFile()) {
				try { sum += statSync(f).size; } catch { /* 让位于竞态删除 */ }
			}
		}
	}
	return sum;
}
