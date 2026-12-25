/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * dsh Host 监管：准备 profile 与伴生插件、拉起 Host、控制桥握手、健康与退出处理（方案第 3、7.5 节）。
 *
 * 只依赖 Node 内置模块与 vs/base（不 import electron），可在纯 Node 下做集成测试。
 * 所有与 dsh 的交互都走 CLI（L0）；握手走 VsSaros 自有控制桥；从不读写 `$DSH_HOME` 下的凭证、设置与会话文件，
 * 唯一读取的是 profile 的 `package.json`（判断 profile 是否存在、伴生插件版本）。
 */

import { ChildProcess, execFile, execFileSync, spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { existsSync, promises as fsp, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'fs';

/**
 * pnpm 是否可用（**机器级**事实 ⇒ 模块级缓存即可）。
 *
 * ★★ 2026-10-29（真机：别人机器上装我们的 exe ⇒ 界面只剩 dsh 官方页）：
 *   那台机器**没有 pnpm** ⇒ `one-shot install of 35 plugin(s) took 858 ms: 0 ok, 35 to retry`，
 *   错误原文「'pnpm' 不是内部或外部命令」⇒ **35 个随包插件一个都没装上**
 *   ⇒ 换皮插件（`dsh-chat-surface`）缺席 ⇒ 页面就是 dsh 官方外壳（`title: "DeepSeek Harness"`）。
 *   ⇒ 打包产物**不能**把"装插件"这件事依赖在用户机器上（普通用户既没有 pnpm、很可能也没有 node）。
 *   ⇒ 探测一次即可（一次启动只问一次，缓存在这里）。
 */
import { ClientRequest, request as httpRequest } from 'http';
import { homedir, tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { Emitter, Event } from '../../../../base/common/event.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { assertIdleForUpdate, prepareDshHostForUpdate } from '../common/dshUpdatePreparation.js';
import { DSH_PLUGIN_PATCH_LOCK, runPluginPatchTransaction } from './dshPluginPatchTransaction.js';
import { managedChatSurfaceMatches, readManagedChatSurface, reconcileManagedChatSurface, shouldPreserveManagedChatSurface } from './dshManagedChatSurface.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename, delimiter, dirname, join, resolve } from '../../../../base/common/path.js';
import { DshBridgeMethod, IBridgeHello, IBridgePluginRow, IBridgeReverseRequest, IBridgeWorkspaceContextArgs, IBridgeWorkspaceContextResult } from '../common/dshBridgeProtocol.js';
import { bridgePipePath, buildHostArgs, buildPluginAddArgs, buildPluginAddArgsMany, buildProfileInitArgs, DSH_SHARED_INSTANCE_PACKAGES, parseAuthUrl, parseWelcomeNoticeVersion, resolveSiblingPackage, toFileSpec } from '../common/dshCli.js';
import { isDshRowsBundleRegistered, isMcpRuntimeMountEnabled, parseMcpServers, renderMcpOverlay } from '../common/dshMcpConfig.js';
import { auditBundledPluginVersions, isVersionNewer, renderBundledVersionAudit } from '../common/dshPluginVersionAudit.js';
import { IDshPluginSourceEntry, shouldPreserveNewerInstalled } from '../common/dshPluginSources.js';
import { computePluginContentHash } from '../common/dshPluginContentHash.js';
import { protectPreservedPluginLayer } from './dshPluginLayerPreserve.js';
import { readPluginSourcesLedger, recordPluginSources } from './dshPluginSourcesStore.js';
import { describeManualUpgrade, IThirdPartyPlugin, pickThirdPartyPlugins, upgradableSpecOf } from '../common/dshPluginUpgrade.js';
import { DSH_HOST_IDLE_TTL_MS, DshHostOverlayKind, hostOverlayFileName, IDshHostConfig, mergeHostOverlayTexts, renderHostOverlays } from '../common/dshHostConfig.js';
import { HOST_RUN_OWNERSHIP_HEARTBEAT_MS, type IHostRunOwnership, hostRunOwnershipFileName, mayStopHostForAppUpdate, parseHostRunOwnership, runIdOfHostRunOwnershipFile } from '../common/dshHostRunOwnership.js';
import { DSH_AGENT_TEAMS_PLUGIN_NAME, DSH_ARCHIFY_PLUGIN_NAME, DSH_BRIDGE_PLUGIN_NAME, DSH_EGO_BROWSER_PLUGIN_NAME, DSH_VISION_ROUTER_PLUGIN_NAME, DSH_BETTER_SIDEBAR_PLUGIN_NAME, DSH_DEEP_PTC_MODE_PLUGIN_NAME, DSH_BROWSER_PLUGIN_NAME, DSH_OFFICE_TEMPLATE_PLUGIN_NAME, DSH_CHAT_SURFACE_PLUGIN_NAME, DSH_DEFAULT_PROFILE, DSH_FOLIO_PLUGIN_NAME, DSH_FOUNDATION_PLUGIN_NAME, DSH_IMAGES_GEN_PLUGIN_DIR, DSH_IMAGES_GEN_PLUGIN_NAME, DSH_KB_REFS_PLUGIN_NAME, DSH_LOOP_PLUGIN_NAME, DSH_PLUGIN_RESOURCES_PLUGIN_NAME, DSH_UNREAL_PLUGIN_NAME, DSH_FORGE_BUNDLE_PLUGIN_NAME, DSH_FORGE_CLIENT_UI_PLUGIN_NAME, DSH_FORGE_GITHUB_PLUGIN_NAME, DSH_FORGE_PLUGIN_NAME, DSH_FORGE_SESSION_PLUGIN_NAME, DSH_VOICE_BUNDLE_PLUGIN_NAME, DSH_WORKTREE_RUNTIME_PLUGIN_NAME, DSH_WEB_APP_BUNDLE_NAME, DSH_WORKBENCHES_PLUGIN_NAME, DSH_WORKITEM_PLUGIN_NAME, IDshBundledInstallResult, IDshHostStartOptions, IDshHostStatus, IDshPluginInfo, sameStartOptions } from '../common/dshHarness.js';
import { DEFAULT_OFF_BUNDLED_PLUGINS, DSH_OFFICIAL_CUA_BUNDLE, DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES, DSH_OFFICIAL_SESSION_SEARCH_BUNDLE, DSH_RETIRED_COMPUTER_BUNDLE, mergeMissingBundles, migrateBrowserDefault, migrateImagesGenDefault, migrateOfficialComputerUse, migrateOfficialExperimentalDefaults, migrateOfficialWorktreeBundles, migrateRetiredEgoBundles, parseProfileBundles, serializeProfilePackageJson, syncOfficialSessionSearchRows } from '../common/dshPluginActivation.js';
import { renderSessionIdentityPreload } from '../common/dshSessionIdentity.js';
import { dshStartupId, DshStartupTrace } from '../common/dshStartupTrace.js';
import { renderSessionSearchCompatPreload } from '../common/dshSessionSearchCompat.js';
import { renderPluginMetaCachePreload } from '../common/dshPluginMetaCache.js';
import { renderEgoBrowserLazyPreload } from '../common/dshEgoBrowserLazy.js';
import { renderWorktreeLongPathsPreload } from '../common/dshWorktreeLongPaths.js';
import { hostLeaseBlocker, IDshHostLease, staleHostByPluginFiles } from '../common/dshHostLease.js';
import { SANDBOX_FALLBACK_MODE, SANDBOX_FALLBACK_ROOT } from '../common/dshSandboxCompat.js';
import { probeLabelWriteOnce } from './dshSandboxProbe.js';
import { DshBridgeClient, DshBridgeError } from './dshBridgeClient.js';
import { IStartupDeadline, createStartupDeadline, startupExpiryMessage } from './dshStartupDeadline.js';
import { connectStartupBridge } from './dshStartupBridge.js';
import { normalizeExistingPath, readStoreMetadataValue, repairStoreMetadataContent } from './dshStoreMetadata.js';
import { DshHostLeaseStore, pidAlive } from './dshHostLeaseStore.js';
import { stagePluginDir } from './dshPluginStaging.js';
import { upgradeBundledPluginFromSeed } from './dshBundledSeedUpgrade.js';
import { orphanLeaseCandidates } from '../common/dshHostRunOwnership.js';
import { allocateLoopbackHostPort, readPreferredHostPort, reclaimLoopbackPort, rememberHostPort, resolveHostPort } from './dshHostPortManager.js';
import { prepareProfilePluginWrites, reapOrphanHosts } from './dshHostReaper.js';
import { repairBundledPluginFiles, repairProfileDeps } from './dshProfileDepsRepair.js';
import { detectBundledLockDrift, copyProfileSeed, hasBundledOfficialComputerUse, IBundledPluginSyncResult, isBundledRepoPluginName, planProfileRuntimeSync, profileSeedDirFor, readProfileRuntimeMarker, readProfileRuntimeVersion, syncBundledPluginDirs, syncProfilePluginLayer, writeProfileRuntimeMarker } from './dshProfileRuntimeSync.js';
import { bundledArchiveConverged, bundledArchiveDriftText, readBundledArchiveReconcile } from './dshBundledArchiveReconcile.js';
import { createSharedProfile, isSharedProfile, isSharedSeedInRuntimeTree, materializeSharedProfile, removeProfileSafely, sharedProfileEnabled, unlinkSharedNodeModules } from './dshSharedProfile.js';
import { DshRuntimeError, DshRuntimeManager, injectBundledPnpm, IResolvedDsh, IResolvedNode, sanitizedEnv } from './dshRuntimeManager.js';
import { IDshHealthReport, IHostActivity, summarizeHealth } from '../common/dshUpgrade.js';
// ★ 2026-10-19：内置 agent 的**代码真源**（`getBuiltinAgents`）与它到 md 的序列化（`buildAgentMd`）。
//   dsh 侧的 agents 模块（`vssaros-agents`）此前**只扫用户目录** ⇒ 内置 agent 一个都列不出来 ✗；
//   Host 进程读不到产品源码 ⇒ 启动期在这里把真源生成成 md 副本，再把目录绝对路径写进覆盖层。
//   ⚠ 真源只有一个（`common/builtinAgents.ts`）；这里是**产物交付**，不是第二个真源。
import { getBuiltinAgents } from '../../agentStudio/common/builtinAgents.js';
import { buildAgentMd } from '../../agentStudio/common/agentMdFormat.js';

const isWindows = process.platform === 'win32';
const LOG_LIMIT = 400;

/** dsh 页面实时事件走的 WebSocket mux 路径（`dsh-api-gateway` 的 `REMOTE_STREAM_MUX_PATH`）。 */
const DSH_MUX_PATH = '/api/remote.mux';

/**
 * 探一次 mux 升级路由**是否已注册**（不带 cookie，绝不会被放行）。
 *
 * 为什么能区分（2026-10-20 读官方源码确认）：
 *   · `dsh-host-webserver` upgrade 处理：路由未注册 ⇒ `socket.destroy()`，**没有任何 HTTP 响应**；
 *   · `dsh-api-gateway` 的 mux handler：已注册但未认证 ⇒ `rejectRemoteStreamUpgrade` 回 401/403/409。
 *   ⇒ 收到任何 HTTP 响应 = 路由已在；连接被直接掐断 / 超时 = 还没注册。
 * 而 mux 路由要等 `appReady`（整个 boot 返回）才注册，比我们判定 ready 用的 bridge hello 晚 ——
 * 这段时间里页面的实时事件连接每一代都失败，只能按 0.5/1/2/4/8 s 退避重试。
 * @returns HTTP 状态码（101 也算）；未注册 / 超时 / 出错返回 `undefined`。
 */
function probeMuxRouteOnce(origin: string, timeoutMs: number): Promise<number | undefined> {
	return new Promise(resolvePromise => {
		let done = false;
		let req: ClientRequest | undefined;
		const timer = setTimeout(() => finish(undefined), timeoutMs);
		function finish(v: number | undefined): void {
			if (done) {
				return;
			}
			done = true;
			clearTimeout(timer);
			try { req?.destroy(); } catch { /* 探针收尾失败无所谓 */ }
			resolvePromise(v);
		}
		try {
			const u = new URL(DSH_MUX_PATH, origin);
			req = httpRequest({
				hostname: u.hostname,
				port: u.port,
				path: u.pathname,
				method: 'GET',
				headers: {
					'Connection': 'Upgrade',
					'Upgrade': 'websocket',
					'Sec-WebSocket-Version': '13',
					'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
				},
			});
		} catch {
			finish(undefined);
			return;
		}
		req.on('response', res => { res.resume(); finish(res.statusCode ?? 0); });
		req.on('upgrade', (_res, socket) => { socket.destroy(); finish(101); });
		req.on('error', () => finish(undefined));
		req.on('close', () => finish(undefined));
		req.end();
	});
}

/**
 * 随包媒体二进制目录（`ffmpeg` / `ffprobe` / `yt-dlp` / `whisper-cli` 都在里面；2026-10-15）。
 *
 * 解析优先级（与 `voxLaunchChannel.findBuiltinBin` 同口径，避免两处漂移）：
 *   ① 打包后 `process.resourcesPath/saros/bin`；
 *   ② dev：IDE 以**仓库根**为 cwd 启动 ⇒ `cwd/build/saros/bin`。
 *
 * ⚠ **不要用本文件路径当锚点**（CJS 的目录变量 / ESM 的 import-meta URL）：本模块所在的打包产物里
 * 它们**不存在/不可用**（2026-10-15 实测：Host 启动即报"目录变量未定义" —— 这是本函数第一版的坑 ✓；
 * 守卫见 `dshHostConfig.test.ts` 的"不漂移"那条 —— 它会拦这两个标识符）。
 * cwd 不是仓库根时退回 `undefined`（不注入 ⇒ 行为与改动前一致，**绝不能让定位失败变成启动失败** ✓）。
 */
function bundledMediaBinDir(): string | undefined {
	const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
	if (resourcesPath) {
		const packaged = join(resourcesPath, 'saros', 'bin');
		if (existsSync(packaged)) { return packaged; }
	}
	const devCandidate = join(process.cwd(), 'build', 'saros', 'bin');
	return existsSync(devCandidate) ? devCandidate : undefined;
}

/** 在指定根下有限深度找某个文件，返回所在目录。 */
export function findMediaBinDirs(root: string, fileNames: readonly string[], depth = 5): Map<string, string> {
	const found = new Map<string, string>();
	const wanted = new Set(fileNames.map(name => name.toLowerCase()));
	const visit = (dir: string, remaining: number): void => {
		if (remaining < 0 || found.size === wanted.size) { return; }
		let entries: { name: string; isFile(): boolean; isDirectory(): boolean }[];
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			const name = entry.name.toLowerCase();
			if (entry.isFile() && wanted.has(name) && !found.has(name)) { found.set(name, dir); }
			else if (entry.isDirectory()) { visit(join(dir, entry.name), remaining - 1); }
			if (found.size === wanted.size) { return; }
		}
	};
	visit(root, depth);
	return found;
}

/**
 * Host 需要看到的媒体目录：
 *   1. 首启组件安装的 `<userData>/components/media/current`（managed 包）；
 *   2. 随包 resources/saros/bin；
 *   3. winget 安装的 FFmpeg / yt-dlp 包目录（Gyan 的 bin 不在 WinGet\Links）；
 *   4. Homebrew / 发行版默认目录。
 *
 * 只返回存在的目录；全部搜索失败时退回原来的 bundled 行为，绝不让 PATH 注入变成启动失败。
 */
function mediaBinDirsForHost(componentRoot: string | undefined): string[] {
	const out: string[] = [];
	const push = (dir: string | undefined): void => {
		if (dir && existsSync(dir) && !out.some(existing => existing.toLowerCase() === dir.toLowerCase())) { out.push(dir); }
	};
	if (componentRoot) { push(join(componentRoot, 'media', 'current')); }
	push(bundledMediaBinDir());

	if (process.platform === 'win32') {
		const localAppData = process.env.LOCALAPPDATA;
		if (localAppData) {
			push(join(localAppData, 'Microsoft', 'WinGet', 'Links'));
			const packages = join(localAppData, 'Microsoft', 'WinGet', 'Packages');
			if (existsSync(packages)) {
				let entries: { name: string; isFile(): boolean; isDirectory(): boolean }[];
				try { entries = readdirSync(packages, { withFileTypes: true }); } catch { entries = []; }
				for (const entry of entries) {
					if (!entry.isDirectory() || !/ffmpeg|yt-dlp/i.test(entry.name)) { continue; }
					const root = join(packages, entry.name);
					const files = ['ffmpeg.exe', 'yt-dlp.exe'];
					const found = findMediaBinDirs(root, files);
					for (const file of files) { push(found.get(file)); }
				}
			}
			if (process.env.ProgramFiles) { push(join(process.env.ProgramFiles, 'ffmpeg', 'bin')); }
		}
	} else if (process.platform === 'darwin') {
		push('/opt/homebrew/bin');
		push('/usr/local/bin');
		push('/opt/local/bin');
	} else {
		push('/usr/bin');
		push('/usr/local/bin');
		push('/snap/bin');
	}
	return out;
}

/** Host 冷启分段计时（`ready in` 的拆账；打点与量化误差说明见 `_awaitReady`）。 */
interface IDshHostBootTiming {
	/** spawn → Host 第一行输出（node 引导 + dsh 核心 + cordis 装配段）。 */
	readonly spawnToFirstOutputMs?: number;
	/** 首行输出 → ready（其余插件 apply + web server 段）。 */
	readonly firstOutputToReadyMs?: number;
}
/**
 * **安静预算**：多久没有任何进展才认为 Host 卡住了（保留旧的 60s 口径）。
 *
 * ⚠ 它不再是"总时长"：真机实测（p3-16）冷机器上 Host 正在"安装伴生插件（1/3）"时会被固定 60s 判成
 * "启动失败"——明明在动。改成进度感知（见 {@link createStartupDeadline}）：有进展就续期，
 * 上限见 {@link STARTUP_MAX_MS}。
 */
const STARTUP_TIMEOUT_MS = 60_000;
/** 启动总时长上限：无论多有进展都不放过的兜底（否则刷日志的坏进程能永远吊住 UI）。 */
const STARTUP_MAX_MS = 300_000;
/** URL 行出现后，再给控制桥多少时间完成握手（伴生插件在 Host 内与 webServer 同时激活）。 */
const BRIDGE_GRACE_MS = 8_000;
/** 等待就绪期间多久看一次"这次启动是否已被换代"（2026-11-06，见 `_awaitReady` 的 staleWatch）。 */
const STALE_START_POLL_MS = 100;
/** keepAlive 模式 ready 之后读 Host 日志的间隔（ready 前是 400ms；之后只为不丢日志，降频即可）。 */
const POST_READY_LOG_POLL_MS = 2_000;

/** `NODE_COMPILE_CACHE` 从 Node 22.1 起可用（版本串形如 `v22.22.1` / `22.22.1`；认不出就不开）。 */
export function supportsCompileCache(version: string | undefined): boolean {
	const match = /^v?(\d+)\.(\d+)/.exec(String(version ?? '').trim());
	if (!match) {
		return false;
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	return major > 22 || (major === 22 && minor >= 1);
}

/**
 * 归一化插件**入口文件**的内容：**CRLF → LF** + 去 UTF-8 BOM（★ 2026-10-29）。
 *
 * ## 为什么
 * 指纹（暂存目录名）与"已装副本是否陈旧"的判据都按**字节**比。Windows 上工作区与打包产物是 CRLF、
 * git 里是 LF ⇒ **逐行完全相同**的内容也会被判成"同版本但内容变了" ⇒ 每次启动都强制重装 ⇒
 * `_pluginsStale` ⇒ 不复用常驻 Host ⇒ 每次都冷启。
 * 真机现场：`@vssaros/dsh-kb@0.5.58` 每次启动都 `installing ... (was 0.5.58)`
 * （随包 574605 字节 CRLF vs 仓库 565802 字节 LF，长度差 8803 = 行数 ⇒ 逐行完全相同）。
 *
 * ## 边界
 * ⚠ 只归一化**换行与 BOM**，不碰其它字节（空白、缩进、编码）⇒ 真正的内容差异仍然会被判出来 ✓。
 * ⚠ Node 读 JS 时本身忽略 BOM ⇒ 去 BOM 不改变语义 ✓。
 * ⚠ 单独一个 CR（老 Mac 换行）不归一化 —— 极罕见，且归一化它会掩盖真实差异。
 */
export function normalizeEntryText(text: string): string {
	return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

/**
 * 运行时解析结果的**落盘缓存**（2026-11-28）。
 *
 * 为什么：`resolveNode` 要 675ms、`resolveDsh` 要 198ms，而这两步的结果在一台机器上几乎不变
 * （除非换运行时/升级）。Host 会反复冷启动 ⇒ 每次都重付这近 1 秒。
 *
 * 安全边界（宁可慢，不可跑错解释器）：
 *  · 缓存里记录的 `nodePath` 与 `dshBin` **必须仍然存在**，否则当未命中、回退真实探测；
 *  · 缓存带 `key`（`nodePath|runtimePath`），入参一变即失效；
 *  · 缓存文件损坏 / 读不动 ⇒ 当未命中（永不因为缓存而阻断启动）。
 */
export async function readRuntimeResolveCache(
	file: string,
	key: string,
): Promise<{ node: IResolvedNode; dsh: IResolvedDsh } | undefined> {
	try {
		const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as {
			key?: unknown; node?: IResolvedNode; dsh?: IResolvedDsh;
		};
		if (raw?.key !== key || !raw.node || !raw.dsh) {
			return undefined;
		}
		if (!raw.node.path || !existsSync(raw.node.path)) {
			return undefined;
		}
		if (!raw.dsh.bin || !existsSync(raw.dsh.bin)) {
			return undefined;
		}
		return { node: raw.node, dsh: raw.dsh };
	} catch {
		return undefined;
	}
}

/** 写落盘缓存；失败不影响启动（`runDir` 不可写时静默降级为纯内存缓存）。 */
export async function writeRuntimeResolveCache(
	file: string,
	key: string,
	node: IResolvedNode,
	dsh: IResolvedDsh,
): Promise<void> {
	await fsp.mkdir(dirname(file), { recursive: true });
	await fsp.writeFile(file, JSON.stringify({ key, node, dsh }), { mode: 0o600 });
}
/** 另一个实例正在启动 Host 时，等它写出租约的最长时间。 */
const START_LOCK_WAIT_MS = 30_000;
/** 复用中桥断开后，等拥有者重启并写新租约的时间。 */
const READOPT_WAIT_MS = 20_000;

export interface IDshHostSupervisorOptions {
	readonly runtime: DshRuntimeManager;
	/** 运行期临时文件（覆盖层、Unix socket）目录。 */
	readonly runDir: string;
	/** 随产品分发的伴生插件目录（含 package.json）；不存在时跳过安装，以 URL 行兜底。 */
	readonly bridgePluginDir: string | undefined;
	/** 随产品分发的 foundation 插件目录（重构 1.3 共享服务）；不存在时跳过安装。 */
	readonly foundationPluginDir: string | undefined;
	/** 随包插件资源基础 Host 包目录；不存在时跳过安装。 */
	readonly pluginResourcesPluginDir?: string;
	/** 随产品分发的工作台宿主插件目录（`@vssaros/dsh-workbenches`）；不存在时跳过安装。 */
	readonly workbenchesPluginDir?: string;
	/** 随产品分发的 chat-surface 插件目录（聊天框绑定会话用）；不存在时跳过安装。 */
	readonly chatSurfacePluginDir: string | undefined;
	/**
	 * 随产品分发的**知识库 `@` 引用源**插件目录（`@vssaros/dsh-kb-refs`，2026-10-14 P1-1）；
	 * 不存在时跳过安装 ⇒ 聊天框里就没有「知识库」那组 `@` 候选（其余一切不受影响 ✓）。
	 */
	readonly kbRefsPluginDir?: string;
	/**
	 * 随产品分发的 **Host 侧 `browser` 插件**目录（README 4.69 Step 1）；不存在时跳过安装。
	 * 缺省 undefined ⇒ 老构建/没带该包时行为与从前一致。
	 */
	readonly browserPluginDir?: string;
	/** Office 模板插件目录（`dsh-plugins/vssaros-office-template`；纯 host 工具插件，必须显式给）。 */
	readonly officeTemplatePluginDir?: string;
	/** 随产品分发的 **Host 侧 `unreal_*` 插件**目录（同上）。 */
	readonly unrealPluginDir?: string;
	/**
	 * 随包 **vendored 的第三方技能包**目录（`dsh-plugins/vssaros-archify/`；上游 `tt-a1i/archify`，MIT）。
	 *
	 * 为什么不是"随包模块插件"：它没有 `vssaros.module`（是**技能 bundle**、不是我们的 UI 模块）⇒ 走**伴生插件**
	 * 这条一起装（与 browser / unreal 同路径 ✓），且**不**进插件中心「随包」段（那段只列模块 ✓）。
	 * 缺省 undefined ⇒ 老构建/没带该目录时行为与从前一致 ✓（取舍与 provenance：`vssaros-archify/VENDOR.md`）。
	 */
	readonly archifyPluginDir?: string;
	/**
	 * 随包 **vendored 第三方 `dsh-ego-browser`** 目录（`dsh-plugins/dsh-ego-browser/`；上游 v0.14.1，MIT）。
	 *
	 * 与 archify 同一条"存在才装"的伴生路径（它没有 `vssaros.module`：不是我们的 UI 模块）。
	 * 2026-11-19 起替代自研薄接入 `@vssaros/dsh-ego`（两者 `ego_status` 重名 ⇒ 不能并存）。
	 * 装不上不影响启动：只是没有 agent 专属浏览器那套 `ego_*` 工具，`vssaros-browser` 照常可用。
	 */
	readonly egoBrowserPluginDir?: string;
	/**
	 * 随包 **vendored 第三方 `dsh-vision-router`** 目录（`dsh-plugins/dsh-vision-router/`；上游 v3.4.0，MIT）。
	 *
	 * 与 archify / ego-browser 同一条"存在才装"的伴生路径（它没有 `vssaros.module`）。
	 * 2026-11-19 起内置：图片轮视觉路由 + 14 个 `vision_*` 工具；与 `vssaros-media` 的
	 * `vision_analyze` 不重名 ⇒ 并存。装不上不影响启动（只是没有像素工具链）。
	 * ⚠ 它带 5 个真实运行时依赖：产品构建期由种子烘进去（装机后零网络），
	 *   dev 全新 profile 的伴生安装需要一次网络 —— 口径见该目录 `VENDOR.md`。
	 */
	readonly visionRouterPluginDir?: string;
	/**
	 * **work item 内核**目录（`dsh-plugins/vssaros-workitem/`，2026-10-31）。
	 *
	 * 与 archify / ego 同一条"存在才装"的伴生路径（同样没有 `vssaros.module`）。
	 * ⚠ 装不上**不是**"少一个可选能力"：`vssaros-loop` 与群聊的派发/记账都经它的服务
	 *   —— 缺了会在调用时报"组合里缺 @vssaros/dsh-workitem"（fail-fast，不静默降级）。
	 * ⚠ 顺序要求：排在 `loopPluginDir` 与模块插件**之前**（见伴生安装清单的先后）。
	 */
	readonly workItemPluginDir?: string;
	/**
	 * 随包 **vendored 第三方 `dsh-better-sidebar`** 目录
	 * (`dsh-plugins/dsh-better-sidebar/`；上游 `omdsh-dev/DSH-better-sidebar` v0.32.1，MIT)。
	 *
	 * 与 archify / ego-browser / vision-router 同一条"存在才装"的伴生路径（没有 `vssaros.module`）。
	 * 2026-11-19 起内置：宿主原生右栏 tab + 自绘底部工作台，文件树 / 编辑器 / Git / Tasks /
	 * 侧边对话，按会话隔离。装不上不影响启动（只是没有那一套工作台）。
	 * ⚠ 32 个真实运行时依赖：产品构建期由种子烘进去（装机后零网络），dev 全新 profile
	 *   需要一次网络。⚠ 上游已移除工作区路径围栏、且会接管宿主起始页 —— 见 `VENDOR.md`。
	 */
	/** 随包 Folio 右栏编辑器目录（`dsh-plugins/vssaros-folio/`）。 */
	readonly folioPluginDir?: string;
	readonly betterSidebarPluginDir?: string;
	/**
	 * 随包 **vendored 第三方 `dsh-deep-ptc-mode`** 目录
	 * (`dsh-plugins/dsh-deep-ptc-mode/`；上游 `lishize20040802-rgb/dsh-deep-ptc-mode` v2.3.0，MIT)。
	 *
	 * 2026-11-21 起**默认安装**（用户要求）：与 archify / ego-browser / vision-router / better-sidebar
	 * 同一条"存在才装"的伴生路径（没有 `vssaros.module`）。装不上不影响启动，只是模式菜单里少
	 * 一个「深度 PTC 模式」。
	 * ⚠ vssaros-standard / vssaros-ptc 两份 preset 已删除（2026-12-03 用户要求「③ 删定义」），默认 preset 改为 `deep-ptc`；上游从宿主官方 PTC 声明派生。
	 *   上游从宿主官方 PTC 声明派生，与已删除的 `vssaros-ptc` 模块组成
	 *   不同 ⇒ 真机核对要点见该目录 `VENDOR.md`。
	 */
	readonly deepPtcModePluginDir?: string;
	/** 随包 vendored 的第三方 `@nanmicoder/dsh-agent-teams` 目录（`dsh-plugins/agent-teams-vendored/`）。 */
	readonly agentTeamsPluginDir?: string;
	/**
	 * **无人值守循环**目录（`dsh-plugins/vssaros-loop/`，2026-10-30）。
	 * 与 workitem 同一条伴生路径；必须在 workitem **之后**装（它 `ctx.inject(['vssarosWorkItems'])` 等内核）。
	 */
	readonly loopPluginDir?: string;
	/**
	 * 随产品分发的**模块插件**（`[包名, 目录]`；由 channel 用 `listBundledPlugins` 自发现）。
	 * 2026-10-11 起**全部随包自动安装**（用户要求）：agents / skills / mcp / kb / memory / codebase /
	 * kanban / workflow / dashboard / ide。空数组合法（老构建没带 `dsh-plugins/`）。
	 */
	readonly modulePluginDirs: readonly (readonly [string, string])[];
	/**
	 * **静态真源**的随包模块插件名（`DSH_BUILTIN_MODULES` 里 `planned !== true` 的 `pluginName`）。
	 *
	 * 为什么要它（2026-10-28）：`modulePluginDirs` 是**扫 `dsh-plugins/` 目录**得到的 —— 目录被删空/
	 * 改名时，该模块就从清单里**静静消失**，`dsh plugin add` 的 bundle 集合随之变窄、profile 里那条被摘掉，
	 * 而启动流程**一行报错都没有**（现场：kb / kanban 两个目录被删空 ⇒ 知识库/看板工作台打开一片空白，
	 * 只有用户报障才发现）。⇒ 启动时用静态表与扫描结果对账，缺一个就记日志 + 进 `_startupPluginProblems`。
	 * 缺省 undefined ⇒ 老构建/单测夹具行为不变。
	 */
	readonly expectedModulePlugins?: readonly string[];
	/** 未显式配置 dshHome 时使用的目录；undefined 表示沿用 `$DSH_HOME` / dsh 默认 `~/.dsh`。 */
	readonly defaultDshHome: string | undefined;
	/** 用户可选组件根（`<userData>/components`）；Office 从 `<root>/office/current` 发现。 */
	readonly componentRoot?: string;
	readonly instanceId: string;
	readonly log: (line: string) => void;
	/** 启动阶段进度（给状态区做实时反馈）；缺省 = 只记日志。 */
	readonly onProgress?: (line: string) => void;
	/**
	 * **反向通道（Host → IDE）**的处理器。
	 *
	 * 由 VsSaros 侧提供（`DshHarnessChannel` 的授权闸门），在**桥客户端创建时**就地注册。
	 * 为什么不做成"状态变化时由外部注册"：桥客户端建好之前状态可能已经是 `running`（并且之后不再变化），
	 * 那样注册会被**永久跳过**——真机 e2e 抓到过：客户端对 `ide.request` 回
	 * `IDE 侧没有处理 ide.request`（README 4.55）。这里注册不留时序窗口。
	 */
	readonly reverseRequestHandler?: (request: IBridgeReverseRequest) => unknown;
}

export interface IDshHostConnection {
	readonly origin: string;
	readonly authUrl: string;
	readonly startupId?: string;
}

/** 日志中屏蔽 token（URL 行带着进程启动 token）。 */
export function redactSecrets(line: string): string {
	return line.replace(/([?&]token=)[^\s&"'<>]+/g, '$1<redacted>');
}

/**
 * ★ 2026-12-17：Host 启动失败时把**根因行**放到错误信息最前面。
 * 原来只取 `this._log.slice(-8)`，EADDRINUSE 那行被后续插件日志挤掉 ⇒ 用户只看到堆栈 +
 * 「飞书入站 / 浏览器不可达」等噪音，看不出是端口冲突。尾部上下文仍保留，便于排查。
 */
function hostFailureDetail(log: readonly string[]): string {
	const tail = log.slice(-8);
	const root = [...log].reverse().find(line => /\bError:|\berror\s+[\w-]+:|startup failed|did not activate/i.test(line));
	return root && !tail.includes(root) ? [root, ...tail].join(' | ') : tail.join(' | ');
}

/**
 * 推导 pnpm 会实际解析到的 store 目录（用来校正种子带来的 storeDir）。
 *
 * pnpm 的默认店不是常量：**先看 `<项目所在盘>:\\.pnpm-store\\v<N>` 是否已存在，存在就用它，
 * 否则退回用户级 `%LOCALAPPDATA%\\pnpm\\store\\v<N>`**（实测：仓库在 G: 且 `G:\\.pnpm-store\\v10`
 * 已存在 → `G:\\.pnpm-store\\v10`；在 C: 的临时目录 → `C:\\Users\\…\\AppData\\Local\\pnpm\\store\\v10`）。
 * POSIX 上则是 `~/.local/share/pnpm/store/v<N>`（macOS 为 `~/Library/pnpm/store/v<N>`）。
 *
 * 为什么要算它：profile 的 `node_modules/.modules.yaml` 是**从构建期的种子拷来的**，里面记着构建机
 * 仓库盘上的店；profile 通常在别的盘（userData 在 C:）⇒ 与 pnpm 解析值不符，
 * `dsh plugin add` 直接 `ERR_PNPM_UNEXPECTED_STORE`（实测：只改 virtualStoreDir 仍复现）。
 * @param profileDir - profile 根目录（决定盘符）。
 * @param storeVersion - 种子里记的 store 版本后缀（如 `v10`）。
 * @returns 期望的 store 目录，无法判定时返回 undefined（保持原值）。
 */
export function resolveExpectedStoreDir(profileDir: string, storeVersion: string): string | undefined {
	if (process.platform === 'win32') {
		const drive = /^([A-Za-z]):/.exec(profileDir)?.[1];
		const driveStore = drive ? `${drive}:${'\\'}.pnpm-store${'\\'}v${storeVersion}` : undefined;
		if (driveStore && existsSync(driveStore)) {
			return driveStore;
		}
		const localAppData = process.env['LOCALAPPDATA'];
		return localAppData ? join(localAppData, 'pnpm', 'store', `v${storeVersion}`) : driveStore;
	}
	const base = process.platform === 'darwin'
		? join(homedir(), 'Library', 'pnpm', 'store')
		: join(process.env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'), 'pnpm', 'store');
	return join(base, `v${storeVersion}`);
}

export class DshHostSupervisor extends Disposable {

	private readonly _onDidChangeStatus = this._register(new Emitter<IDshHostStatus>());
	readonly onDidChangeStatus: Event<IDshHostStatus> = this._onDidChangeStatus.event;

	/**
	 * ★ 2026-10-20：新起的 Host 的 mux 升级路由**第一次可用**（见 `probeMuxRouteOnce`）。
	 * 渠道层据此通知页面：dsh 连接还在退避时立刻 `reconnect()`，不必再等剩下的 4/8 s 档。
	 */
	private readonly _onMuxReady = this._register(new Emitter<{ readonly afterReadyMs: number; readonly probes: number; readonly status: number }>());
	readonly onMuxReady: Event<{ readonly afterReadyMs: number; readonly probes: number; readonly status: number }> = this._onMuxReady.event;
	/** P0-3：URL 行一解析出 origin/authUrl 就通知视图层预热 cookie，不等 running。 */
	private readonly _onEarlyAuth = this._register(new Emitter<IDshHostConnection>());
	readonly onEarlyAuth: Event<IDshHostConnection> = this._onEarlyAuth.event;
	/** P0-3：starting 期间提前探到的 mux 结果，running 后再置位/广播。 */
	private _muxProbePending: { readonly generation: number; readonly afterReadyMs: number; readonly probes: number; readonly status: number } | undefined;
	private _muxProbeStarted = false;
	private _muxReadyPublished = false;
	private _readyAt = 0;
	/** 单轮 `_doStart` 内随包源目录的入口内容缓存（只缓存只读源 `bundledDir`，绝不缓存会被写入的 `installedDir`）。 */
	private _bundledEntryCache: Map<string, string | undefined> | undefined;
	/**
	 * 运行时解析结果缓存（2026-11-28）。
	 *
	 * `resolveNode` / `resolveDsh` 每次冷启动要 1.1s + 0.5s（真机 `resolve-node=1111ms`、
	 * `resolve-dsh=490ms`），而 Host 在一次 app 生命周期里会被反复重启（改插件、崩了重拉）。
	 * 同一组入参在同一进程内的解析结果不会变 ⇒ 按入参缓存，第二次起这两步近乎 0。
	 * ⚠ 入参变化（换 nodePath/runtimePath）时 key 不同，自然重新解析，不会拿到旧结果。
	 */
	private _runtimeCache = new Map<string, { node?: IResolvedNode; dsh?: IResolvedDsh }>();

	private _status: IDshHostStatus = { state: 'stopped', bridge: 'none' };
	private _child: ChildProcess | undefined;
	private _bridge: DshBridgeClient | undefined;

	/**
	 * ★ 2026-10-29：Host 的 mux 升级路由**是否已注册**。
	 *
	 * Host 说 "ready"（bridge hello 通了）时，mux 路由往往**还没注册**（真机 +4.8s ~ +11.4s）⇒
	 * 这段时间里任何 `session.start` 都会失败 ⇒ 桌面窗口要么弹"假失败"黄条，要么退避白等 8~16s。
	 * ⇒ 这里把"路由已通"做成状态里的一等公民（`IDshHostStatus.muxReady`），渲染进程据此**先等再发起**。
	 *
	 * 复用既有 Host 时直接置 true：那个 Host 早就 ready 过了，路由必然已注册。
	 */
	private _muxReady = false;

	/**
	 * 把反向通道（Host → IDE）的处理器就地挂到**刚建好的**桥客户端上。
	 * 两个创建点（冷启动 / 复用 Host）都要调：漏一个就会出现"重新连上以后驱不动 IDE"。
	 */
	private _registerReverseHandler(bridge: DshBridgeClient): void {
		if (this._opts.reverseRequestHandler) {
			bridge.setReverseRequestHandler(this._opts.reverseRequestHandler);
		}
	}
	private _connection: IDshHostConnection | undefined;
	private _overlayFile: string | undefined;
	/** 看板插件的当前工作区覆盖层（`--patch`，与 bridge 覆盖层同生命周期）。 */
	private _kanbanOverlayFile: string | undefined;
	/** 代码图谱插件的工作区根覆盖层（`--patch`，同上）。 */
	private _codebaseOverlayFile: string | undefined;
	/**
	 * 上一次收到的启动请求（用来判断"在跑的时候又发来了**不同**的选项"）。
	 * 不是为了复用——Host 在跑时 `start()` 一律原样复用、新选项不生效（见那里的注释）。
	 */
	private _requestedOptions: IDshHostStartOptions | undefined;
	/** MCP 服务器覆盖层（由 `~/.vssaros/mcp.json` 渲染，每次启动重建）。 */
	private _mcpOverlayFile: string | undefined;
	/** 技能库覆盖层（VsSaros 内置+用户技能目录，每次启动重建）。 */
	private _skillsOverlayFile: string | undefined;
	/** agents 模块的 agent 目录覆盖层（`config.agentsRoot`，每次启动重建；dev/生产数据根不同）。 */
	private _agentsOverlayFile: string | undefined;
	/** 数据根覆盖层（`config.dataRoot` × 4 + mcp 的 `config.path`；每次启动重建）。 */
	private _dataRootOverlayFile: string | undefined;
	/** 沙箱降级覆盖层（**只在启动期探针探不通时才有**，见 `common/dshSandboxCompat.ts`）。 */
	private _sandboxOverlayFile: string | undefined;
	/** 沙箱探针的失败说明**只 warn 一次**（Host 会被反复重启：换工作区/装插件/白屏自愈都会 ✗）。 */
	private _sandboxProbeLogged = false;
	/** 多实例复用（方案 7.5）：本次运行是复用别人的 Host，以及本进程作为拥有者写出租约的 pid。 */
	private _reused = false;
	/** 关闭 IDE 时保留 Host 常驻（来自最近一次 start 的选项；桥插件的空闲 TTL 是防孤儿兜底）。 */
	private _keepAlive = false;
	/**
	 * **插件代码在磁盘上换了版本，而常驻 Host 内存里还是旧版** ⇒ 下一次 `start()` 必须换进程。
	 *
	 * 为什么非要有这个标记（2026-10-11 实测踩到，代价是排查一整晚）：
	 * dsh 的 web server 把插件**前端** chunk 从磁盘现读给页面，而插件的**模块半边**是 Host 启动时
	 * require 进来的 ⇒ 只更新磁盘不换进程，就会得到"前端是新的、后端是旧的"这种最误导的组合 ✗。
	 * 现场：profile 依赖已指向 `@vssaros/dsh-agents@0.1.7`（`presetId` 是它新加的能力），
	 * 而常驻 Host 内存里是 **0.1.5**（只认 `personaId`）⇒ 人格切换恒回
	 * `HTTP 400：需要 sessionId 与 personaId`，前后端各自都对、合起来没人说得清 ✗✗。
	 *
	 * 为什么不是"安装完立刻杀 Host"：那会打断正在跑的 agent 回合（与本文件里
	 * "选项变了不自动重启"同一条权衡）。这里改成**下一次 start 时换进程** —— 由"用户自己开聊天"
	 * 这个动作触发，代价是他能预期的一次启动等待，而不是无从解释的静默错版本 ✓。
	 */
	private _pluginsStale = false;
	private _appUpdatePreparing = false;
	private _appUpdatePrepared = false;
	private _pluginPatchRunning = false;
	private _pluginWrites = 0;
	/**
	 * 本轮 start 里已判定"控制桥连不上"而拒绝接管的 Host pid（2026-10-30）。
	 * 拿到启动锁后的第二次接管尝试据此跳过它（否则白等一次 10s 桥超时，结论不变）。
	 */
	private _bridgelessLeasePid: number | undefined;
	/**
	 * 最近一次 `_ensureProfileBundles` 的统计（诊断用，2026-10-30）。
	 * 握手退化成 fallback 时拿它直接说出"是不是 bundles 没登记"这件事 —— 否则要人翻好几行日志去猜。
	 */
	private _profileBundlesStats: { existing: number; desired: number; added: number; source: string; bridgeListed: boolean } | undefined;
	/**
	 * 插件自检是否已经自动重启过一次（防抖动）。插件图**健康**时复位 ⇒ 将来"另一批插件又坏掉"时
	 * 还能再自愈一次 ✓（见 `_auditPluginGraph`）。
	 */
	private _pluginAuditRestarted = false;
	/** Preview Notice 抑制版本的读盘缓存（key = dsh bin 路径）。 */
	private _welcomeNoticeCache: { key: string; value: string | undefined } | undefined;
	private _leaseOwnedPid: number | undefined;
	private _leaseStore: DshHostLeaseStore | undefined;
	/** 本次 run 的**拥有者记录**文件（`owner-<runId>.json`；清理时一并删 ✓）。 */
	private _ownershipFile: string | undefined;
	/** 拥有者记录的**心跳**定时器（间隔见 `HOST_RUN_OWNERSHIP_HEARTBEAT_MS`；桥插件据此判"宿主还在"✓）。 */
	private _ownershipHeartbeat: ReturnType<typeof setInterval> | undefined;
	private _starting: Promise<IDshHostStatus> | undefined;
	private _stopping: Promise<void> | undefined;
	/** P2：ready 之后才做、但不阻塞 running/UI 的记账写盘；清理 run 文件前必须等它落地。 */
	private _postReadyBookkeeping: Promise<void> | undefined;
	private _generation = 0;
	/**
	 * 启动阶段**进度感知的截止**（`_appendLog` 里 touch）。
	 * 生命周期只覆盖一次启动等待：`_awaitReady` 建、`finish` 清（见那里的注释）。
	 */
	private _startupDeadline: IStartupDeadline | undefined;
	/**
	 * 本次启动等待期间**控制桥连接失败**的原因（`_awaitReady` 的 connect 失败回调记下）。
	 *
	 * 为什么单独记：桥连不上时 `_awaitReady` 只把它写进日志，随后**安静预算**到点，用户看到的是
	 * "Host 在 60 秒内没有任何进展"——把人引向"进程卡住了"，而真因是"控制桥没握手"（可操作：
	 * 装不上 / 加载失败 / 管道不通）。2026-10-11 实测的真因就是这样：profile 缺官方
	 * `dsh-web-app` ⇒ bridge 永远 pending ⇒ 管道不存在 ⇒ connect ENOENT ⇒ 报成"无进展"。
	 * 记下来后由截止超时把真因一并报出。
	 */
	private _lastBridgeError: string | undefined;
	/**
	 * 本次启动中**没装上**的伴生/随包插件（`名称（应 X，实为 Y）`）。
	 *
	 * 为什么要有它：`_ensurePlugin` 装不上只记日志并继续 ⇒ 缺包的 profile 最终以"启动超时 /
	 * 没有任何进展"结束 ✗，用户在"进程卡住 / 网络 / profile 坏了"之间猜，而真因是某个插件没装上
	 * （2026-07-26 的 web-app 缺失事故就是这个形状）。这份清单进**启动失败文案**，
	 * 与 `_lastBridgeError` 同因同治（文案与截断口径见 `dshStartupDeadline.startupExpiryMessage`）。
	 */
	private _startupPluginProblems: string[] = [];
	private readonly _log: string[] = [];
	/** harness 启动日志的落盘文件（懒建，见 `_appendLog`；一个 supervisor 实例一份）。 */
	private _harnessLogFile: string | undefined;
	/** 落盘写入的串行链（`_appendLog` 用它把异步追加排成队：保序、不阻塞主进程、写不进静默丢弃）。 */
	private _logWriteChain: Promise<void> = Promise.resolve();
	/** 单次运行的监听（桥关闭等），每次停止时清空。 */
	private readonly _runDisposables = this._register(new DisposableStore());

	constructor(private readonly _opts: IDshHostSupervisorOptions) {
		super();
	}

	get status(): IDshHostStatus {
		return this._status;
	}

	get connection(): IDshHostConnection | undefined {
		return this._status.state === 'running' ? this._connection : undefined;
	}

	/**
	 * **向用户要一次确认** —— 给**留在 IDE 侧**的动作类能力用（目前只有 canvas）：经控制桥调 Host 的
	 * `approval.request` ⇒ 走 Host 的审批服务，卡片由 `dsh-client-ui-approval` 渲染，与 dsh 侧能力
	 * 用的是**同一张**卡（README 4.76 / 4.83）。
	 *
	 * ⚠ **超时必须显式给足**：用户确认窗口是 60s（`IDE_CONSENT_TIMEOUT_MS`），而 `DshBridgeClient.call`
	 * 默认只有 10s ⇒ 不传就会变成"每次确认都超时＝被拒"（默认值吃掉业务窗口，与 `ideRequestTimeoutMs`
	 * 慢档那段注释同源的坑）。
	 *
	 * **fail-closed**：桥不在 / 调用失败 / Host 无审批通道 —— 一律算"未允许"，**不退回通知**（README 4.84）。
	 */
	async requestActionConsent(args: { toolName: string; reason: string; displayReason?: { en?: string; zh?: string } }): Promise<boolean> {
		const bridge = this._bridge;
		if (!bridge) {
			this._opts.log('[dshHarness] action consent denied: no bridge（Host 没在跑？）');
			return false;
		}
		try {
			// 60s = 确认窗口本身；留 5s 余量给桥往返（不能小于窗口，否则用户还没来得及点就超时）。
			const outcome = await bridge.call<{ allowed?: boolean; outcome?: string; reason?: string }>(
				'approval.request', args, 65_000,
			);
			if (outcome?.allowed !== true) {
				// 2026-10-22：拒绝原因必须留痕（真机"点安装没反应"就是因为这里静默返回 false，原因 `approval-error` 没人看见）
				this._opts.log(`[dshHarness] action consent not allowed: outcome=${String(outcome?.outcome ?? '')} reason=${String(outcome?.reason ?? '')}`);
			}
			return outcome?.allowed === true;
		} catch (error) {
			this._opts.log(`[dshHarness] action consent denied: ${String((error as Error)?.message ?? error)}`);
			return false;
		}
	}

	get bridge(): DshBridgeClient | undefined {
		return this._bridge && !this._bridge.closed ? this._bridge : undefined;
	}

	getLog(): string[] {
		return [...this._log];
	}

	/** 列出当前 profile 的已装插件（清单 deps + node_modules 实装版本）；未启动时用默认目录只读探测。 */
	listPlugins(): IDshPluginInfo[] {
		const profile = this._status.profile ?? DSH_DEFAULT_PROFILE;
		const home = this._status.dshHome ?? this._opts.defaultDshHome ?? join(homedir(), '.dsh');
		const dir = join(home, 'profiles', profile);
		let deps: Record<string, string> = {};
		try {
			const pkg = JSON.parse(readFileSync(this._profileManifest(profile, { DSH_HOME: home } as NodeJS.ProcessEnv), 'utf8'));
			deps = pkg?.dependencies ?? {};
		} catch {
			return [];
		}
		return Object.entries(deps).map(([name, spec]) => ({
			name,
			spec,
			version: this._readPkgVersion(join(dir, 'node_modules', ...name.split('/'), 'package.json')),
		}));
	}

	/**
	 * 安装（或升级）一个**随包**插件：先复制进 profile，再 `dsh plugin add`。
	 *
	 * 为什么不复用商城的 spec 安装：那条走 Host 内的 `pluginManager`，spec 是 `file:<路径>`，
	 * 而**仓库与 profile 常在不同盘符**（开发机：仓库 G:、userData C:），pnpm 的 `file:` 跨盘符必失败。
	 * 这里与启动时装伴生插件**共用 `_ensurePlugin`**（先暂存到 `<profile>/.vssaros/plugins/<name>-<ver>/`
	 * ⇒ 同盘 ⇒ 可装），所以"能装伴生插件"与"能装随包模块"是同一套机制、同一批坑。
	 *
	 * 装前补一次 profile 初始化 + pnpm 元数据校正：与启动同口径——否则"还没起过 Host 就来装插件"
	 * 会踩到未初始化（或元数据指错目录）的 profile。
	 *
	 * `ok` 判的是**实装版本等于随包版本**（`_ensurePlugin` 装不上时只记日志并继续，不能把
	 * "报了个错然后继续"显示成成功）。
	 */
	installBundledPlugin(name: string, dir: string): Promise<IDshBundledInstallResult> {
		return this._installFromDir(name, dir, 'bundled plugin');
	}

	/**
	 * 安装一个**本地目录**里的插件（「添加插件」段的本地路径分支，通道命令 `InstallLocalPlugin`）。
	 *
	 * 名字与目标版本从该目录的 `package.json` 读；其余与随包一键安装**完全同路**。
	 *
	 * 为什么本地路径也要走这里、不走商城那条：Host 内 `pluginManager` 的安装在**全新 profile** 上
	 * 会把未被 lockfile 声明的那棵树剪掉（实测 `Packages: -43`）并判 `operation-error`——首启用户
	 * 点"安装"必失败（README 4.86、守护测试 `dshFreshProfileInstall.test.ts`）。注册表 / git / tarball
	 * 仍走商城那条：那些需要 pnpm 的解析、取消与进度能力。
	 */
	async installLocalPlugin(dir: string): Promise<IDshBundledInstallResult> {
		const name = this._readPkgField(join(dir, 'package.json'), 'name');
		if (!name) {
			return { name: dir, ok: false, bundledVersion: '', changed: false, error: `${dir} 不是包目录（读不到 package.json 里的 name）` };
		}
		return this._installFromDir(name, dir, 'local plugin');
	}

	/**
	 * 按**任意 spec** 把插件装进 profile（注册表 / git / tarball），**不经 Host 的 `pluginManager`**。
	 *
	 * 为什么要这条（2026-10-13，通道命令 `InstallPluginSpec`）：Host 内 `pluginManager` 的安装在
	 * **全新 profile** 上会把未被 lockfile 声明的那棵树剪掉（实测 `Packages: -43`）并判
	 * `operation-error` ⇒ 首启用户点"安装"必失败（README 4.86、`dshFreshProfileInstall.test.ts`）。
	 * 主进程这条路（`dsh plugin add`，与随包一键安装 / 启动装伴生插件同源）在同一测试里验证过可用 ⇒
	 * 注册表规格改走它（选路真源是 `agentStudio/common/dshPluginTransport.ts` ✓）。
	 *
	 * 代价与互补：**没有**商城那条的进度 / 取消 / 构建脚本批准
	 * ⇒ 界面在这条失败时会**回落**到商城那条（`pluginsView._dshInstallPlugin` 的注释），
	 * 两条路是互补关系，不是取代 ✗。
	 *
	 * `name` 必填：装完要读 `<profile>/node_modules/<name>/package.json` 的版本来**确认真的装上了**
	 * （spec 形态五花八门，读不出名字就无从核对 ⇒ 宁可不装也不给假成功 ✗）。名字由调用方从**预检结果**
	 * 给（`kind: 'registry'` 时一定有 ✓）。
	 *
	 * 返回值的 `bundledVersion` 在这条路上 = **实装版本**（spec 安装没有"随包源版本"这个概念 ✓）。
	 */
	async installPluginSpec(spec: string, name: string): Promise<IDshBundledInstallResult> {
		if (this._appUpdatePreparing || this._appUpdatePrepared || this._pluginPatchRunning || existsSync(join(this.profileDirectory(), DSH_PLUGIN_PATCH_LOCK))) {
			return { name, ok: false, bundledVersion: '', changed: false, error: '更新操作进行中或插件恢复未完成，已阻止并发安装' };
		}
		this._pluginWrites++;
		try { return await this._installPluginSpec(spec, name); }
		finally { this._pluginWrites--; }
	}

	async applyPluginPatchTransaction<T>(apply: (install: (name: string, spec: string) => Promise<IDshBundledInstallResult>) => Promise<T>): Promise<T> {
		if (this._appUpdatePreparing || this._appUpdatePrepared || this._pluginPatchRunning || this._pluginWrites || this._starting || this._stopping || this._reused) {
			throw new Error('插件更新被阻止：Host 正忙、被共享或已有更新操作');
		}
		this._pluginPatchRunning = true;
		try {
			if (this._status.state === 'running') { assertIdleForUpdate(await this.getActivity()); }
			const { profile, dshHome } = this._resolveProfileAndHome();
			const options = this._requestedOptions ?? {};
			const node = await this._opts.runtime.resolveNode(options.nodePath);
			const dsh = await this._opts.runtime.resolveDsh(options.runtimePath, node);
			const env = sanitizedEnv(dshHome ? { DSH_HOME: dshHome } : {});
			injectBundledPnpm(env, node.path, this._appRoot(), line => this._appendLog(line));
			const dir = this._profileDir(profile, env);
			await this._materializeIfShared(dir);
			return await runPluginPatchTransaction(dir, () => apply((name, spec) => this._installPluginSpec(spec, name)), async () => {
				this._pluginsStale = true;
				await this._runDshChecked(node, [dsh.bin, 'plugin', '--profile', profile, 'install', '--frozen-lockfile'], env, 300_000);
			});
		} finally {
			this._pluginPatchRunning = false;
		}
	}

	private async _installPluginSpec(spec: string, name: string): Promise<IDshBundledInstallResult> {
		const cleanSpec = spec.trim();
		const pkgName = name.trim();
		const fail = (error: string): IDshBundledInstallResult =>
			({ name: pkgName || cleanSpec, ok: false, bundledVersion: '', changed: false, error });
		if (!cleanSpec) {
			return fail('spec 不能为空');
		}
		if (!pkgName) {
			return fail('缺少包名：装完要按包名核对版本，读不出名字就不装（先做一次预检）');
		}
		const { profile, dshHome } = this._resolveProfileAndHome();
		const options = this._requestedOptions ?? {};
		let node: IResolvedNode;
		let dsh: IResolvedDsh;
		try {
			node = await this._opts.runtime.resolveNode(options.nodePath);
			dsh = await this._opts.runtime.resolveDsh(options.runtimePath, node);
		} catch (e) {
			return fail(`解析运行时失败：${String((e as Error)?.message ?? e)}`);
		}
		const env = sanitizedEnv(dshHome ? { DSH_HOME: dshHome } : {});
		// ★ 2026-11-21：spec 安装也必须锁到 pin 的 pnpm（此前只有启动路径注入了 shim，
		//   于是「启动装随包插件」与「页面里装第三方插件」用两个版本交替重算 profile 依赖树）。
		injectBundledPnpm(env, node.path, this._appRoot(), line => this._appendLog(line));
		const profileDir = this._profileDir(profile, env);
		const manifest = join(profileDir, 'node_modules', ...pkgName.split('/'), 'package.json');
		const previousVersion = this._readPkgVersion(manifest);
		try {
			if (pkgName === DSH_CHAT_SURFACE_PLUGIN_NAME && await readManagedChatSurface(this._profileSeedDir(profile, dsh))) {
				return fail('This release manages chat-surface; install the bundled plugin instead');
			}
			await this._ensureProfile(node, dsh, profile, env);
			await this._repairSeededStoreMetadata(profileDir);
			await this._materializeIfShared(profileDir);
			this._appendLog(`spec install: ${cleanSpec} (was ${previousVersion ?? 'absent'})`);
			// 走到真正执行安装这一步 ⇒ 与 `_ensurePlugin` 同一口径：任何**已经在跑**的 Host 内存里都不会有它
			//   （新装的 entry 在旧进程里 `failed to import` 且永久不可用）⇒ 下次 start 不接管旧进程 ✓。
			this._pluginsStale = true;
			// 超时 5 分钟：这条没有商城那条的取消能力，不能照抄 900s（否则卡住时用户只能干等）；
			// 组合包首次装依赖一般 1-2 分钟量级，够用 ✓。
			const out = await this._runDshChecked(node, buildPluginAddArgs(dsh.bin, profile, cleanSpec), env, 300_000);
			// ★★ 2026-11-21：pnpm 重物化整棵依赖树会把随包 `file:` 插件的旧 `.pnpm` 目录换掉
			//   ⇒ 仍在跑的 Host 按旧路径 import ⇒ `30 entries did not activate / ENOENT lib/index.js`。
			//   启动前 / 批量安装后都有同一套自愈，spec 安装这条此前没有 ⇒ 装完立刻体检补回。
			const problems = await this._repairProfileAfterInstall(dsh, profile, env, `spec ${cleanSpec}`);
			if (problems.length) {
				this._appendLog(`⚠ ${cleanSpec} 装完仍有 ${problems.length} 个随包插件入口缺失 ⇒ 下次启动会自动重装；界面异常请重启 VsSaros`);
			}
			const after = this._readPkgVersion(manifest);
			if (!after) {
				// 失败要**留全原因**（与 `_ensurePlugin` 同口径：头 + 尾，避免 400 把关键行截掉）
				const clean = redactSecrets(out.trim());
				const kept = clean.length <= 1600 ? clean : `${clean.slice(0, 800)}\n…（中间省略）…\n${clean.slice(-800)}`;
				this._appendLog(`spec install failed; nothing installed: ${kept}`);
				return {
					name: pkgName, ok: false, bundledVersion: '', changed: false,
					...(previousVersion ? { previousVersion } : {}),
					error: `没装上（profile 里读不到 ${pkgName} 的 package.json）——pnpm 输出见 Host / supervisor 日志`,
				};
			}
			const changed = previousVersion !== after;
			this._appendLog(`spec install ok: ${pkgName}@${after}${changed ? '' : '（版本未变）'}`);
			return {
				name: pkgName, ok: true, bundledVersion: after, version: after, changed,
				...(previousVersion ? { previousVersion } : {}),
			};
		} catch (e) {
			return { name: pkgName, ok: false, bundledVersion: '', changed: false, error: String((e as Error)?.message ?? e) };
		}
	}

	/** 上面两条公开安装路径的共用实现（差异只有 label 与调用方给的名字）。 */
	private async _installFromDir(name: string, dir: string, label: string): Promise<IDshBundledInstallResult> {
		if (this._appUpdatePreparing || this._appUpdatePrepared || this._pluginPatchRunning || existsSync(join(this.profileDirectory(), DSH_PLUGIN_PATCH_LOCK))) {
			return { name, ok: false, bundledVersion: '', changed: false, error: '更新操作进行中或插件恢复未完成，已阻止并发安装' };
		}
		this._pluginWrites++;
		try { return await this._doInstallFromDir(name, dir, label); }
		finally { this._pluginWrites--; }
	}

	private async _doInstallFromDir(name: string, dir: string, label: string): Promise<IDshBundledInstallResult> {
		const bundledVersion = this._readPkgVersion(join(dir, 'package.json')) ?? '';
		const { profile, dshHome } = this._resolveProfileAndHome();
		const options = this._requestedOptions ?? {};
		let node: IResolvedNode;
		let dsh: IResolvedDsh;
		try {
			node = await this._opts.runtime.resolveNode(options.nodePath);
			dsh = await this._opts.runtime.resolveDsh(options.runtimePath, node);
		} catch (e) {
			return { name, ok: false, bundledVersion, changed: false, error: `解析运行时失败：${String((e as Error)?.message ?? e)}` };
		}
		const env = sanitizedEnv(dshHome ? { DSH_HOME: dshHome } : {});
		injectBundledPnpm(env, node.path, this._appRoot(), line => this._appendLog(line));
		const profileDir = this._profileDir(profile, env);
		const manifest = (p: string) => join(profileDir, 'node_modules', ...p.split('/'), 'package.json');
		const previousVersion = this._readPkgVersion(manifest(name));
		const base = { name, bundledVersion, ...(previousVersion ? { previousVersion } : {}) };
		try {
			await this._ensureProfile(node, dsh, profile, env);
			await this._repairSeededStoreMetadata(profileDir);
			await this._materializeIfShared(profileDir);
			this._appendLog(`${label} install: ${name}@${bundledVersion || '?'} (was ${previousVersion ?? 'absent'})`);
			const managed = name === DSH_CHAT_SURFACE_PLUGIN_NAME ? await readManagedChatSurface(this._profileSeedDir(profile, dsh)) : undefined;
			if (managed) {
				if (label !== 'bundled plugin') {
					return { ...base, ok: false, changed: false, error: 'This release manages chat-surface; install the bundled plugin instead' };
				}
				// Avoid mutating the running Host's dependency tree. The normal startup
				// path owns the cross-process lease and performs the same migration.
				const current = await managedChatSurfaceMatches(profileDir, managed);
				if (!current) {
					this._pluginsStale = true;
				}
				return { ...base, bundledVersion: managed.version, ok: current, changed: false, ...(current ? { version: managed.version } : { error: 'Restart the Host to reconcile the bundled chat-surface archive' }) };
			}
			const after = await this._ensurePlugin(name, dir, node, dsh, profile, env, label);
			const problems = await this._repairProfileAfterInstall(dsh, profile, env, label);
			if (problems.length) {
				this._appendLog(`⚠ ${label} 装完仍有 ${problems.length} 个随包插件入口缺失 ⇒ 下次启动会自动重装`);
			}
			const ok = !!bundledVersion && after === bundledVersion;
			const changed = ok && previousVersion !== bundledVersion;
			if (ok && label === 'bundled plugin' && isBundledRepoPluginName(name)) {
				this._recordBundledPluginSources(profileDir, [name], 'bundled-seed');
			}
			// ★ 版本真变了 ⇒ 任何**已经在跑**的 Host（含 `host.json` 里那个由别的实例拉起的）内存里都是旧代码，
			//   而页面 chunk 由它从磁盘现读 ⇒ "前端新、后端旧"。标记一下：下一次 `start()` **既不原样复用、
			//   也不接管**旧进程，而是起一个读磁盘新代码的 Host（见 `_pluginsStale` 的注释）。
			// ⚠ 2026-10-12 二次踩：原来只在 `_status.state === 'running'` 时标记 —— 而 IDE 刚启动时装插件，
			//   状态还是 `idle`（Host 尚未接管）⇒ 于是**静默接管**了 18:15 的老进程；那个 Host 内存里缺新版
			//   插件、客户端 chunk 却是新的 ⇒ 聊天页白屏（`uiWorkspace in inactive context`，自动重载两次也
			//   不恢复）+ 更早的 `HTTP 400：需要 sessionId 与 personaId`，都是同一类"新旧混用" ✗✗。
			if (changed) {
				this._pluginsStale = true;
				this._appendLog(`${label}: ${name} ${previousVersion ?? 'absent'} → ${bundledVersion} — 已运行的 Host 内存里是旧代码（页面 chunk 却是新的）；下一次 start 会起新 Host，不接管旧进程`);
			}
			return {
				...base,
				ok,
				...(after ? { version: after } : {}),
				changed,
				...(ok ? {} : { error: `装完仍是 ${after ?? '（未装上）'}，目标版本是 ${bundledVersion || '（未知）'}——详见 Host 日志` }),
			};
		} catch (e) {
			return { ...base, ok: false, changed: false, error: String((e as Error)?.message ?? e) };
		}
	}

	/**
	 * **装完插件后**立刻体检并自愈 profile（★ 2026-11-21 真机）。
	 *
	 * 现场：页面里装 `billion-context` ⇒ `dsh plugin add` 内部的 pnpm 重物化整棵依赖树
	 * （`Packages: +129 -44`，所有随包 `file:` 插件的 `@deepseek-ai/dsh` peer 后缀重算）
	 * ⇒ 每个 `.pnpm/@vssaros+…@<hash>` 目录被删旧建新 ⇒ 仍在跑的 Host 按旧路径 import
	 * ⇒ `30 entries did not activate`，30 条全是 `ENOENT …/lib/index.js`。
	 *
	 * 启动前（`:1782`）与批量安装后（`:1318`）早有同一套自愈，但**运行时安装**（spec /
	 * 本地目录）这条路径此前没有 ⇒ 装一个插件就弄坏一批，只能靠下次启动补救。
	 * ⇒ 复用同一组函数（不另造一套判定），装完立即补回；返回仍缺的入口供调用方提示重启。
	 */
	private async _repairProfileAfterInstall(dsh: IResolvedDsh, profile: string, env: NodeJS.ProcessEnv, label: string): Promise<string[]> {
		const nmDir = join(this._profileDir(profile, env), 'node_modules');
		const bundledRoot = this._bundledPluginsRoot();
		const problems: string[] = [];
		try {
			if (bundledRoot) {
				const managed = await readManagedChatSurface(this._profileSeedDir(profile, dsh));
				const repaired = await repairBundledPluginFiles(bundledRoot, nmDir, line => this._appendLog(line), {
					excludedPlugin: managed ? DSH_CHAT_SURFACE_PLUGIN_NAME : undefined,
				});
				if (managed && !await managedChatSurfaceMatches(dirname(nmDir), managed)) {
					this._pluginsStale = true;
					problems.push(DSH_CHAT_SURFACE_PLUGIN_NAME);
					this._appendLog('Managed chat-surface drifted after plugin install; restart to reconcile from the bundled archive');
				}
				if (repaired.length) {
					this._appendLog(`deps-repair（${label} 装后）: 补回 ${repaired.length} 个随包插件自带文件`);
				}
			}
			const deps = await repairProfileDeps(nmDir, line => this._appendLog(line));
			if (deps.repaired.length) {
				this._appendLog(`deps-repair（${label} 装后）: 补齐 ${deps.repaired.length} 个缺失文件（扫了 ${deps.scanned} 个嵌套副本）`);
			}
			await this._repairBrokenProfileLinks(dsh, profile, env);
			const missing = this._missingBundledPluginEntries(bundledRoot, nmDir);
			if (missing.length) {
				problems.push(...missing);
				this._appendLog(`⚠ ${label} 装后仍有 ${missing.length} 个随包插件入口缺失 ⇒ 需重启 Host：${missing.slice(0, 6).join('、')}`);
			}
		} catch (e) {
			// 不阻断安装结果：补不回来的让 Host 的错误（或下次启动的批量安装）自己显形 ✓
			this._appendLog(`deps-repair（${label} 装后）失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 200)}`);
		}
		return problems;
	}

	/** 逐包核对 `package.json.main`（缺省 `lib/index.js`）在已装副本里是否真在 —— Host 能不能 import 的判据。 */
	private _missingBundledPluginEntries(bundledRoot: string | undefined, nmDir: string): string[] {
		const missing: string[] = [];
		if (!bundledRoot) {
			return missing;
		}
		let entries;
		try {
			entries = readdirSync(bundledRoot, { withFileTypes: true });
		} catch {
			return missing;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			let pkg: { name?: unknown; main?: unknown } | undefined;
			try {
				pkg = JSON.parse(readFileSync(join(bundledRoot, entry.name, 'package.json'), 'utf8'));
			} catch {
				continue;   // 读不动 package.json 的目录不是插件
			}
			if (typeof pkg?.name !== 'string') {
				continue;
			}
			const dest = join(nmDir, ...pkg.name.split('/'));
			if (!existsSync(join(dest, 'package.json'))) {
				continue;   // 没装的交给安装流程，不越权
			}
			const main = typeof pkg.main === 'string' && pkg.main ? pkg.main.replace(/^\.\//, '') : 'lib/index.js';
			if (!existsSync(join(dest, ...main.split('/')))) {
				missing.push(`${pkg.name}（${main}）`);
			}
		}
		return missing;
	}

	/** app 根：由随包插件目录反推（`<app>/dsh-plugins` ⇒ `<app>`），供 dev 侧定位 `node_modules/pnpm`。 */
	private _appRoot(): string | undefined {
		const pluginsRoot = this._bundledPluginsRoot();
		return pluginsRoot ? dirname(pluginsRoot) : undefined;
	}

	/**
	 * 当前 profile 的目录（`<DSH_HOME>/profiles/<profile>`）。
	 * 解析口径与 {@link listPlugins} 一致（Host 未启动时用默认目录只读探测），
	 * 供 VsSaros 自己的 profile 侧文件（插件启停状态）定位。
	 */
	profileDirectory(): string {
		const profile = this._status.profile ?? DSH_DEFAULT_PROFILE;
		const home = this._status.dshHome ?? this._opts.defaultDshHome ?? join(homedir(), '.dsh');
		return join(home, 'profiles', profile);
	}

	/** 实际生效的 `$DSH_HOME`：设置项 → 开发版默认目录 → 环境变量 → `~/.dsh`。 */
	effectiveDshHome(dshHome?: string): string {
		return dshHome?.trim() || this._opts.defaultDshHome || process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
	}

	/**
	 * 是否配过任一 DeepSeek 凭据（决定要不要把官方 deepseek provider 藏出模型选择器）。
	 *
	 * 口径：读 VsSaros 的 `User/settings.json`（userData 目录 = dsh-home 的父目录，
	 * 例 `~/.vssaros-dev/dsh-home` ⇒ userData = `~/.vssaros-dev`）。命中任一即算"配了"：
	 *   ① 内置键 `sessions.agentStudio.provider.deepseek.apiKey`（若将来加了这个内置身份）
	 *   ② `customProviders` 里 `id === 'deepseek'` 且 apiKey 非空的条目
	 * 读不到/判不出 ⇒ **返回 false（按"没配"处理 ⇒ 隐藏）**——这正是用户当下的诉求；
	 * 将来配了 Key，下一次 Host 启动就不再隐藏（覆盖层每次启动重新生成）。
	 */
	private _hasDeepseekCredential(dshHome: string | undefined): boolean {
		if (!dshHome) {
			return false; // 无 dsh-home（安装态走 ~/.dsh）时读不到 VsSaros 设置，按"没配"处理
		}
		try {
			const settingsPath = join(dshHome, '..', 'User', 'settings.json');
			const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
			const direct = settings?.['sessions.agentStudio.provider.deepseek.apiKey'];
			if (typeof direct === 'string' && direct.trim()) {
				return true;
			}
			const customs = settings?.['sessions.agentStudio.provider.customProviders'];
			if (Array.isArray(customs)) {
				return customs.some((c: unknown) => {
					const o = c as { id?: unknown; apiKey?: unknown } | undefined;
					return !!o && o.id === 'deepseek' && typeof o.apiKey === 'string' && o.apiKey.trim() !== '';
				});
			}
		} catch { /* 读不到/判不出 = 按"没配"处理（隐藏） */ }
		return false;
	}

	/**
	 * 运行中的工作。控制桥不可用时返回 undefined（调用方须当作"无法判断"处理，不能当作"空闲"）。
	 */
	async getActivity(): Promise<IHostActivity | undefined> {
		const bridge = this.bridge;
		if (!bridge || this._status.state !== 'running') {
			return undefined;
		}
		try {
			return await bridge.call<IHostActivity>(DshBridgeMethod.HostActivity, undefined, 10_000);
		} catch (e) {
			this._appendLog(`host.activity failed: ${String((e as Error)?.message ?? e)}`);
			return undefined;
		}
	}

	/** 安装前查询必须来自当前 Host；临时断开或超时最多重试一次，未知状态仍阻断安装。 */
	private async _getActivityForUpdate(token: CancellationToken): Promise<IHostActivity> {
		const generation = this._generation;
		const assertCurrent = () => {
			if (token.isCancellationRequested || generation !== this._generation) {
				throw new Error(localize('updateActivityCancelled', "stop-failed: 安装准备已取消"));
			}
			if (this._status.state !== 'running') {
				throw new Error(localize('updateActivityHostUnavailable', "tasks-unavailable: 会话服务未运行，无法查询任务状态"));
			}
		};
		for (let attempt = 0; ; attempt++) {
			assertCurrent();
			try {
				const bridge = this.bridge ?? await this._reconnectActivityBridge(token);
				assertCurrent();
				const activity = await bridge.call<IHostActivity>(DshBridgeMethod.HostActivity, undefined, 4_000);
				assertCurrent();
				assertIdleForUpdate(activity);
				return activity;
			} catch (error) {
				assertCurrent();
				const message = redactSecrets(String((error as Error)?.message ?? error));
				this._appendLog(`host.activity update check failed: ${message}`);
				if (attempt === 0 && error instanceof DshBridgeError && (error.code === -1 || error.code === -2)) {
					continue;
				}
				if (message.startsWith('tasks-') || message.startsWith('stop-failed:')) { throw error; }
				throw new Error(localize('updateActivityFailed', "tasks-unavailable: 无法查询运行任务状态：{0}", message));
			}
		}
	}

	/** 仅重连本实例仍存活的 Host，不接管其它实例或重启会话服务。 */
	private async _reconnectActivityBridge(token: CancellationToken): Promise<DshBridgeClient> {
		const generation = this._generation;
		const child = this._child;
		const connection = this._connection;
		const lease = this._leaseStore?.read();
		if (!child?.pid || !pidAlive(child.pid) || this._reused || !connection || !lease?.pipe || !lease.bridgeToken
			|| lease.pid !== child.pid || lease.origin !== connection.origin || lease.instanceId !== this._opts.instanceId) {
			throw new Error(localize('updateActivityBridgeUnavailable', "tasks-unavailable: 控制桥不可用，无法安全重连，请重新启动应用后重试"));
		}
		const isCancelled = () => token.isCancellationRequested || generation !== this._generation || child !== this._child || this._status.state !== 'running';
		const bridge = await DshBridgeClient.connect(lease.pipe, 3_000, isCancelled, this._opts.log);
		try {
			if (isCancelled()) { throw new Error(localize('updateActivityCancelled', "stop-failed: 安装准备已取消")); }
			const hello = await bridge.register({ token: lease.bridgeToken, instanceId: this._opts.instanceId, ownerRecord: this._ownershipFile }, 3_000);
			if (isCancelled() || hello.pid !== child.pid || hello.host.origin !== connection.origin) {
				throw new Error(localize('updateActivityHostChanged', "stop-failed: 控制桥对应的 Host 已变化，安装已中止"));
			}
			const existing = this.bridge;
			if (existing) { bridge.dispose(); return existing; }
			this._bridge = bridge;
			this._registerReverseHandler(bridge);
			this._runDisposables.add(bridge.onDidClose(() => {
				if (this._bridge === bridge && this._status.state === 'running') {
					this._setStatus({ ...this._status, bridge: 'fallback' });
				}
			}));
			this._setStatus({ ...this._status, bridge: 'connected' });
			this._appendLog('host.activity: reconnected the current Host control bridge before update');
			return bridge;
		} catch (error) {
			bridge.dispose();
			throw error;
		}
	}

	/**
	 * 把**运行期工作区上下文**推给 Host（2026-10-17：切工作区不必重启 Host 的落点）。
	 *
	 * 为什么要它：工作区上下文（Agent Studio 的工作区 id / 工作区根 / 关联根）从前只在 Host **启动时**
	 * 经 `--patch` 注入一次 ⇒ 切工作区必须重启才能生效（而重启会连在跑的会话一起杀掉）。
	 *
	 * ⚠ 这里**只回执、不抛**：认不认得这条调用是调用方**唯一**能据以决定"要不要退回重启"的信号 ✓
	 *   —— 老 Host 的桥会回 `-32601 method not found`（当成 `applied:false`），foundation 缺席 /
	 *   载荷被拒也是 `applied:false`。把它抛上去只会让调用方多一层 try，语义还一样 ✗。
	 */
	async setWorkspaceContext(args: IBridgeWorkspaceContextArgs): Promise<IBridgeWorkspaceContextResult> {
		const bridge = this.bridge;
		if (!bridge) {
			return { applied: false, reason: 'no-bridge' };
		}
		try {
			const result = await bridge.call<IBridgeWorkspaceContextResult>(DshBridgeMethod.WorkspaceContext, args, 10_000);
			return result?.applied ? result : { applied: false, reason: result?.reason ?? 'not-applied' };
		} catch (e) {
			// 老 Host（-32601）/ 桥超时 / Host 刚挂：都按"这次没推成"处理 ⇒ 调用方会退回旧路径 ✓
			return { applied: false, reason: String((e as Error)?.message ?? e) };
		}
	}

	/**
	 * 列 profile 里**用户自己装的**第三方插件（2026-10-28）。
	 *
	 * 判据在 `common/dshPluginUpgrade.ts`：排除随包插件与 `file:…/.vssaros/plugins/` 暂存目录那批
	 * （后者是本仓自己 `dsh plugin add` 进去的随包/伴生插件，归启动安装流程管）。
	 *
	 * 为什么需要它：本仓对随包插件有完整闭环，而"用户从 npm / GitHub 装的插件"既看不到装了什么，
	 * 也没有升级入口 ⇒ 只能自己敲 pnpm。
	 */
	listThirdPartyPlugins(): IThirdPartyPlugin[] {
		const { profile, dshHome } = this._resolveProfileAndHome();
		const env = sanitizedEnv(dshHome ? { DSH_HOME: dshHome } : {});
		const profileDir = this._profileDir(profile, env);
		let deps: Readonly<Record<string, string>> | undefined;
		try {
			const raw = readFileSync(join(profileDir, 'package.json'), 'utf8');
			deps = (JSON.parse(raw) as { dependencies?: Record<string, string> }).dependencies;
		} catch {
			return [];   // profile 还没初始化 ⇒ 没有第三方插件（不是错误）
		}
		const own = (this._opts.modulePluginDirs ?? []).map(([name]) => name);
		return pickThirdPartyPlugins(deps, own, (name) =>
			this._readPkgVersion(join(profileDir, 'node_modules', ...name.split('/'), 'package.json')));
	}

	/**
	 * 升级一个第三方插件（2026-10-28）。
	 *
	 * ⚠ **只有 registry 形态才会真的执行**：git 源写 `@latest` 会把源换成 npm 上的同名包、
	 *   本地目录写 `add` 会把链接换成注册表版本 —— 这两种只返回"该怎么做"的说明，绝不代劳
	 *   （判据与文案见 `common/dshPluginUpgrade.ts`）。
	 *
	 * 成功后置 `_pluginsStale` ⇒ 下一次 `start()` 换 Host 进程（否则内存里还是旧插件代码，
	 * 又是一次"前端新、后端旧"✗）。
	 */
	async upgradeThirdPartyPlugin(name: string): Promise<{ ok: boolean; message: string; changed: boolean }> {
		const target = this.listThirdPartyPlugins().find(p => p.name === name);
		if (!target) {
			return { ok: false, message: `profile 里没有 ${name}（可能已被移除或改名）`, changed: false };
		}
		const spec = upgradableSpecOf(target);
		if (!spec) {
			return { ok: false, message: describeManualUpgrade(target.kind, name), changed: false };
		}
		// 复用既有 spec 安装路径：它已经带齐「profile 初始化 → 暂存元数据修复 → 装完按包名核对版本 →
		// 置 `_pluginsStale`（下次 start 换 Host 进程）」⇒ 少一份会漂移的实现 ✓。
		const r = await this.installPluginSpec(spec, name);
		if (!r.ok) {
			this._appendLog(`第三方插件升级失败：${name}（${spec}）：${r.error ?? '未知原因'}`);
			return { ok: false, message: `${name} 升级失败：${r.error ?? '未知原因'}`, changed: false };
		}
		const after = r.version ?? r.bundledVersion ?? this.listThirdPartyPlugins().find(p => p.name === name)?.installedVersion;
		this._appendLog(`第三方插件已升级：${name} → ${after ?? '(版本读不到)'}（${spec}）；需重启 Host 生效`);
		// N-5：与相邻 InstallPluginSpec 的 changed 判断口径一致（装前后版本不同才算实际变化），
		// 供 channel 在升级成功且确实变化时立刻把 pluginsFingerprint 缓存置脏。
		return { ok: true, message: `${name} 已升级到 ${after ?? '最新版'}；重启 Host 后生效`, changed: r.changed };
	}

	/**
	 * 升级后的健康检查（方案第 3.3 节，去掉需要模型凭据的"发一条消息"那项）：
	 * Host 运行、控制桥握手（插件随包分发时）、认证换 Cookie、首页带 `__DSH_BOOT__` 且启动图里有伴生插件前端。
	 */
	async healthCheck(): Promise<IDshHealthReport> {
		const checks: { name: string; ok: boolean; detail?: string }[] = [];
		const s = this._status;
		checks.push({ name: 'host running', ok: s.state === 'running', detail: s.error ?? s.dshVersion });
		const conn = this.connection;
		if (!conn) {
			return summarizeHealth(checks);
		}
		const expectBridge = !!this._opts.bridgePluginDir;
		if (expectBridge) {
			checks.push({ name: 'bridge handshake', ok: s.bridge === 'connected', detail: s.bridgePluginVersion ?? s.bridge });
		}
		try {
			const r = await fetch(conn.authUrl, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
			const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
			checks.push({ name: 'auth exchange', ok: r.status === 303 && !!cookie, detail: `HTTP ${r.status}` });
			const html = await (await fetch(`${conn.origin}/`, { headers: { cookie }, signal: AbortSignal.timeout(10_000) })).text();
			checks.push({ name: 'page boot graph', ok: html.includes('__DSH_BOOT__') });
			if (expectBridge) {
				checks.push({ name: 'companion client in boot graph', ok: html.includes(DSH_BRIDGE_PLUGIN_NAME) });
			}
		} catch (e) {
			checks.push({ name: 'page reachable', ok: false, detail: String((e as Error)?.message ?? e) });
		}
		// ★★ 2026-10-28（升级闸门的最后一块）：**插件图**也要体检。
		//   上面几项全绿只证明"Host 起来了、页面能开"，证明不了"插件都挂上了"——
		//   真机形态：Host ready、首页 200、`__DSH_BOOT__` 也在，但 `vssaros-agents` 等插件 `never started`
		//   ⇒ 新建会话被拒、桌面窗口停在 hero。这种"半新半坏"如果判成功，升级闸门就形同虚设 ✗✗。
		//   `_failedPluginRows()` 返回 undefined = 桥不可用（**无从判断**）⇒ 不记这一项：
		//   宁可漏判，也不要误判成失败触发一次白回退 ✓。
		const failedPlugins = await this._failedPluginRows();
		if (failedPlugins) {
			checks.push({
				name: 'plugin graph',
				ok: failedPlugins.length === 0,
				detail: failedPlugins.length
					? failedPlugins.map(r => `${r.moduleName ?? r.entryId}(${r.phase})`).join(', ')
					: 'all plugins activated',
			});
		}
		return summarizeHealth(checks);
	}

	start(options: IDshHostStartOptions = {}): Promise<IDshHostStatus> {
		if (this._appUpdatePreparing || this._appUpdatePrepared || this._pluginPatchRunning) {
			return Promise.reject(new Error('stop-failed: 更新操作进行中或插件恢复未完成，暂时不能启动 Host'));
		}
		// Startup itself can hold the plugin lock while synchronizing bundled packages.
		// Join that result instead of treating the lock as a failed recovery.
		if (this._starting) {
			return this._starting;
		}
		if (existsSync(join(this.profileDirectory(), DSH_PLUGIN_PATCH_LOCK))) {
			return Promise.reject(new Error('stop-failed: 更新操作进行中或插件恢复未完成，暂时不能启动 Host'));
		}
		// `_keepAlive` 只在真正新起/接管 Host 时由那次 `options` 决定（见 `_doStart` / `_adoptLease`）。
		// 运行中或启动途中再来一次 `start({})` 不许把预热时的 `keepAlive: true` 降成 false ✗
		// （B 壳 Bootstrap 曾用空选项触发：应用退出杀 Host ⇒ 每次启动都冷启动 16–20s）。
		// ⚠ 例外：插件换过版本就不许复用（见 `_pluginsStale`）——"前端新、后端旧"必须靠换进程消掉。
		if (this._status.state === 'running' && !this._pluginsStale) {
			// 在跑就**原样复用**，新选项不生效：换工作区 / 技能目录 / MCP 都要重启 Host 才更新。
			// 为什么不自动重启：重启会连正在跑的 agent 会话一起杀掉，代价比"选项晚一步生效"更大
			// （工作区 id 的这一步见 `renderKanbanOverlay` 的注释与方案 6.8）。
			// 但**必须在日志里留一句**：否则"卡片写到了旧工作区""技能没生效"这类问题只剩现象，
			// 日志里连"为什么不生效"都查不到——`sameStartOptions` 就是判这个的（有单测）。
			if (this._requestedOptions && !sameStartOptions(this._requestedOptions, options)) {
				// 官方/legacy session_search 是 Host env + profile patch 的组合差异，旧进程无法热切换；
				// 这一项例外必须重启，其余仍按"不打断在跑会话"的旧口径延后生效。
				const legacyChanged = (this._requestedOptions.legacySessionSearch === true) !== (options.legacySessionSearch === true);
				if (legacyChanged) {
					this._pluginsStale = true;
					this._appendLog('start: session_search mode changed (official ↔ legacy) — restarting the Host so env and profile patch take effect');
				} else {
					this._appendLog('start: options differ from the last start request (workspace / skills / MCP set changed) — not restarting, the running Host keeps the old ones; restart to apply');
				}
			}
			if (!this._pluginsStale) {
				return Promise.resolve(this._status);
			}
		}
		this._starting = (async () => {
			await this._stopping;
			if (this._status.state === 'running') {
				// 只有 `_pluginsStale` 能走到这里（上面的复用早退已把常态挡掉）：换进程，
				// 让 Host 重新 require 磁盘上的新插件代码。代价是这一次启动变慢，换来"版本一致"。
				this._pluginsStale = false;
				this._requestedOptions = undefined;
				this._appendLog('start: a bundled plugin changed while the Host was running — restarting the Host so it loads the new plugin code');
				await this.stop();
			}
			return this._doStart(options);
		})().finally(() => this._starting = undefined);
		return this._starting;
	}

	async restart(options: IDshHostStartOptions = {}): Promise<IDshHostStatus> {
		await this.stop();
		return this.start(options);
	}

	stop(): Promise<void> {
		if (!this._stopping) {
			this._stopping = this._doStop().finally(() => this._stopping = undefined);
		}
		return this._stopping;
	}

	// ─── 启动 ────────────────────────────────────────────────────────────────

	/**
	 * profile 与 dsh home 的**纯**解析（含路径写法归一）。
	 *
	 * ★ 归一是硬前提：pnpm 按**长名**算虚拟店位置且用字符串比较，而 Windows 上 `TEMP` / `userData`
	 * 常给 **8.3 短名**（`C:\Users\QIUZIJ~1\…`）⇒ 混用即 `ERR_PNPM_UNEXPECTED_VIRTUAL_STORE` ⇒ 伴生包
	 * （含必装的 `@deepseek-ai/dsh-web-app`）装不上 ⇒ 需要它的插件全 pending ⇒ **Host 退出 code 1**。
	 * 必须用 `realpathSync.native`（普通 `realpathSync` 不展开短名）——细节见 `dshStoreMetadata.ts`。
	 *
	 * 抽成一处是因为**启动**与**随包插件安装**（`installBundledPlugin`）都要这套上下文：两边各写一份，
	 * 迟早有一边忘了归一（那正是这轮修的那个错）。
	 */
	private _resolveProfileAndHome(options?: IDshHostStartOptions): { profile: string; dshHome?: string } {
		const opts = options ?? this._requestedOptions ?? {};
		const profile = opts.profile?.trim() || DSH_DEFAULT_PROFILE;
		const configuredHome = opts.dshHome?.trim() || this._opts.defaultDshHome;
		return { profile, dshHome: configuredHome ? normalizeExistingPath(configuredHome) : configuredHome };
	}

	private async _doStart(options: IDshHostStartOptions): Promise<IDshHostStatus> {
		this._requestedOptions = options;
		this._keepAlive = options.keepAlive === true;
		const generation = ++this._generation;
		const t0 = Date.now();
		const trace = new DshStartupTrace(dshStartupId(generation), line => this._appendLog(line));
		const { profile, dshHome } = this._resolveProfileAndHome(options);
		let pluginWriteLeases: DshHostLeaseStore | undefined;
		// 新 Host ⇒ mux 路由要重新注册 ⇒ 先当"没就绪"（复用路径另有一处置 true）。
		this._muxReady = false;
		this._muxProbePending = undefined;
		this._muxProbeStarted = false;
		this._muxReadyPublished = false;
		this._readyAt = 0;
		this._bundledEntryCache = new Map();
		this._setStatus({ state: 'starting', bridge: 'none', profile, dshHome });

		try {
			// 运行时解析按入参缓存：同一进程内重复启动（改插件/崩溃重拉）不必再探一次。
			const runtimeKey = `${options.nodePath ?? ''}|${options.runtimePath ?? ''}`;
			let cached = this._runtimeCache.get(runtimeKey);
			if (!cached) {
				cached = {};
				this._runtimeCache.set(runtimeKey, cached);
			}
			// ★ 2026-11-28（复用路径实测 `resolve-node=675ms / resolve-dsh=198ms`，每个新进程都要付一次）：
			//   把解析结果**落盘缓存**，下次直接读；命中前提是"缓存里的 node 可执行文件与 dsh bin
			//   仍然存在"，否则一律回退真实探测（绝不因为缓存而跑一个不存在的解释器 ✗）。
			const cacheFile = join(this._opts.runDir || tmpdir(), 'runtime-resolve.json');
			const persisted = await readRuntimeResolveCache(cacheFile, runtimeKey);
			const node = cached.node ?? persisted?.node ?? await trace.measure('resolve-node', () => this._opts.runtime.resolveNode(options.nodePath));
			cached.node = node;
			const dsh = cached.dsh ?? persisted?.dsh ?? await trace.measure('resolve-dsh', () => this._opts.runtime.resolveDsh(options.runtimePath, node));
			cached.dsh = dsh;
			if (!persisted) {
				void writeRuntimeResolveCache(cacheFile, runtimeKey, node, dsh).catch(() => undefined);
			}
			this._appendLog(`node ${node.version} (${node.source}: ${node.path})`);
			this._appendLog(`dsh ${dsh.version} (${dsh.source}: ${dsh.bin})`);
			// ⚠ 2026-10-12：这里必须把**数据根**交给 Host 的**子进程 env** ✓ —— 三条理由（都实测过）：
			//   · 插件口径是 `config.dataRoot` → `VSSAROS_DATA_ROOT` → `~/.vssaros`（6 个模块同形 ✓，
			//     由 `dsh-plugins/check-host-config.mjs` 的契约守着 ✓）；**config 优先** ⇒ 这里注入
			//     **不改变**任何已被覆盖层注入过的行 ✓（零行为改变 ✓，只是补上"覆盖层送不到"的那几处）。
			//   · 覆盖层**送不到**的地方确实存在：`--patch` 打不到 **preset 内部的行** ✓（实测，
			//     见 doc/dsh-shell-contract.html §8 ③）⇒ 不接这条，它们会退回 `~/.vssaros`，
			//     而 dev 模式的数据根是 `~/.vssaros-dev` ⇒ dev 实例会读**生产**数据 ✗
			//     （`common/dshHarness.ts:351` 与 `common/dshCli.ts:421` 的注释记的就是这类事故 ✓）。
			//     R13 把工具挪到 preset 平面时，这条是**前置** ✓。
			//   · 验证：`node poc/dsh-p0/scripts/p3-23-env-only-root.mjs` 的 L3（真回合里 `skill_search`
			//     的工具结果出现 env 根下的标记技能 ✓，反向对照换个根则不出现 ✓，含反向突变 ✓）。
			const dataRootEnv = options.dataRoot?.trim();
			const env = sanitizedEnv({
				...(dshHome ? { DSH_HOME: dshHome } : {}),
				...(dataRootEnv ? { VSSAROS_DATA_ROOT: dataRootEnv } : {}),
				VSSAROS_DSH_FULL_ACCESS_APPROVAL: dsh.source === 'bundled' ? '1' : '0',
				// ★ 2026-11-21（方案 A）：默认 0 ⇒ 本仓 vssaros-sessions 不注册 session_search；
				//   只有显式回退时置 1，并同步禁用官方 group，避免同名工具重复注册。
				VSSAROS_LEGACY_SESSION_SEARCH: options.legacySessionSearch === true ? '1' : '0',
				// ★ 2026-10-22：Host 运行时版本 ⇒ `@vssaros/dsh-market` 装第三方工作台前用它做兼容判定
				//   （与 Host 启动时跳过不兼容插件**同一个判据、同一个版本**；没有它就只能用 app-boot 自报的版本）。
				...(dsh.version ? { VSSAROS_DSH_RUNTIME_VERSION: dsh.version } : {}),
			});
			// ★ 2026-10-29：Node 22.1+ 的模块编译缓存（`NODE_COMPILE_CACHE`）⇒ 第二次起 Host 不用重新编译
			//   dsh 核心与 36 个 bundle 的 JS（针对"spawn → 首行输出"那 ~3s）。用户自己设了就不覆盖；
			//   缓存目录放在 runDir 下（回收器只删 `.yml` 覆盖层与 owner 记录，不碰目录）。
			if (!env.NODE_COMPILE_CACHE && supportsCompileCache(node.version) && this._opts.runDir) {
				env.NODE_COMPILE_CACHE = join(this._opts.runDir, 'node-compile-cache');
			}
			// ★ 2026-10-29（真机：别人机器上 `'pnpm' 不是内部或外部命令` ⇒ 35 个随包插件全没装上）：
			//   系统没有 pnpm 时，把**产物自带**的那份
			//   （`resources/app/tools/pnpm/bin/pnpm.mjs`，pnpm@11.28.5 整包）注入 PATH。
			//   · 启动时装随包插件**不依赖**它（走直装兜底，实测 35/35、4.3 秒）；
			//   · 但它支撑**运行时**能力：在页面里装第三方插件/技能、`dsh plugin add` 等。
			//   ⚠ shim 用 `node.path`（Host 自己的解释器）跑，不用 Electron 顶替 ——
			//     实测 Electron 跑 `pnpm install` 会在并发安装阶段崩（见 `injectBundledPnpm` 的注释）。
			// ★ 2026-11-21：传 app 根 + 日志 ⇒ PATH 上不是 pin 版本时也强制锁到随包那份
			//   （启动装插件与运行时装插件若各用一个 pnpm 版本，会交替重算整棵 profile 依赖树）。
			await trace.measure('pnpm-inject', () => injectBundledPnpm(env, node.path, this._appRoot(), line => this._appendLog(line)));
			// ★ 2026-10-15：把**随包媒体二进制目录**（ffmpeg / ffprobe / yt-dlp / whisper…，打包管线
			//   `build/saros/strip-before-pack.mjs` 的 ensureOptionalBin 段）注入 Host 的 PATH ⇒
			//   dsh 会话里的 shell 工具（execute_code / bash / pwsh）能直接用**裸命令名**解析它们。
			//   不注的现场：真机上模型抓小红书视频时报"yt-dlp / ffmpeg 本机未安装"——其实安装包里带着，
			//   只是不在 PATH 上（模型走 shell 而不是走 IDE 侧的 `mediaBinaries.ts` 解析链 ✗）。
			//   顺序：**内置优先于用户 PATH**（与 `mediaBinaries.ts` 的 override → bundled → path 优先级对齐 ✓）；
			//   想用自己的版本 ⇒ 设 `FFMPEG_PATH` / `YTDLP_PATH`（IDE 侧媒体工具认得它们，Host 原样继承 ✓）。
			//   ⚠ Windows 的 PATH 键大小写不固定（`Path` / `PATH` 都有）⇒ 必须**按现有键的原样大小写**改，
			//   否则子进程会同时拿到两个键、行为未定义 ✗。
			const mediaBinDirs = await trace.measure('media-bin-scan', () => mediaBinDirsForHost(this._opts.componentRoot));
			if (mediaBinDirs.length > 0) {
				const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH';
				env[pathKey] = `${mediaBinDirs.join(delimiter)}${delimiter}${env[pathKey] ?? ''}`;
				// ★ 同一个目录还得给**环境变量**一份：PATH 只管"裸命令名 → exe"（shell 那侧 ✓），
				//   而插件自己的解析链（如 `vssaros-web-content-import` 的 `resolveBinary` /
				//   `resolveWhisperModel`）读的是 `config.binDir` / `VSSAROS_BIN_DIR` —— 不注这个，
				//   whisper **模型**（`<binDir>/../models/ggml-base.bin`）照样找不到（PATH 里没有模型文件 ✗，
				//   2026-10-15 真机现场：exe 起来了、模型落空 ⇒ ASR 段报"找不到 whisper 模型"）。
				//   VSSAROS_BIN_DIR 优先选含 whisper-cli 的目录，保证 `<binDir>/../models` 仍指向随包模型清单。
				//   ⚠ 不覆盖用户显式设过的值（override 优先 ✓，与 `mediaBinaries.ts` 的顺序一致）。
				const whisperBinDir = mediaBinDirs.find(dir =>
					existsSync(join(dir, 'whisper-cli.exe')) || existsSync(join(dir, 'whisper-cli')));
				if (!env.VSSAROS_BIN_DIR?.trim()) {
					env.VSSAROS_BIN_DIR = whisperBinDir ?? mediaBinDirs[0];
				}
				this._appendLog(`media bin dirs prepended to Host PATH: ${mediaBinDirs.join(delimiter)}${env.VSSAROS_BIN_DIR ? `（VSSAROS_BIN_DIR=${env.VSSAROS_BIN_DIR}）` : ''}`);
			}
			// **仅诊断用的注入口**（生产永不设置 `VSSAROS_DSH_HOST_PRELOAD`）：把 preload 挂到 Host 进程上，
			// 用于"加载期插桩"——本机对依赖产物（`node_modules/`、`poc/dsh-p0/.runtime/`）的写入会被
			// **静默回滚**（README 4.57），所以插桩只能由我们自己的 loader hook 在**加载源码时**改，
			// 磁盘上的包一个字节也不动。必须在 `sanitizedEnv` **之后**补：它会主动删 `NODE_OPTIONS`。
			const hostPreload = process.env.VSSAROS_DSH_HOST_PRELOAD;
			if (hostPreload) {
				// ⚠ Windows 上 `--import` **必须**给 `file://` URL：给路径会报
				// `ERR_UNSUPPORTED_ESM_URL_SCHEME … Received protocol 'g:'`（实测，Host 直接起不来 ⇒ 探针 2/11）。
				env.NODE_OPTIONS = `${env.NODE_OPTIONS ? `${env.NODE_OPTIONS} ` : ''}--import "${pathToFileURL(hostPreload).href}"`;
				this._appendLog(`诊断 preload 已注入 Host：${hostPreload}`);
			}

			await trace.measure('profile-sync', () => this._ensureProfile(node, dsh, profile, env));
			// 共享态把标记交给 Host：主进程/channel 的写路径已在各入口物化，但 Host 内插件
			// （如工作台市场的 pluginManager 回落通道）看不到主进程，只能凭这两个变量自己先物化。
			{
				const sharedDir = this._profileDir(profile, env);
				if (await isSharedProfile(sharedDir)) {
					env.VSSAROS_PROFILE_SHARED = '1';
					env.VSSAROS_PROFILE_DIR = sharedDir;
				}
			}
			// 种子拷贝（或历史遗留）会带着**构建期**的 pnpm 元数据：node_modules/.modules.yaml 的
			// virtualStoreDir 指向 seed 自己的路径 → 之后每次 `dsh plugin add` 都 ERR_PNPM_UNEXPECTED_STORE
			// （实测伴生插件全部升不上去，dev 实例长期跑旧插件）。这里装插件前无条件校正一次
			// （幂等：只在值不一致时写），新种子与既有 profile 都覆盖。
			await trace.measure('store-metadata', () => this._repairSeededStoreMetadata(this._profileDir(profile, env)));
			const imagesGenSource = await this._managedImagesGenSource(profile, env);
			// 伴生插件逐个安装（profile 的 pnpm 锁决定了并行没收益），进度报给状态区。
			const plugins: [string, string | undefined, string][] = [
				// ⚠ **要先装它**：dsh 官方 web app 提供 `webServer` / `connection` 两个服务。缺它时
				// bridge / chat-surface / codebase / memory 等全部**永远 pending** ⇒ bridge 不会去建
				// 控制桥管道 ⇒ VsSaros 侧 `DshBridgeClient.connect` 60s 超时（ENOENT）⇒ **Host 退出 code 1**。
				// 2026-10-11 实测根因：App 侧 profile 缺它、探针侧有它（README 4.79）。
				[DSH_WEB_APP_BUNDLE_NAME, resolveSiblingPackage(dsh.bin, DSH_WEB_APP_BUNDLE_NAME), 'web-app bundle'],
				// ★ 2026-11-21（方案 A）：默认只保留官方内容级 `session_search`。这个 bundle 自带
				//   `optional-session-search` group，必须从当前 runtime 显式装进 profile，否则
				//   「仅保留官方」会变成「没有任何 session_search」✗。
				[DSH_OFFICIAL_SESSION_SEARCH_BUNDLE, resolveSiblingPackage(dsh.bin, DSH_OFFICIAL_SESSION_SEARCH_BUNDLE), 'official session search'],
				// 2026-12-11: official plugins.tab contributor. PluginManagerPage only renders
				// its tab bar (including the fixed Installed tab) when tabs.length > 0.
				// Upstream keeps this bundle in MORE_BUNDLES, so ship it from the current runtime.
				['@deepseek-ai/dsh-client-ui-connectors', resolveSiblingPackage(dsh.bin, '@deepseek-ai/dsh-client-ui-connectors'), 'plugins tab contributor'],
				// ★★ 2026-11-02（真机事故：会话里"没有 office-docx 这些技能"）：
				//   Office 的 7 个技能由**官方 `@deepseek-ai/dsh-skill-office`** 提供，我们的覆盖层只是
				//   `- insert:` 一行引用它的**包名**。但 cordis 是从 **profile 的 node_modules** 解析包名的 ——
				//   `@deepseek-ai/dsh-skill-office` / `dsh-tool-workspace-dependencies` 都不在 dsh 的默认
				//   依赖树里（实测 profile 里两个都是 MISSING）⇒ 那两行 entry **加载失败**，而失败只在
				//   `--dump-config` 里留一行 `entry not found`、在技能页上表现为"少 7 个技能"，没有任何红 ✗。
				//   ⇒ 必须像 web-app bundle 一样**显式装进 profile**（`resolveSiblingPackage` 取的是
				//   **当前 runtime 里**的那一份 ⇒ 版本天然与 dsh 对齐，零网络、不受 registry 影响）。
				['@deepseek-ai/dsh-skill-office', resolveSiblingPackage(dsh.bin, '@deepseek-ai/dsh-skill-office'), 'office skills (upstream)'],
				['@deepseek-ai/dsh-tool-workspace-dependencies', resolveSiblingPackage(dsh.bin, '@deepseek-ai/dsh-tool-workspace-dependencies'), 'office python dependencies tool'],
				// foundation（重构 1.3）：所有模块插件的共享服务（dataRoot/dshHome/pageShell/lock 真源），
				// **必须在模块插件之前**装上——消费者 apply 时 inject 它，缺了它们会永远 pending。
				[DSH_FOUNDATION_PLUGIN_NAME, this._opts.foundationPluginDir, 'foundation plugin'],
				[DSH_PLUGIN_RESOURCES_PLUGIN_NAME, this._opts.pluginResourcesPluginDir, 'plugin resources host'],
				// 工作台宿主（2026-10-22）：提供 `desktopWorkbenches`；**必须在模块插件之前**（迁成 React 的
				// 工作台客户端注册进它）。它没有 `vssaros.module` ⇒ 模块自发现不会装它，只能列在这里。
				[DSH_WORKBENCHES_PLUGIN_NAME, this._opts.workbenchesPluginDir, 'workbench host plugin'],
				[DSH_BRIDGE_PLUGIN_NAME, this._opts.bridgePluginDir, 'companion plugin'],
				// chat-surface（聊天框绑定会话）：装不上不影响启动，聊天框退回官方默认形态（不绑定会话）。
				[DSH_CHAT_SURFACE_PLUGIN_NAME, this._opts.chatSurfacePluginDir, 'chat-surface plugin'],
				...(imagesGenSource ? [[DSH_IMAGES_GEN_PLUGIN_NAME, imagesGenSource, 'chat creation plugin'] satisfies [string, string, string]] : []),
				// 知识库 `@` 引用源（P1-1）：纯客户端插件**装不上不影响启动**，只是聊天框里没有「知识库」那组候选。
				[DSH_KB_REFS_PLUGIN_NAME, this._opts.kbRefsPluginDir, 'kb-refs plugin'],
				// ★ Host 侧的 `browser` / `unreal_*`（README 4.69 Step 1）：这两族原先经反向通道交给 IDE 进程
				//   执行（没有 VsSaros 就整族不可用），搬到 Host 后两种入口都能用。
				//   `vssaros-ide` 会检查 `ctx.get('vssarosBrowser'/'vssarosUnreal')` 并**让路** ⇒ 任何时刻
				//   只有一个同名工具（两个都注册会让整条 entry 失效，表现成"工具静默少了一批"）。
				//   装不上不影响启动：`vssaros-ide` 那条路会继续兜底（它只在服务**在**的时候让路）。
				[DSH_BROWSER_PLUGIN_NAME, this._opts.browserPluginDir, 'host browser plugin'],
				[DSH_UNREAL_PLUGIN_NAME, this._opts.unrealPluginDir, 'host unreal plugin'],
				// Office 模板（用户自带 .docx 当模板，2026-11-02）：**纯 host 工具插件**（没有 `vssaros.module`
				// ⇒ 模块自发现收不到它）⇒ 只能显式列在这里。装不上不影响启动（只是少
				// `office_template` / `office_template_write` 两个工具，官方 7 个 Office 技能照常可用）。
				[DSH_OFFICE_TEMPLATE_PLUGIN_NAME, this._opts.officeTemplatePluginDir, 'office template plugin'],
				// **vendored 第三方技能包**（archify）：随包自动装（2026-10-14，用户要求"默认随包"）。
				// 与前两个同一条路（存在才装、装不上不影响启动 ⇒ 只是技能库里少一个 archify ✓）。
				// 装的是**本地暂存目录**（零网络）⇒ 首启只多一次暂存拷贝，不像 npm 那条要等 30s+ ✓。
				[DSH_ARCHIFY_PLUGIN_NAME, this._opts.archifyPluginDir, 'archify skill bundle'],
				// **随包内置的第三方 `dsh-ego-browser`**（34 个 `ego_*` 工具 + 受管 Chrome/CDP 运行时 + 观察窗）：
				// 与 archify / browser 同一条"存在才装、装不上不影响启动"的路（本地暂存目录 ⇒ 零网络）。
				// 它自带运行时 ⇒ 用户不必另装 app；缺席只是少一个 agent 专属浏览器，不是能力回归。
				// ⚠ 旧的 `@vssaros/dsh-ego` 已退役且不再列入这里：两者 `ego_status` 重名会让整条 entry 失效。
				[DSH_EGO_BROWSER_PLUGIN_NAME, this._opts.egoBrowserPluginDir, 'ego browser plugin'],
				// **随包内置的第三方 `dsh-vision-router`**（视觉路由 + 14 个 `vision_*` 工具）：
				// 同一条"存在才装、装不上不影响启动"的路。本地暂存目录 ⇒ 产品构建期已把依赖烘进种子；
				// dev 全新 profile 里 pnpm 解析那 5 个依赖需要一次网络（见 VENDOR.md）。
				[DSH_VISION_ROUTER_PLUGIN_NAME, this._opts.visionRouterPluginDir, 'vision router plugin'],
				// work item 内核（2026-10-31）：loop 与群聊共用的判据层 ⇒ 必须**先于**它们装
				// （consume 方用 `ctx.inject(['vssarosWorkItems'], …)` 等服务就绪）。
				// **随包内置的第三方 `dsh-better-sidebar`**（宿主原生右栏 tab + 自绘底部工作台）：
			// 同一条"存在才装、装不上不影响启动"的路。产品构建期已把 32 个运行时依赖烘进种子；
			// dev 全新 profile 里 pnpm 解析它们需要一次网络（见 VENDOR.md）。
			[DSH_BETTER_SIDEBAR_PLUGIN_NAME, this._opts.betterSidebarPluginDir, 'better sidebar plugin'],
			[DSH_FOLIO_PLUGIN_NAME, this._opts.folioPluginDir, 'folio sidebar plugin'],
			// **随包内置的第三方 `dsh-deep-ptc-mode`**（2026-11-21 用户要求"默认安装"）：
			// 同一条"存在才装、装不上不影响启动"的路（本地暂存目录 ⇒ 零网络）。它不是模块插件，
			// 装不上只是模式菜单里少一项「深度 PTC 模式」；装上也不改变默认 preset（仍是 native）。
			[DSH_DEEP_PTC_MODE_PLUGIN_NAME, this._opts.deepPtcModePluginDir, 'deep ptc mode plugin'],
			// **随包内置的第三方 `@nanmicoder/dsh-agent-teams`**（2026-12-14 用户要求「复刻、随包安装、默认开启」）：
			// 同一条「存在才装、装不上不影响启动」的伴生路径；默认装配由 DSH_BUILTIN_MODULES 补进 bundles。
			[DSH_AGENT_TEAMS_PLUGIN_NAME, this._opts.agentTeamsPluginDir, 'agent teams plugin'],
			[DSH_WORKITEM_PLUGIN_NAME, this._opts.workItemPluginDir, 'work item kernel'],
				// 无人值守循环（2026-10-30）：同上一条伴生路径，排在工作项内核之后。
				[DSH_LOOP_PLUGIN_NAME, this._opts.loopPluginDir, 'unattended loop module'],
				// 模块插件（agents / skills / mcp / kb / memory / codebase / kanban / workflow / dashboard / ide）：
				// **全部随包自动安装**（2026-10-11 用户要求）。清单由 channel 用 `listBundledPlugins` 自发现
				// （判据 `vssaros.module`，与插件中心「随包」段、容器聚合表同一真源）⇒ 新增模块不必改这里。
				// 装不上不影响 Host 启动，只是少了那块模块能力（例：agents 缺 ⇒ 聊天框 Agents 只剩内置 preset）。
				...this._opts.modulePluginDirs.map(([name, dir]) => [name, dir, `${name} module`] as [string, string, string]),
				// 语音输入（官方实验 bundle，随 dsh 运行时分发）：本地 SenseVoice 识别，麦克风按钮进 composer。
				// 装不上不影响启动，聊天框只是没有语音入口。模型权重首次使用时下载到 DSH_HOME。
				[DSH_VOICE_BUNDLE_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_VOICE_BUNDLE_PLUGIN_NAME), 'voice-input bundle'],
				// ★ 2026-11-17（官方 Forge UI）：worktree 的 **GUI + 模型工具**统一由 forge-bundle 装配。
				//   `resolveSiblingPackage` 从当前 runtime 取本地 `file:` 包 ⇒ 零网络、版本与 dsh 对齐。
				//   ⚠ 只有 forge-bundle 声明了 `dsh.bundle.patch` ⇒ `dsh plugin add` 只把它追加进
				//     `dsh.profile.bundles`；其余 5 个只是 dependency。独立包 `tool-worktree`
				//     **刻意不显式装**（它也有 patch，装了就会进 bundles 与 forge-bundle 撞 id），
				//     由 forge-bundle 的 dependency 解析（profile 里已有上轮装好的那一份）。
				[DSH_WORKTREE_RUNTIME_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_WORKTREE_RUNTIME_PLUGIN_NAME), 'worktree runtime service'],
				[DSH_FORGE_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_FORGE_PLUGIN_NAME), 'forge registry'],
				[DSH_FORGE_GITHUB_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_FORGE_GITHUB_PLUGIN_NAME), 'forge github provider'],
				[DSH_FORGE_SESSION_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_FORGE_SESSION_PLUGIN_NAME), 'forge session binding'],
				[DSH_FORGE_CLIENT_UI_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_FORGE_CLIENT_UI_PLUGIN_NAME), 'forge client ui'],
				[DSH_FORGE_BUNDLE_PLUGIN_NAME, resolveSiblingPackage(dsh.bin, DSH_FORGE_BUNDLE_PLUGIN_NAME), 'forge worktree bundle'],
				// 调度（官方实验 bundle，重构 2.1；S3 已验证）：time-context / schedule 服务 / ui-schedule。
				// 装不上不影响启动，只是没有定时任务能力（legacy 调度器本来就不执行 ⇒ 无回归）。
				// ⚠ 2026-10-31：**不再安装** `@deepseek-ai/dsh-experimental-schedule-bundle`。
				//   自建调度引擎（`vssaros-scheduler` 0.4.0 起）提供 `schedule` 服务；
				//   若把官方 bundle 也装上 ⇒ 两个 provider 抢同一个服务键。
				//   实测它本来就没装成功过（详见 `DSH_SCHEDULE_BUNDLE_PLUGIN_NAME` 的注释），
				//   这里只是把"以后也别装"钉死 —— 能力不回退：调度此前一直是缺失的。
			];
			// ★ 2026-10-12：本次启动要装的伴生插件若**没装上**，就记一笔 —— `_ensurePlugin` 失败时
			//   只写日志并继续，于是缺包的 profile 最终表现为"60 秒没有任何进展"✗（真因埋在 Host 日志里）。
			//   清单交给启动失败文案说出来（见 `_startupPluginProblems` 与 `startupExpiryMessage`）。
			this._startupPluginProblems = [];
			// ★ 2026-10-28（用户报「看板 / 知识库工作台打开空白」）：**静态真源 vs 扫描结果**对账。
			//   `modulePluginDirs` 是扫目录来的 ⇒ 目录被删空/改名时该模块静静缺席安装清单，profile 里那条
			//   被摘掉、对应页面与工具全部消失，而全程没有一行报错。这条对账把它变成**响亮的一条**：
			//   日志点名胜包里缺哪个模块，同时进 `_startupPluginProblems`（启动失败文案里也会带上）。
			{
				const expected = this._opts.expectedModulePlugins ?? [];
				const discovered = new Set(this._opts.modulePluginDirs.map(([name]) => name));
				const missing = expected.filter(name => !discovered.has(name));
				if (missing.length) {
					this._appendLog(`⚠ 随包模块插件缺源码目录（本次不会装进 profile ⇒ 对应工作台/工具会消失）：${missing.join(', ')}`
						+ ' —— 修法：确认 dsh-plugins/ 下对应目录存在且 package.json 的 name 匹配；打包场景再跑一次 node build/prepack-dsh-runtime.mjs');
					this._startupPluginProblems.push(`随包模块缺源码目录：${missing.join(', ')}`);
				}
			}
			// ★ 2026-10-13 首启提速（用户报"首次启动很慢：安装伴生插件→启动 host→加载工作区"）：
			//   原来这里逐个 `await _ensurePlugin(...)` ⇒ **每个变更插件**一次 `dsh plugin add`
			//   （= 一个 pnpm 进程，实测 2–5 s）**串行叠加**：dev 实例实测 6 个变更 = 17 s 才轮到起 Host，
			//   而 Host 冷启动 6 s、工作区注册 0.3 s ⇒ 24 s 的首启里 **17 s 全耗在这里** ✗。
			//   改成**先判定、再一次装**：
			//     · 判定（`_planPluginInstall`）只读 package.json，几乎零成本 ✓
			//     · 暂存拷贝**并行**（各插件压各自的版本目录，互不相干）✓
			//     · **一条** `dsh plugin add spec1 spec2 …`（dsh 把非自有参数原样转交 pnpm、pnpm 的 add
			//       接受多包；依据写在 `buildPluginAddArgsMany` 的注释里）⇒ N 次进程 + N 次解析收敛成 1 次 ✓
			//   安全网：批量漏装的那几项**回退 `_ensurePlugin` 逐项装**（行为与旧版逐字一致）⇒ 即便
			//   将来 dsh 改窄参数，最坏也只是回到从前的速度，不会装不上 ✓。
			// ★★ 2026-11-03（真机：别人机器启动直接失败，`EEXIST: mkdir …\plugins\vssaros-dsh-loop-…\docs`）：
			//   伴生清单里 **`DSH_LOOP_PLUGIN_NAME` 被显式列了一次**，而 `modulePluginDirs`（按 `vssaros.module`
			//   自发现）**又列了一次** ⇒ 同一个插件进列表两遍 ⇒ 两个并发 `_stagePlugin` 写**同一个**版本目录
			//   ⇒ 一个在 rm、另一个在 cp ⇒ EEXIST / ENOTEMPTY ⇒ Host 起不来。
			//   ⇒ **按名字去重**（保留先出现的那条 = 伴生显式项优先）。这是根治；
			//     `dshPluginStaging.ts` 的原子落位只是防御（多进程 / 重试重叠时不再互撞）。
			{
				const seen = new Set<string>();
				const deduped = plugins.filter(([name]) => (seen.has(name) ? false : (seen.add(name), true)));
				if (deduped.length !== plugins.length) {
					const dropped = plugins.length - deduped.length;
					this._appendLog(`伴生插件清单去重：${plugins.length} → ${deduped.length}（去掉 ${dropped} 条重复，同名插件只装一次）`);
				}
				plugins.length = 0;
				plugins.push(...deduped);
			}
			// ★ 2026-12-06：启动同步只写 package.json，lock 的 version 可能仍指旧 tgz；
			// 任何后续 pnpm install 会按它把旧实体拷贝铺回 node_modules（置顶区消失）。
			// 在插件计划之前检测漂移，交给随包 pnpm 用 --lockfile-only 重算（不装包）。
			const lockDrift = await detectBundledLockDrift(this._profileDir(profile, env));
			if (lockDrift.length) {
				this._appendLog(`bundled plugin sync: pnpm-lock drift in ${lockDrift.length} bundled spec(s): ${lockDrift.join(', ')}`);
				await this._refreshProfileLockfile(node, dsh, profile, env);
			}
			trace.mark('plugin-plan.begin');
			const pluginProfileDir = this._profileDir(profile, env);
			const profileSeedDir = this._profileSeedDir(profile, dsh);
			const managedChatSurface = await readManagedChatSurface(profileSeedDir);
			// N-2：chat-surface 走 managed 归档通道时不能绕过来源账本 —— 与 `_planPluginInstall` 同一
			// shouldPreserveNewerInstalled 口径判定应保留的 marketplace / hot-patch 副本。
			const managedChatSurfacePreserved = managedChatSurface
				? await shouldPreserveManagedChatSurface(pluginProfileDir, managedChatSurface)
				: undefined;
			if (managedChatSurfacePreserved?.preserve) {
				this._appendLog(`managed chat-surface: 保留已装 ${DSH_CHAT_SURFACE_PLUGIN_NAME}@${managedChatSurfacePreserved.installedVersion ?? '?'}`
					+ `（source=${managedChatSurfacePreserved.source}）⇒ 跳过随包对账 — ${managedChatSurfacePreserved.reason}`);
			}
			const managedChatSurfaceNeedsInstall = managedChatSurface !== undefined
				&& !managedChatSurfacePreserved?.preserve
				&& !await managedChatSurfaceMatches(pluginProfileDir, managedChatSurface);
			const wants: { name: string; dir: string; label: string; bundled: string; installed?: string; fingerprint?: string }[] = [];
			let lastPlanProgressAt = 0;
			for (let i = 0; i < plugins.length; i++) {
				const [name, dir, label] = plugins[i];
				if (managedChatSurface && name === DSH_CHAT_SURFACE_PLUGIN_NAME) {
					continue;
				}
				const nowPlan = Date.now();
				if (i === 0 || i === plugins.length - 1 || nowPlan - lastPlanProgressAt >= 120) {
					lastPlanProgressAt = nowPlan;
					this._progress(`正在检查伴生插件（${i + 1}/${plugins.length}）…`);
				}
				const want = this._planPluginInstall(name, dir, label, profile, env, options.skipPluginInstall === true);
				if (want) {
					wants.push(want);
				}
			}
			const installedVersionOf = (name: string) => this._readPkgVersion(join(pluginProfileDir, 'node_modules', ...name.split('/'), 'package.json'));
			// ★ 2026-10-21：版本错配自检（profile 已装 vs 随包）—— 漏装/不同代要**在日志里点名**。
			this._auditBundledVersions(plugins, pluginProfileDir);
			trace.mark('plugin-plan.end');
			const hadPlannedWants = wants.length > 0;
			this._appendLog(`plugin plan: checked ${plugins.length}, changed ${wants.length}`);
			if (wants.length || managedChatSurfaceNeedsInstall) {
				const home = this.effectiveDshHome(options.dshHome);
				if (normalizeExistingPath(home) !== normalizeExistingPath(this.effectiveDshHome())) {
					throw new Error('plugin-write-blocked: 自定义 DSH_HOME 的拥有者范围无法确认，请先在该环境更新插件');
				}
				pluginWriteLeases = new DshHostLeaseStore(home, line => this._appendLog(line));
				this._leaseStore = pluginWriteLeases;
				await trace.measure('plugin-write-lock', () => pluginWriteLeases!.acquireStartLock(START_LOCK_WAIT_MS, true));
				this._throwIfStale(generation);
				for (let i = wants.length - 1; i >= 0; i--) {
					const w = wants[i];
					if (installedVersionOf(w.name) === w.bundled && this._installedEntryMatches(w.dir, join(pluginProfileDir, 'node_modules', ...w.name.split('/')))) { wants.splice(i, 1); }
				}
				if (wants.length || managedChatSurfaceNeedsInstall) {
					await trace.measure('plugin-write-quiesce', () => prepareProfilePluginWrites({
						runDir: this._opts.runDir, profile, selfAppPid: process.pid,
						lease: pluginWriteLeases!.read(), assertCurrent: () => this._throwIfStale(generation),
						log: line => this._appendLog(line),
					}));
					this._throwIfStale(generation);
					if (managedChatSurface && managedChatSurfaceNeedsInstall) {
						this._progress('正在同步随包聊天界面…');
						await this._materializeIfShared(pluginProfileDir);
						delete env.VSSAROS_PROFILE_SHARED;
						delete env.VSSAROS_PROFILE_DIR;
						const changed = await trace.measure('chat-surface-reconcile', () => reconcileManagedChatSurface(
							pluginProfileDir, managedChatSurface, line => this._appendLog(line),
						));
						if (changed) {
							this._pluginsStale = true;
							this._appendLog(`chat-surface synced from bundled archive: ${managedChatSurface.relativeArchive}`);
						}
						this._throwIfStale(generation);
					}
					this._progress(`正在刷新 ${wants.length} 个变化插件…`);
					const changedSources = wants.filter(w => this._canInstallLocally(w.name, w.dir)).map(w => [w.name, w.dir, w.label] as [string, string, string]);
					const bundledSync = await trace.measure('bundled-source-sync', () => this._syncBundledPluginDirs(changedSources, pluginProfileDir, () => this._throwIfStale(generation)));
					if (bundledSync.changed) { this._pluginsStale = true; }
					this._throwIfStale(generation);
					if (profileSeedDir) {
						for (const want of wants) {
							if (this._canInstallLocally(want.name, want.dir)) { continue; }
							try {
								const upgraded = await trace.measure('bundled-seed-upgrade', () => upgradeBundledPluginFromSeed(
									profileSeedDir, pluginProfileDir, want, (source, target) => this._installedEntryMatches(source, target),
								));
								if (upgraded) {
									this._pluginsStale = true;
									this._appendLog(`bundled seed: refreshed ${want.name}@${want.bundled} with existing resolutions`);
									// B-1：随包升级成功后账本回写 bundled-seed，避免旧的热补丁/商城记录继续影响判定。
									this._recordBundledPluginSources(pluginProfileDir, [want.name], 'bundled-seed', () => want.bundled);
								}
							} catch (error) {
								if (existsSync(join(pluginProfileDir, DSH_PLUGIN_PATCH_LOCK))) { throw error; }
								this._appendLog(`bundled seed: ${want.name} will use the installer: ${String(error).slice(0, 200)}`);
							}
							this._throwIfStale(generation);
						}
					}
					for (let i = wants.length - 1; i >= 0; i--) {
						const w = wants[i];
						if (installedVersionOf(w.name) === w.bundled && this._installedEntryMatches(w.dir, join(pluginProfileDir, 'node_modules', ...w.name.split('/')))) { wants.splice(i, 1); }
					}
					this._appendLog(`plugin sync: refreshed ${bundledSync.synced.join(', ') || 'none'}; remaining ${wants.length}`);
				}
			}
			if (wants.length) {
				this._progress(`正在安装 ${wants.length} 个伴生插件…`);
				trace.mark('plugin-install.begin');
				// 共享态首启 `wants` 正常为空（种子里已预装伴生插件）⇒ 不物化；真要装就先落可写副本。
				await trace.measure('profile-materialize', () => this._materializeIfShared(pluginProfileDir));
				delete env.VSSAROS_PROFILE_SHARED;
				delete env.VSSAROS_PROFILE_DIR;
				// 真的执行了安装动作（升级既有 / 补装缺失）⇒ 置标记：下一次 `start()` 不接管旧 Host
				// （旧进程内存里是旧代码 / 缺这个包，见 `_pluginsStale` 的注释）✓。
				this._pluginsStale = true;
				for (const w of wants) {
					this._appendLog(`installing ${w.name}@${w.bundled} (was ${w.installed ?? 'absent'})`);
				}
				const t0 = Date.now();
				const stagedDirs = await trace.measure('plugin-stage', () => Promise.all(wants.map(w => this._stagePlugin(w.name, w.dir, w.bundled, pluginProfileDir, w.fingerprint))));
				this._throwIfStale(generation);
				const localIndices = wants.map((w, i) => this._canInstallLocally(w.name, w.dir) ? i : -1).filter(i => i >= 0);
				const cliIndices = wants.map((_w, i) => i).filter(i => !localIndices.includes(i));
				let out = '';
				if (cliIndices.length) {
					if (process.env.DSH_DISABLE_PNPM === '1') { throw new Error('plugin-deps-unavailable: 已禁用 pnpm，但部分插件需要解析外部依赖'); }
					const specs = cliIndices.map(i => toFileSpec(stagedDirs[i]));
					this._progress(`正在解析 ${cliIndices.length} 个插件的依赖…`);
					out += await trace.measure('plugin-cli-install', () => this._runDsh(node, buildPluginAddArgsMany(dsh.bin, profile, specs), env, 120_000 + cliIndices.length * 15_000));
				}
				this._throwIfStale(generation);
				// 复核口径 = **版本 + 入口内容**（2026-10-14）：只看版本时，"同版本内容变了"的假成功会被报成
				// `N ok`（现场：`4 ok, 0 to retry`，而其中一个副本是两天前的旧代码 ✗✗），谁也不知道那 8 秒
				// 是白花的、跑的还是旧代码。内容判据与 `_installedEntryMatches` 共用同一份定义 ✓。
				const installedDirOf = (name: string) => join(pluginProfileDir, 'node_modules', ...name.split('/'));
				const matchesInstalled = (w: typeof wants[number]) => installedVersionOf(w.name) === w.bundled && this._installedEntryMatches(w.dir, installedDirOf(w.name));
				const missed = await trace.measure('plugin-cli-install-verify', () => cliIndices.map(i => wants[i]).filter(w => !matchesInstalled(w)));
				this._appendLog(`CLI install of ${cliIndices.length} plugin(s) took ${Date.now() - t0} ms including staging: ${cliIndices.length - missed.length} ok, ${missed.length} to retry`);
				// ★★ 2026-10-29（真机：10:01 / 10:06 / 10:55 三次启动全是同一个错）：装插件会让 pnpm
				//   **重物化整棵依赖树** ⇒ `compression/node_modules/negotiator` 这类嵌套副本会被装成
				//   **缺文件**的残次品（缺 `lib/accept.js`）⇒ dsh 的四个插件 import 全挂在同一条 require 栈上
				//   ⇒ `webStartup/connection` 起不来 ⇒ **Host 直接 exit code 1** ⇒ 桌面窗口只报"控制桥不可用"。
				// 需要继续运行安装 CLI 时先修依赖；全部到位则合并到去重/修链接之后的 spawn 前体检。
				if (missed.length) {
					try {
						const repair = await trace.measure('deps-repair-before-retry', () => repairProfileDeps(join(pluginProfileDir, 'node_modules'), line => this._appendLog(line)));
						if (repair.repaired.length) {
							this._appendLog(`deps-repair: 补齐 ${repair.repaired.length} 个缺失文件（扫了 ${repair.scanned} 个嵌套副本）`);
						}
					} catch (error) {
						this._appendLog(`deps-repair 失败（忽略 ⇒ 让 Host 的错误自己显形）：${String((error as Error)?.message ?? error).slice(0, 160)}`);
					}
				}
				// 版本已相同、内容仍不一致 ⇒ pnpm 把**同路径的 `file:` 依赖**当成"没变化"而跳过了替换 ——
				// 这份副本是陈旧的（Host 会跑旧代码）。**必须说出来**：沉默时它表现为"每次启动都重装、
				// 每次都说 ok、内容永远不变"（2026-10-14 真机现场），是最难查的一类静默失效。
				const staleAfterInstall = missed.filter(w => installedVersionOf(w.name) === w.bundled);
				if (staleAfterInstall.length) {
					// ★★ 2026-10-29（真机：打包版**每次启动**都重装 kb、且每次都不生效 ⇒ 首启 35s、次启照旧）：
					//   暂存目录名里的指纹取的是**随包入口**（`_entryFingerprint(dir)`）—— 同一个 exe 下它恒定
					//   ⇒ spec 路径逐字不变 ⇒ pnpm 把这条 `file:` 依赖当 no-op（真机输出 `reused 0, added 0`）
					//   ⇒ `node_modules` 里仍是**最初那份旧内容** ⇒ 下次启动判定再次"内容不一致" ⇒ **永久循环** ✗✗。
					//   后果不止白花一次 pnpm：`wants.length > 0` 会把 `_pluginsStale` 置上 ⇒ **常驻 Host 复用被
					//   永久关闭** ⇒ 每次启动都付全量冷启动（真机 `ready in 34954 ms`，其中 25s 是冷启动）✗。
					//   ⇒ 用「随包指纹 + **已装副本指纹**」拼一个新的 spec 路径再装一次：内容真不同 ⇒ 路径必变
					//   ⇒ pnpm 必须替换 ✓；装好之后两边一致，下次判定通过（不会每次都生成新目录）。
					for (const w of staleAfterInstall) {
						const installedDir = installedDirOf(w.name);
						const installedFp = this._entryFingerprint(installedDir) ?? 'nofp';
						const retryFp = `${w.fingerprint ?? 'nofp'}-fix${installedFp}`;
						try {
							const fixedDir = await this._stagePlugin(w.name, w.dir, w.bundled, pluginProfileDir, retryFp);
							await this._runDsh(node, buildPluginAddArgs(dsh.bin, profile, toFileSpec(fixedDir)), env, 120_000);
						} catch (e) {
							this._appendLog(`换路径重装失败：${w.name}（${String((e as Error)?.message ?? e).slice(-200)}）`);
							continue;
						}
						const healed = installedVersionOf(w.name) === w.bundled && this._installedEntryMatches(w.dir, installedDirOf(w.name));
						this._appendLog(healed
							? `✓ 换 spec 路径后重装成功（原 pnpm no-op）：${w.name}`
							: `⚠ 换 spec 路径重装后入口仍不一致：${w.name}（查暂存目录可写性 / 防病毒占用）`);
					}
					// 仍然没修好的（上面 healed=false / 抛错）才留告警，避免"修好了还一直喊"的噪声。
					const stillBroken = staleAfterInstall.filter(w => !this._installedEntryMatches(w.dir, installedDirOf(w.name)));
					if (stillBroken.length) {
						this._appendLog(`⚠ 同版本重装后入口内容仍与随包不一致 ⇒ 这些副本是陈旧的，Host 会跑旧代码：${stillBroken.map(w => w.name).join(', ')}`);
					}
				}
				// 逐项重试只处理**版本没到位**的：同版本内容不一致的已由上面"换 spec 路径"分支处理，
				// 再走一次 `_ensurePlugin`（同指纹 ⇒ 同 spec ⇒ pnpm 仍 no-op）只是白花 2.5s ✗。
				const versionMissed = missed.filter(w => !staleAfterInstall.includes(w));
				if (versionMissed.length) {
					// 保头+尾（400 曾把真正的错误行截掉只剩栈尾，语音 bundle 排查实测）。
					const clean = redactSecrets(out.trim());
					const kept = clean.length <= 1200 ? clean : `${clean.slice(0, 600)}\n…（中间省略）…\n${clean.slice(-600)}`;
					this._appendLog(`批量安装输出（${versionMissed.length} 项未到位）：${kept}`);
					for (const w of versionMissed) {
						await this._ensurePlugin(w.name, w.dir, node, dsh, profile, env, w.label, false);
					}
				}
				this._throwIfStale(generation);
				// pnpm can re-materialize the entire dependency tree, so direct copies must outlive even CLI retries.
				if (localIndices.length) {
					const localWants = localIndices.map(i => wants[i]);
					await trace.measure('plugin-local-install', () => this._installPluginsDirect(localWants, localIndices.map(i => stagedDirs[i]), pluginProfileDir, () => this._throwIfStale(generation)));
					const localFailed = await trace.measure('plugin-local-install-verify', () => localWants.filter(w => !matchesInstalled(w)));
					if (localFailed.length) { throw new Error(`plugin-local-install-failed: ${localFailed.map(w => w.name).join(', ')}；直接安装后校验未通过`); }
				}
				// B-1：本批次成功升级/补齐的随包插件统一回写 bundled-seed（覆盖旧 hot-patch / marketplace 记录）。
				const refreshedSeedNames = wants
					.filter(w => installedVersionOf(w.name) === w.bundled && this._installedEntryMatches(w.dir, installedDirOf(w.name)))
					.map(w => w.name);
				if (refreshedSeedNames.length) {
					this._recordBundledPluginSources(pluginProfileDir, refreshedSeedNames, 'bundled-seed', name => wants.find(w => w.name === name)?.bundled);
				}
				const restored = await trace.measure('bundled-source-sync-after-install', () => this._syncBundledPluginDirs(
					managedChatSurface ? plugins.filter(([name]) => name !== DSH_CHAT_SURFACE_PLUGIN_NAME) : plugins, pluginProfileDir));
				if (restored.changed) {
					this._pluginsStale = true;
					this._appendLog(`bundled plugin sync: restored after install: ${restored.synced.join(', ')}; existing Host must not be reused`);
				}
				this._auditBundledVersions(plugins, pluginProfileDir);
				trace.mark('plugin-install.end');
			}
			// N-2：被来源账本保留的已装副本本来就不等于随包载荷，不能用随包匹配结果判漂移失败。
			if (managedChatSurface && !managedChatSurfacePreserved?.preserve
				&& !await managedChatSurfaceMatches(pluginProfileDir, managedChatSurface)) {
				throw new Error('Managed chat-surface drifted after installing companion plugins');
			}
			// 收敛结果：谁最终没到位就记一笔（交给启动失败文案，见 `_startupPluginProblems`）。
			// 口径与 `_ensurePlugin` 的返回契约一致：装上了 = 随包版本；不等于随包版本就是没装上
			// （`skipPluginInstall` 主动跳过升级时也会命中 ✓ 合理）。
			// ★ 2026-11-28：若 plan 阶段 `hadPlannedWants === false` 且未开启 `skipPluginInstall`，
			//   上面刚逐项验证过 49 个包的"版本 === 随包 && 入口内容一致"，中间零写入 ⇒ 不再二次全量读盘。
			if (hadPlannedWants || options.skipPluginInstall === true) {
				for (const [name, dir] of plugins) {
					const want = dir ? this._readPkgVersion(join(dir, 'package.json')) : undefined;
					if (want && installedVersionOf(name) !== want) {
						this._startupPluginProblems.push(`${name}（应 ${want}，实为 ${installedVersionOf(name) ?? '未装'}）`);
					} else if (want && dir && !this._installedEntryMatches(dir, join(pluginProfileDir, 'node_modules', ...name.split('/')))) {
						const problem = `${name}（版本 ${want} 但入口内容仍与随包不一致 ⇒ 跑的是陈旧副本）`;
						this._startupPluginProblems.push(problem);
						this._appendLog(problem);
					}
				}
			}
			const bridgeVersion: string | undefined = installedVersionOf(DSH_BRIDGE_PLUGIN_NAME);
			// 收敛"必须与运行时同一模块实例"的 dsh 包——不同实例会让**实时启停永远失败**（见该方法注释）。
			trace.mark('shared-package-dedupe.begin');
			await this._dedupeSharedPackages(dsh, profile, env);
			trace.mark('shared-package-dedupe.end');
			// ★★ 2026-11-02（真机：F5 起不来；Host 自己的日志是
			//   `Error: UNKNOWN: unknown error, realpath …\profiles\vssaros\node_modules\@deepseek-ai\dsh-app-boot`
			//   抛在 `composeProfile → createRuntimeResolution → linkedProfileRoots` ⇒ Host code 1 退出）：
			//   profile 里**一个坏掉的联接**就能让整个 app 起不来，而且极难发现 ——
			//   `existsSync` 对断链返回 **false**（它跟随链接），所以"文件都在"的检查全是绿的 ✗。
			//   ⇒ 每次启动前沿 `node_modules/@scope/<名字>` 扫一层：`lstat` 判定是链接后 `realpath` 试一下，
			//     失败就地**用真实副本替换**（源优先取链接指向的目标，其次取运行时同版本包）。
			trace.mark('broken-link-repair.begin');
			await this._repairBrokenProfileLinks(dsh, profile, env);
			trace.mark('broken-link-repair.end');
			// ★★ 2026-10-30（外部机器 P0：**窗口开了，但界面是 dsh 原生的**，没有侧栏「主页」/没有我们的页面）：
			//   现场 `profile/package.json` 里 `dependencies` 全在、profile 的 node_modules 里
			//   那批 `@vssaros` 插件文件也全在，
			//   但 **`dsh.profile.bundles` 只有 3 项**（`dsh-base` / `dsh-web-app` / voice-input）——
			//   dsh **只加载 `bundles` 里列的包**，不在列表里的一律不组合 ⇒ 我们的插件一个都没加载
			//   ⇒ 没有 `vssaros-bridge` ⇒ `bridge handshake did not complete; using URL-line fallback`
			//   ⇒ 没有 chat-surface/brand ⇒ 界面就是 dsh 原生的英文「Into the Unknown」✗✗。
			//   为什么会这样：**只有 `dsh plugin add`（pnpm 那条路）会追加 bundles**，而
			//     · 「直装」只写 `dependencies`（见 `_writeProfileDeps`）；
			//     · 插件早已装好时 `wants` 为空 ⇒ **连装都不装** ⇒ bundles 永远停在模板那 3 项。
			//   ⇒ 这里**无条件**补登记：以随包种子（构建期校验过的权威清单）为准，
			//     保留已有顺序、只追加缺的 ⇒ 幂等，不碰用户手工启停（停用=移出 bundles，我们只补**随包**那些）。
			trace.mark('profile-bundles.begin');
			await this._ensureProfileBundles(profile, dsh, env, plugins, pluginProfileDir);
			trace.mark('profile-bundles.end');
			const sessionIdentityPreload = join(this._opts.runDir, `session-identity-${dsh.version}.mjs`);
			const identitySource = renderSessionIdentityPreload(dsh.bin) + renderWorktreeLongPathsPreload(dsh.version, process.platform) + renderSessionSearchCompatPreload(dsh.version) + renderPluginMetaCachePreload(dsh.version) + renderEgoBrowserLazyPreload();
			const previousIdentitySource = await fsp.readFile(sessionIdentityPreload, 'utf8').catch(() => undefined);
			if (previousIdentitySource !== identitySource) {
				await fsp.mkdir(this._opts.runDir, { recursive: true });
				await fsp.writeFile(sessionIdentityPreload, identitySource, { mode: 0o600 });
				this._pluginsStale = true;
			}
			this._progress('正在启动 Host…');
			this._throwIfStale(generation);

			// 多实例复用（方案 7.5）：先试 `$DSH_HOME/host.json` 里的既有 Host。
			const leases = pluginWriteLeases ?? new DshHostLeaseStore(this.effectiveDshHome(options.dshHome), line => this._appendLog(line));
			this._leaseStore = leases;
			const existing = leases.read();
			if (existing && (await fsp.stat(sessionIdentityPreload)).mtimeMs > existing.startedAt) {
				this._pluginsStale = true;
				this._appendLog('not reusing the running Host: Session identity compatibility was updated');
			}
			// ★★ 2026-11-02（真机：装完插件后重启 app，日志 `reusing the Host started by pid 115820`，
			//   Host 21:02 起、插件文件 21:11 才落盘 ⇒ 新代码整轮没执行，且没有任何提示）：
			//   `_pluginsStale` 只活在**做过安装的那个进程**的内存里 ⇒ app 一重启这个信号就丢了。
			//   ⇒ 补一个跨进程成立的判据：profile 里随包插件的最新写盘时间 > 租约 `startedAt`
			//   （Host 就绪时写、复用时不刷新）⇒ 等价于"插件换过" ⇒ 置 `_pluginsStale`，
			//   后面的"不接管 + 回收孤儿 + spawn 成功后清标记"整条既有路径原样复用 ✓。
			trace.mark('plugin-fingerprint.begin');
			const newestPluginFile = this._newestPluginFile(this._profileDir(profile, env), plugins.map(([name]) => name));
			trace.mark('plugin-fingerprint.end');
			if (existing && !this._pluginsStale) {
				const diskStale = staleHostByPluginFiles(existing, newestPluginFile);
				if (diskStale) {
					this._appendLog(`not reusing the running Host (pid ${existing.pid}): ${diskStale}`);
					this._pluginsStale = true;
				}
			}
			if (existing && this._pluginsStale) {
				// ★ 插件换过版本 ⇒ **不许接管**这个 Host（见 `_pluginsStale` 的注释）。它内存里是旧插件代码，
				//   而客户端 chunk 由它从磁盘现读 ⇒ "前端新、后端旧" ⇒ 2026-10-12 实测白屏
				//   （`uiWorkspace in inactive context`；重载页面两次也救不回来，因为源头在 Host 内存里）✗✗。
				//   宁可多花一次冷启动（用户能预期的一次等待），也不要那种无从解释的错版本 ✓。
				//   ⚠ **2026-10-13 订正**：这里原来写"旧进程不杀：它有自己的空闲 TTL 与租约，别的 IDE 窗口
				//   可能还在用" ✗ —— 前半句靠不住（真机实测 16:30/16:58/17:18 三份 Host 同时活着 ✗），后半句
				//   只在"拥有者 app 还活着"时成立 ✓。现在改成：**拥有者已退出或就是自己 ⇒ 由
				//   `reapOrphanHosts` 回收**（见下面那处调用）✓；拥有者活着 ⇒ 才不动它 ✓。
				this._appendLog(`not reusing the running Host (pid ${existing.pid}): bundled plugins changed on disk — that process still runs the previous plugin code; starting a fresh Host instead`);
			} else if (existing) {
				const blocker = hostLeaseBlocker(existing, { dshVersion: dsh.version, profile });
				if (blocker) {
					this._appendLog(`not reusing the running Host: ${blocker}`);
				} else if (!pidAlive(existing.pid)) {
					// ★ 2026-11-28（真机计时：`lease-probe` 白等 3019ms）：租约里那个 Host 进程**已经没了**，
					//   再去握手/发 HTTP 只会等满超时。先按 pid 存活快速判死，把 3 秒省下来；
					//   进程活着但连不上时仍走原来的探测口径（不误杀、不提前判不可用）。
					this._appendLog(`not reusing the running Host (pid ${existing.pid}): 进程已退出（租约过期）`);
					await leases.removeIfStale();
				} else {
					const unreachable = await trace.measure('lease-probe', () => leases.probe(existing));
					if (!unreachable && await trace.measure('lease-adopt', () => this._adoptLease(existing, generation, profile, dshHome, t0, options))) {
						trace.mark('host-reused');
						return this._status;
					}
					if (unreachable) {
						this._appendLog(`running Host not reusable: ${unreachable}`);
					}
					await leases.removeIfStale();
				}
			}

			// 另起 Host。启动锁让同时启动的另一个实例等待；等待期间先者可能已写出租约。
			const want = { dshVersion: dsh.version, profile };
			// 走到这里就是在"要起一个新 Host"了 —— 但**先别清标记**：清早了会让并发的第二次 start
			// 又去接管旧进程 ✗（2026-10-12 实测），统一在**真正 spawn 成功**之后清 ✓。
			const pluginsWereStale = this._pluginsStale;
			const leaseFromLock = pluginWriteLeases ? undefined : await leases.acquireStartLock(START_LOCK_WAIT_MS);
			try {
				this._throwIfStale(generation);
				// 锁竞争里那个 Host 同样可能是旧代码（别的实例拉起它时还没装上新插件）⇒ 同样不接管 ✓。
				// ⚠ 刚判过"桥连不上"的同一个 Host 不再试第二次（否则白等 10s 桥超时，结果一样）。
				if (leaseFromLock && leaseFromLock.pid !== this._bridgelessLeasePid && !pluginsWereStale && !staleHostByPluginFiles(leaseFromLock, newestPluginFile) && !hostLeaseBlocker(leaseFromLock, want) && !(await leases.probe(leaseFromLock))) {
					if (await this._adoptLease(leaseFromLock, generation, profile, dshHome, t0, options)) {
						return this._status;
					}
				}

				// ★ 2026-10-13：**判定不复用之后**才回收孤儿 ✓ —— 顺序要紧 ✗：先试复用（上面两处早退），
				//   走到这里说明"要起新的、且旧的不接管"，此时才结束那些**拥有者已退出或就是自己**的旧 Host ✓
				//   （拥有者还活着一律不动 ✓：别的窗口可能正接在上面 ✗）。
				//   不这么做的话，`keepAlive` 的旧 Host 会一直活着攥着会话写句柄 ✗ ⇒ 用户端现象是
				//   `SessionAlreadyOwnedError: session "…" is already owned by an active write handle`
				//   （斜杠命令目录预热失败 ✗；2026-10-13 实测 ✗）。
				// ★ 2026-11-28（启动耗时归因）：这段以前没有计时，spawn 前的空白说不清是"回收旧 Host"
				//   还是"覆盖层/内置 agent 生成"。实测冷启动里它可能占 1–3s，必须单独成段。
				await trace.measure('orphan-reap', () => reapOrphanHosts({
					runDir: this._opts.runDir || tmpdir(),
					selfAppPid: process.pid,
					log: line => this._appendLog(line),
					// ★ 2026-10-29（孤儿 Host 治理）：我们**明确不复用**租约里那个 Host 时，它就成了"没人用的旧 Host"；
					//   它的宿主若已退出 ⇒ 一并回收（否则它永远占着端口 ⇒ 端口漂移 ⇒ system 提示里的端口每轮都变
					//   ⇒ provider 的 prompt 前缀缓存整段失效 ✗✗）。
					//   ⚠ "探活失败"**不算**明确不复用（进程可能还活着、只是令牌/端口对不上 ⇒ 误杀风险 ✗）。
					extraCandidates: orphanLeaseCandidates(existing, {
						notReusableReason: this._pluginsStale
							? '插件已在磁盘上变更（它内存里跑的是旧插件代码）'
							: (existing ? hostLeaseBlocker(existing, { dshVersion: dsh.version, profile }) : undefined),
						selfAppPid: process.pid,
						isAlive: pidAlive,
					}),
				}));

				const overlays: string[] = [];
				let pipe: string | undefined;
				let token: string | undefined;
				// 官方「Preview Notice」弹窗的抑制版本（从运行时包读常量；读不到就不抑制）。
				const welcomeNoticeVersion = this._welcomeNoticeVersion(dsh);
				const runId = randomBytes(6).toString('hex');
				// ★ 2026-10-16：拥有者记录的**路径**要在 spawn 之前就定下来 ✗ —— 它随 `client.register`
				//   的握手交给桥插件（= 看门狗的目标），而那次握手发生在 `_awaitReady` 里，比"写记录"
				//   那一步更早 ⇒ 晚定就只能给一个 undefined ✓（那时插件保持原目标，等于看门狗不工作 ✗）。
				//   文件本身仍等 ready 之后才写（那时才知道 hostPid ✓）；插件读不到记录时**一律不动** ✓。
				this._ownershipFile = join(this._opts.runDir, hostRunOwnershipFileName(runId));
				if (bridgeVersion) {
					pipe = bridgePipePath(process.platform, runId, this._opts.runDir || tmpdir());
					token = randomBytes(24).toString('base64url');
				}

				// ★ 覆盖层的**渲染只有一处真源**：`common/dshHostConfig.ts` 的 `renderHostOverlays`（README 4.64）。
				//   这里只负责"把配置凑齐 → 渲染 → 写盘 → 记住文件（`_cleanupRunFiles` 靠这些字段删）"，
				//   不再自己调 `renderXxxOverlay`：独立启动器（没有 VsSaros）要的是**同一组**覆盖层，两份平行
				//   实现一漂移就是**静默错配**（dev 实例读生产数据、覆盖层打空且不报错）。顺序与条件由它保证。
				const workspaceId = options.workspaceId?.trim();
				const workspaceRoot = options.workspaceRoot?.trim();
				const agentsRoot = options.agentsRoot?.trim();
				const dataRoot = options.dataRoot?.trim();
				// 技能库：目录增删重启 Host 后生效 ⇒ 先过滤出**真实存在**的目录（渲染器不查盘）
				const skillDirs = options.skillDirs?.filter(d => typeof d === 'string' && existsSync(d)) ?? [];
				// 内置技能目录：走官方 `bundledSkillDir`（rank 600）⇒ 同样在这里过滤存在性 ✓
				// （渲染器不查盘；不存在就不注入，覆盖层里只剩 customSkillDirs ✓）
				const bundledDirRaw = options.bundledSkillDir?.trim();
				const bundledSkillDir = bundledDirRaw && existsSync(bundledDirRaw) ? bundledDirRaw : undefined;
				// ★ 沙箱兼容探针（一个进程只探一次；完整缘由见 `common/dshSandboxCompat.ts`）：
				// 本机若禁止写 Low 完整性标签，dsh 默认的 `workspace-write`（Windows 的 windows-acl 档）
				// 会在**每次工具调用**的 grant 阶段失败 —— 用户端是一排
				// `SetNamedSecurityInfoW failed (Win32 5): grantWrite(<workspace>)`，而 runner 的设计是
				// "绝不无沙箱启动子进程" ⇒ **不降级、直接失败** ✗✗（且 IDE 日志里毫无痕迹，只能看聊天）。
				// 探不通就用兼容覆盖层。保持历史权限组合不变；审批服务按当前会话的有效预设决定是否自动批准。
				// ⚠ 探**真实目标路径**：dsh 那行的 `workspaceRoot` 是 `process.cwd()`（没工作区时就等于它）
				// ⇒ 探针也跟着指同一个目录，绝不用 `os.tmpdir()` 之类"差不多的地方"代替（那是假阳性 ✓
				// ——首版就这么写的，实测在本机返回 ok=true 而工作区下根本写不了标签 ✗✗）。
				// ⚠ 路径口径（2026-10-13 修）：**没有工作区时**必须探"dsh 那行实际会用的根"——它是 Host
				//   进程的 `process.cwd()`，而本壳起 Host 用 `cwd: homedir()`（见下面的 spawn ✓）
				//   ⇒ 用 `SANDBOX_FALLBACK_ROOT`（= homedir ✓）与它对齐。旧写法探的是**主进程**的 cwd ✗
				//   ⇒ 与 dsh 实际要写的路径不是同一个（假阳性/假阴性都可能 ✗）；更糟的是降级覆盖层因为
				//   缺 `workspaceRoot` 索性**不发** ⇒ 降级**静默失效** ⇒ 每条 `pwsh` 都被问一次 ✗✗。
				const sandboxProbeRoot = workspaceRoot ?? SANDBOX_FALLBACK_ROOT;
				// ★ 2026-11-28（spawn 前有 ~3.1s 无计时黑盒）：本机 `icacls` 探测每次都要真跑一遍
				//   （进程内已按路径缓存），单独成段才能知道它占多少。
				const sandboxProbe = await trace.measure('sandbox-probe', () => probeLabelWriteOnce(sandboxProbeRoot));
				const sandboxFallback = !sandboxProbe.ok;
				if (sandboxFallback && !this._sandboxProbeLogged) {
					this._sandboxProbeLogged = true;   // 只 warn 一次（Host 会被反复重启）
					this._appendLog(`sandbox unusable on this machine — downgrading dsh sandbox mode to ${SANDBOX_FALLBACK_MODE}: ${sandboxProbe.detail}`);
					this._appendLog('warning: the file sandbox is disabled; cross-root shell writes are not confined. In managed Full access sessions, tool approval requests can be granted automatically.');
				}
				// ★ 2026-10-19：内置 agent 目录（由 `common/builtinAgents.ts` 这份**代码真源**生成 md 副本）。
				//   生成失败**不致命**：只是列表里少一档内置 agent，不能因此起不来 Host（方法内自己吞错）。
				// ★★ 2026-10-29（**诊断实验开关**，默认关）：`VSSAROS_DSH_EMPTY_BUILTIN_AGENTS=1`
				//   ⇒ 不注入内置 agent 根 ⇒ Host 侧少 21 个 preset ⇒ 用来对照
				//   "首启那 18 秒是不是花在 preset 注册/激活上"（实测：工具面收敛只占 1.6s，剩下的 18s 是静默等待 ✗）。
				//   ⚠ 只用于本地对照实验，**不是**产品开关（长期方案见 preset 注册的懒加载/延后讨论）。
				const forceEmptyBuiltinAgents = process.env.VSSAROS_DSH_EMPTY_BUILTIN_AGENTS === '1';
				const agentsBuiltinRoot = forceEmptyBuiltinAgents
					? undefined
					: await trace.measure('agents-overlay', () => this._writeBuiltinAgentsDir(options.agentsBuiltinSrc?.trim() || undefined));
				// ★ Office 运行时（2026-11-02）：Python 负载（`primary-runtime/`）与 7 个 office 技能
				//   （`office-skills/`）同在一个基目录下 —— dev 是 `<仓库根>/.build/office-runtime`
				//   （`build/prepare-office-runtime.mjs` 产出），打包是 `<appPath>/office-runtime`
				//   （gulp 资源流按 `base: '.build'` 原样搬进去）。两个候选都试，缺一个就不挂
				//   （不注入 ⇒ 7 个技能不存在，其余功能不受影响 ✓）。
				//   基址从 `agentsBuiltinSrc`（`<appPath>/resources/.agents/agents`）反推 appRoot：
				//   这是主进程**已知**的产品资源绝对路径，不必为此再引 FileAccess。
				const officeBase = (() => {
					const src = options.agentsBuiltinSrc?.trim();
					if (!src) { return undefined; }
					const appRoot = dirname(dirname(dirname(src)));
					return [
						...(this._opts.componentRoot ? [join(this._opts.componentRoot, 'office', 'current')] : []),
						join(appRoot, 'office-runtime'),
						join(appRoot, '.build', 'office-runtime'),
					].find(dir => existsSync(join(dir, 'primary-runtime', 'runtime.json')) && existsSync(join(dir, 'office-skills')));
				})();
				// LibreOffice Kit 的 CLI 与 `dsh` 包同级：
				//   <runtime>/node_modules/@deepseek-ai/dsh/lib/bin.js → ../../libreoffice-kit/lib/cli.js
				//   缺件传 `false`（插件会在技能正文里声明"本部署禁用渲染"，而不是启动崩溃 ✓）。
				const officeCli = (() => {
					// ★ 身份断言（2026-11-02）：LibreOffice Kit 的命令是 `<node> <cli> …`，这里的 node 必须是
					//   dsh 用的**独立 node**（`node.path`），不能是 VsSaros 自己（Electron）。真机上若 `nodePath`
					//   被指成安装包 exe，渲染 / PDF / 重算会以一堆看不懂的 stderr 失败 ⇒ 这里直接把 cli 降级成
					//   `false`（技能正文会写"本部署禁用渲染"），并留一条日志说明该改哪。
					if (officeBase && resolve(node.path) === resolve(process.execPath)) {
						this._appendLog('⚠ Office 运行时的 node 指向了 VsSaros 自身（Electron）⇒ 渲染 / PDF / 重算降级为不可用；'
							+ '请把「dsh 运行时 Node 路径」设置指到一个独立 node');
						return false;
					}
					const candidate = join(dirname(dsh.bin), '..', '..', 'libreoffice-kit', 'lib', 'cli.js');
					return existsSync(candidate) ? candidate : false;
				})();
				const hostConfig: IDshHostConfig = {
					...(pipe && token ? {
						bridge: {
							pipe, token,
							hideOfficialDeepseek: !this._hasDeepseekCredential(dshHome),
							...(welcomeNoticeVersion ? { welcomeNoticeVersion } : {}),
							// ★ 2026-10-15（解法 A）：显式给 TTL —— 否则桥插件用 30min 默认，IDE 重启间隔稍长
							//   Host 就自杀 ⇒ 二次启动又是 ~27s 冷启 ✗（取值权衡见 common/dshHostConfig.ts 的常量注释）。
							idleTtlMs: DSH_HOST_IDLE_TTL_MS,
						},
					} : {}),
					...(dataRoot ? { dataRoot } : {}),
					...(workspaceId ? { workspaceId } : {}),
					...(workspaceRoot ? { workspaceRoot, relatedRoots: options.relatedRoots ?? [] } : {}),
					...(agentsRoot ? { agentsRoot } : {}),
				// ★ 内置 agent 目录（启动期由代码真源生成；Host 侧因此能列出内置 agent ✓）
				...(agentsBuiltinRoot ? { agentsBuiltinRoot } : {}),
					// ★ 2026-11-10：知识库根 / 库清单 / 当前库三项不再由 IDE 注入（dsh 侧自持配置为准）。
					/* ★ IM（飞书）入站凭据（2026-10-27）：与 agentsRoot 写进**同一行**
					   （`renderAgentsOverlay` 产出；同一行两份覆盖层时 config 是整体替换 ⇒ 不能拆）。 */
					...(options.unrealBridgeUrl?.trim() ? { unrealBridgeUrl: options.unrealBridgeUrl.trim() } : {}),
					// browser（2026-10-14）：同上一条缺口 —— IDE 那三个 `browserCdp.*` 设置此前到不了 Host
					//（插件只读自己的 config / `VSSAROS_BROWSER_*`）⇒ 关掉「自动拉起调试实例」不生效，
					// 抓已登录站点时被静默导向**空 profile** 的专属实例（现场＝先撞登录墙）。
					...(options.browser ? { browser: options.browser } : {}),
					...(skillDirs.length ? { skillDirs } : {}),
					// 内置技能单列（rank 600，见 `common/dshSkillDirs.ts`）—— 与 `skillDirs` **互不重叠** ✓
					...(bundledSkillDir ? { bundledSkillDir } : {}),
					// 沙箱降级（探针结论；探通了就**不给**这个字段 ⇒ 保持 dsh 默认 ✓）。
					// ★ 降级时必须**同时**给沙箱行一个根：那行的 `config` 是**整体替换** ✗ ⇒ 只写 `mode`
					//   会把 `workspaceRoot` 擦掉 ✓。有工作区就用它 ✓；没有就补 `SANDBOX_FALLBACK_ROOT`
					//   （与上面探针**同源** ✓）。⚠ 刻意**不顶** `config.workspaceRoot` —— 那个字段也喂给
					//   代码图谱那行，顶上去会让图谱去读 `~/.codebase-memory`（空着且不报错 ✗✗）。
					...(sandboxFallback ? {
						sandboxMode: SANDBOX_FALLBACK_MODE,
						...(workspaceRoot ? {} : { sandboxWorkspaceRoot: SANDBOX_FALLBACK_ROOT }),
					} : {}),
					// Office 运行时（2026-11-02）：node 必须是 **Host 自己的解释器**（不是 Electron 的
					// process.execPath）—— 官方 office 技能用它跑 LibreOffice Kit CLI 与脚本。
					...(officeBase ? { office: { base: officeBase, node: node.path, cli: officeCli } } : {}),
					// P3 默认开启；只有显式 false 才不写该字段，让 Host 回退旧布局。
					...(options.sidebarLayoutV1 !== false ? { sidebarLayoutV1: true } : {}),
				};
				/** 把各条覆盖层的 YAML 文本按顺序收起来，最后并成**一个** `--patch` 文件（2026-11-02）。 */
				const mergedParts: string[] = [];
				/** 逐条文件的路径（顺序同 `mergedParts`）—— 逃生开关 `VSSAROS_HOST_OVERLAY_MERGE=0` 用它。 */
				const individualFiles: string[] = [];
				/** 落盘一条覆盖层并记住文件（文件名与中立入口共用 `hostOverlayFileName`）。 */
				const writeOverlay = async (kind: DshHostOverlayKind, text: string): Promise<void> => {
					await fsp.mkdir(this._opts.runDir, { recursive: true });
					const file = join(this._opts.runDir, hostOverlayFileName(kind, runId));
					await fsp.writeFile(file, text, { mode: 0o600 });
					mergedParts.push(text);
					individualFiles.push(file);
					switch (kind) {
						case 'bridge': this._overlayFile = file; break;
						case 'kanban': this._kanbanOverlayFile = file; break;
						case 'codebase': this._codebaseOverlayFile = file; break;
						case 'skills': this._skillsOverlayFile = file; break;
						case 'agents': this._agentsOverlayFile = file; break;
						case 'dataRoot': this._dataRootOverlayFile = file; break;
						case 'sandbox': this._sandboxOverlayFile = file; break;
						default: break;   // `mcp` 不走这里（它有"让路"逻辑，见 `_writeMcpOverlay`）
					}
					// ⚠ 只收文本、不再逐条 push（合并后的单文件在下面统一 push）
				};

				// MCP 服务器：dsh-mcp-client 是"一个服务器一个组合行"、没有运行时注册 API（见 common/dshMcpConfig.ts），
				// 所以每次启动时把 VsSaros 的 mcp.json 渲染成覆盖层；配置改动重启 Host 后生效。
				// 这一条**不进** `renderHostOverlays`：写入前要读盘+解析，而且"行已归 dsh 侧就让路"（登记过
				// `@vssaros/dsh-mcp-rows` 时两条路不能并存，否则同一台服务器挂两遍 ✗）。渲染器仍是同一个。
				const mcpConfigPath = options.mcpConfigPath?.trim();
				const mcpOverlay = mcpConfigPath
					? await trace.measure('mcp-overlay', () => this._writeMcpOverlay(mcpConfigPath, this._profileManifest(profile, env)))
					: undefined;

				// 渲染 + 写盘（各条的目的、行 id 约束与"不注入会怎样"都写在 `common/dshHostConfig.ts` /
				// 各渲染器的注释里——报告只说结论：配置一定来自 `hostConfig`，别在这里又手写覆盖层）。
				// 日志文案保持与旧实现一致（排查时按这些字样搜日志）。
				const logOfKind: Partial<Record<DshHostOverlayKind, string>> = {
					skills: `skills overlay: ${skillDirs.length} dir(s)${bundledSkillDir ? ` + bundled: ${bundledSkillDir}` : ''}`,
					...(agentsRoot ? { agents: `agents overlay: ${agentsRoot}` } : {}),
					...(dataRoot ? { dataRoot: `data-root overlay: ${dataRoot}` } : {}),
					...(sandboxFallback ? { sandbox: `sandbox overlay: mode=${SANDBOX_FALLBACK_MODE}（本机写不了完整性标签）` } : {}),
				};
				let mcpPushed = false;
				for (const overlay of renderHostOverlays(hostConfig)) {
					// MCP 那条按旧顺序插在 codebase 之后、skills 之前（它打的是**别的行**，跨条顺序不影响语义，
					// 只为让 run 目录里的文件与日志保持旧的可读顺序）。
					if (!mcpPushed && mcpOverlay && overlay.kind !== 'bridge' && overlay.kind !== 'kanban' && overlay.kind !== 'codebase') {
						mergedParts.push(mcpOverlay.text);
						individualFiles.push(mcpOverlay.file);
						mcpPushed = true;
					}
					const note = logOfKind[overlay.kind];
					if (note) {
						this._appendLog(note);
					}
					await writeOverlay(overlay.kind, overlay.text);
				}
				if (mcpOverlay && !mcpPushed) {
					mergedParts.push(mcpOverlay.text);   // 后面没有别的覆盖层时补在末尾：不能因为它"晚"就丢掉
					individualFiles.push(mcpOverlay.file);
				}

				// ★★ 2026-11-02（P0，对齐 dsh-desktop 的"覆盖层静态化"）：把 N 条覆盖层并成**一个** `--patch`。
				//   它们的语义本来就是"一个文件里可以有多段 `- insert:` / 逐行 config"（我们按 kind 拆文件
				//   只是历史习惯 + 便于人工查看），而每条 `--patch` 都要 dsh 单独读盘 + 解析 ⇒ 启动期
				//   10 份 YAML 的解析开销和"顺序不可控"的排查成本都是白付。
				//   ⚠ 2026-11-21：简单 `join('\n')` 会在一个文件里留下多个顶层 `- insert:`
				//     （loader 只认第一个 / 同一官方包可能被挂两遍）⇒ 改走 `mergeHostOverlayTexts`
				//     统一 insert 块 + row id 去重 ✓。
				//   ⚠ 单条文件**仍然照写**（run 目录里能逐条看，排查时不用解合并文件）；
				//     只有 `--patch` 参数改成传合并后的那一个 ✓。
				if (mergedParts.length) {
					// ⚠ 逃生开关（2026-11-02）：合并是**新行为**，万一某台机器上 dsh 对合并后的
					//   YAML 有语义差异（行顺序/覆盖），一个环境变量就能退回旧的"逐条 --patch"：
					//     set VSSAROS_HOST_OVERLAY_MERGE=0
					//   默认合并。回退时把逐条文件按原顺序都传过去（下面的 individualFiles）。
					const mergeOverlays = (process.env['VSSAROS_HOST_OVERLAY_MERGE'] ?? '1') !== '0';
					if (mergeOverlays) {
						await fsp.mkdir(this._opts.runDir, { recursive: true });
						const mergedFile = join(this._opts.runDir, `overlays-${runId}.yml`);
						await fsp.writeFile(mergedFile, mergeHostOverlayTexts(mergedParts), { mode: 0o600 });
						overlays.push(mergedFile);
						this._overlayFile = mergedFile;   // 清理口：run 结束时删这一个即可（其余单条由 cleanup 兜底）
						this._appendLog(`overlay 合并：${mergedParts.length} 条 → 1 个 --patch（${mergedFile}）`);
					} else {
						for (const f of individualFiles) { overlays.push(f); }
						this._appendLog(`overlay 合并已关闭（VSSAROS_HOST_OVERLAY_MERGE=0）⇒ 逐条 --patch ×${individualFiles.length}`);
					}
				}

				// ── 端口稳定性（2026-10-14 缓存命中率根因，详见 common/dshHostPortPreference.ts）──
				// dsh 把 `http://127.0.0.1:<port>` 写进**每一条 system 提示**，而 `--port 0` 每次
				// 分配到的端口都不同 ⇒ 每次 Host 重启后 system 提示的字节都变 ⇒ provider 的
				// **prompt 前缀缓存整段失效**。真机实证（hy4-preview-ioa，同一会话 6 次请求）：
				// system 提示 302 行里 299 行逐字相同，**唯一差异就是那一行的端口**，
				// 累计缓存命中率 6.4%；而同会话内端口未变的那次调用能到 98.6%。
				// 复用上次端口（探测空闲才用），任何异常回落 0 —— 稳定性是优化，不是启动前置条件。
				// ★★ 2026-11-02（P0，对齐 dsh-desktop 的固定 origin 策略）：偏好端口**被我们自己的
				//   残留 Host 占着**时，先回收它再复用，而不是直接回落 `--port 0`。
				//   实测代价：最近四次启动拿到 4109 / 12637 / 53383 / 54980 —— 端口每次都变 ⇒
				//     ① 前端按 origin 缓存 ⇒ 每次冷启动重下/重解析 chunk；
				//     ② system 提示里的 `http://127.0.0.1:<port>` 字节变 ⇒ prompt 前缀缓存整段失效。
				//   ⚠ 只回收命令行里含本次 dsh `bin.js` 的进程；别人的进程一律不动（回落 0）。
				const hostHome = this.effectiveDshHome(options.dshHome);
				let hostPort = await resolveHostPort(hostHome, dsh.bin);
				if (hostPort === 0) {
					const preferredPort = await readPreferredHostPort(hostHome);
					if (preferredPort !== undefined) {
						const portOutcome = await reclaimLoopbackPort(preferredPort, dsh.bin);
						if (portOutcome === 'reclaimed' || portOutcome === 'free') {
							hostPort = preferredPort;
							this._appendLog(`port ${preferredPort}: 偏好端口可用（${portOutcome === 'reclaimed' ? '已回收自己的残留 Host' : '当前空闲'}）`
								+ ' ⇒ 复用该端口（前端缓存 / system 提示前缀缓存都能复用）');
						} else {
							this._appendLog(`port ${preferredPort}: 偏好端口不可用（${portOutcome === 'foreign' ? '被**其他进程**占用，不动它' : '探测失败'}）`
								+ ' ⇒ 本次回落 --port 0：端口会变，前端缓存与 prompt 前缀缓存可能失效');
						}
					}
				}
				if (hostPort === 0) {
					hostPort = await allocateLoopbackHostPort();
					if (hostPort) { this._appendLog(`allocated explicit Host port ${hostPort} for stable webserver reloads`); }
				}
				const args = ['--import', pathToFileURL(sessionIdentityPreload).href, ...buildHostArgs(dsh.bin, profile, overlays, hostPort)];
				// ★ 2026-11-28（诊断开关，默认关）：`VSSAROS_HOST_CPU_PROF=<毫秒>` ⇒ Host 启动后前 N 毫秒
				//   用 inspector 采样 CPU，结束写 `<runDir>/host-boot-<ts>.cpuprofile`。
				//   用途：Host 内装配 14s 到底花在哪个包（编译 / apply / fs），不再靠猜。只读、不改装配顺序。
				const cpuProfMs = Number(process.env['VSSAROS_HOST_CPU_PROF'] ?? '0');
				if (Number.isFinite(cpuProfMs) && cpuProfMs > 0) {
					try {
						const out = join(this._opts.runDir, `host-boot-${Date.now()}.cpuprofile`);
						const preload = join(this._opts.runDir, 'host-cpu-prof.mjs');
						await fsp.writeFile(preload, [
							`import { Session } from 'node:inspector/promises';`,
							`import { writeFileSync } from 'node:fs';`,
							// Host 派生的 node 子进程会继承 execArgv 里的 --import ⇒ 也会跑到这里并用同一路径覆盖结果
							// （实测：Host 的 5.6MB 采样被子进程的 280KB 覆盖）。用环境标记只让第一个进程采样。
							`if (!process.env.VSSAROS_HOST_CPU_PROF_TAKEN) {`,
							`process.env.VSSAROS_HOST_CPU_PROF_TAKEN = String(process.pid);`,
							`const s = new Session(); s.connect();`,
							`await s.post('Profiler.enable');`,
							`await s.post('Profiler.setSamplingInterval', { interval: 500 });`,
							`await s.post('Profiler.start');`,
							`const t = setTimeout(async () => { try { const { profile } = await s.post('Profiler.stop'); writeFileSync(${JSON.stringify(out)}, JSON.stringify(profile)); console.log('[host-cpu-prof] wrote ' + ${JSON.stringify(out)}); } catch (e) { console.log('[host-cpu-prof] failed ' + e); } }, ${Math.round(cpuProfMs)});`,
							`t.unref?.();`,
							`}`,
						].join('\n'), { mode: 0o600 });
						args.unshift('--import', pathToFileURL(preload).href);
						this._appendLog(`host cpu profiling enabled for ${Math.round(cpuProfMs)}ms → ${out}`);
					} catch (e) {
						this._appendLog(`host cpu profiling setup failed（忽略）：${String((e as Error)?.message ?? e)}`);
					}
				}
				// ★★ 2026-10-29（真机：装完最新版本起不来 ⇒ 桌面窗口报「控制桥不可用（Host 未运行）」）：
				//   Host 侧日志给出了真因：
				//     dsh: startup failed: 3 required plugins did not activate
				//     Failed plugins (5): failed to import: Error: Cannot find module './accept'   ← ×4
				//     （`negotiator` 的嵌套副本缺 `lib/accept.js`）
				//   ⇒ profile 的依赖树是**半装**的（升级安装失败 ⇒ `node_modules` 被删了没装回）。
				//   ⇒ 而 `repairProfileDeps` 原来只在「**装完插件之后**」跑（`if (wants.length)` 块内）
				//      ⇒ 恰好在"版本对、入口内容对 ⇒ 判定不装"的那种启动里**永远不修** ✗✗。
				// ⇒ 提到**每次启动前**都体检一次（纯读 + 补文件，代价毫秒级）⇒ 半装 profile 也能自愈 ✓。
				//   ⚠ 补不了的（如插件自带 vendor 文件缺失）仍由 Host 自己报出来 —— 那是另一条路（重装该插件）。
				try {
					// ★★ 2026-10-29（真机：桌面窗口一片空白 ⇒ Host exit 1 ⇒ 页面根本没起来）：
					//   profile 可能是**半装**的（升级安装失败 ⇒ `node_modules` 被删了却没装回）⇒
					//   插件**自带文件**缺失（`dsh-kb/vendor/markdown-it.cjs`、`dsh-agents/cordis.presets.yml`）
					//   ⇒ 该插件 import 失败 ⇒ `webServer`/`connection`/`sessionController` 起不来
					//   ⇒ **3 个必需插件不激活 ⇒ Host exit code 1** ⇒ 没有页面可加载 ✗✗。
					//   ⚠ 而"已装判定"只看**版本 + 入口文件** ⇒ 缺自带文件仍判「已装」⇒ **永不重装** ⇒ 死循环。
					// ⇒ 拿**随包目录**（永远是完整的那份）当基准，把已装目录里缺的文件**补回来** ✓。
					try {
						const bundledRoot = this._bundledPluginsRoot();
						if (bundledRoot) {
							const repairedFiles = await trace.measure('bundled-file-repair', () => repairBundledPluginFiles(
								bundledRoot,
								join(pluginProfileDir, 'node_modules'),
								line => this._appendLog(line),
								{ excludedPlugin: managedChatSurface ? DSH_CHAT_SURFACE_PLUGIN_NAME : undefined },
							));
							if (repairedFiles.length) {
								this._appendLog(`deps-repair（启动前）: 补回 ${repairedFiles.length} 个随包插件自带文件`);
							}
						}
					} catch (error) {
						this._appendLog(`deps-repair（启动前·随包插件文件）失败（忽略 ⇒ 让 Host 的错误自己显形）：${String((error as Error)?.message ?? error)}`);
					}
					const preRepair = await trace.measure('deps-repair-before-spawn', () => repairProfileDeps(join(pluginProfileDir, 'node_modules'), line => this._appendLog(line)));
					if (preRepair.repaired.length) {
						this._appendLog(`deps-repair（启动前）: 补齐 ${preRepair.repaired.length} 个缺失文件（扫了 ${preRepair.scanned} 个嵌套副本）`);
					}
				} catch (error) {
					this._appendLog(`deps-repair（启动前）失败（忽略 ⇒ 让 Host 的错误自己显形）：${String((error as Error)?.message ?? error)}`);
				}
				// keepAlive 的关键细节：stdout/stderr 不能走管道——IDE 退出后管道破裂，Host 写日志
				// EPIPE 直接崩（实测"keepAlive 存活日志打了、pid 却没了"）。常驻模式改为写日志文件，
				// _awaitReady 轮询文件内容找 URL 行；非常驻维持管道（日志直达主进程，少一层延迟）。
				// ★★ 2026-11-06（真机：桌面窗口「正在等待会话通道就绪（第 2/3 次）…控制桥不可用」约 23 s）：
				//   主进程预热的启动还在途（回收孤儿 Host 1.2 s）时，渲染进程用不同选项 `restart()` ⇒ `_doStop` 先把
				//   generation 换代、再**等这次在途启动收尾**。而它照样 spawn 了 Host，桥连接因换代被立刻判 cancelled，
				//   只能等 URL 行 + 8 s 宽限才报 superseded ⇒ 白等 17 s，再起真正的 Host。⇒ spawn 前再判一次：
				//   已过期就不起进程（下面 `_awaitReady` 另有换代监视，覆盖 spawn 之后才过期的情形）。
				this._throwIfStale(generation);
				let hostLogFile: string | undefined;
				let child;
				if (this._keepAlive) {
					await trace.measure('host-log-dir', () => fsp.mkdir(this._opts.runDir, { recursive: true }));
					hostLogFile = join(this._opts.runDir, `host-${randomBytes(4).toString('hex')}.log`);
					const fd = await trace.measure('host-log-open', () => fsp.open(hostLogFile!, 'a'));
					// detached：独立进程组。**实测必需**——本机（Windows + Electron 父进程）里普通 spawn 的
					// 子进程会随父进程退出被一并结束（对照实验：plain 死 / detached 活），
					// 那样 keepAlive 只是"日志打了、Host 照样没了"。unref 让父进程不因它而保持存活。
					child = spawn(node.path, args, { cwd: homedir(), env, stdio: ['ignore', fd.fd, fd.fd], windowsHide: true, detached: true });
					child.unref();
					child.once('exit', () => void fd.close().catch(() => undefined));
				} else {
					child = spawn(node.path, args, { cwd: homedir(), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
				}
				this._child = child;
				trace.mark('host-spawned');
				this._appendLog(`spawned pid ${child.pid}: node ${args.map(a => a === dsh.bin ? '<dsh>' : a).join(' ')}${hostLogFile ? ` (log → ${hostLogFile})` : ''}`);
				// P0-3：请求端口已知时从 spawn 起就并行探 mux，结果暂存，running 后再发布。
				if (hostPort !== 0 && !this._muxProbeStarted) {
					this._muxProbeStarted = true;
					void this._probeMuxAfterReady(`http://127.0.0.1:${hostPort}`, generation, true);
				}

				const connection = await trace.measure('host-await-ready', () => this._awaitReady(child, generation, pipe, token, hostLogFile));
				this._throwIfStale(generation);

				this._connection = { origin: connection.origin, authUrl: connection.authUrl, startupId: trace.id };
				trace.mark('host-ready');
				child.once('exit', (code, signal) => this._onUnexpectedExit(generation, code, signal));
				// 拥有者 pid 必须同步登记：stop 可能紧跟着 ready 到来，不能等后台记账写盘后再记。
				if (child.pid !== undefined) {
					this._leaseOwnedPid = child.pid;
				}
				// ★ P2（2026-11-24）：端口记忆 / 租约 / 拥有者记录都不是 UI 可交互的前置条件。
				//   原来三段 `await` 会把 running 状态与 start() 返回一起拖住；改为后台链，失败只记日志。
				//   `_cleanupRunFiles()` 会先等这条链落地，避免 overlay / owner 文件被边写边删。
				const bookkeeping = (async () => {
					// 记下真正监听到的端口（取自 origin）；记错了反而会让端口更不稳定。
					await rememberHostPort(this.effectiveDshHome(options.dshHome), connection.origin);
					if (child.pid !== undefined) {
						await leases.write({
							format: 1, pid: child.pid,
							origin: connection.origin, authUrl: connection.authUrl,
							dshVersion: dsh.version, profile,
							pipe, bridgeToken: token,
							instanceId: this._opts.instanceId, startedAt: Date.now(),
							...(newestPluginFile?.fingerprint ? { pluginFingerprint: newestPluginFile.fingerprint } : {}),
						});
						// 拥有者记录供 orphan reaper 判定；判据见 common/dshHostRunOwnership.ts。
						await this._writeOwnershipRecord({ runId, hostPid: child.pid, profile, files: overlays.map(f => basename(f)) });
					}
				})().catch(e => {
					this._appendLog(`post-ready bookkeeping failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
				});
				this._postReadyBookkeeping = bookkeeping;
				void bookkeeping;

				this._setStatus({
					state: 'running',
					bridge: connection.hello ? 'connected' : 'fallback',
					dshVersion: dsh.version,
					nodeVersion: node.version,
					bridgePluginVersion: connection.hello?.pluginVersion,
					origin: connection.origin,
					pid: child.pid,
					profile,
					dshHome,
					startedAt: Date.now(),
					startupMs: Date.now() - t0,
				});
				this._readyAt = Date.now();
				// 分段拆账（2026-10-15）：首启慢排查要能直接看出慢在"spawn→首行输出"还是"首行→ready"。
			const bootSplit = connection.timing?.spawnToFirstOutputMs !== undefined
				? `（spawn→首行输出=${connection.timing.spawnToFirstOutputMs}ms，首行→ready=${connection.timing.firstOutputToReadyMs}ms）`
				: '';
			this._appendLog(`ready in ${Date.now() - t0} ms at ${connection.origin} (bridge: ${connection.hello ? 'connected' : 'fallback'})${bootSplit}`);
			// ★ 2026-10-30（用户要求「增加日志」）：**握手成 fallback 时直接给出定性结论**。
			//   以前只打一行 `bridge: fallback`，而它有两个完全不同的原因：
			//     ① profile 的 `dsh.profile.bundles` 没登记我们的插件（dsh 压根没加载 `vssaros-bridge`）
			//        ⇒ 界面会是 dsh 原生形态（没有侧栏「主页」/没有我们的页面）；
			//     ② bundles 正常、桥插件也装了，但 Host 里插件装配失败（看 host-*.log）。
			//   ⇒ 这里按 `_profileBundlesStats` 与已装版本当场分流，省掉"翻十几行日志 + 手工比对"。
			if (!connection.hello) {
				const stats = this._profileBundlesStats;
				const bridgeInstalled = this._status.bridgePluginVersion ?? (bridgeVersion ? '已装' : '未装');
				if (!stats) {
					this._appendLog('⚠ bridge fallback 归因：本次没跑 profile bundles 体检（skipPluginInstall？）⇒ 无法判断是否缺登记；请看 host 日志');
				} else if (!stats.bridgeListed) {
					this._appendLog(`⚠ bridge fallback 归因：**profile 的 dsh.profile.bundles 里没有 ${DSH_BRIDGE_PLUGIN_NAME}**`
						+ `（现有 ${stats.existing} 项 / 随包 ${stats.desired} 项）⇒ dsh 不会加载桥插件，界面会退回原生形态。`
						+ '修法：重启一次让「补登记」生效，或手工把随包插件补进该列表');
				} else if (stats.added > 0) {
					this._appendLog(`⚠ bridge fallback 归因：本次刚补登记了 ${stats.added} 个插件（本次 Host 启动时可能还没生效）`
						+ '⇒ 再启动一次；若仍 fallback 则看 host 日志里的插件装配错误');
				} else {
					this._appendLog(`⚠ bridge fallback 归因：bundles 正常（${stats.existing} 项，已含 ${DSH_BRIDGE_PLUGIN_NAME}，桥插件${bridgeInstalled}）`
						+ '⇒ 问题在 Host 内部（插件装配 / 握手），请看同目录 host-*.log');
				}
			}

				// ★ 2026-10-20 / P0-3：mux 探针已在 spawn/URL 行阶段并行跑过；这里只发布结果，
				// 未提前启动时才退回 ready 后探测（不阻塞 start 返回）。
				if (!this._flushPendingMuxReady(generation) && !this._muxProbeStarted) {
					this._muxProbeStarted = true;
					void this._probeMuxAfterReady(connection.origin, generation, false);
				}
				// 新起的 Host 读的就是磁盘当前代码 ⇒ 标记使命完成 ✓。
				// ⚠ 只能清在**这里**（真的 spawn 成功之后）：2026-10-12 实测把它清在"进 lock 之前"时，
				// 并发的第二次 start 会把标记读成 false ⇒ 又去接管旧进程 ✗（日志：`reusing the Host started by pid 80344`）。
				this._pluginsStale = false;
				void this._auditPluginGraph('新起 Host');
				// ★★ 2026-10-29（真机：别人机器上 `bridge: fallback` 而 Host 日志**只有 1 行**）：
				//   正常情况下 Host 会打几十行（插件 apply / 各模块 loaded）。只剩 1 行（那条 `dsh web:`）
				//   意味着**插件装配阶段一片静默** ⇒ 桥插件没起来 ⇒ 握手必然超时。
				//   这时只报一个 `bridge: fallback` 毫无指向性 ⇒ 把"输出异常少 + 日志路径"明确说出来。
				// ⚠ 必须放在 `_pluginsStale = false` **之后**：那对（ready in → 清标记）的顺序有守卫钉着
				//   （`dshPluginPackages` ⑥），插在中间会把它打红（我第一版就这么干的 ✗）。
				if (hostLogFile) {
					try {
						const hostLines = readFileSync(hostLogFile, 'utf8').split(/\r?\n/).filter(l => l.trim().length > 0).length;
						if (hostLines <= 1) {
							this._appendLog(
								`⚠ Host 输出异常少（${hostLines} 行，日志：${hostLogFile}）⇒ 插件装配阶段静默，`
								+ `桥握手因此判 fallback。请把该文件与 ${this._opts.runDir} 下的 patch 一起提供给开发者。`,
							);
						}
					} catch { /* 读不到日志就算了，不影响启动 */ }
				}
				return this._status;
			} finally {
				await leases.releaseStartLock();
			}
		} catch (e) {
			const message = String((e as Error)?.message ?? e);
			this._appendLog(`start failed: ${message}`);
			if (generation === this._generation) {
				await this._killChild();
				await this._cleanupRunFiles();
				const errorCode = e instanceof DshRuntimeError ? e.code : 'start-failed';
				this._setStatus({ state: 'error', bridge: 'none', profile, dshHome, error: message, errorCode });
			}
			return this._status;
		} finally {
			this._bundledEntryCache = undefined;
			await pluginWriteLeases?.releaseStartLock();
			trace.finish(generation === this._generation ? this._status.state : 'superseded');
		}
	}

	private _throwIfStale(generation: number): void {
		if (generation !== this._generation) {
			throw new Error('superseded by a newer start/stop');
		}
	}

	/**
	 * **启动后插件图自检**（2026-10-12 白屏根因的兜底）：问一次 Host 的插件行，任何 `phase === 'failed'`
	 * 都意味着**这个 Host 进程里那批插件永久不可用** —— 现象是聊天页白屏（应用渲染不出来）以及
	 * `session.start` / 新建会话报 `… : never started`，而**页面 chunk 却可能是新的**
	 * （dsh 的 web server 从磁盘现读）⇒ 最误导的一种"半新半坏" ✗✗。
	 *
	 * 实测（host-bc0a7a2c.log）：`dsh: warning: 2 entries did not activate` +
	 * `vssaros-kb: failed to import` + `vssaros-skills: failed to import` —— 磁盘上那两个版本是并发迭代中
	 * 的坏包（换成新版本后 `node` 直接 import 是 OK 的），Host 启动时加载失败并把条目**在本进程内永久**
	 * 标记为不可用 ⇒ 之后怎么刷新页面都没用，只能换进程 ✓。
	 *
	 * 自愈：认出这种状态 ⇒（一次）换一个进程重新 import 磁盘当前代码 ✓。
	 */
	/**
	 * 问一次 Host 的插件行，只留**不可用**的那些（`phase === 'failed'`）。
	 *
	 * 两个调用方共用这一份口径（2026-10-28）：① 启动后的插件图自检（`_auditPluginGraph`，会自愈）；
	 * ② **升级后的健康检查**（`healthCheck`）—— 后者是本轮补的口子：
	 *   从前健康检查只看"Host ready + 握手 + 首页能打开"，而 Host 完全可以 **ready 但若干插件 failed**
	 *   （真机形态：聊天页白屏、新建会话报 `agent-preset/invalid: … never started`）
	 *   ⇒ 升级"成功"（ready、体检全绿）但用户拿到的是一个半坏的 Host，而且**不会回退** ✗✗。
	 *
	 * @returns `undefined` = 桥不可用 / 查询失败（**无从判断**，调用方不许当成"不健康"，否则会白回退一次）。
	 */
	private async _failedPluginRows(): Promise<readonly IBridgePluginRow[] | undefined> {
		const bridge = this._bridge;
		if (!bridge) {
			return undefined;
		}
		try {
			const rows = await bridge.call<readonly IBridgePluginRow[]>(DshBridgeMethod.PluginsList, undefined, 20_000);
			return (rows ?? []).filter(r => r.phase === 'failed');
		} catch {
			return undefined;
		}
	}

	private async _auditPluginGraph(why: string): Promise<void> {
		const failed = await this._failedPluginRows();
		if (!failed) {
			return;   // 自检本身不许变成新的故障源
		}
		if (failed.length === 0) {
			this._pluginAuditRestarted = false;
			return;
		}
		const names = failed.map(r => `${r.moduleName ?? r.entryId}(${r.phase})`).join(', ');
		this._appendLog(`插件图不完整（${why}）：${names} — 这些插件在本 Host 进程内不可用（聊天页会白屏 / 会话创建会报 never started）`);
		this._pluginsStale = true;   // 下一次 start 必须换进程（不许再接管这个坏 Host）
		if (this._pluginAuditRestarted) {
			this._appendLog('插件图仍不完整；不再自动重启（请检查这两个插件包本身，或用插件中心逐个启停）');
			return;
		}
		this._pluginAuditRestarted = true;
		this._appendLog('自动换一个 Host 进程重载插件（只做一次；正在跑的会话会中断）');
		// ⚠ 必须**延后**：此刻正处在 `start()` 的 in-flight 里，直接再调 `start()` 只会拿到同一个
		// promise（什么也不会发生 ✗）。交给下一轮事件循环，等本次 start 结算完再 stop → start ✓。
		setTimeout(() => { void this._restartAfterPluginAudit(); }, 0);
	}

	/** 自检发现坏插件图后的重启（见 `_auditPluginGraph`）。 */
	private async _restartAfterPluginAudit(): Promise<void> {
		// `stop()` 会清掉 `_requestedOptions` ⇒ 先取下来 ✓
		const options = this._requestedOptions ?? {};
		try {
			await this._starting?.catch(() => undefined);
			await this.stop();
			await this.start(options);
		} catch (e) {
			this._appendLog(`插件自检后的自动重启失败：${String((e as Error)?.message ?? e)}`);
		}
	}

	/**
	 * 复用另一个实例拉起的 Host（方案 7.5）：不 spawn 子进程，直接采纳租约里的连接信息；
	 * 有控制桥管道时照常连接并 `client.register`（vssaros-bridge 支持多客户端）。
	 */
	private async _adoptLease(lease: IDshHostLease, generation: number, profile: string, dshHome: string | undefined, t0: number, options: IDshHostStartOptions): Promise<boolean> {
		// 接管的 Host 没有 `_child`，退出时仍按本次 `keepAlive` 决定保留/标记优雅分离 ✓。
		this._keepAlive = options.keepAlive === true;
		// ★ 2026-10-16：**接管前先写下自己那份拥有者记录**（顺序要紧 ✗ —— 两个用途都要求它在
		//   `client.register` 之前就位）：
		//   ① 给回收器一个"这个 Host 有人正在用"的证据：原拥有者 A 优雅分离后它那份记录里 `appPid`
		//      已死 ⇒ 只看那条就会判"可回收"⇒ 插件换版本时新起的 C 会 `taskkill /T` 掉**我们正在用**
		//      的 Host ✗✗（`planOrphanHosts` 靠"同一 hostPid 整组收敛"避免它，前提是有这一条 ✓）。
		//   ② 作为桥插件**看门狗的目标**随握手给下去 ⇒ 换成"当前拥有者"那份 ✓（这正是载体必须是
		//      握手、不能是 spawn 时环境变量的原因：同一个 Host 会被后续窗口反复接管 ✗）。
		//   ⚠ `files: []`：这次没写过任何覆盖层，run 目录与覆盖层都是原拥有者的 ⇒ 绝不能替它清 ✗。
		await this._writeOwnershipRecord({ hostPid: lease.pid, profile, files: [] });
		let hello: IBridgeHello | undefined;
		if (lease.pipe && lease.bridgeToken) {
			try {
				const bridge = await DshBridgeClient.connect(lease.pipe, 10_000, () => generation !== this._generation, this._opts.log);
				hello = await bridge.register({ token: lease.bridgeToken, instanceId: this._opts.instanceId, ownerRecord: this._ownershipFile });
				if (generation !== this._generation) {
					bridge.dispose();
					this._dropOwnershipRecord();
					return false;
				}
				this._bridge = bridge;
				this._registerReverseHandler(bridge);
				this._runDisposables.add(bridge.onDidClose(() => this._onReusedBridgeClosed(bridge, generation)));
			} catch (e) {
				// ★★ 2026-10-30（外部机器：窗口开出来了，但横幅「会话启动失败（第 3/3 次）：
				//   startSession: 控制桥不可用」、界面一直停在"后台服务已就绪，正在加载界面…"）：
				//   日志 `reused Host: bridge unavailable … connect ENOENT \\.\pipe\vssaros-dsh-…`
				//   + `reusing the Host started by pid 56968 (bridge: fallback)` ——
				//   租约**登记了控制桥**，但管道已不存在（旧包留下的 Host / 桥插件已崩）。
				//   原来照样接管（降级 fallback）⇒ 桌面窗口建会话**必须**走桥 ⇒ 每次都失败，且永远不会换 Host ✗✗。
				//   ⇒ 不接管：撤回刚写的拥有者记录（否则回收器会以为这个 Host "有人在用"而放过它），
				//     返回 false ⇒ 调用方照常 `removeIfStale` → 回收孤儿 → **新起一个带桥的 Host** ✓。
				this._appendLog(`not reusing the running Host (pid ${lease.pid}): its control bridge is unreachable (${String((e as Error)?.message ?? e).slice(0, 160)}) — sessions need the bridge; starting a fresh Host instead`);
				this._dropOwnershipRecord();
				this._bridgelessLeasePid = lease.pid;
				return false;
			}
		}
		const origin = hello?.host.origin ?? lease.origin;
		const authUrl = hello?.host.authUrl ?? lease.authUrl;
		this._connection = { origin, authUrl, startupId: dshStartupId(generation) };
		this._reused = true;
		// ★ 2026-10-29：复用的 Host **早就 ready 过了** ⇒ mux 路由必然已注册 ⇒ 直接当就绪，
		//   否则渲染进程会对着一个早就通的路由白等 20s ✗。
		this._muxReady = true;
		this._setStatus({
			state: 'running',
			bridge: hello ? 'connected' : 'fallback',
			dshVersion: lease.dshVersion,
			bridgePluginVersion: hello?.pluginVersion,
			origin,
			pid: lease.pid,
			profile,
			dshHome,
			startedAt: lease.startedAt,
			startupMs: Date.now() - t0,
			reused: true,
		});
		this._appendLog(`reusing the Host started by pid ${lease.pid} at ${origin} (bridge: ${hello ? 'connected' : 'fallback'})`);
		// 接管别人的 Host 后**先体检插件图**：2026-10-12 白屏就是接管了一个"插件 import 失败"的进程
		// （它内存里那两个条目永久不可用，页面怎么刷新都救不回来）—— 见 `_auditPluginGraph`。
		void this._auditPluginGraph('接管既有 Host');
		// 拥有者记录已在函数**开头**写下（Why 与两条用途见那里的注释 ✓；重复接管时 `_writeOwnershipRecord`
		// 会先删旧记录 —— 否则旧 `hostPid` 上会永久挂着"拥有者还活着"⇒ 那个已死的 Host 再也回收不掉 ✗）。
		return true;
	}

	/**
	 * 写下本次 run 的拥有者记录（spawn 与接管两条路共用；`files` = 本次写过的覆盖层文件名 ✓）。
	 *
	 * @param init.runId - 覆盖层/管道那套**同一个** runId（spawn 路必须传 ✓：回收器是按
	 *   `record.runId` 与覆盖层文件名里的 runId 对账的，两条路用不同 id 会让"活着的 Host 的覆盖层"
	 *   被当成无主文件清掉）；接管路没有自己的覆盖层 ⇒ 省略、另取一个 ✓。
	 */
	private async _writeOwnershipRecord(init: { runId?: string; hostPid: number; profile: string; files: readonly string[] }): Promise<void> {
		const previous = this._ownershipFile;
		if (previous) {
			try {
				rmSync(previous, { force: true });
			} catch { /* best effort */ }
		}
		const runId = init.runId ?? randomBytes(6).toString('hex');
		const file = join(this._opts.runDir, hostRunOwnershipFileName(runId));
		this._ownershipFile = file;
		await fsp.writeFile(file, JSON.stringify({
			format: 1, runId, appPid: process.pid, hostPid: init.hostPid,
			instanceId: this._opts.instanceId, profile: init.profile,
			startedAt: Date.now(),
			files: [...init.files],
		}), { mode: 0o600 }).catch(() => undefined);
		// 写盘之后立刻开始心跳（见 `_startOwnershipHeartbeat`）。⚠ 顺序：**先有记录再有心跳** ✓ ——
		// 记录刚写下的 mtime 本来就是新的 ⇒ 即使插件在这一瞬间巡检也不会误判 ✓。
		this._startOwnershipHeartbeat();
	}

	/**
	 * 拥有者记录的**心跳**：定期碰一次它的 mtime（**只碰 mtime、不改内容** ✓）。
	 *
	 * 为什么必须有 ✗（这是桥插件"孤儿自退"的判据来源）：宿主进程崩掉时**没有**任何退出路径会跑，
	 * 而常驻 Host 会一直活着并攥着会话写租约（= `session.lock` 的 OS 文件锁，只有关句柄/退进程才
	 * 释放 ✗）⇒ 与官方 DSH 桌面端共用 `~/.dsh` 时表现为"这个会话已被占用"。
	 * 判"宿主还在不在"**不能只看 pid**：pid 会被复用 ⇒ 必须有一个"**一直在动**"的证据，就是这里 ✓。
	 */
	private _startOwnershipHeartbeat(): void {
		this._stopOwnershipHeartbeat();
		const file = this._ownershipFile;
		if (!file) {
			return;
		}
		this._ownershipHeartbeat = setInterval(() => {
			void fsp.utimes(file, new Date(), new Date()).catch(() => undefined);
		}, HOST_RUN_OWNERSHIP_HEARTBEAT_MS);
		// ⚠ 与同文件其它 5 处同口径：`TimeoutHandle` 类型上没有 `unref`（Node/DOM 类型冲突），
		//   但运行时确实存在 ⇒ 用结构化断言调用，不改成 `as any`（保持可见性）。
		(this._ownershipHeartbeat as { unref?: () => void } | undefined)?.unref?.();
	}

	private _stopOwnershipHeartbeat(): void {
		if (this._ownershipHeartbeat) {
			clearInterval(this._ownershipHeartbeat);
			this._ownershipHeartbeat = undefined;
		}
	}

	/**
	 * 丢弃本次的拥有者记录（**接管失败时回滚** ✓）：删文件 + 停心跳。
	 *
	 * 为什么必须有 ✗：接管路是"**先写记录再握手**"（顺序原因见 `_adoptLease`）⇒ 握手失败或代际过期时
	 * 不回滚，就会留下一份"我们拥有一个其实没接上的 Host"的记录 ⇒ 那个 Host 在我们活着的期间
	 * **永远不会被回收** ✗。
	 */
	private _dropOwnershipRecord(): void {
		this._stopOwnershipHeartbeat();
		const file = this._ownershipFile;
		this._ownershipFile = undefined;
		if (!file) {
			return;
		}
		try {
			rmSync(file, { force: true });
		} catch { /* best effort */ }
	}

	/**
	 * **优雅分离**：把同一 Host 的全部 owner 记录 mtime 推到空闲 TTL 之后。
	 *
	 * 2026-11-21（P0-1）：原来只标记 `this._ownershipFile`，而桥/agents 看护可能经握手选中
	 * 接管者写下的另一份 owner 记录；同时 `vssaros-agents` 的父进程看护此前也不认这个标记 ⇒
	 * keepAlive Host 仍会自退。现在按 `hostPid` 扫一遍 runDir 逐份标记，且未来 mtime 由两套
	 * 看护共同识别。仍然不写 JSON 内容：只读小文件做归属过滤，再对每个文件做一次 `utimes` ✓。
	 */
	private _markOwnershipDetachedSync(): void {
		this._stopOwnershipHeartbeat();
		const until = new Date(Date.now() + DSH_HOST_IDLE_TTL_MS);
		const hostPid = this._status.pid ?? this._child?.pid;
		const files = new Set<string>();
		if (this._ownershipFile) {
			files.add(this._ownershipFile);
		}
		try {
			for (const name of readdirSync(this._opts.runDir)) {
				if (!runIdOfHostRunOwnershipFile(name)) {
					continue;
				}
				const abs = join(this._opts.runDir, name);
				try {
					const record = parseHostRunOwnership(readFileSync(abs, 'utf8'));
					if (record && typeof hostPid === 'number' && record.hostPid === hostPid) {
						files.add(abs);
					}
				} catch { /* 坏记录不动：最多少标记一份，不影响退出 ✓ */ }
			}
		} catch { /* runDir 还没建/读不动 ⇒ 至少标记当前这份 ✓ */ }
		for (const file of files) {
			try {
				utimesSync(file, until, until);
			} catch { /* best effort：写不成最多是"常驻 Host 提前自退"，不该影响退出 ✓ */ }
		}
	}

	/** 复用中的桥断开：拥有者可能刚重启/升级了 Host（租约会换新）→ 轮询等新租约并重挂；超时视为 Host 已停。 */
	private _onReusedBridgeClosed(bridge: DshBridgeClient, generation: number): void {
		if (this._bridge !== bridge || this._status.state !== 'running' || !this._reused) {
			return;
		}
		this._bridge = undefined;
		this._appendLog('bridge closed; watching the lease in case the owner restarts the Host');
		void (async () => {
			const store = this._leaseStore;
			const deadline = Date.now() + READOPT_WAIT_MS;
			while (store && generation === this._generation && this._status.state === 'running') {
				const lease = store.read();
				const current = this._connection;
				if (lease && current && (lease.origin !== current.origin || lease.pid !== this._status.pid) && !(await store.probe(lease))) {
					this._appendLog(`the owner restarted the Host at ${lease.origin}; re-adopting`);
					await this._adoptLease(lease, generation, this._status.profile ?? DSH_DEFAULT_PROFILE, this._status.dshHome, Date.now(), this._requestedOptions ?? { keepAlive: this._keepAlive });
					return;
				}
				if (Date.now() > deadline) {
					break;
				}
				await new Promise(r => setTimeout(r, 1_000));
			}
			if (!store || generation !== this._generation || this._status.state !== 'running') {
				return;
			}
			const lease = store.read();
			if (lease && this._connection && lease.origin === this._connection.origin && !(await store.probe(lease))) {
				// Host 还活着，只是桥没了（插件崩溃等）：视图仍可用，IDE 联动降级。
				this._setStatus({ ...this._status, bridge: 'fallback' });
				return;
			}
			this._appendLog('the reused Host is gone');
			this._runDisposables.clear();
			this._connection = undefined;
			this._reused = false;
			/*
			 * ★★ 2026-10-29（真机：知识库「本地载入文件夹」载入失败 + 聊天页空白）：
			 *   原逻辑到这里就 state:'stopped' **收工** ⇒ 本实例从此没有 Host。
			 *
			 *   现场（本机日志）：
			 *     18:32:30  reusing the Host started by pid 77456 at http://127.0.0.1:1974
			 *     18:33:02  bridge closed; watching the lease in case the owner restarts the Host
			 *     18:33:22  the reused Host is gone          ← 20s 后放弃
			 *   那个 Host 属于**上一个 IDE 实例**（已被关掉）⇒ 永远等不到它重启 ⇒
			 *   dsh 侧整体不可用：知识库的 /x/kb/api/* 全部 fetch failed（于是"载入失败"），
			 *   聊天视图停在 about:blank（于是"页面空白"）。
			 *
			 *   ⇒ 复用来的 Host 死掉后，**本实例自己起一个**（复用同一套启动选项）✓
			 */
			const restartOptions = this._requestedOptions ?? {};
			this._requestedOptions = undefined;
			this._setStatus({ state: 'stopped', bridge: 'none', profile: this._status.profile, dshHome: this._status.dshHome });
			void this.start(restartOptions).catch((e) => {
				this._appendLog('failed to start our own Host after the reused one died: ' + String((e as Error)?.message ?? e));
			});
		})();
	}

	/**
	 * 确保 profile 存在，且**随包插件层**与本次 bundled dsh 版本配套。
	 *
	 * ★★ 2026-11-12 口径细化（真机 `2.2.26237` / dsh `0.2.2-rc.2` 的「控制桥不可用」）：
	 *   11-09 定的「userData 永不覆盖」在这里被证明过头了 —— bundled 从 0.2.1-rc.2 升级后，
	 *   dev 的旧 profile 无限复用，`cordis.patch.yml` / `package.json` 仍指向
	 *   `@deepseek-ai/dsh-web-app@0.2.1-rc.2` ⇒ 被判 incompatible 而禁用 ⇒ `webStartup` 缺失
	 *   ⇒ Host code 1。打包版新机器首启用同版本种子，不会踩；只有复用旧 profile 会踩。
	 *
	 *   ⇒ **用户数据永不覆盖，随包插件层随版本同步**：只在 marker 版本 ≠ 当前 bundled 时，
	 *     先回收无主旧 Host 释放文件锁，再按同版本种子的顶层条目就地覆盖插件层；不再 rename 整个
	 *     profile 目录（Windows 上旧进程占用时会 EPERM，真机表现为一直卡在「正在加载 dsh 桌面界面…」）。
	 *     种子没有的用户条目原样保留；会话 / 设置 / 工作区本就不在 profile 目录内，不受影响 ✓。
	 *
	 *   安全边界（见 `dshProfileRuntimeSync.ts`）：老 profile 无 marker ⇒ 只 stamp 不动文件；
	 *   版本一致 ⇒ keep；没有同版本种子 ⇒ 只警告、绝不重建（那会清空 profile）。
	 *   重建之后 `_repairSeededStoreMetadata` / `_ensureProfileBundles` / 伴生插件安装链
	 *   会把 `cordis.patch.yml` 的伴生行写回来 —— 手工搬目录正是缺了这条链（11-09 教训）。
	 */
	/**
	 * 从种子就地同步插件层（rebuild 与「状态不收敛」共用）。
	 * ★ 2026-12-13：旧 profile 重新打包安装后，靠状态收敛判据也能进这条路 ⇒ 第一次启动即生效。
	 */
	private async _syncProfilePluginLayerFromSeed(seedDir: string, dir: string, manifest: string, dshVersion: string, fingerprint: string | undefined, reason: string): Promise<void> {
		this._progress('版本变更：正在同步内置运行时，可能需要几分钟，请勿关闭窗口');
		this._appendLog(`profile runtime ${reason}：从 ${seedDir} 就地同步插件层`);
		// ★ 2026-11-24：旧 keepAlive Host 会占住 profile/native 模块；先回收已无拥有者的 Host，
		//   再覆盖文件。拥有者还活着的多实例一律不动（reapOrphanHosts 的既有安全判据）。
		await this._killChild();
		await reapOrphanHosts({
			runDir: this._opts.runDir || tmpdir(),
			selfAppPid: process.pid,
			log: line => this._appendLog(line),
		});
		// 共享态先摘掉依赖树联接：否则就地复制会顺着 junction 写回安装目录。
		await unlinkSharedNodeModules(dir);
		// N-1：整层同步（keep 分支归档不收敛 / rebuild 版本升级）会覆盖种子顶层全部条目。
		// 先按来源账本快照应保留的 marketplace / hot-patch 插件，同步与 bundled-seed 记账后恢复其
		// 已装副本、账本条目、package.json dependency spec 与 pnpm-lock 记录；失败只记日志不阻断启动。
		// rebuild 同样保护：runtime 升级的语义是刷新随包插件层与官方依赖树，用户从商城 / 热补丁装的
		// 更新版本不属于该层；且随包版本更高时按统一口径不保留，应用升级不会因此被挡住。
		const ledgerState = readPluginSourcesLedger(dir);
		const preservation = await protectPreservedPluginLayer(
			dir, seedDir, ledgerState.ledger, ledgerState.missingOrCorrupt, line => this._appendLog(line));
		try {
			const { restoredUserData } = await syncProfilePluginLayer(seedDir, dir);
			// 就地覆盖不会删除旧 runtime / 旧 pnpm 版本留下的 `.pnpm` 目录；只诊断，不自动删用户数据。
			const pnpmEntries = await fsp.readdir(join(dir, 'node_modules', '.pnpm')).catch(() => [] as string[]);
			if (pnpmEntries.length > 1000) {
				this._appendLog(`⚠ profile .pnpm has ${pnpmEntries.length} entries after runtime sync；dev profile 已膨胀，建议在关闭全部 VsSaros/Host 后重建 profile 以缩短后续 pnpm/文件扫描`);
			}
			if (!existsSync(manifest)) {
				throw new Error('profile 插件层同步后缺 package.json');
			}
			await writeProfileRuntimeMarker(dir, dshVersion, fingerprint);
			// P1-1：同步自种子后登记这批插件来源 = bundled-seed（后续对账不再依赖版本猜测来源）。
			// N-1：应保留的插件不参与该批记账，账本条目由 protection.restore() 原样恢复。
			this._recordSeedPluginSources(dir, seedDir, preservation.names);
			this._pluginsStale = true;
			this._appendLog(`profile plugin layer synced to ${dshVersion}；保留的用户数据条目：${restoredUserData.join(', ') || '(无)'}`);
		} finally {
			await preservation.restore();
		}
	}
	private async _ensureProfile(node: IResolvedNode, dsh: IResolvedDsh, profile: string, env: NodeJS.ProcessEnv): Promise<void> {
		const dir = this._profileDir(profile, env);
		if (!this._pluginPatchRunning && existsSync(join(dir, DSH_PLUGIN_PATCH_LOCK))) {
			throw new Error('插件补丁或恢复操作未完成，已阻止 profile 写入');
		}
		const manifest = this._profileManifest(profile, env);
		const exists = existsSync(manifest);
		const seedDir = this._profileSeedDir(profile, dsh);
		const pluginSourcesState = readPluginSourcesLedger(dir);
		const pluginSources = { ledger: pluginSourcesState.ledger, missingOrCorrupt: pluginSourcesState.missingOrCorrupt, log: (line: string) => this._appendLog(line) };
		// ★ 2026-12-12：同 dsh 版本内换了随包归档也要让插件层跟上（种子指纹，不只是 runtime 版本）。
		const reconcile = await readBundledArchiveReconcile(seedDir, dsh.version);
		const markerVersion = readProfileRuntimeVersion(dir);
		const marker = readProfileRuntimeMarker(dir);
		const plan = planProfileRuntimeSync({
			profileExists: exists,
			...(markerVersion ? { markerVersion } : {}),
			...(marker?.seedFingerprint ? { markerSeedFingerprint: marker.seedFingerprint } : {}),
			dshVersion: dsh.version,
			...(reconcile?.fingerprint ? { seedFingerprint: reconcile.fingerprint } : {}),
			...(seedDir ? { seedDir } : {}),
		});

		if (plan.kind === 'keep') {
			// ★ 2026-12-13：状态收敛取代「只比指纹」。老 marker 没有指纹也能在第一次启动收敛到种子。
			if (reconcile) {
				const state = await bundledArchiveConverged(dir, reconcile, pluginSources);
				const text = bundledArchiveDriftText(state.drifts);
				if (text) { this._appendLog(text); }
				if (!state.converged && seedDir) {
					// 不收敛 ⇒ 与 rebuild 同一条写锁/回收/同步链；失败不写指纹 ⇒ 下次启动自动重试。
					const home = this.effectiveDshHome();
					const leases = new DshHostLeaseStore(home, line => this._appendLog(line));
					await leases.acquireStartLock(START_LOCK_WAIT_MS, true);
					try {
						await prepareProfilePluginWrites({
							runDir: this._opts.runDir, profile, selfAppPid: process.pid,
							lease: leases.read(), assertCurrent: () => undefined,
							log: line => this._appendLog(line),
						});
						await this._materializeIfShared(dir);
						await this._syncProfilePluginLayerFromSeed(seedDir, dir, manifest, dsh.version, reconcile.fingerprint, `归档状态收敛（${state.drifts.length} 项）`);
						const afterState = readPluginSourcesLedger(dir);
						const after = await bundledArchiveConverged(dir, reconcile, { ledger: afterState.ledger, missingOrCorrupt: afterState.missingOrCorrupt, log: line => this._appendLog(line) });
						if (!after.converged) { this._appendLog(bundledArchiveDriftText(after.drifts)); }
					} finally { await leases.releaseStartLock(); }
				} else if (state.converged && marker?.seedFingerprint !== reconcile.fingerprint) {
					// 收敛但 marker 没记账 ⇒ 只登记指纹，不复制任何文件。
					await writeProfileRuntimeMarker(dir, dsh.version, reconcile.fingerprint);
					this._appendLog(`bundled archive converged; stamped seed fingerprint ${reconcile.fingerprint.slice(0, 12)}`);
				}
			}
			return;
		}
		if (plan.kind === 'stamp') {
			// 老 profile 首次登记出身：只写 marker，绝不动其它文件 ⇒ 升级代码本身不会触发重建。
			await writeProfileRuntimeMarker(dir, dsh.version, reconcile?.fingerprint);
			this._appendLog(`profile runtime marker: ${dsh.version}（既有 profile 首次登记，未改动任何文件）`);
			return;
		}
		if (plan.kind === 'warn-no-seed') {
			this._appendLog(`⚠ profile 由 dsh ${plan.from} 创建，当前 runtime ${dsh.version}，`
				+ '但没有同版本 profile-seed ⇒ 保持原 profile 不重建（若 Host 起不来，请安装配套运行时版本）');
			return;
		}
		if (plan.kind === 'rebuild') {
			await this._syncProfilePluginLayerFromSeed(plan.seedDir, dir, manifest, dsh.version, reconcile?.fingerprint, `profile runtime ${plan.from} → ${dsh.version}`);
			return;
		}

		// plan.kind === 'init'：profile 不存在 —— 构建期预置的种子（有就整目录本地复制，零下载）
		this._progress('首次启动：正在准备后台服务，可能需要几分钟，请勿关闭窗口');
		if (plan.seedDir) {
			const t0 = Date.now();
			// 2026-11-30：默认走共享首启 —— 只复制可写层，依赖树用指向随包种子的只读
			// junction，首启不再复制 3 万多个文件；显式 `VSSAROS_PROFILE_SHARED=0` 回退完整复制。
			// shared 失败先退回完整复制，再不行才走 web 模板。
			// 同树才允许 shared：跨树会让 `@deepseek-ai` 作用域下的包出现两份模块实例（`instanceof` 失效）。
			const sharedAllowed = sharedProfileEnabled() && await isSharedSeedInRuntimeTree(plan.seedDir, dsh.bin);
			if (sharedProfileEnabled() && !sharedAllowed) {
				this._appendLog(`shared seed not in the same runtime tree as dsh (${plan.seedDir} vs ${dsh.bin}); falling back to a full copy to avoid cross-tree duplicate module instances`);
			}
			if (sharedAllowed) {
				this._progress('正在从内置副本初始化 profile（共享只读运行时，无需下载）…');
				try {
					await createSharedProfile(plan.seedDir, dir);
					if (existsSync(manifest)) {
						// N-3：首启共享 profile 落初始来源账本（种子内随包仓库插件 = bundled-seed）。
						// 若种子自带 plugin-sources.json，这里也会把随包条目校准为 bundled-seed。
						this._recordSeedPluginSources(dir, plan.seedDir);
						await writeProfileRuntimeMarker(dir, dsh.version, reconcile?.fingerprint);
						this._appendLog(`profile seeded as SHARED (read-only node_modules junction) in ${Date.now() - t0} ms (${plan.seedDir})`);
						return;
					}
					this._appendLog('shared profile seed incomplete; falling back to a full copy');
				} catch (e) {
					this._appendLog(`shared profile seed failed (${String((e as Error)?.message ?? e)}); falling back to a full copy`);
				}
				await removeProfileSafely(dir); // 清掉 shared 半成品（含 junction），别让下面的完整复制误认目录已被认领
			}
			this._progress('正在从内置副本初始化 profile（本地拷贝，无需下载）…');
			try {
				// ⚠ 必须用 copyProfileSeed（dereference: true）：仓库种子里 .pnpm 有 6097 个 symlink，
				//   裸 fsp.cp 在 Windows 非管理员下会 EPERM ⇒ 首启崩溃（2026-11-09 真机）。
				await copyProfileSeed(plan.seedDir, dir);
				if (existsSync(manifest)) {
					// N-3：完整复制种子后同样落初始来源账本；复制若自带账本文件，随包条目会被校准为 bundled-seed。
					this._recordSeedPluginSources(dir, plan.seedDir);
					await writeProfileRuntimeMarker(dir, dsh.version, reconcile?.fingerprint);
					this._appendLog(`profile seeded from bundled copy in ${Date.now() - t0} ms (${plan.seedDir})`);
					return;
				}
				this._appendLog('profile seed copy incomplete; falling back to template init');
			} catch (e) {
				this._appendLog(`profile seed copy failed (${String((e as Error)?.message ?? e)}); falling back to template init`);
			}
		}
		this._progress('正在初始化专属 profile（web 模板）…');
		this._appendLog(`creating profile "${profile}" from the web template`);
		const r = await this._runDsh(node, buildProfileInitArgs(dsh.bin, profile), env, 60_000);
		if (!existsSync(manifest)) {
			throw new Error(`profile 初始化失败：${r.trim().slice(-600)}`);
		}
		await writeProfileRuntimeMarker(dir, dsh.version, reconcile?.fingerprint);
	}

	/**
	 * 给「经 channel / Host 的写操作」用：共享态先物化，否则 pluginManager / pnpm 会写进安装目录。
	 * 非共享态（或没有 `node_modules`）是 no-op。
	 */
	async ensureProfileWritable(): Promise<void> {
		const { profile, dshHome } = this._resolveProfileAndHome();
		const env = sanitizedEnv(dshHome ? { DSH_HOME: dshHome } : {});
		await this._materializeIfShared(this._profileDir(profile, env));
	}

	/**
	 * 共享态 → 可写副本（延迟物化）。首启 shared 时 `wants` 通常为空（种子里已预装伴生插件），
	 * 所以正常首启永远不物化；只有真要装/卸/升级插件、需要写 `node_modules` 时才走到这里。
	 * 物化后补一次元数据校正（shared 态一直跳过），随后按 owned 口径运行。
	 */
	private async _materializeIfShared(profileDir: string): Promise<void> {
		if (!(await isSharedProfile(profileDir))) {
			return;
		}
		this._progress('首次变更插件：正在把共享运行时落为可写副本，可能需要几分钟…');
		const t0 = Date.now();
		await materializeSharedProfile(profileDir);
		this._appendLog(`shared profile materialized in ${Date.now() - t0} ms`);
		await this._repairSeededStoreMetadata(profileDir);
	}

	/**
	 * 校正 profile 里 pnpm 的虚拟店元数据。
	 *
	 * 种子是构建期在**仓库目录**里 install 出来的，`node_modules/.modules.yaml` 记的是那个目录的
	 * `virtualStoreDir`（`<repo>/dsh-runtime/<ver>/profile-seed/profiles/<p>/node_modules/.pnpm`）。
	 * `_ensureProfile` 是整目录拷贝到 profile，元数据不会跟着改 → pnpm 认为虚拟店位置不符，
	 * 之后每次 `dsh plugin add` 都 `ERR_PNPM_UNEXPECTED_STORE`（实测把 bridge / chat-surface
	 * 全部卡在旧版本，dev 实例可见 `providersSync: 负载未通过校验` 这类版本错配症状）。
	 *
	 * 只改路径字段、不动 store 内容 —— 仍然零下载。已存在且正确的 profile 是 no-op。
	 */
	private async _repairSeededStoreMetadata(profileDir: string): Promise<void> {
		// 共享态的 node_modules 指向安装目录（只读）：校正会写进随包运行时，一律跳过；物化后再补。
		if (await isSharedProfile(profileDir)) {
			return;
		}
		const file = join(profileDir, 'node_modules', '.modules.yaml');
		if (!existsSync(file)) {
			return;
		}
		try {
			const before = await fsp.readFile(file, 'utf8');
			// ★ 先归一写法再算期望值：`profileDir` 可能是 8.3 短名（TEMP/userData 常见），而 pnpm 内部按
			// **长名**算虚拟店位置 ⇒ 写成短名会被判成"位置不符"（ERR_PNPM_UNEXPECTED_VIRTUAL_STORE）。
			// 这也是本函数修的那类错（4.78 修的是"指错目录"，这一条修的是"同一目录两种写法"）。
			// 触发链见 `dshStoreMetadata.ts` 顶部注释：伴生包装不上 ⇒ 必装插件缺服务 ⇒ Host code 1。
			const expectedDir = normalizeExistingPath(profileDir);
			const expectedVirtual = join(expectedDir, 'node_modules', '.pnpm');
			// storeDir 也要改：pnpm 的默认 store 按**项目所在盘符**算 `<盘>:\.pnpm-store\v<N>`，
			// 而种子是在构建机的仓库盘（实测 G:）上 install 的 ⇒ profile 在别的盘（userData 在 C:）时
			// pnpm 解析出 C:\…，与元数据里的 G:\… 不符，**只修 virtualStoreDir 仍会**报同一个错（实测）。
			// 版本号沿用记录值（种子与运行时同一个 pnpm）；盘符取 profile 自身。
			// ★ 2026-11-12：`.modules.yaml` 可能是 pnpm 11 的 **JSON** 写法（`"storeDir": "…"`），
			//   旧 YAML 正则读不到 ⇒ storeVersion undefined ⇒ storeDir 永不校正 ⇒ ERR_PNPM_UNEXPECTED_STORE。
			const recordedStore = readStoreMetadataValue(before, 'storeDir');
			const storeVersion = recordedStore ? /[\\/]v(\d+)$/.exec(recordedStore)?.[1] : undefined;
			const expectedStore = storeVersion ? resolveExpectedStoreDir(expectedDir, storeVersion) : undefined;
			const repair = repairStoreMetadataContent(before, expectedVirtual, expectedStore);
			if (!repair.changed) {
				return;
			}
			await fsp.writeFile(file, repair.content, 'utf8');
			this._appendLog(`profile store metadata repaired: storeDir=${repair.storeDir ?? recordedStore ?? '(none)'}, virtualStoreDir=${repair.virtualStoreDir}`);
		} catch (e) {
			this._appendLog(`profile store metadata repair failed (${String((e as Error)?.message ?? e)}); plugin installs may hit ERR_PNPM_UNEXPECTED_STORE`);
		}
	}

	/**
	 * 把"必须与运行时**同一模块实例**"的 dsh 包（`DSH_SHARED_INSTANCE_PACKAGES`）在 profile 侧收敛成
	 * 指向运行时那份的**目录联接**（junction；Windows 上免管理员权限）。
	 *
	 * 为什么要紧（README 4.58 的实测根因，两个实例的 URL 都打出来了）：`dsh-app-boot` 把 "root Include
	 * entry" 存在**模块私有的 WeakMap** 里（以 root context 为 key），而 `dsh-hmr` / `dsh-plugin-manager`
	 * 靠它的 `reconcileProfilePatches()` 做**实时重组**。pnpm 装插件时会把 `dsh-app-boot` 当传递依赖装进
	 * profile `node_modules` ⇒ **Host 启动用运行时那份**（注册进 A 的 WeakMap），**插件解析到 profile 那份**
	 * （B 的 WeakMap 是空的）⇒ 每次实时重组都抛 `dsh: profile reload requires the root Include entry`
	 * ⇒ 插件启停永远要退回"写文件 + 重启"。
	 *
	 * 为什么联接能解决：Node 默认按 **realpath** 缓存模块（不保留符号链接）⇒ 两条路径解析成同一个 URL
	 * ⇒ **同一个模块实例** ⇒ WeakMap 不再分身。
	 *
	 * 保守边界：只在两边**版本一致**时替换；先接通临时联接、再删原目录、最后改名就位（避免"删了但没接上"
	 * 把 profile 弄成缺包）；任何失败都只记日志，**绝不阻断启动**（退回文件级仍然是可用的）。
	 */
	private async _dedupeSharedPackages(dsh: IResolvedDsh, profile: string, env: NodeJS.ProcessEnv): Promise<void> {
		// 共享态的 node_modules 整体是只读联接：替换其中的包等于写安装目录，必须跳过。
		// 代价：种子里的 dsh-app-boot 与运行时可能两份实例 ⇒ HMR 实时启停退回文件级；要恢复就先物化。
		if (await isSharedProfile(this._profileDir(profile, env))) {
			return;
		}
		const nodeModules = join(this._profileDir(profile, env), 'node_modules');
		for (const pkg of DSH_SHARED_INSTANCE_PACKAGES) {
			const runtimeCopy = resolveSiblingPackage(dsh.bin, pkg);
			if (!runtimeCopy || !existsSync(runtimeCopy)) {
				continue;
			}
			const [scope, name] = pkg.split('/');
			const profileCopy = join(nodeModules, scope, name);
			let stats;
			try {
				stats = await fsp.lstat(profileCopy);
			} catch {
				continue;   // profile 里没有副本 ⇒ 本来就同一实例
			}
			if (stats.isSymbolicLink()) {
				continue;   // 已经是联接（我们上次做的）
			}
			const want = this._readPkgVersion(join(runtimeCopy, 'package.json'));
			const have = this._readPkgVersion(join(profileCopy, 'package.json'));
			if (!want || want !== have) {
				this._appendLog(`${pkg}: profile 自带版本(${have ?? '?'})与运行时(${want ?? '?'})不一致 ⇒ 不收敛，实时启停将退回文件级`);
				continue;
			}
			const temp = `${profileCopy}.vssaros-dedupe`;
			try {
				await fsp.rm(temp, { recursive: true, force: true });
				await fsp.symlink(runtimeCopy, temp, 'junction');   // 先接通（此时原目录还在）
				await fsp.rm(profileCopy, { recursive: true, force: true });
				await fsp.rename(temp, profileCopy);                // 再就位
				// ★ 2026-11-02（真机：F5 起不来）：在部分机器上"指向 dsh-runtime 的 junction"
				//   **建出来 realpath 就失败**（`Error: UNKNOWN: unknown error, realpath …dsh-app-boot`），
				//   而 dsh 组装 profile 时正是拿 realpath 解析链接根 ⇒ Host 直接 code 1 退出 ✗。
				//   ⇒ 建完立刻验一次：不可用就**退化成真实副本**（宁可失去"同一模块实例"，
				//     也不能让整个 app 起不来；实时启停退回文件级，其余功能不受影响）。
				try {
					await fsp.realpath(profileCopy);
					this._appendLog(`${pkg}: profile 侧副本已收敛为指向运行时的联接 ⇒ 实时启停可用`);
				} catch {
					await fsp.rm(profileCopy, { recursive: true, force: true });
					await fsp.cp(runtimeCopy, profileCopy, { recursive: true });
					this._appendLog(`${pkg}: 联接不可用（realpath 失败）⇒ 已退化为真实副本（实时启停退回文件级，但能正常启动）`);
				}
			} catch (e) {
				await fsp.rm(temp, { recursive: true, force: true }).catch(() => undefined);
				this._appendLog(`${pkg}: 收敛失败（不影响启动，实时启停会退回文件级）：${String((e as Error)?.message ?? e)}`);
			}
		}
	}

	/**
	 * **修掉 profile 里坏掉的联接**（2026-11-02，真机：F5 起不来，Host code 1）。
	 *
	 * 现场：`composeProfile → createRuntimeResolution → linkedProfileRoots → realModuleDirectory`
	 * 对 `profiles/vssaros/node_modules/@deepseek-ai/dsh-app-boot` 调 `realpath` ⇒
	 * `Error: UNKNOWN: unknown error` ⇒ 组装 profile 直接抛错 ⇒ Host 起不来 ⇒ 窗口开了也是死的。
	 *
	 * 为什么难发现：
	 *   · `existsSync(断链)` 返回 **false**（它跟随链接）⇒ "文件都在"的体检全绿；
	 *   · 只有一个条目坏（其余 156 个都是真目录）⇒ 看起来像是偶发。
	 *
	 * 修法：断链就地换成**真实副本**（`cp`），源优先用链接原本指向的目标（若目标可读），
	 *   否则用运行时同版本包（`resolveSiblingPackage`）。两者都不可用 ⇒ 删掉断链，
	 *   交回 Node 正常解析（至少不会再让 realpath 抛错）。
	 *
	 * ⚠ 只扫 `node_modules/@scope/<name>` 一层：这里是 dsh 组装 profile 时 `linkedProfileRoots`
	 *   会碰到的范围，深递归既慢又没必要。
	 */
	private async _repairBrokenProfileLinks(dsh: IResolvedDsh, profile: string, env: NodeJS.ProcessEnv): Promise<void> {
		const nodeModules = join(this._profileDir(profile, env), 'node_modules');
		let scopes: string[];
		try {
			scopes = (await fsp.readdir(nodeModules)).filter(n => n.startsWith('@'));
		} catch {
			return;
		}
		let repaired = 0;
		await Promise.all(scopes.map(async scope => {
			const scopeDir = join(nodeModules, scope);
			let names: string[];
			try {
				names = await fsp.readdir(scopeDir);
			} catch {
				return;
			}
			await Promise.all(names.map(async name => {
				const p = join(scopeDir, name);
				let st;
				try {
					st = await fsp.lstat(p);
				} catch {
					return;
				}
				if (!st.isSymbolicLink()) {
					return;
				}
				try {
					await fsp.realpath(p);
					return;   // 链接是好的
				} catch { /* 断链 ⇒ 往下修 */ }
				const pkg = `${scope}/${name}`;
				let source = '';
				try {
					const target = await fsp.readlink(p);
					const tst = await fsp.stat(target);
					if (tst.isDirectory() || tst.isFile()) {
						source = target;
					}
				} catch { /* 目标也不可达 ⇒ 退回运行时同版本包 */ }
				if (!source) {
					const rt = resolveSiblingPackage(dsh.bin, pkg);
					if (rt && existsSync(rt)) {
						source = rt;
					}
				}
				try {
					await fsp.rm(p, { recursive: true, force: true });
					if (source) {
						await fsp.cp(source, p, { recursive: true });
						repaired++;
						this._appendLog(`profile 联接失效 ⇒ 已用真实副本替换：${pkg}`);
					} else {
						repaired++;
						this._appendLog(`profile 联接失效且找不到可用来源 ⇒ 已删除该联接：${pkg}（交回 Node 解析）`);
					}
				} catch (e) {
					this._appendLog(`profile 联接修复失败：${pkg} ⇒ ${String((e as Error)?.message ?? e).slice(0, 160)}`);
				}
			}));
		}));
		if (repaired) {
			this._appendLog(`profile 联接体检：修复 ${repaired} 个失效联接`
				+ '（断链会让 dsh 组装 profile 时 realpath 失败 ⇒ Host 直接退出、F5 起不来）');
		}
	}

	/**
	 * **官方 / legacy `session_search` 二选一的 profile 同步**（2026-11-21，方案 A）。
	 *
	 * 默认清理旧修复写下的 `optional-session-search disabled` 覆盖，恢复官方内容级搜索；
	 * legacy 回退则禁用官方 group，让本仓轻量实现接管。不删 bundle、不动 runtime。
	 */
	private async _syncOfficialSessionSearchRows(pkgFile: string, bundles: readonly string[], legacySessionSearch: boolean): Promise<void> {
		const patchFile = join(dirname(pkgFile), 'cordis.patch.yml');
		try {
			const before = await fsp.readFile(patchFile, 'utf8').catch(() => '');
			const { text, changed } = syncOfficialSessionSearchRows(before, bundles, legacySessionSearch);
			if (!changed) {
				return;
			}
			await fsp.writeFile(patchFile, text, { encoding: 'utf8', mode: 0o600 });
			// profile 组合变了：任何已在跑的 keepAlive Host 都不能复用（它内存里还是旧组合）。
			this._pluginsStale = true;
			this._appendLog(legacySessionSearch
				? 'profile row: 禁用官方 optional-session-search（legacy session_search 回退）'
				: 'profile row: 启用官方 optional-session-search（清理旧 disabled 覆盖）');
		} catch (e) {
			// 不阻断启动：插件侧还会在 legacy 模式下 probe 同名工具，避免整条 entry 失效。
			this._appendLog('⚠ 同步官方 session-search 行失败（继续启动，插件侧 probe 兜底）：' + String((e as Error)?.message ?? e).slice(0, 200));
		}
	}

	/**
	 * **把随包插件补登记进 profile 的 `dsh.profile.bundles`**（2026-10-30，外部机器 P0）。
	 *
	 * ★ 为什么必须有这一步：dsh **只组合 `dsh.profile.bundles` 里列出的包**，不在列表里的即使
	 *   `node_modules` 有、`dependencies` 有，也**一个都不会加载**。而真正会追加 bundles 的只有
	 *   `dsh plugin add`（pnpm 那条路）：
	 *     · 「直装」只写 `dependencies`（`_writeProfileDeps`）；
	 *     · 插件早已装好时 `wants` 为空 ⇒ 连装都不装 ⇒ **bundles 永远停在模板那 3 项**。
	 *   现场后果（`flixzhang` 那台）：没有 `vssaros-bridge` ⇒ `bridge handshake did not complete;
	 *   using URL-line fallback`；没有 chat-surface / brand ⇒ 窗口里是 dsh 原生的英文界面 ✗✗。
	 *
	 * 口径：
	 *   · **以随包种子为准**（构建期校验过的权威清单，顺序也对）；种子不可用时退回"已装的随包插件"；
	 *   · **只追加、不删除**，保留已有顺序 ⇒ 用户手工停用（= 从 bundles 移出）不会被我们强行加回来，
	 *     除非它本来就是随包必装项（那种情况本来就该加载 ✓）；
	 *   · 幂等：全都在就一行日志都不打（每次启动都要跑）。
	 */
	private async _ensureProfileBundles(
		profile: string,
		dsh: IResolvedDsh,
		env: NodeJS.ProcessEnv,
		plugins: readonly (readonly [string, string | undefined, string])[],
		pluginProfileDir: string,
	): Promise<void> {
		const pkgFile = this._profileManifest(profile, env);
		try {
			const json = JSON.parse(await fsp.readFile(pkgFile, 'utf8')) as Record<string, unknown>;
			/** 本轮要从 profile 现有列表里摘掉的"默认关闭"项（见下面那段注释：merge 只加不减）。 */
			let optionalOffBundles: readonly string[] = [];
			// 期望清单：优先随包种子（权威、且顺序是构建期校验过的）
			let desired: string[] = [];
			let source = 'seed';
			const seedDir = this._profileSeedDir(profile, dsh);
			if (seedDir) {
				try {
					const seedPkg = JSON.parse(await fsp.readFile(join(seedDir, 'package.json'), 'utf8')) as { dsh?: { profile?: { bundles?: unknown } } };
					const seedBundles = seedPkg.dsh?.profile?.bundles;
					if (Array.isArray(seedBundles)) {
						desired = seedBundles.filter((b): b is string => typeof b === 'string' && !!b.trim()).map(b => b.trim());
					}
				} catch { /* 种子读不动 ⇒ 走下面的"已装插件"口径 */ }
			}
			if (!desired.length) {
				// 种子不可用：只用**确实装着**的随包插件（`dsh-schedule-bundle` 这类没随包分发的不会被加进来 ✗）
				source = 'installed';
				desired = plugins
					.map(([name]) => name)
					.filter(name => existsSync(join(pluginProfileDir, 'node_modules', ...name.split('/'), 'package.json')));
			}
				// ★ 方案 A：官方 session-search bundle 是默认 `session_search` 的唯一来源，必须进组合。
				//   种子可能来自旧构建、用户也可能手工移出过 ⇒ 这里按必装项补齐（插件已在上面的伴生清单里装好）。
				if (!desired.includes(DSH_OFFICIAL_SESSION_SEARCH_BUNDLE)) {
					desired.push(DSH_OFFICIAL_SESSION_SEARCH_BUNDLE);
				}
				// A stale seed must neither bring back the retired relay nor override the native CUA switch.
				const managed = this._isManagedDefaultProfile(profile, env);
				// 2026-12-14：截图里开启的官方实验 bundle 由下面的 migrateOfficialExperimentalDefaults 默认启用一次；
				// 不放进 desired ⇒ 旧种子不会用 mergeMissingBundles 把用户手动关闭的再次打开。
				desired = desired.filter(name => name !== DSH_RETIRED_COMPUTER_BUNDLE && name !== DSH_OFFICIAL_CUA_BUNDLE && name !== DSH_IMAGES_GEN_PLUGIN_NAME
					&& (!managed || (name !== DSH_BROWSER_PLUGIN_NAME && !DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES.includes(name))));
			// ★ 2026-11-28：对标官方 OPTIONAL_BUNDLES，将非首屏随包插件默认关闭（可用 VSSAROS_ENABLE_OPTIONAL_PLUGINS 恢复）
			{
				const enabled = new Set((process.env['VSSAROS_ENABLE_OPTIONAL_PLUGINS'] ?? '')
					.split(',').map(name => name.trim()).filter(Boolean));
				const optional = managed ? DEFAULT_OFF_BUNDLED_PLUGINS : [...DEFAULT_OFF_BUNDLED_PLUGINS, DSH_BROWSER_PLUGIN_NAME];
				const off = optional.filter(name => !enabled.has(name));
				if (off.length) {
					const before = desired.length;
					desired = desired.filter(name => !off.includes(name));
					if (desired.length !== before) {
						this._appendLog(`optional plugins off by default (${before - desired.length}): ${off.join(', ')}`);
					}
				}
				optionalOffBundles = off;
			}
			const current = parseProfileBundles(json);
			const dshManifest = json['dsh'] as { profile?: Record<string, unknown> } | undefined;
			const merged = mergeMissingBundles(json, desired);
			const worktreeMigrated = migrateOfficialWorktreeBundles(merged.next);
			const egoMigrated = migrateRetiredEgoBundles(worktreeMigrated.next);
			const migrated = {
				next: egoMigrated.next,
				removed: [...worktreeMigrated.removed, ...egoMigrated.removed],
			};
			const removedOptional: string[] = [];
			const finalBundles = optionalOffBundles.length
				? migrated.next.filter(name => {
					if (optionalOffBundles.includes(name)) { removedOptional.push(name); return false; }
					return true;
				})
				: migrated.next;
			const mergedManifest = { ...json, dsh: { ...dshManifest, profile: { ...dshManifest?.profile, bundles: [...finalBundles] } } };
			// Only VsSaros' own bundled Host/profile gets this product default. External profiles
			// and diagnostic runtime overrides keep their own CUA selection.
			const computerUse = managed
				? migrateOfficialComputerUse(mergedManifest, dsh.source === 'bundled' && hasBundledOfficialComputerUse(dsh.bin, process.platform))
				: { packageJson: mergedManifest, changed: false, enabled: false, retired: false };
			const imagesGen = managed
				? migrateImagesGenDefault(computerUse.packageJson, this._hasInstalledBundle(pluginProfileDir, DSH_IMAGES_GEN_PLUGIN_NAME))
				: { packageJson: computerUse.packageJson, changed: false };
			const browser = managed
				? migrateBrowserDefault(imagesGen.packageJson, this._hasInstalledBundle(pluginProfileDir, DSH_BROWSER_PLUGIN_NAME))
				: { packageJson: imagesGen.packageJson, changed: false };
			// 截图里开启的其余实验性插件：受管 profile 里确认随包可用后默认启用一次，之后尊重用户关闭。
			// 这些官方实验包由运行时提供（安装级依赖），有的也已在 profile 里装好 ⇒ 两处任一可用即可。
			const experimentalAvailable = (name: string): boolean => {
				if (this._hasInstalledBundle(pluginProfileDir, name)) {
					return true;
				}
				const sibling = resolveSiblingPackage(dsh.bin, name);
				return sibling !== undefined && existsSync(join(sibling, 'package.json'));
			};
			const experimental = managed
				? migrateOfficialExperimentalDefaults(browser.packageJson, DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES.every(experimentalAvailable))
				: { packageJson: browser.packageJson, changed: false, enabled: [] };
			if (removedOptional.length) {
				this._appendLog(`optional plugins removed from profile (${removedOptional.length}): ${removedOptional.join(', ')}`);
			}
			this._profileBundlesStats = {
				existing: current.length,
				desired: desired.length,
				added: merged.added.length,
				source,
				bridgeListed: finalBundles.includes(DSH_BRIDGE_PLUGIN_NAME),
			};
			this._appendLog(`profile bundles: 现有 ${current.length} 项 / 随包 ${desired.length} 项（清单来源：${source}）`
				+ ` / 本次补 ${merged.added.length} 项`
				+ (migrated.removed.length ? ` / 迁移移除 ${migrated.removed.join(', ')}` : '')
				+ `；bridge ${this._profileBundlesStats.bridgeListed ? '已登记' : '**未登记**'}`
				+ `（profile: ${pluginProfileDir}）`);
			// 方案 A：默认启用官方 group；legacy 回退则禁用它。即使 bundles 没变化也要跑
			// （老 profile 的 cordis.patch.yml 可能还残留上一轮修复写下的 disabled 覆盖）。
			const legacySessionSearch = this._requestedOptions?.legacySessionSearch === true;
			await this._syncOfficialSessionSearchRows(pkgFile, finalBundles, legacySessionSearch);
			// ★ 2026-11-28：`removedOptional` 也必须触发写盘 —— 否则"默认关闭"只改了内存里的
			//   `finalBundles`（日志显示 39 项），磁盘上仍是 52 项，下一轮又原样装回来。
			if (!merged.changed && !migrated.removed.length && !removedOptional.length && !computerUse.changed && !imagesGen.changed && !browser.changed && !experimental.changed) {
				return;
			}
			// 原子写：dsh 可能同时读这份 package.json（写一半被读到 ⇒ profile 解析失败）
			const tmp = pkgFile + '.tmp-' + process.pid;
			await fsp.writeFile(tmp, serializeProfilePackageJson(experimental.packageJson), 'utf8');
			await fsp.rename(tmp, pkgFile);
			if (experimental.enabled.length) {
				this._appendLog(`profile bundles: enabled experimental plugins by default: ${experimental.enabled.join(', ')}`);
			}
			if (browser.changed) {
				this._appendLog('profile bundles: applied the browser bundle default');
			}
			if (imagesGen.changed) {
				this._appendLog('profile bundles: applied the chat creation bundle default');
			}
			if (computerUse.enabled || computerUse.retired) {
				this._appendLog(`profile bundles: official CUA ${computerUse.enabled ? 'enabled by default' : 'unchanged'}${computerUse.retired ? '; retired legacy computer bundle' : ''}`);
			}
			// profile 组合变化后不能复用旧 keepAlive Host（它内存里还是旧 bundle 集合）。
			this._pluginsStale = true;
			this._appendLog(`profile bundles: 补登记 ${merged.added.length} 个插件（${merged.added.slice(0, 6).join(', ')}${merged.added.length > 6 ? ' …' : ''}）`
				+ ' —— 它们原来"装了但没启用"，dsh 不会加载 ⇒ 界面会退回原生形态');
		} catch (e) {
			// 不阻断启动：真出问题时 Host 日志里仍有 `bridge: fallback` 等痕迹
			this._appendLog('⚠ 补登记 profile bundles 失败（继续启动）：' + String((e as Error)?.message ?? e).slice(0, 200));
		}
	}

	/**
	 * profile 种子目录：`<appRoot>/dsh-runtime/<version>/profile-seed/profiles/<profile>`。
	 *
	 * ★★ 2026-11-09（B）：原先硬性要求 `dsh.source === 'bundled'` ⇒ **dev（managed）永远拿不到种子**，
	 *   于是老 profile 被无限复用，runtime 版本一变就 `webserver (required) webStartup` ⇒ Host code 1。
	 *   种子目录名里带的就是 dsh 版本，**版本一致即配套**，与 runtime 是 bundled 还是 managed 无关 ✓。
	 *   ⇒ 改为按版本找，并**逐级向上**找 dsh-runtime 目录：
	 *     ① 打包版：`runtime.bundledRoot`（`<appPath>/dsh-runtime`）；
	 *     ② dev：`_bundledPluginsRoot()` 是 `<repo>/.build/electron/resources/app/dsh-plugins`，
	 *        种子却在 `<repo>/dsh-runtime/` ⇒ 只查它的父级会扑空（实测 `.build/.../dsh-runtime` 不存在）。
	 *        从 `<appPath>` 起最多向上 5 级逐级试 `<dir>/dsh-runtime` ⇒ 能命中仓库根 ✓。
	 *   所有候选都要求 `package.json` 存在才返回 ⇒ 半成品种子不会被误用。
	 */
	/**
	 * 用随包 pnpm 重算 lockfile（只解依赖树、不装包）: 修 importer 漂移后让
	 * `packages`/`snapshots`/`directory` resolution 与 package.json 自洽。
	 * 失败只记日志，既有安装链继续兜底。
	 */
	private async _refreshProfileLockfile(node: IResolvedNode, _dsh: IResolvedDsh, profile: string, env: NodeJS.ProcessEnv): Promise<void> {
		try {
			const resources = (process as unknown as { resourcesPath?: string }).resourcesPath;
			const pnpm = resources ? join(resources, 'app', 'tools', 'pnpm', 'bin', 'pnpm.cjs') : '';
			if (!pnpm || !existsSync(pnpm)) {
				this._appendLog('bundled plugin sync: bundled pnpm missing, skip lockfile refresh');
				return;
			}
			const profileDir = this._profileDir(profile, env);
			await this._runDshChecked(node, [pnpm, 'install', '--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts', '--dir', profileDir], env, 120_000);
			this._appendLog('bundled plugin sync: pnpm-lock refreshed from package.json (no packages installed)');
		} catch (e) {
			this._appendLog(`bundled plugin sync: pnpm-lock refresh failed, legacy install path will handle it: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
		}
	}
	/**
	 * 用 `dsh-plugins` 当前源码直接修好用户 profile 的同版本内容漂移。
	 *
	 * 放在 `_planPluginInstall` 之前：修好后 `wants` 归零，既不会启动 pnpm，也不会因
	 * `_pluginsStale` 放弃复用常驻 Host。失败只记日志，既有安装链继续兜底。
	 */
	private _canInstallLocally(name: string, dir: string): boolean {
		if (!isBundledRepoPluginName(name)) { return false; }
		try {
			const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
			return pkg.name === name && Object.keys(pkg.dependencies ?? {}).length === 0
				&& Object.keys(pkg.optionalDependencies ?? {}).length === 0
				&& Object.keys(pkg.peerDependencies ?? {}).every(peer => peer === '@deepseek-ai/dsh');
		} catch { return false; }
	}

	private async _syncBundledPluginDirs(
		plugins: readonly [string, string | undefined, string][],
		profileDir: string,
		assertCurrent: () => void = () => undefined,
	): Promise<IBundledPluginSyncResult> {
		const empty: IBundledPluginSyncResult = { scanned: 0, synced: [], skipped: [], errors: [], changed: false };
		const ledgerState = readPluginSourcesLedger(profileDir);
		const sources = plugins
			.filter(([name, dir]) => typeof dir === 'string' && isBundledRepoPluginName(name))
			.filter(([name, dir]) => {
				const installed = this._readPkgVersion(join(profileDir, 'node_modules', ...name.split('/'), 'package.json'));
				const bundled = this._readPkgVersion(join(dir as string, 'package.json'));
				const decision = shouldPreserveNewerInstalled(name, ledgerState.ledger, ledgerState.missingOrCorrupt, installed, bundled);
				if (decision.preserve) {
					this._appendLog(`bundled plugin sync: 保留已装 ${name}@${installed ?? '?'}（source=${decision.source}）⇒ 不随包覆盖 — ${decision.reason}`);
					return false;
				}
				return true;
			})
			.map(([name, dir]) => ({ name, sourceDir: dir as string }));
		if (sources.length === 0) {
			return empty;
		}
		// ★ 2026-11-24：无种子 / web 模板初始化时，源码同步把插件目录放进来了，但
		//   package.json.dependencies 仍只有官方模板项；随后 `dsh plugin add` 会把未登记的
		//   `@vssaros/*` 当 extraneous 清掉，最终 bundles 也只剩官方项 ⇒ 原生 UI。
		//   先把随包源码 spec 写进 dependencies，再让 pnpm / bundle 修复跑。
		assertCurrent();
		try {
			const result = await syncBundledPluginDirs(sources, profileDir, {
				matches: (sourceDir, installedPackageDir) => {
					assertCurrent();
					const want = this._readPkgVersion(join(sourceDir, 'package.json'));
					const have = this._readPkgVersion(join(installedPackageDir, 'package.json'));
					return want !== undefined && want === have && this._installedEntryMatches(sourceDir, installedPackageDir);
				},
				log: line => this._appendLog(line),
			});
			assertCurrent();
			const verifiedSources = sources.filter(item => result.synced.includes(item.name));
			if (verifiedSources.length) {
				await this._writeBundledPluginDeps(profileDir, verifiedSources);
				this._recordBundledPluginSources(profileDir, verifiedSources.map(item => item.name), 'bundled-seed');
			}
			return result;
		} catch (e) {
			this._appendLog(`bundled plugin sync failed, local replacement will be verified before continuing: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
			return empty;
		}
	}

	/**
	 * 把 `dsh-plugins` 源码登记进 profile 的 `dependencies`。
	 *
	 * 这不替代目录同步，而是防止后续 `dsh plugin add` / pnpm 把源码同步进来的包当 extraneous 清掉。
	 * 只写白名单内、确实带 package.json 的源码目录；用户其它依赖原样保留。
	 */
	private async _writeBundledPluginDeps(
		profileDir: string,
		sources: readonly { readonly name: string; readonly sourceDir: string }[],
	): Promise<void> {
		if (await isSharedProfile(profileDir)) {
			return; // 共享态 node_modules 指向只读种子，package.json 不应被写
		}
		const pkgFile = join(profileDir, 'package.json');
		try {
			const json = JSON.parse(await fsp.readFile(pkgFile, 'utf8')) as { dependencies?: Record<string, string> };
			json.dependencies = json.dependencies ?? {};
			let changed = 0;
			for (const { name, sourceDir } of sources) {
				if (!existsSync(join(sourceDir, 'package.json'))) {
					continue;
				}
				const spec = toFileSpec(sourceDir);
				if (json.dependencies[name] !== spec) {
					json.dependencies[name] = spec;
					changed++;
				}
			}
			if (changed === 0) {
				return;
			}
			const tmp = `${pkgFile}.tmp-${process.pid}`;
			await fsp.writeFile(tmp, JSON.stringify(json, undefined, 2) + '\n', 'utf8');
			await fsp.rename(tmp, pkgFile);
			this._appendLog(`bundled plugin sync: registered ${changed} source plugin spec(s) in profile dependencies`);
		} catch (e) {
			this._appendLog(`bundled plugin sync: failed to register source plugin specs: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
		}
	}

	private _profileSeedDir(profile: string, dsh: IResolvedDsh): string | undefined {
		const fromBundled = profileSeedDirFor(this._opts.runtime.bundledRoot, dsh.version, profile);
		if (fromBundled) {
			return fromBundled;
		}
		const pluginsRoot = this._bundledPluginsRoot();
		let dir = pluginsRoot ? dirname(pluginsRoot) : undefined;
		for (let i = 0; dir && i < 6; i++) {
			const found = profileSeedDirFor(join(dir, 'dsh-runtime'), dsh.version, profile);
			if (found) {
				return found;
			}
			const parent = dirname(dir);
			if (parent === dir) {
				break;   // 已经到盘符根了
			}
			dir = parent;
		}
		return undefined;
	}

	/**
	 * 判定某个伴生插件**是否需要安装**（与 `_ensurePlugin` 的前半段逐条对齐：缺包判据、版本一致
	 * 即跳过、`skipPluginInstall` 只跳升级而**不跳过缺失**）。
	 *
	 * 为什么抽出来（2026-10-13 首启提速）：串行 `_ensurePlugin` = 每个变更插件一个 pnpm 进程
	 * （实测 2–5 s）⇒ 首启 6 个变更就 17 s 全耗在装插件上 ✗。拆成"先判定全部、再**一次**装"，
	 * 判定这一步只读 package.json（零进程、零 I/O 之外的开销）✓。判定与安装的**口径必须一致**，
	 * 否则会出现"判定说不用装、复核说没到位"的假故障 ⇒ 两边共用这里的条件。
	 */
	private _planPluginInstall(name: string, dir: string | undefined, label: string, profile: string, env: NodeJS.ProcessEnv, skipUpgrade: boolean): { name: string; dir: string; label: string; bundled: string; installed?: string; fingerprint?: string } | undefined {
		const installed = this._readPkgVersion(join(this._profileDir(profile, env), 'node_modules', ...name.split('/'), 'package.json'));
		const bundled = dir ? this._readPkgVersion(join(dir, 'package.json')) : undefined;
		if (!bundled) {
			if (!installed) {
				this._appendLog(`${label} not bundled; skipped (${name})`);
			}
			return undefined;
		}
		// ★ 随包源码缺入口（`main` 指的文件不存在）= 半成品插件（开发中）：装它没有意义（Host 一样
		//   `failed to import`），而"读不到入口 ⇒ 判不一致"会让它**每次启动都被强制重装**（单次 ~4-12s），
		//   并把 `_pluginsStale` 钉死在 true ⇒ **常驻 Host 复用被永久关闭** ⇒ 每次都付全量冷启动
		//   （2026-10-15 现场：`dsh-web-content-import` 缺 `lib/index.js`，单次启动白装 3 次 + 永冷启）。
		//   跳过并保持已装副本原样（last-good 优于 broken-source）；修好源码后判定自然恢复 ✓。
		if (this._readEntryFile(dir!) === undefined) {
			this._appendLog(`⚠ ${label} 随包源码缺入口文件（package.json 的 main 指向的文件不存在）⇒ 跳过安装（修好源码后自动恢复）— ${name}`);
			return undefined;
		}
		if (installed) {
			// P1-1 / B-1：来源为 marketplace / hot-patch 且已装版本不低于随包版本时保留已装；
			// 已装缺失 / 随包更高时放行升级或自愈（升级完成后账本回写 bundled-seed）。
			const ledgerState = readPluginSourcesLedger(this._profileDir(profile, env));
			const decision = shouldPreserveNewerInstalled(name, ledgerState.ledger, ledgerState.missingOrCorrupt, installed, bundled);
			if (decision.preserve) {
				this._appendLog(`${label} 已装来源为 ${decision.source} ⇒ 保留已装版本、不随包覆盖 — ${name}（${decision.reason}）`);
				return undefined;
			}
		}
		if (installed === bundled) {
			// ★ 2026-10-13：版本相同**不足以说明已装副本是好的** —— 必须比对入口文件内容，见
			// `_installedEntryMatches` 的注释（本仓实测：源码被修好但没 bump 版本 ⇒ 安装判据放过了一份
			// **语法坏**的旧副本 ⇒ 该模块 never started ⇒ 会话 resume 报错，用户端每次启动都复现 ✗✗）。
			// ⚠ 这一条**不受 `skipPluginInstall` 约束**：那个开关只省"等 pnpm 升级"的代价，不该放过坏副本 ✓。
			const installedDir = join(this._profileDir(profile, env), 'node_modules', ...name.split('/'));
			if (this._installedEntryMatches(dir!, installedDir)) {
				return undefined;
			}
			this._appendLog(`${label} 已装副本与随包不一致（版本同为 ${installed}，入口内容不同）⇒ 强制重装 — ${name}`);
			return { name, dir: dir!, label, bundled, installed, fingerprint: this._entryFingerprint(dir!) };
		}
		if (skipUpgrade && installed) {
			this._appendLog(`${label} upgrade skipped (skipPluginInstall): keeping ${installed}, bundled is ${bundled} — ${name}`);
			return undefined;
		}
		// ★★ 2026-10-28（真机：打包版 exe 启动卡在"正在启动 VsSaros…"六分钟）：
		//   **已装比随包新 ⇒ 不降级**。现场：那个 exe 随包 chat-surface@0.2.243，而 profile 里已是
		//   0.2.259（dev 侧升上来的）⇒ 原来只判"不相等"就安排安装 ⇒ 每次启动降级重装 8 个包
		//   （一条 `dsh plugin add` 装 8 个，跑满 4 分钟超时 + 逐项回退再失败）⇒ 用户面对长时间卡死 ✗。
		//   "exe 比 profile 旧"是**正常状态**（先跑新 dev、再跑旧安装包）⇒ 保留已装的新版本 ✓。
		if (installed && isVersionNewer(installed, bundled)) {
			this._appendLog(`${label} 已装 ${installed} 比随包 ${bundled} 新 ⇒ 不降级，保留已装版本 — ${name}`);
			return undefined;
		}
		// ★ 指纹随计划一起带走（2026-10-14）：暂存目录名要用它 ⇒ 同一版本下**内容变了**也会换 spec 路径。
		// 不带上就会退回"同路径 file: 依赖 = pnpm 视为无变化"那个静默坑（见 `_stagePlugin` 的长注释）。
		return { name, dir: dir!, label, bundled, installed, fingerprint: this._entryFingerprint(dir!) };
	}

	/**
	 * 逐条比对「profile 已装版本」与「随包版本」，不一致就**点名**记进日志（★ 2026-10-21）。
	 *
	 * 为什么要有（现场：2026-10-21 15:41 用户"新建会话报错"）：
	 *   profile 里 @vssaros/dsh-memory 停在 0.3.81，而携带**预设**的 @vssaros/dsh-agents 已是新一代
	 *   ⇒ 预设里 memory 那一行挂不起来 ⇒ dsh 报 `agent-preset/invalid: … never started`
	 *   ⇒ **新建会话被直接拒掉**；而当时的启动日志里只有**别的**插件的 installing 行
	 *   ⇒ 排查时完全看不出"profile 里的插件与随包不同代"这层原因 ✗✗。
	 *
	 * 判定与文案都在**纯函数**里（`common/dshPluginVersionAudit.ts`）⇒ 这里只做 I/O（读版本）+ 写日志 ✓
	 *   （口径有单测守着：`test/common/dshPluginVersionAudit.test.ts` ✓）。
	 */
	private _auditBundledVersions(plugins: readonly (readonly [string, string | undefined, string])[], pluginProfileDir: string): void {
		try {
			const ledgerState = readPluginSourcesLedger(pluginProfileDir);
			const entries = plugins.map(([name, dir, label]) => {
				const installedDir = join(pluginProfileDir, 'node_modules', ...name.split('/'));
				return {
					name,
					label,
					installed: this._readPkgVersion(join(installedDir, 'package.json')),
					bundled: dir ? this._readPkgVersion(join(dir, 'package.json')) : undefined,
					installedHash: this._pluginContentHash(installedDir),
					bundledHash: dir ? this._pluginContentHash(dir) : undefined,
					source: ledgerState.ledger.plugins[name]?.source,
				};
			});
			const text = renderBundledVersionAudit(auditBundledPluginVersions(entries));
			if (text) {
				this._appendLog(text);
			}
		} catch (e) {
			// L-3：审计永远非阻塞；任何 I/O / 结构异常只记日志，不影响启动。
			this._appendLog(`插件版本内容审计失败（忽略，不阻断启动）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
		}
	}

	/** 把一个随产品分发的插件装进 profile（版本相同则跳过）；装不上时返回已装版本并记日志。 */

	/**
	 * **直装**：把暂存副本直接落到 profile 的 node_modules（不经 pnpm）。
	 *
	 * ★★ 2026-10-29（真机：别人机器上没有 pnpm ⇒ 35 个随包插件一个都没装上 ⇒
	 *   换皮插件缺席 ⇒ 界面只剩 dsh 官方页）。随包插件的 `dependencies` 全为空 ⇒
	 *   pnpm 在这里只干「拷贝」这一件事 ⇒ 我们自己干更快、更稳（不要求用户机器装任何东西）。
	 *
	 * 还要同步 `profile/package.json` 的 dependencies ⇒ 否则下次启动仍判「未装」、反复重装。
	 */
	private async _installPluginsDirect(
		wants: { name: string; dir: string; label: string; bundled: string; installed?: string; fingerprint?: string }[],
		stagedDirs: string[],
		pluginProfileDir: string,
		assertCurrent: () => void = () => undefined,
	): Promise<string> {
		let ok = 0;
		const failures: string[] = [];
		const verified: string[] = [];
		for (let i = 0; i < wants.length; i++) {
			assertCurrent();
			const w = wants[i];
			const parts = w.name.split('/');
			const dest = join(pluginProfileDir, 'node_modules', ...parts);
			try {
				await stagePluginDir({
					sourceDir: stagedDirs[i], destDir: dest,
					verify: directory => {
						assertCurrent();
						return this._readPkgVersion(join(directory, 'package.json')) === w.bundled && this._installedEntryMatches(w.dir, directory);
					},
				});
				// ★★ 2026-10-29（真机：别人机器上 35 个插件全没装上 ⇒ 界面只剩官方页）：
				//   直装**成功**必须校验（版本 + 入口内容，与 `_installedEntryMatches` 同一口径）——
				//   否则会留下「spec 写了、文件却没装好」的**半装状态** ⇒ 下次启动判"已装"
				//   （版本对、入口内容对）⇒ **永远不重装** ⇒ 插件 import 失败（那台机器的 bridge 起不来、
				//   日志是 `ready in 12000 ms … (bridge: fallback)`）✗✗。
				const ver = this._readPkgVersion(join(dest, 'package.json'));
				if (ver !== w.bundled || !this._installedEntryMatches(w.dir, dest)) {
					failures.push(w.name + '（装完校验不通过：版本 ' + ver + '）');
					continue;
				}
				verified.push(w.name);
				ok++;
			} catch (e) {
				failures.push(w.name + '（' + String((e as Error)?.message ?? e).slice(0, 80) + '）');
			}
		}
		assertCurrent();
		const completed = wants.map((w, i) => verified.includes(w.name) ? i : -1).filter(i => i >= 0);
		if (completed.length) {
			await this._writeProfileDeps(pluginProfileDir, completed.map(i => wants[i]), completed.map(i => stagedDirs[i]), verified);
			// P1-1：直装成功的插件来源登记为 bundled-seed（带版本与入口内容哈希）。
			this._recordBundledPluginSources(pluginProfileDir, verified, 'bundled-seed', name => {
				const idx = wants.findIndex(w => w.name === name);
				return idx >= 0 ? wants[idx].bundled : undefined;
			});
		}
		// ★ 2026-10-29：失败必须**进启动失败文案**（`_startupPluginProblems` ⇒ status.pluginProblems）
		//   ⇒ 渲染侧能看到（真机：35 个插件全没装上 ⇒ 界面只剩 dsh 官方页、且一句提示都没有
		//   ⇒ 用户以为产品坏了 ✗✗）。⚠ 复用既有通道，不另开一套（两套并行只会各说各话）。
		const failedText = failures.join('、');
		if (failures.length) {
			this._startupPluginProblems.push(
				'直装没装上 ' + failures.length + ' 个随包插件：' + failedText.slice(0, 300),
			);
		}
		this._progress(failures.length
			? '⚠ 直装有 ' + failures.length + ' 个插件失败：' + failedText.slice(0, 300)
			: '✓ 直装完成：' + ok + '/' + wants.length);
		const msg = '直装完成：' + ok + '/' + wants.length + (failures.length ? '；失败：' + failedText : '');
		this._appendLog(msg);
		return msg;
	}

	/** 直装后同步 profile/package.json 的 dependencies（与 pnpm 装出来的形态一致）。 */
	private async _writeProfileDeps(
		pluginProfileDir: string,
		wants: { name: string }[],
		stagedDirs: string[],
		verified: string[],
	): Promise<void> {
		const pkgFile = join(pluginProfileDir, 'package.json');
		try {
			const raw = await fsp.readFile(pkgFile, 'utf8');
			const json = JSON.parse(raw) as { dependencies?: Record<string, string> };
			json.dependencies = json.dependencies ?? {};
			const okSet = new Set(verified);
			for (let i = 0; i < wants.length; i++) {
				const name = wants[i].name;
				if (okSet.has(name)) {
					json.dependencies[name] = toFileSpec(stagedDirs[i]);
					continue;
				}
				// ★★ 装失败的包**必须把 spec 删掉** —— 留着它，下次启动就会判"已装"
				//   （版本对、入口内容对）⇒ 永远不重装 ⇒ 插件 import 失败
				//   （真机：那台机器 bridge 起不来 ⇒ `ready in 12000 ms … (bridge: fallback)`）✗✗
				//   ⇒ "spec 在、文件不在"这种半装状态必须**当场清掉**。
				delete json.dependencies[name];
			}
			// 原子写：与 dsh 同时写会互相覆盖（写一半被读到 ⇒ profile 解析失败）⇒ 先写临时文件再改名。
			const tmp = pkgFile + '.tmp-' + process.pid;
			await fsp.writeFile(tmp, JSON.stringify(json, null, 2), 'utf8');
			await fsp.rename(tmp, pkgFile);
		} catch (e) {
			this._appendLog('⚠ 直装后写 profile/package.json 失败（下次启动可能重复直装）：' + String((e as Error)?.message ?? e));
		}
	}

	/**
	 * **结束 dsh Host，释放 native 模块的文件锁**（2026-10-29）。
	 *
	 * ★ 背景（真机）：用户升级安装时报
	 *   `DeleteFile 失败；错误代码 5。拒绝访问`（`…\dsh-runtime\0.2.1-rc.2\…\koffi.node`）
	 *   ⇒ 根因是**我们的 dsh Host 是 detached 常驻的**（IDE 关了它还活着）⇒ 它加载着那个 `.node`
	 *   ⇒ 安装器删不掉 ⇒ **安装中断 ⇒ 半装状态**（`resources/app/node_modules` 被删了却没装回来）✗✗。
	 * ⇒ 一键升级前先结束 Host ⇒ 锁释放 ✓。
	 *
	 * ⚠ 不做 `_cleanupRunFiles()`：那会删掉 `dsh-run` 下的覆盖层与 `host-*.log`，
	 *   而升级失败时那些日志正是排查依据 ⇒ 保留 ✓。
	 */
	/**
	 * 随包插件目录的**根**（`dsh-plugins/`）—— 从 `modulePluginDirs` 的目录反推父目录。
	 *
	 * ⚠ 为什么不用 `listBundledPlugins`：它只列**模块插件**（判据 `vssaros.module` 非空），
	 *   而**出问题的恰恰是伴生插件**（`dsh-kb` / `dsh-agents`）⇒ 用它会漏掉真正要修的那批 ✗。
	 */
	private _bundledPluginsRoot(): string | undefined {
		// ★ 2026-11-09（B）：多加 bridgePluginDir 兜底 —— `_profileSeedDir` 现在也靠它逐级向上
		//   找 dsh-runtime/ 里的 profile 种子；modulePluginDirs / browserPluginDir 都空时不该直接放弃。
		const sample = this._opts.modulePluginDirs[0]?.[1] ?? this._opts.browserPluginDir ?? this._opts.bridgePluginDir;
		return sample ? dirname(sample) : undefined;
	}

	private _isManagedDefaultProfile(profile: string, env: NodeJS.ProcessEnv): boolean {
		return profile === DSH_DEFAULT_PROFILE && !!this._opts.defaultDshHome && !!env.DSH_HOME
			&& normalizeExistingPath(env.DSH_HOME) === normalizeExistingPath(this._opts.defaultDshHome);
	}

	private _hasInstalledBundle(profileDir: string, name: string): boolean {
		const installed = join(profileDir, 'node_modules', ...name.split('/'));
		const manifest = join(installed, 'package.json');
		return this._readPkgField(manifest, 'name') === name
			&& !!this._readPkgVersion(manifest) && existsSync(join(installed, 'cordis.patch.yml'))
			&& this._readEntryFile(installed) !== undefined;
	}

	private async _managedImagesGenSource(profile: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
		const root = this._bundledPluginsRoot();
		if (!root || !this._isManagedDefaultProfile(profile, env)) {
			return undefined;
		}
		const source = join(root, DSH_IMAGES_GEN_PLUGIN_DIR);
		// Keep this companion off the CLI installer, which automatically adds bundle membership.
		if (!this._canInstallLocally(DSH_IMAGES_GEN_PLUGIN_NAME, source)) {
			return undefined;
		}
		const profileDir = this._profileDir(profile, env);
		try {
			const manifest = JSON.parse(await fsp.readFile(this._profileManifest(profile, env), 'utf8')) as { dependencies?: Record<string, string> };
			const spec = manifest.dependencies?.[DSH_IMAGES_GEN_PLUGIN_NAME];
			if (typeof spec === 'string' && spec.startsWith('file:')) {
				const target = resolve(profileDir, spec.slice('file:'.length));
				const staging = normalizeExistingPath(join(profileDir, '.vssaros', 'plugins'));
				if (normalizeExistingPath(target) === normalizeExistingPath(source)
					|| (normalizeExistingPath(dirname(target)) === staging && basename(target).startsWith(`${DSH_IMAGES_GEN_PLUGIN_NAME}-`))) {
					return source;
				}
			}
			// Existing non-product dependency specs and unregistered installs are not ours to replace.
			return spec === undefined && !existsSync(join(profileDir, 'node_modules', DSH_IMAGES_GEN_PLUGIN_NAME, 'package.json')) ? source : undefined;
		} catch {
			return undefined;
		}
	}

	public resumeAfterAppUpdate(): void {
		if (!this._appUpdatePreparing) { this._appUpdatePrepared = false; }
	}

	public async prepareForAppUpdate(token: CancellationToken, onHostStopped?: (restore: () => Promise<IDshHostStatus | undefined>) => void): Promise<void> {
		if (this._appUpdatePrepared) { return; }
		if (this._appUpdatePreparing || this._starting || this._stopping || this._pluginPatchRunning || this._pluginWrites || existsSync(join(this.profileDirectory(), DSH_PLUGIN_PATCH_LOCK))) { throw new Error('tasks-unavailable: Host 正在启动、停止或更新插件'); }
		this._appUpdatePreparing = true;
		const generation = this._generation;
		const child = this._child;
		try {
			const lease = this._leaseStore?.read();
			const hostPid = child?.pid ?? this._status.pid ?? (lease && pidAlive(lease.pid) ? lease.pid : undefined);
			await prepareDshHostForUpdate({
				hasHost: () => this._status.state === 'running' || !!hostPid && pidAlive(hostPid),
				ownsHost: () => this._mayStopHostForUpdate(hostPid),
				getActivity: () => this._getActivityForUpdate(token),
				stopHost: async () => {
					// Revalidate the exact process after the two asynchronous activity checks.
					if (!hostPid || generation !== this._generation || this._stopping || !this._mayStopHostForUpdate(hostPid)
						|| !pidAlive(hostPid)) {
						throw new Error('stop-failed: Host 已变化或无法确认独占，已阻止安装');
					}
					const options = this._requestedOptions;
					if (!await this._releaseHost(hostPid)) {
						throw new Error('stop-failed: 无法确认本次已停止 Host，已阻止安装');
					}
					// Report a proven exit before the helper's final cancellation check. A
					// timeout or veto after this point still needs to be able to restore it.
					if (options) {
						onHostStopped?.(async () => {
							if (generation !== this._generation || options !== this._requestedOptions
								|| this._starting || this._stopping || this._status.state !== 'stopped' || pidAlive(hostPid)) {
								return undefined;
							}
							const currentLease = this._leaseStore?.read();
							if (currentLease && pidAlive(currentLease.pid)) { return undefined; }
							return this.start(options);
						});
					}
				},
				hostStopped: () => !hostPid || !pidAlive(hostPid),
			}, token);
			this._appUpdatePrepared = true;
		} finally {
			this._appUpdatePreparing = false;
		}
	}

	/** 自己拉起，或接管后已没有别的活实例，才允许为安装结束 Host。记录读不了则拒绝。 */
	private _mayStopHostForUpdate(hostPid: number | undefined): boolean {
		return mayStopHostForAppUpdate({
			spawnedByUs: !!this._child && !this._reused,
			hostPid,
			selfAppPid: process.pid,
			...this._readHostOwnership(),
			isAlive: pidAlive,
		});
	}

	private _readHostOwnership(): { records: IHostRunOwnership[]; ownershipUnreadable: boolean } {
		let names: string[];
		try {
			names = readdirSync(this._opts.runDir);
		} catch (error) {
			return { records: [], ownershipUnreadable: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
		}
		const records: IHostRunOwnership[] = [];
		let ownershipUnreadable = false;
		for (const name of names) {
			if (!runIdOfHostRunOwnershipFile(name)) { continue; }
			try {
				const record = parseHostRunOwnership(readFileSync(join(this._opts.runDir, name), 'utf8'));
				if (record) { records.push(record); }
				else { ownershipUnreadable = true; }
			} catch { ownershipUnreadable = true; }
		}
		return { records, ownershipUnreadable };
	}

	public async releaseHost(): Promise<void> {
		await this._releaseHost();
	}

	/** Return true only when this operation actually stopped a known Host. */
	private async _releaseHost(expectedPid?: number): Promise<boolean> {
		const child = this._child;
		const candidate = !child && this._reused ? (this._status.pid ?? this._leaseStore?.read()?.pid) : undefined;
		const adoptedPid = typeof candidate === 'number' && pidAlive(candidate) ? candidate : undefined;
		if ((!child && adoptedPid === undefined)
			|| (expectedPid !== undefined && (child?.pid ?? adoptedPid) !== expectedPid)) {
			return false;
		}
		if (adoptedPid !== undefined && !this._mayStopHostForUpdate(adoptedPid)) {
			throw new Error(localize('updateHostShared', "stop-failed: Host 被其他实例共享，请关闭其他实例后重试"));
		}
		this._appendLog('releaseHost: 结束 dsh Host（释放 native 模块的文件锁，供升级安装替换文件）');
		const previousStatus = this._status;
		this._setStatus({ ...previousStatus, state: 'stopping', bridge: 'none' });
		await this._killChild();
		if (adoptedPid !== undefined) {
			await this._killPidTree(adoptedPid);
			const deadline = Date.now() + 3_000;
			while (pidAlive(adoptedPid) && Date.now() < deadline) {
				await new Promise(resolve => setTimeout(resolve, 100));
			}
		}
		const childAlive = !!child?.pid && pidAlive(child.pid);
		const adoptedStillAlive = adoptedPid !== undefined && pidAlive(adoptedPid);
		if (childAlive || adoptedStillAlive) {
			if (childAlive) { this._child = child; }
			if (expectedPid !== undefined && previousStatus.state === 'running' && this._connection) {
				this._setStatus(this.bridge ? previousStatus : { ...previousStatus, bridge: 'fallback' });
			} else {
				this._setStatus({ ...this._status, state: 'error', error: 'stop-failed: Host 未退出，已阻止安装' });
			}
			throw new Error('stop-failed: Host 未退出，已阻止安装');
		}
		this._runDisposables.clear();
		this._child = undefined;
		this._connection = undefined;
		this._bridge?.dispose();
		this._bridge = undefined;
		this._reused = false;
		this._setStatus({ ...this._status, state: 'stopped', bridge: 'none', pid: undefined });
		return expectedPid !== undefined;
	}

	/** 结束不是本进程子进程的 Host（接管来的常驻进程没有 ChildProcess 句柄）。 */
	private _killPidTree(pid: number): Promise<void> {
		return new Promise(resolve => {
			if (isWindows) {
				execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
				return;
			}
			try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
			resolve();
		});
	}

	private async _ensurePlugin(name: string, dir: string | undefined, node: IResolvedNode, dsh: IResolvedDsh, profile: string, env: NodeJS.ProcessEnv, label: string, skipUpgrade = false): Promise<string | undefined> {
		const installed = this._readPkgVersion(join(this._profileDir(profile, env), 'node_modules', ...name.split('/'), 'package.json'));
		const bundled = dir ? this._readPkgVersion(join(dir, 'package.json')) : undefined;
		if (!bundled) {
			if (!installed) {
				this._appendLog(`${label} not bundled; skipped (${name})`);
			}
			return installed;
		}
		// 与 `_planPluginInstall` 同一条（缺入口 = 半成品插件）：跳过且不置 `_pluginsStale` ——
		// 否则一个"写了一半的插件"会把常驻 Host 复用永久关掉（2026-10-15 现场，见那边的注释）。
		if (this._readEntryFile(dir!) === undefined) {
			this._appendLog(`⚠ ${label} 随包源码缺入口文件（package.json 的 main 指向的文件不存在）⇒ 跳过安装（修好源码后自动恢复）— ${name}`);
			return installed;
		}
		if (installed === bundled) {
			// 同上：版本相同但**入口内容不同**（坏副本 / 被手改）⇒ 落到下面的安装路径修一次 ✓
			if (this._installedEntryMatches(dir!, join(this._profileDir(profile, env), 'node_modules', ...name.split('/')))) {
				return installed;
			}
			this._appendLog(`${label} 已装副本与随包不一致（版本同为 ${installed}）⇒ 重装 — ${name}`);
		}
		// 迭代期开关（`sessions.dshHarness.skipPluginInstall`）：跳过**升级**，但**不跳过缺失**——
		// 缺包会让 Host 起不来（web-app bundle 缺 ⇒ bridge 永远 pending ⇒ 60 s 后 Host 退出 code 1，
		// 见上面 plugins 清单里的注释）。这里只省掉"仓库 bump 了版本 ⇒ 本次启动先等 pnpm"的代价。
		if (skipUpgrade && installed) {
			this._appendLog(`${label} upgrade skipped (skipPluginInstall): keeping ${installed}, bundled is ${bundled} — ${name}`);
			return installed;
		}
		this._appendLog(`installing ${name}@${bundled} (was ${installed ?? 'absent'})`);
		// ★ **只要真的执行了安装动作**（升级既有 / 补装缺失），任何"此刻已经在跑"的 Host 里就可能有问题：
		//   · 升级 ⇒ 它内存里是**旧代码**，而页面 chunk 由它从磁盘现读（"前端新、后端旧" ✗）；
		//   · 补装缺失 ⇒ 它启动时那个包还不存在 ⇒ 该 entry `failed to import`、并**在本进程内永久**不可用 ✗✗
		//     （2026-10-12 白屏现场：`vssaros-kb / vssaros-skills: failed to import`）。
		//   ⇒ 置标记：下一次 `start()` **不接管**旧进程，另起一个读磁盘当前代码的 Host ✓（见 `_pluginsStale`）。
		//   `installed === bundled` 的 no-op 在上面就 return 了 ⇒ 不会因为"检查了一下"而误置 ✓。
		//
		// ⚠ 2026-10-13 实测修正（这条差点让整个修复白做）：我最初把标记写在 `_installFromDir` 那条路上
		//   （它的日志文案是 `${label} install: …`），而**启动时的伴生插件安装走的是本函数**
		//   （日志文案 `installing … (was …)` —— 与运行日志逐字一致 ✓）⇒ 标记**从没被设上**，
		//   `reusing the Host started by pid 95100` 照旧发生 ✗✗（该实例里连一条"已运行的 Host 内存里是旧代码"
		//   都没有 ⇒ 一眼可辨）。教训：这类标记必须挂在**真正的 choke point**（实际执行安装的那一行）上，
		//   而不是"看起来像安装"的那个函数 ✓。
		this._pluginsStale = true;
		const staged = await this._stagePlugin(name, dir!, bundled, this._profileDir(profile, env), this._entryFingerprint(dir!));
		const out = await this._runDsh(node, buildPluginAddArgs(dsh.bin, profile, toFileSpec(staged)), env, 120_000);
		const after = this._readPkgVersion(join(this._profileDir(profile, env), 'node_modules', ...name.split('/'), 'package.json'));
		if (after !== bundled) {
			// 400 曾把真正的错误行截掉只剩栈尾（语音 bundle 排查实测）——保留头+尾。
			const clean = redactSecrets(out.trim());
			const kept = clean.length <= 1600 ? clean : `${clean.slice(0, 800)}\n…（中间省略）…\n${clean.slice(-800)}`;
			this._appendLog(`${label} install failed; continuing without it: ${kept}`);
			return installed;
		}
		return after;
	}

	/** running 后发布 starting 阶段暂存的结果；返回是否已经发布。 */
	private _flushPendingMuxReady(generation: number): boolean {
		const pending = this._muxProbePending;
		if (!pending || pending.generation !== generation) {
			return false;
		}
		this._publishMuxReady({ ...pending, afterReadyMs: 0 });
		return true;
	}

	/**
	 * 发布 mux 就绪：starting 期间提前探到的结果会先暂存，running 后才允许置位/广播，
	 * 避免 `_setStatus` 把 starting 的 `muxReady` 抹掉、事件写在 about:blank 上丢失。
	 */
	private _publishMuxReady(result: { readonly generation: number; readonly afterReadyMs: number; readonly probes: number; readonly status: number }): void {
		if (this._muxReadyPublished || result.generation !== this._generation || this._status.state !== 'running') {
			return;
		}
		this._muxReadyPublished = true;
		this._muxReady = true;
		this._setStatus({ ...this._status });
		this._appendLog(`mux route available +${result.afterReadyMs} ms after Host ready（probe #${result.probes}，HTTP ${result.status}）${result.probes === 1 ? ' —— ready 时已可用：页面重连阶梯不是路由未注册导致' : ''}`);
		this._onMuxReady.fire({ afterReadyMs: result.afterReadyMs, probes: result.probes, status: result.status });
	}

	/**
	 * 每 200 ms 探一次 mux 路由，第一次可用就发布 `onMuxReady`。
	 * P0-3：`early=true` 时允许在 starting 阶段并行探测，结果暂存到 `_muxProbePending`；
	 * starting 阶段受启动总预算约束；running 后另有 60 s 路由预算，Host 换代立即放弃。
	 */
	private async _probeMuxAfterReady(origin: string, generation: number, early = false): Promise<void> {
		const t0 = Date.now();
		for (let i = 1; ; i++) {
			const state = this._status.state;
			if (generation !== this._generation || this._muxReadyPublished || (state !== 'running' && !(early && state === 'starting'))) {
				return;
			}
			const deadline = state === 'running' ? (this._readyAt || t0) + 60_000 : t0 + STARTUP_MAX_MS;
			if (Date.now() >= deadline) { break; }
			const status = await probeMuxRouteOnce(origin, Math.max(1, Math.min(1500, deadline - Date.now())));
			if (generation !== this._generation || this._muxReadyPublished || (this._status.state !== 'running' && !(early && this._status.state === 'starting'))) { return; }
			if (status !== undefined) {
				const afterReadyMs = this._readyAt ? Math.max(0, Date.now() - this._readyAt) : 0;
				const result = { generation, afterReadyMs, probes: i, status };
				if (this._status.state !== 'running') {
					this._muxProbePending = result;
					return;
				}
				this._publishMuxReady(result);
				return;
			}
			await new Promise(r => setTimeout(r, 200));
		}
		if (this._status.state === 'running') {
			this._appendLog('mux route still unavailable 60 s after Host ready（页面实时事件只能靠退避重试）');
		}
	}

	private _awaitReady(child: ChildProcess, generation: number, pipe: string | undefined, token: string | undefined, hostLogFile?: string): Promise<IDshHostConnection & { hello?: IBridgeHello; timing?: IDshHostBootTiming }> {
		return new Promise((resolve, reject) => {
			// ★ 启动分段计时（2026-10-15 "首启慢"排查）：`ready in X ms` 是总账，看不出慢在
			//   "spawn 到 Host 第一行输出"（node 引导 + dsh 核心 + cordis 装配，冷机器上实测 5.7s）
			//   还是"首行到 ready"（其余插件 apply + web server 起来）。两段分开记 ✓。
			//   ⚠ keepAlive 模式下首行经 400ms 文件轮询读到 ⇒ 有 ≤400ms 量化误差，看趋势别看绝对值。
			const tSpawn = Date.now();
			let firstOutputAt = 0;
			let output = '';
			let urlFromLog: IDshHostConnection | undefined;
			let settled = false;
			let earlyAuthKey: string | undefined;
			/**
			 * ★ 2026-11-24：最早可下发的 `{origin, authUrl}` 不是 stdout 的 `dsh web:` 行，
			 *   而是控制桥 `client.register` 返回的 hello（实测 URL 行反而比 ready 晚约 10s）。
			 *   URL 行与 bridge hello 谁先到都由这里统一 fire，按 origin|authUrl 去重，
			 *   避免 later URL 行重复重挂 auth 定时器 / 触发二次导航。
			 */
			const fireEarlyAuth = (conn: IDshHostConnection) => {
				const key = `${conn.origin}|${conn.authUrl}`;
				if (earlyAuthKey === key) {
					return;
				}
				earlyAuthKey = key;
				this._onEarlyAuth.fire({ origin: conn.origin, authUrl: conn.authUrl, startupId: dshStartupId(generation) });
				if (!this._muxProbeStarted) {
					this._muxProbeStarted = true;
					void this._probeMuxAfterReady(conn.origin, generation, true);
				}
			};
			let graceTimer: ReturnType<typeof setTimeout> | undefined;
			let filePoll: ReturnType<typeof setInterval> | undefined;
			let readLogTail: (() => Promise<void>) | undefined;
			/**
			 * ★ 2026-10-29：keepAlive 模式下 ready 之后**继续**读 Host 日志（降频到 2s）。
			 *
			 * 原来 ready 时 `clearInterval(filePoll)` 就再也不读了 ⇒ ready 之后的 Host 输出
			 * 既不进 harness 日志、也不进 IDE main.log（管道模式没有这个问题：data 监听一直挂着）。
			 * 真实代价：lazy 注册的补齐发生在 ready 之后，日志里看不到 ⇒ 我据此误判"补齐从不执行"，
			 * 白修了三轮（直接读 `dsh-run/host-*.log` 才发现它一直正常）。
			 * 停止条件：Host 退出、或这次 run 被清理（stop / 意外退出都会 `_runDisposables.clear()`）。
			 */
			const startPostReadyTail = () => {
				const tail = readLogTail;
				if (!tail) {
					return;
				}
				const timer = setInterval(() => {
					if (generation !== this._generation || child.exitCode !== null) {
						clearInterval(timer);
						return;
					}
					void tail();
				}, POST_READY_LOG_POLL_MS);
				child.once('exit', () => { clearInterval(timer); void tail(); });
				this._runDisposables.add(toDisposable(() => clearInterval(timer)));
			};
			let staleWatch: ReturnType<typeof setInterval> | undefined;
			const finish = (fn: () => void, ok = false) => {
				if (!settled) {
					settled = true;
					deadline.dispose();
					this._startupDeadline = undefined;
					clearTimeout(graceTimer);
					clearInterval(staleWatch);
					if (filePoll) {
						clearInterval(filePoll);
					}
					if (ok) {
						startPostReadyTail();
					}
					fn();
				}
			};
			this._lastBridgeError = undefined;
			const deadline: IStartupDeadline = createStartupDeadline({
				quietMs: STARTUP_TIMEOUT_MS,
				maxMs: STARTUP_MAX_MS,
				onExpire: (reason, detail) => finish(() => reject(new Error(startupExpiryMessage({
					reason,
					quietMs: STARTUP_TIMEOUT_MS,
					maxMs: STARTUP_MAX_MS,
					lastLine: redactSecrets(this._log[this._log.length - 1] ?? '(无输出)'),
					// 桥连接失败过 ⇒ 把它一并报出来（文案与口径都在 `startupExpiryMessage` 里，有单测）。
					...(this._lastBridgeError ? { bridgeError: redactSecrets(this._lastBridgeError) } : {}),
					// 有插件没装上 ⇒ 同样报出来（这是"启动失败"最常见的真因之一）。
					...(this._startupPluginProblems.length ? { pluginProblems: this._startupPluginProblems.map(redactSecrets) } : {}),
				})))),
			});
			this._startupDeadline = deadline;
			// ★★ 2026-11-06：这次启动被 stop / restart 换代了 ⇒ 立刻收尾（`_doStop` 正等着它，随后杀掉 `this._child`），
			//   不再等 URL 行 + 桥握手宽限（真机白等 17 s，见 spawn 前那条 `_throwIfStale` 的注释）。
			staleWatch = setInterval(() => {
				if (generation !== this._generation) {
					finish(() => reject(new Error('superseded by a newer start/stop')));
				}
			}, STALE_START_POLL_MS);

			const withTiming = <T extends object>(v: T): T & { timing: IDshHostBootTiming } => ({
				...v,
				timing: firstOutputAt ? { spawnToFirstOutputMs: firstOutputAt - tSpawn, firstOutputToReadyMs: Date.now() - firstOutputAt } : {},
			});
			const onData = (chunk: Buffer) => {
				const text = chunk.toString();
				for (const line of text.split(/\r?\n/)) {
					if (line.trim()) {
						if (!firstOutputAt) {
							firstOutputAt = Date.now();
						}
						const safe = redactSecrets(line);
						this._appendLog(safe);
						// ★★ 2026-10-19（用户要求：dsh 的日志也要写到 IDE 侧，方便一处定位）：
						//   Host 的输出此前**只**落在 `<runDir>/host-<id>.log`（keepAlive 模式下 stdout 直连文件，
						//   根本不走管道）⇒ 排查时要在 IDE 日志和 dsh-run 之间两头翻 ✗。
						//   这里把**同一行**（已脱敏）镜像进 IDE 日志，带 `[dsh-host]` 前缀便于过滤 ✓。
						//   ⚠ 两种模式都经过 `onData`（keepAlive 是每 400ms 轮询文件增量、否则是 pipe）⇒ 只改这一处即全覆盖 ✓。
						//   ⚠ 必须复用脱敏后的文本：Host 的启动日志里可能带一次性 token（`parseAuthUrl` 就是在找它）。
						this._opts.log(`[dsh-host] ${safe}`);
					}
				}
				if (urlFromLog || settled) {
					return;
				}
				output = (output + text).slice(-64 * 1024);
				const parsed = parseAuthUrl(output);
				if (parsed) {
					urlFromLog = parsed;
					// URL 行先到时同样立即下发连接；bridge hello 后到会由 fireEarlyAuth 去重。
					fireEarlyAuth(parsed);
					if (!pipe) {
						finish(() => resolve(withTiming(parsed)), true);
					} else {
						graceTimer = setTimeout(() => finish(() => {
							this._appendLog('bridge handshake did not complete; using URL-line fallback');
							resolve(withTiming(parsed));
						}, true), BRIDGE_GRACE_MS);
					}
				}
			};
			if (hostLogFile) {
				// keepAlive 模式：宿主输出在日志文件里（管道会随 IDE 退出破裂、EPIPE 杀 Host——实测）。
				// 轮询增量读文件，走与管道同一套解析。ready 前 400ms 一次；ready 后降到 2s（见 startPostReadyTail）。
				let offset = 0;
				let reading = false;   // 防重入：上一轮还没读完就不开新一轮（否则同一段会读两遍）
				readLogTail = async () => {
					if (reading) {
						return;
					}
					reading = true;
					try {
						const stat = await fsp.stat(hostLogFile);
						if (stat.size > offset) {
							const fh = await fsp.open(hostLogFile, 'r');
							try {
								const len = Math.min(stat.size - offset, 256 * 1024);
								const buf = Buffer.alloc(len);
								await fh.read(buf, 0, len, offset);
								offset += len;
								onData(buf);
							} finally {
								await fh.close();
							}
						}
					} catch { /* 文件暂不可读，下一轮再来 */ } finally {
						reading = false;
					}
				};
				const tail = readLogTail;
				filePoll = setInterval(() => { void tail(); }, 400);
			} else {
				child.stdout?.on('data', onData);
				child.stderr?.on('data', onData);
			}
			child.once('exit', code => finish(() => reject(new Error(`Host 启动期间退出（code ${code}）：${redactSecrets(hostFailureDetail(this._log))}`))));
			child.once('error', err => finish(() => reject(err)));

			if (pipe && token) {
				connectStartupBridge({
					connect: (timeoutMs, cancelled) => DshBridgeClient.connect(pipe, timeoutMs, cancelled, this._opts.log),
					params: { token, instanceId: this._opts.instanceId, ownerRecord: this._ownershipFile },
					timeoutMs: STARTUP_MAX_MS,
					isCancelled: () => settled || generation !== this._generation || child.exitCode !== null,
					log: line => this._appendLog(line),
				}).then(({ bridge, hello }) => {
					try {
						if (settled) {
							bridge.dispose();
							return;
						}
						this._bridge = bridge;
						// ★ 比 `_awaitReady` resolve / running / `dsh web:` stdout 行都早：
						//   hello 已带完整 authUrl，立刻让视图层加载页面，与后续插件 apply 并行。
						fireEarlyAuth({ origin: hello.host.origin, authUrl: hello.host.authUrl });
						this._registerReverseHandler(bridge);
						this._runDisposables.add(bridge.onDidClose(() => {
							if (this._bridge === bridge && this._status.state === 'running') {
								this._appendLog('bridge closed');
								this._setStatus({ ...this._status, bridge: 'fallback' });
							}
						}));
						finish(() => resolve(withTiming({ origin: hello.host.origin, authUrl: hello.host.authUrl, hello })), true);
					} catch (e) {
						bridge.dispose();
						this._appendLog(`bridge register failed: ${String((e as Error)?.message ?? e)}`);
					}
				}, e => {
					if (!settled) {
						this._lastBridgeError = String((e as Error)?.message ?? e);
						this._appendLog(`bridge connect failed: ${this._lastBridgeError}`);
					}
				});
			}
		});
	}

	private _onUnexpectedExit(generation: number, code: number | null, signal: NodeJS.Signals | null): void {
		if (generation !== this._generation || this._status.state !== 'running') {
			return;
		}
		this._appendLog(`Host exited unexpectedly (code ${code}, signal ${signal})`);
		const ownedPid = this._leaseOwnedPid;
		this._leaseOwnedPid = undefined;
		if (ownedPid !== undefined) {
			void this._leaseStore?.removeIfOurs(ownedPid);
		}
		this._runDisposables.clear();
		this._bridge?.dispose();
		this._bridge = undefined;
		this._child = undefined;
		this._connection = undefined;
		void this._cleanupRunFiles();
		this._setStatus({ state: 'error', bridge: 'none', profile: this._status.profile, dshHome: this._status.dshHome, error: `Host 意外退出（code ${code}）` });
	}

	// ─── 停止 ────────────────────────────────────────────────────────────────

	private async _doStop(): Promise<void> {
		this._generation++;
		await this._starting?.catch(() => undefined);
		if (this._status.state === 'stopped') {
			return;
		}
		this._setStatus({ ...this._status, state: 'stopping' });
		this._runDisposables.clear();
		this._bridge?.dispose();
		this._bridge = undefined;
		this._connection = undefined;
		await this._killChild();
		// 只有拥有者才撤租约；复用者停下不影响别人的 Host。
		const ownedPid = this._leaseOwnedPid;
		this._leaseOwnedPid = undefined;
		this._reused = false;
		this._requestedOptions = undefined;
		if (ownedPid !== undefined) {
			await this._leaseStore?.removeIfOurs(ownedPid);
		}
		await this._cleanupRunFiles();
		this._appendLog('stopped');
		this._setStatus({ state: 'stopped', bridge: 'none', profile: this._status.profile, dshHome: this._status.dshHome });
	}

	/** Windows 上 TerminateProcess 不会带走 Host 的子进程（终端、MCP 服务），因此按进程树结束。 */
	private _killChild(): Promise<void> {
		const child = this._child;
		this._child = undefined;
		if (!child || child.exitCode !== null || child.pid === undefined) {
			return Promise.resolve();
		}
		return new Promise(resolve => {
			const done = () => {
				clearTimeout(hard);
				resolve();
			};
			child.once('exit', done);
			const hard = setTimeout(() => {
				if (child.exitCode === null) {
					try {
						child.kill('SIGKILL');
					} catch { /* already gone */ }
				}
				resolve();
			}, 5_000);
			if (isWindows) {
				execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => { /* exit event resolves */ });
			} else {
				child.kill('SIGTERM');
			}
		});
	}

	private async _cleanupRunFiles(): Promise<void> {
		// P2：后台记账可能仍在写 owner / overlay 文件；删文件前必须等它结束。
		const bookkeeping = this._postReadyBookkeeping;
		this._postReadyBookkeeping = undefined;
		await bookkeeping?.catch(() => undefined);
		const files = [this._overlayFile, this._kanbanOverlayFile, this._codebaseOverlayFile, this._mcpOverlayFile, this._skillsOverlayFile, this._agentsOverlayFile, this._dataRootOverlayFile, this._sandboxOverlayFile, this._ownershipFile];
		this._ownershipFile = undefined;
		this._overlayFile = undefined;
		this._kanbanOverlayFile = undefined;
		this._codebaseOverlayFile = undefined;
		this._mcpOverlayFile = undefined;
		this._skillsOverlayFile = undefined;
		this._agentsOverlayFile = undefined;
		this._dataRootOverlayFile = undefined;
		this._sandboxOverlayFile = undefined;
		for (const f of files) {
			if (f) {
				await fsp.rm(f, { force: true }).catch(() => undefined);
			}
		}
	}

	/**
	 * 读 VsSaros 的 MCP 配置（`~/.vssaros/mcp.json`）→ 渲染成 `--patch` 覆盖层。
	 * 文件不存在＝没有 MCP（不是错误，静默返回）；解析不了的服务器**逐条记日志**——跳过原因必须可见，
	 * 否则现象是"某个 MCP 服务器莫名没挂上"，最难查。
	 */
	/**
	 * 把**内置 agent** 从代码真源生成成一份 md 副本，供 dsh 的 agents 模块扫描（返回目录绝对路径）。
	 *
	 * ★ 为什么必须"复制/生成一份文件"：dsh Host 是**独立进程**，读不到产品源码 ⇒ 要让 Host 列出
	 *   内置 agent，只能把内容**交付**出去。首选是**原样复制**真源目录
	 *   （`resources/.agents/agents/<id>/.agent.md` —— 真源是文件，见 `builtinAgentSingleSource.test.ts`）；
	 *   真源拿不到时才回退"用代码镜像序列化"（那份必须与真源一致，由一致性用例守着 ✓）。
	 *   这与 skills 把 `resources/.agents/skills` 的绝对路径交给 Host（`bundledSkillDir`）
	 *   是同一类道理：**产品侧的东西，用绝对路径交付给读不到源码的进程**。
	 *
	 * ⚠ 真源只有一个（`common/builtinAgents.ts`）—— 这里是**产物交付**，不是第二个真源；
	 *   放在 runDir ⇒ 与覆盖层同生命周期（Host 停止时一并清理 ⇒ 不会留下陈旧副本 ✗）。
	 * ⚠ 失败**不致命**：拿不到内置 agent 只是"列表少一档" ⇒ 吞错并返回 undefined，不挡启动。
	 */
	private async _writeBuiltinAgentsDir(srcDir?: string): Promise<string | undefined> {
		try {
			const dir = join(this._opts.runDir, 'agents-builtin');
			await fsp.mkdir(dir, { recursive: true });
			let written = 0;
			// ① 首选：**从真源目录原样复制** ⇒ 交付副本与 `resources/.agents/agents/` **逐字节相同** ✓
			//    （不会因为"代码镜像没同步"而把旧内容喂给 dsh ✗ —— 那正是这次要堵的洞）。
			if (srcDir) {
				for (const e of await fsp.readdir(srcDir, { withFileTypes: true })) {
					if (!e.isDirectory()) { continue; }
					const file = join(srcDir, e.name, '.agent.md');
					if (!existsSync(file)) { continue; }
					await fsp.mkdir(join(dir, e.name), { recursive: true });
					await fsp.copyFile(file, join(dir, e.name, '.agent.md'));
					written++;
				}
			}
			// ② 回退：真源目录拿不到 ⇒ 用代码里的镜像生成（它必须与真源一致，由
			//    `builtinAgentSingleSource.test.ts` 的一致性用例守着 ✓）。
			if (written === 0) {
				for (const agent of getBuiltinAgents()) {
					if (!agent.id) { continue; }
					await fsp.mkdir(join(dir, agent.id), { recursive: true });
					await fsp.writeFile(join(dir, agent.id, '.agent.md'), buildAgentMd(agent), { mode: 0o600 });
					written++;
				}
			}
			if (written === 0) { return undefined; }
			this._appendLog(`agents overlay: builtin dir with ${written} agent(s) → ${dir}`);
			return dir;
		} catch (e) {
			this._appendLog(`agents overlay: builtin dir unavailable（${String((e as Error)?.message ?? e)}）— 只列自定义 agent`);
			return undefined;
		}
	}

	private async _writeMcpOverlay(configPath: string, profileManifest: string): Promise<{ file: string; text: string } | undefined> {
		// ★ 2026-11-10：运行时挂载开关打开时，MCP 行由 `vssaros-mcp` 插件在运行时挂/卸
		// （P3-110 官方 boot 真组合树 9/9 验证：ctx.plugin → fiber.await → dispose → 可重挂）。
		// 插件侧读同一个环境变量，所以这里必须让路，否则同一 serverName 挂两遍（去重表会直接抛错）。
		// `VSSAROS_MCP_RUNTIME_MOUNT=0` 可回退到下面的旧覆盖层行为（逐字不变）。
		// 早返回不删任何渲染器/返回语句 ⇒ 静态形状守卫不受影响。
		if (isMcpRuntimeMountEnabled()) {
			this._appendLog('mcp rows are mounted by the plugin at runtime (VSSAROS_MCP_RUNTIME_MOUNT=0 to fall back) → skipping the shell overlay');
			return undefined;
		}
		// ★ 2026-10-12：MCP 的"配置 → 组合行"已归 dsh 侧（`dsh-plugins/vssaros-mcp/bin/sync-rows.mjs`，
		// 用官方 `dsh plugin add` 登记成 profile 的一个 bundle 层）。**登记过就必须让路** —— 两条路不能并存：
		// `insert` 不是"同 id 后层胜出"，实测同时开会把同一台服务器挂两遍（p3-25），而 dsh 侧 serverName
		// 重复会让后到者加载失败 ✗。这里读不到/畸形都当"未登记"（退回旧行为，不制造新故障 ✓）。
		if (await this._isMcpRowsOwnedByDsh(profileManifest)) {
			this._appendLog('mcp rows are owned by the dsh side (@vssaros/dsh-mcp-rows registered) → skipping the shell overlay');
			return undefined;
		}
		let text: string;
		try {
			text = await fsp.readFile(configPath, 'utf8');
		} catch (e) {
			if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
				this._appendLog(`mcp config unreadable (${configPath}): ${String((e as Error)?.message ?? e)}`);
			}
			return undefined;
		}
		const { servers, skipped } = parseMcpServers(text);
		for (const entry of skipped) {
			this._appendLog(`mcp server skipped (${entry.name}): ${entry.reason}`);
		}
		const id = randomBytes(6).toString('hex');
		await fsp.mkdir(this._opts.runDir, { recursive: true });
		this._mcpOverlayFile = join(this._opts.runDir, `mcp-${id}.yml`);
		const mcpText = renderMcpOverlay(servers);
		await fsp.writeFile(this._mcpOverlayFile, mcpText, { mode: 0o600 });
		this._appendLog(`mcp overlay: ${servers.length} server(s)${skipped.length ? `, ${skipped.length} skipped` : ''}`);
		// 2026-11-02：把文本一并交回 ⇒ 主流程把它并进**一个** `--patch` 文件（见 writeOverlay 附近注释）。
		return { file: this._mcpOverlayFile, text: mcpText };
	}

	/**
	 * profile 是否已经把 MCP 行**交给 dsh 侧**（登记了 `@vssaros/dsh-mcp-rows`）。
	 *
	 * 读不动 / 字段畸形一律返回 false ⇒ 退回旧覆盖层行为（与今天一致）。**绝不在这个判定上抛错**：
	 * 它只是"让路"的优化，不是启动的前置条件，抛出去会把"Host 起不来"和"MCP 配置怪"两件事混在一起 ✗。
	 */
	private async _isMcpRowsOwnedByDsh(profileManifest: string): Promise<boolean> {
		try {
			return isDshRowsBundleRegistered(JSON.parse(await fsp.readFile(profileManifest, 'utf8')));
		} catch {
			return false;
		}
	}

	/**
	 * 官方「Preview Notice」弹窗当前所需的确认版本（`dsh-client-ui-settings-models` 里的
	 * `WELCOME_NOTICE_VERSION` 常量，dsh 升级换文案时自动跟随）。读不到返回 undefined ——
	 * 覆盖层不写那一行，退回官方"弹一次、用户点 Continue"的行为（宁可弹窗也不写坏配置）。
	 * 命中后按运行时目录缓存（同一进程内多次启动不重复读盘）。
	 *
	 * ★ 2026-11-23（用户报首启弹「预览版说明」）：旧实现只读 `lib/client.js` 且只认**双引号**，
	 *   而官方把常量打包成**反引号**模板字符串（`src/onboarding-copy.ts` 是单引号、`*.d.ts`
	 *   是双引号）⇒ 恒读不到 ⇒ `ui-settings-general` 覆盖层从未生成 ⇒ 每次首启都弹。
	 *   现在按顺序扫三个随包文件，任一存在即可预置确认版本。
	 */
	private _welcomeNoticeVersion(dsh: IResolvedDsh): string | undefined {
		if (this._welcomeNoticeCache?.key === dsh.bin) {
			return this._welcomeNoticeCache.value;
		}
		let value: string | undefined;
		try {
			const pkgDir = resolveSiblingPackage(dsh.bin, '@deepseek-ai/dsh-client-ui-settings-models');
			const candidates = pkgDir ? [
				join(pkgDir, 'lib', 'client.js'),
				join(pkgDir, 'src', 'onboarding-copy.ts'),
				join(pkgDir, 'lib', 'types', 'onboarding-copy.d.ts'),
			] : [];
			for (const file of candidates) {
				if (!existsSync(file)) {
					continue;
				}
				value = parseWelcomeNoticeVersion(readFileSync(file, 'utf8'));
				if (value) {
					break;
				}
			}
		} catch {
			value = undefined;
		}
		if (value) {
			this._appendLog(`welcome-notice pre-acknowledged at version ${value}`);
		} else {
			this._appendLog('welcome-notice version not found in the runtime; the official preview notice may show once');
		}
		this._welcomeNoticeCache = { key: dsh.bin, value };
		return value;
	}

	/** 应用退出时同步结束进程树：异步 kill 来不及在进程退出前完成。keepAlive 时保留 Host 与租约。 */
	override dispose(): void {
		this._generation++;
		// 心跳**一定先停** ✗：dispose 之后这条记录要么被删（非常驻），要么被显式标记"已优雅分离"
		// （常驻）⇒ 让它继续被碰会把"宿主已经退出"这个事实抹掉，看门狗就再也判不出孤儿了 ✗。
		this._stopOwnershipHeartbeat();
		const child = this._child;
		this._child = undefined;
		this._bridge?.dispose();
		if (this._keepAlive && child && child.exitCode === null) {
			// 常驻模式：不杀进程、不撤租约——下个实例经 host.json 探活直接接管；
			// Host 侧由桥插件的空闲 TTL 自退兜底（防孤儿常驻）。
			// ★ 2026-10-16：**优雅分离要明确告诉桥插件"别自退"** ✗ 不说的后果：看门狗会把这次正常
			//   退出当成"宿主崩了"⇒ 分钟内就把**刻意常驻**的 Host 收掉 ⇒ 解法 A 的热启动白做 ✗。
			//   做法与"为什么用 mtime 而不是写字段"见 `_markOwnershipDetachedSync` ✓。
			this._markOwnershipDetachedSync();
			this._appendLog(`keepAlive: Host pid ${child.pid} keeps running after IDE exit (idle TTL applies)`);
			this._leaseStore?.releaseStartLockSync();
			super.dispose();
			return;
		}
		if (this._keepAlive) {
			// 接管既有 Host 时 `_child` 为空，但当前实例的拥有者记录同样要标成优雅分离，
			// 否则桥看门狗会把"接管者退出"当成宿主崩溃，把下一次启动要复用的 Host 收掉 ✗。
			this._markOwnershipDetachedSync();
			this._appendLog('keepAlive: reused Host keeps running after IDE exit (idle TTL applies)');
			this._leaseStore?.releaseStartLockSync();
			super.dispose();
			return;
		}
		if (child && child.exitCode === null && child.pid !== undefined) {
			try {
				if (isWindows) {
					execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3_000, stdio: 'ignore' });
				} else {
					child.kill('SIGTERM');
				}
			} catch { /* best effort */ }
		} else if (!child && this._reused) {
			// 2026-12-24（用户报「关闭 App 后后台没有一并关闭」）：接管来的 Host 没有 _child，
			//   原来这里什么都不做 => 非 keepAlive 退出时被接管的 Host（及其 MCP / 终端 / cua 子进程树）
			//   继续常驻。现在按 pid 同步结束整棵进程树，但只在没有别的活着的 VsSaros 实例接在它上面时才动手
			//   （与升级释放 Host 同一套拥有者判定 _mayStopHostForUpdate；记录读不了 => 保守不动）。
			const adoptedPid = this._status.pid ?? this._leaseStore?.read()?.pid;
			if (typeof adoptedPid === 'number' && pidAlive(adoptedPid)) {
				if (this._mayStopHostForUpdate(adoptedPid)) {
					try {
						if (isWindows) {
							execFileSync('taskkill', ['/pid', String(adoptedPid), '/T', '/F'], { windowsHide: true, timeout: 3_000, stdio: 'ignore' });
						} else {
							process.kill(adoptedPid, 'SIGTERM');
						}
						this._appendLog('exit: stopped reused Host pid ' + adoptedPid + ' (keepAlive off)');
					} catch { /* best effort */ }
					try { this._leaseStore?.removeIfOursSync(adoptedPid); } catch { /* best effort */ }
				} else {
					this._appendLog('exit: reused Host pid ' + adoptedPid + ' kept (shared with another live VsSaros instance or ownership unreadable)');
				}
			}
			this._reused = false;
		}
		for (const f of [this._overlayFile, this._kanbanOverlayFile, this._codebaseOverlayFile, this._mcpOverlayFile, this._skillsOverlayFile, this._agentsOverlayFile, this._dataRootOverlayFile, this._sandboxOverlayFile]) {
			if (f) {
				try {
					rmSync(f, { force: true });
				} catch { /* best effort */ }
			}
		}
		const ownedPid = this._leaseOwnedPid;
		this._leaseOwnedPid = undefined;
		if (ownedPid !== undefined) {
			this._leaseStore?.removeIfOursSync(ownedPid);
		}
		this._leaseStore?.releaseStartLockSync();
		super.dispose();
	}

	// ─── 工具 ────────────────────────────────────────────────────────────────

	private _profileDir(profile: string, env: NodeJS.ProcessEnv): string {
		const home = env.DSH_HOME?.trim() || join(homedir(), '.dsh');
		return join(home, 'profiles', profile);
	}

	/**
	 * 随包插件在 profile 里的**最新服务端代码文件**（`package.json` 与 `.js/.mjs/.cjs`）及其写入时间。
	 *
	 * 给"能否复用运行中 Host"用（见 `staleHostByPluginFiles`）：只看本次伴生清单里的包，
	 * 跳过嵌套 `node_modules`（`repairProfileDeps` 每次启动都可能补写那里的文件 ⇒ 会造成假"更新"）。
	 *
	 * ⚠ 两条真机得来的口径（2026-11-02）：
	 *   ① **客户端分包不算**（`client.js` / `client.*.js` 与 `exports["./client"]` 入口）：Host 每次请求都从磁盘
	 *      现读它们 ⇒ 它们变了**不代表** Host 内存旧了；而 dev 启动器（`scripts/dsh-plugin-deploy.mjs --changed`）
	 *      **每次启动都会 `utimes` 所有 client 入口**（刷 `?rev` 让浏览器丢缓存）⇒ 算进来就等于 dev 下每次都冷启 ✗。
	 *   ② 时间取 **max(mtime, ctime)**：Windows 的 `copyFileSync` 会**保留源文件 mtime** ⇒ "Host 起之前改、
	 *      起之后才部署"的文件 mtime 看起来比 Host 早 ✗；ctime 才是写进 profile 的那一刻（实测 kanban/store.js：
	 *      mtime 09:09 / ctime 16:33）。
	 * `statSync` 跟随链接 ⇒ 链接到 runtime 的包按目标文件算（runtime 不变就不会误判）。
	 * 扫描失败一律当"没扫到"（undefined）⇒ 回退到原有判定，绝不因为诊断失败而阻止启动。
	 */
	private _newestPluginFile(profileDir: string, names: readonly string[]): { path: string; mtimeMs: number; fingerprint?: string } | undefined {
		let newest: { path: string; mtimeMs: number } | undefined;
		const files: { readonly rel: string; readonly full: string }[] = [];
		const consider = (file: string, rel: string) => {
			try {
				const st = statSync(file);
				const mtimeMs = Math.max(st.mtimeMs, st.ctimeMs);
				if (!newest || mtimeMs > newest.mtimeMs) {
					newest = { path: file, mtimeMs };
				}
				files.push({ rel: rel.replace(/\\/g, '/'), full: file });
			} catch { /* 读不到就跳过 */ }
		};
		const isClientChunk = (fileName: string) => /^client(?:\.[^.]+)*\.(?:m?js|cjs)$/.test(fileName);
		const walk = (dir: string, relDir: string, depth: number, clientEntry: string | undefined) => {
			if (depth > 6) { return; }
			let entries;
			try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
			for (const entry of entries) {
				if (entry.name === 'node_modules' || entry.name.startsWith('.')) { continue; }
				const full = join(dir, entry.name);
				const rel = `${relDir}/${entry.name}`;
				if (entry.isDirectory()) {
					walk(full, rel, depth + 1, clientEntry);
				} else if (entry.name === 'package.json' || (/\.(?:m?js|cjs)$/.test(entry.name) && !isClientChunk(entry.name) && full !== clientEntry)) {
					consider(full, rel);
				}
			}
		};
		for (const name of new Set(names)) {
			if (!name) { continue; }
			const dir = join(profileDir, 'node_modules', ...name.split('/'));
			const manifest = join(dir, 'package.json');
			if (!existsSync(manifest)) { continue; }
			let clientEntry: string | undefined;
			try {
				const client = (JSON.parse(readFileSync(manifest, 'utf8')) as { exports?: Record<string, unknown> }).exports?.['./client'];
				const rel = typeof client === 'string' ? client : (client && typeof client === 'object' ? (client as { default?: unknown }).default : undefined);
				clientEntry = typeof rel === 'string' ? join(dir, rel) : undefined;
			} catch { /* 读不到 exports ⇒ 只按文件名排除 client 分包 */ }
			walk(dir, name, 0, clientEntry);
		}
		if (!newest) {
			return undefined;
		}
		// ★ 内容指纹：dev 部署每次刷新 ctime 但内容未变时，仍允许复用 Host。
		//   只 hash 本次扫描到的服务端文件（已排除 client chunk / 嵌套 node_modules）。
		const hash = createHash('sha1');
		for (const file of files.sort((a, b) => a.rel.localeCompare(b.rel))) {
			try {
				hash.update(file.rel).update('\0').update(readFileSync(file.full)).update('\0');
			} catch { /* 单文件读失败不阻断启动，按可读取的部分算 */ }
		}
		return { ...newest, fingerprint: hash.digest('hex') };
	}

	private _profileManifest(profile: string, env: NodeJS.ProcessEnv): string {
		return join(this._profileDir(profile, env), 'package.json');
	}

	/**
	 * 把随产品分发的插件复制到 `<profile>/.vssaros/plugins/<name>-<version>[-<入口指纹>]/` 再安装：
	 * 1. pnpm 的 `file:` 依赖跨盘符会失败（实测：插件在 G:、`$DSH_HOME` 在 C: 时 ENOENT）；
	 * 2. 直接链接应用安装目录，应用升级后路径变化即断链。按版本分目录，旧版本留给 dsh 的回滚。
	 *
	 * ★ **目录名还要带入口内容指纹**（`fingerprint`，2026-10-14 事故驱动；算法见 `_entryFingerprint`）。
	 *
	 * 只按版本命名会踩一个**静默**坑：**改了插件内容但没 bump 版本**时，spec 路径逐字不变 ⇒ pnpm /
	 * `dsh plugin add` 认为"这个 `file:` 依赖没变化"⇒ **一个字节都不替换**。真机取证（本仓 2026-10-14）：
	 * `node_modules/@vssaros/dsh-bridge/lib/index.js` 的内容停留在两天前那次拷贝（CreationTime 是 10-12，
	 * 而同一批安装的 kb 是本次），而暂存目录、仓库源码都已是新内容 ⇒ 判定阶段**每次启动**都判"已装副本与
	 * 随包不一致 ⇒ 强制重装"、每次重装都**无效**，永久循环：每次启动白花一次 pnpm（实测 8.5 s）、
	 * 还因为 `_pluginsStale` 被置上而**放弃复用常驻 Host**（退回冷启动 ~12 s + 回收旧 Host 1.8 s），
	 * 而跑的始终是那份旧代码 ✗✗。带上指纹后 spec 变了 ⇒ 真的会重装 ✓（这正是"版本 bump"那条路一直有效的原因）。
	 *
	 * 拿不到指纹（读不到入口文件）时退回旧命名：那条路本来就是"读不到 = 不一致"⇒ 最多白装一遍 ✓。
	 */
	private async _stagePlugin(pluginName: string, sourceDir: string, version: string, profileDir: string, fingerprint?: string): Promise<string> {
		const name = pluginName.replace(/^@/, '').replace(/\//g, '-');
		const dest = join(profileDir, '.vssaros', 'plugins', `${name}-${version}${fingerprint ? `-${fingerprint}` : ''}`);
		// ★★ 2026-11-03（真机：别人机器上 F5/启动直接失败，Host 起不来）：
		//   `start failed: EEXIST: mkdir …\.vssaros\plugins\vssaros-dsh-loop-…\docs`
		//   `start failed: ENOTEMPTY: rmdir …\.vssaros\plugins\vssaros-dsh-kb-…\lib`
		//   根因与修法（临时目录 + rename 原子落位）写在 `dshPluginStaging.ts` 的文件头 ——
		//   那里是**并发安全**的唯一实现，本方法只负责拼路径，别再在这里写"先 rm 再 cp" ✗。
		return stagePluginDir({ sourceDir, destDir: dest });
	}

	/** 读 `package.json` 里的一个字符串字段（读不到 / 类型不对 / 空串都算没有）。 */
	private _readPkgField(file: string, field: string): string | undefined {
		try {
			const v = JSON.parse(readFileSync(file, 'utf8'))[field];
			return typeof v === 'string' && v.trim() ? v.trim() : undefined;
		} catch {
			return undefined;
		}
	}

	private _readPkgVersion(file: string): string | undefined {
		return this._readPkgField(file, 'version');
	}

	/**
	 * 已装副本的**入口文件**是否与随包副本逐字一致（安装判据的第二关，2026-10-13 加）。
	 *
	 * 为什么必须有：历来判据是"**版本号相同就跳过安装**"，而"源码修好了却没 bump 版本"时，那条判据会
	 * 放过一份**语法坏**的旧副本 ⇒ Host 侧打 `… : failed to import` ⇒ 该模块 **never started** ⇒
	 * 会话 resume 报 `RemoteError: vssaros-memory (@vssaros/dsh-memory): never started`，
	 * 用户端只看到一句"command directory warmup failed"的弹窗 ✗✗，而且**每次启动都复现**
	 * （版本始终相同 ⇒ 永远不修 ✓）。比对入口内容能把这类"内容变了、版本没变"抓出来 ✓；
	 * 顺带覆盖"已装副本被手改坏" ✓。
	 *
	 * 保守方向：**读不到就算不一致**（缺文件 / 入口名不对 / 权限）⇒ 最多白重装一遍 ✓（可接受），
	 * 反过来的代价是"带着坏插件起 Host"✗（不可接受）。
	 *
	 * ⚠ 2026-10-14 补充：**光有这一关还不够** —— 它只说"不一致 ⇒ 要重装"，而"重装"在**同版本同路径**下
	 * 会被 pnpm 当成 no-op（见 `_stagePlugin`）。所以现在它有三处消费者，且判定/安装/复核共用同一份定义：
	 * ① `_planPluginInstall`（要不要装）② 批量安装后的复核（配置成"版本 + 内容"）③ 启动失败文案的原因列表。
	 */
	private _installedEntryMatches(bundledDir: string, installedDir: string): boolean {
		const want = this._readEntryFile(bundledDir);
		const have = this._readEntryFile(installedDir);
		// 任一侧读不到（缺文件 / 权限 / 入口名不对）都是 `undefined` ⇒ 判"不一致" ⇒ 最多白重装一遍 ✓，
		// 而反过来的代价是"带着坏插件起 Host"✗（不可接受）。
		return want !== undefined && want === have;
	}

	/**
	 * 读取入口及其目录内的 JS 模块，按相对路径排序并统一换行与 BOM。
	 * 同版本的 codebuddy.js 等子模块变更也必须触发同步；不扫描依赖、开发工作区和二进制资源。
	 * 任一文件读不到返回 undefined；内容比对与暂存指纹共用这份快照。
	 */
	private _readEntryFile(dir: string): string | undefined {
		const cache = this._bundledEntryCache;
		const isBundledSource = cache !== undefined && !/[\\/]node_modules[\\/]/.test(dir) && !/\.staging-|\.stale-/.test(dir);
		if (isBundledSource && cache.has(dir)) {
			return cache.get(dir);
		}
		try {
			const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
			const main = typeof pkg?.main === 'string' && pkg.main ? pkg.main : join('lib', 'index.js');
			const rel = main.replace(/\\/g, '/').replace(/^\.\//, '');
			const files = new Set<string>([rel]);
			const devWorkspace = existsSync(join(dir, 'dev', 'package.json'));
			const walk = (subdir: string): void => {
				for (const entry of readdirSync(join(dir, subdir), { withFileTypes: true })) {
					if (entry.name === 'node_modules' || entry.name.startsWith('.') || (devWorkspace && subdir === '.' && entry.name === 'dev')) {
						continue;
					}
					const file = subdir === '.' ? entry.name : `${subdir}/${entry.name}`;
					if (entry.isDirectory()) {
						walk(file);
					} else if ((entry.isFile() || entry.isSymbolicLink()) && /\.[cm]?js$/.test(entry.name)) {
						files.add(file);
					}
				}
			};
			walk(dirname(rel));
			const res = JSON.stringify([...files].sort().map(file => [file, normalizeEntryText(readFileSync(join(dir, file), 'utf8'))]));
			if (isBundledSource) {
				cache.set(dir, res);
			}
			return res;
		} catch {
			if (isBundledSource) {
				cache.set(dir, undefined);
			}
			return undefined;
		}
	}

	/**
	 * 入口及 JS 模块快照的短指纹（sha1 前 8 位），与内容比对共用 _readEntryFile。
	 * 子模块内容变化也会改变暂存 spec 路径，避免 pnpm 同版本 no-op；不读取二进制资源。
	 */
	private _entryFingerprint(dir: string): string | undefined {
		const text = this._readEntryFile(dir);
		return text === undefined ? undefined : createHash('sha1').update(text).digest('hex').slice(0, 8);
	}

	/** 插件全目录内容哈希（sha256 hex，P0-3 / P1-1 统一口径，与种子 `computePluginContentHash` 一致；读不到 ⇒ undefined）。 */
	private _pluginContentHash(dir: string): string | undefined {
		try {
			return computePluginContentHash(dir);
		} catch {
			return undefined;
		}
	}

	/** 写入插件来源账本（失败只记日志，绝不阻断启动/安装）。 */
	private _recordBundledPluginSources(
		profileDir: string,
		names: readonly string[],
		source: IDshPluginSourceEntry['source'],
		fallbackVersion?: (name: string) => string | undefined,
	): void {
		try {
			const updates: Record<string, IDshPluginSourceEntry> = {};
			const updatedAt = new Date().toISOString();
			for (const name of names) {
				if (!isBundledRepoPluginName(name)) {
					continue;
				}
				const installedDir = join(profileDir, 'node_modules', ...name.split('/'));
				const version = this._readPkgVersion(join(installedDir, 'package.json')) ?? fallbackVersion?.(name);
				if (!version) {
					continue;
				}
				const contentHash = this._pluginContentHash(installedDir);
				updates[name] = {
					source,
					version,
					...(contentHash ? { contentHash } : {}),
					updatedAt,
				};
			}
			if (Object.keys(updates).length) {
				recordPluginSources(profileDir, updates);
			}
		} catch (e) {
			this._appendLog(`plugin-sources ledger 写入失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
		}
	}

	/** 种子插件清单（`seedDir/package.json` 的 dependencies 中属于随包仓库插件的条目）。 */
	private _seedPluginNames(seedDir: string): string[] {
		try {
			const manifest = JSON.parse(readFileSync(join(seedDir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
			return Object.keys(manifest.dependencies ?? {}).filter(name => isBundledRepoPluginName(name));
		} catch {
			return [];
		}
	}

	/** 从种子同步插件层后，把这批插件来源登记为 bundled-seed（N-1 / N-3：可排除应保留的已装插件）。 */
	private _recordSeedPluginSources(profileDir: string, seedDir: string, exclude?: ReadonlySet<string>): void {
		const names = this._seedPluginNames(seedDir).filter(name => !exclude?.has(name));
		this._recordBundledPluginSources(profileDir, names, 'bundled-seed');
	}

	private _runDshChecked(node: IResolvedNode, args: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<string> {
		return new Promise((resolve, reject) => {
			execFile(node.path, args, { env, timeout, windowsHide: true, cwd: homedir(), maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
				const output = redactSecrets(`${stdout ?? ''}${stderr ?? ''}`);
				if (error) { reject(new Error(`${error.message}\n${output.slice(-1600)}`)); }
				else { resolve(output); }
			});
		});
	}

	private _runDsh(node: IResolvedNode, args: string[], env: NodeJS.ProcessEnv, timeout: number): Promise<string> {
		return new Promise(resolve => {
			execFile(node.path, args, { env, timeout, windowsHide: true, cwd: homedir(), maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
				const out = `${stdout ?? ''}${stderr ?? ''}${err && !stderr ? String(err.message) : ''}`;
				resolve(out);
			});
		});
	}

	/** 启动阶段进度：记日志 + 上报给状态区（首次启动几十秒时用户能看到进展而不是干等）。 */
	private _progress(line: string): void {
		this._appendLog(line);
		this._opts.onProgress?.(line);
	}

	private _appendLog(line: string): void {
		// 启动阶段的**任何**日志都算进展（进度行、Host 自己的输出、桥握手前的记录）——
		// 挂在这一处就够了，不必逐个 emit 点去 touch；总时长上限保证"刷日志的坏进程"仍会被判失败。
		this._startupDeadline?.touch();
		const entry = `${new Date().toISOString().slice(11, 23)} ${line}`;
		this._log.push(entry);
		if (this._log.length > LOG_LIMIT) {
			this._log.splice(0, this._log.length - LOG_LIMIT);
		}
		this._opts.log(line);
		// 落盘一份带时间戳的（内存 `this._log` 有 LOG_LIMIT 上限、且只在会话内；"首次启动太慢"这类排查
		// 需要事后能翻）。⚠ **必须异步**：主进程里的同步写一旦内核 I/O 被挂住就是整个 IDE 假死
		// （`mainProcessSyncWrites` 守卫 / 2026-10-12 三次现场）。用 Promise 链把追加串行化——保序且不阻塞；
		// 写不进**静默丢弃**（日志路径不该影响启动，IO 挂了也不能让 start 挂掉）。
		this._logWriteChain = this._logWriteChain.then(async () => {
			if (!this._harnessLogFile) {
				await fsp.mkdir(this._opts.runDir, { recursive: true });
				this._harnessLogFile = join(this._opts.runDir, `harness-${randomBytes(4).toString('hex')}.log`);
				this._opts.log(`harness log → ${this._harnessLogFile}`);
			}
			await fsp.appendFile(this._harnessLogFile, `${entry}\n`, 'utf8');
		}).catch(() => { /* 写不进就跳过 */ });
	}

	private _setStatus(status: IDshHostStatus): void {
		// `muxReady` 只在 running 时有意义（Host 没了 ⇒ 路由也不可用）。
		this._status = { ...status, muxReady: status.state === 'running' ? this._muxReady : false };
		this._onDidChangeStatus.fire(this._status);
	}
}
