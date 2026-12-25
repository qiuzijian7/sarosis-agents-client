/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * dsh 底座的主进程通道：Host 监管 + 托管运行时 + 视图池。全应用单例（方案第 7.5 节：全应用一个 Host）。
 * 在 `src/vs/code/electron-main/app.ts` 中以 `DSH_HARNESS_CHANNEL` 注册。
 *
 * 启动时机：渲染进程侧**必然**在聊天框随布局挂载时（工作台起来后）才发 Start，而 Host 冷启动要 3–4 s；
 * 两者串起来 = 窗口起来 10 s 后聊天框才可用。因此主进程会在 app ready 后用**上一次的启动选项**抢先起
 * Host（`_eagerPrewarm`，与工作台启动完全并行），渲染进程随后的 Start 若选项相同就直接复用。
 * 首次运行（没有上次选项）与"上次被禁用"时仍退回渲染进程触发。
 */

import { app, BaseWindow, dialog, nativeTheme, net, type BrowserWindow } from 'electron';
import product from '../../../../platform/product/common/product.js';
import { existsSync, promises as fsp, readFileSync } from 'fs';
import { generateUuid } from '../../../../base/common/uuid.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, join } from '../../../../base/common/path.js';
import { normalizePath, removeTrailingPathSeparator } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
// dsh 会话投影解析（纯逻辑 + 单测：`test/common/dshSessionIndex.test.ts`）
import { buildDshSessionList } from '../common/dshSessionIndex.js';
// 静态真源（与插件中心「随包」段、容器聚合表同一份）：用来和"扫目录"的结果对账，
// 缺一个模块就在 supervisor 里响亮报错（2026-10-28：kb / kanban 目录被删空 ⇒ 工作台白屏且无任何报错）。
import { DSH_BUILTIN_MODULES } from '../common/dshModuleContainers.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IAuxiliaryWindowsMainService } from '../../../../platform/auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWindowsMainService, OpenContext } from '../../../../platform/windows/electron-main/windows.js';
import { findWindowOnWorkspaceOrFolder } from '../../../../platform/windows/electron-main/windowsFinder.js';
import { FocusMode } from '../../../../platform/native/common/native.js';
// ★ 2026-10-31：platform 层的「安装更新之前」注册点（platform 不认识 dsh ⇒ 由这里注入"释放 dsh Host"）
import { registerBeforeUpdateInstallHook } from '../../../../platform/update/electron-main/updateInstallHooks.js';
import { toAppUpdateCheckUrl } from '../common/dshAppUpdate.js';
import type { DshDesktopUpdateController } from './dshDesktopUpdateController.js';
import { DshBridgeMethod, DshBridgeReverseMethod, IBridgeBundleInfo, IBridgeBundleToggleArgs, IBridgeCodeBuddyDiscoveryResult, IBridgeCodeBuddyImportResult, IBridgeCodeBuddyStatus, IBridgeCreditRecordArgs, IBridgeCreditRecordResult, IBridgeCreditRouteResult, IBridgeInspectResult, IBridgeInstallArgs, IBridgeInstallCancelArgs, IBridgeInstallCancelResult, IBridgeInstallResult, IBridgeLightAIImportResult, IBridgeLightAIStatus, IBridgePluginChangeResult, IBridgePluginInventory, IBridgePluginRegistries, IBridgePluginRow, IBridgePluginRowToggleArgs, IBridgeProvidersSyncArgs, IBridgeProvidersSyncResult, IBridgeRemoveArgs, IBridgeReverseRequest, IBridgeSessionCancelArgs, IBridgeSessionCancelResult, IBridgeSessionRunArgs, IBridgeSessionRunResult, IBridgeSessionStartArgs, IBridgeSessionStartResult, IBridgeTofStatus, IBridgeTofSyncResult, IBridgeTofTicketResult, IBridgeWorkspace, IBridgeWorkspaceContextArgs, validateBundleInspectArgs, validateBundleInstallArgs, validateBundleRemoveArgs, validateBundleToggleArgs, validateCodeBuddyImportArgs, validateCreditRouteArgs, validateInstallCancelArgs, validateLightAIImportArgs, validatePluginRowToggleArgs, validateProvidersSyncArgs, validateSessionRootSet, validateTofSyncArgs, validateWorkspaceContextArgs } from '../common/dshBridgeProtocol.js';
import { DshCreditProxy, IDshCreditSample } from './dshCreditProxy.js';
import { localPluginDir, toFileSpec } from '../common/dshCli.js';
import { downloadAndVerify, removeDownloaded } from './dshMarketplaceInstaller.js';
// ★ 2026-11-09 单版本模型：`dshCompat.js` 的版本发现/当前版本解析/安装目标选择整套下线。
import { DSH_HARNESS_CHANNEL, DshColorScheme, DshHarnessChannelCommand, DshHarnessChannelEvent, DshHarnessSettings, IDshBootstrapArgs, IDshBundledPluginRow, IDshCreateViewArgs, IDshHostStartOptions, IDshHostStatus, IDshIdeClaimReply, IDshIdeReply, IDshIdeRequest, IDshPluginActivationSnapshot, IDshPluginInfo, IDshPluginRowSetResult, IDshPluginSetResult, IDshViewBounds, sameStartOptions, surfaceTakesRoute } from '../common/dshHarness.js';
import { isDshDesktopMenuCommand } from '../common/dshDesktopMenu.js';
import { DSH_DESKTOP_SPLIT_LIMIT } from '../common/dshHarness.js';
import { safeModeDisablePlan, validateSafeModeBackup } from '../common/dshSafeMode.js';
import { colorSchemeForPreference, parseThemePreference } from '../common/dshThemePreference.js';
import { IdeRequestClaims } from '../common/dshIdeClaims.js';
import { IIdeTargetPick, pickIdeTargetWindow } from '../common/dshIdeTargeting.js';
import { readCapabilityDeclarations } from '../common/dshIdeAuthorization.js';
import { validateAuthOption, validateInsertReference, validateUpgradeState, validateWorkspaceOptions, validateWorktreeOptions } from '../common/dshPageBridgeProtocol.js';
import { isDshChatSessionId } from '../common/dshChatSession.js';
import { validatePluginRoute } from '../common/dshPluginPage.js';
import { isBundleDisableForbidden, isBundleEnabled } from '../common/dshPluginActivation.js';
import { ideWindowGuardAction, validateSetIdeWindowHiddenArgs } from '../common/dshIdeWindowGuard.js';
// ★ 2026-10-24（用户口径：app 开关三条规则）—— 关窗收场的判据只在这一处，主进程两个关窗路径都调它
import { decideDesktopWindowClose, decideIdeWindowClose } from '../common/dshAppLifecycle.js';
import { listBundledPlugins, mergeBundledWithInstalled } from './dshBundledPlugins.js';
// 插件级升级（P1/P2）：启动期应用 dsh 插件补丁，并用版本覆盖防止随包旧版本把补丁降级重装。
import { DshPluginPatchManager } from './dshPluginPatchManager.js';
import { effectivePackages, overriddenDirNames, readOverrides, startupPackages, type IDshPluginOverride } from './dshPluginOverrides.js';
import { recordMarketplacePluginInstall } from './dshPluginSourcesStore.js';

/**
 * 请求退出之后，等多久没走完就**强退**（2026-10-27）。
 *
 * 6s 的依据：VS Code 的 joiner 阶段实测 ~110ms（见 `ShutdownDiag`），弹一次确认框也在秒级；
 * 卡住的情况（renderer 不回话 / 扩展宿主不退出）实测要 5 分钟以上才自愈 ⇒ 兜底必须存在，
 * 且不能太长（用户点关闭后盯着一个不动的窗口）。
 */
const QUIT_FORCE_AFTER_MS = 6_000;
// ★ 2026-10-26：IDE → dsh 的**推送**通道（媒体库真源在 dsh 侧，ComfyUI 产出在 IDE 侧）
import { DshHostHttp } from './dshHostHttp.js';
import { hasWorkbenchClient, IVssarosPluginManifest, isBuiltinPluginName, tryParseVssarosManifest } from '../common/vssarosPluginManifest.js';
import { DshPluginActivationStore } from './dshPluginActivationStore.js';
import { DshIdeRequestGate } from './dshIdeRequestGate.js';
import { IDshViewBackgrounds, validateThemeTokens, validateViewBackgrounds } from '../common/dshThemeBridge.js';
// ★ 2026-11-09：升级结果类型 / 远端兼容清单 / 升级闸门随多版本模型一起下线。
import { DshComponentId, DshComponentManager } from './dshComponentManager.js';
import { DshHostSupervisor } from './dshHostSupervisor.js';
import { getActiveDshDesktopWindow } from './dshDesktopWindowMainService.js';
import { FetchLike } from './dshNodeInstaller.js';
import { DshRuntimeError, DshRuntimeManager, IResolvedNode } from './dshRuntimeManager.js';
import { computePluginsFingerprint, DshViewHost } from './dshViewHost.js';
import { DshWorkspaceSync } from './dshWorkspaceSync.js';
import { markMainThreadPhase } from '../../../../code/electron-main/mainThreadBreadcrumb.js';

export interface IDshHarnessChannelOptions {
	readonly userDataPath: string;
	/** 开发版（未打包）：未配置 dshHome 时使用独立目录，避免与安装版争用同一会话（dsh 会话跨进程单写者）。 */
	readonly isBuilt: boolean;
	/** 仅测试使用：覆盖视图 preload 路径。 */
	readonly preloadPath?: string;
	/** 产品版本（`IProductService.version`）：随视图 additionalArguments 下发页面，供 Bots 缓存按构建身份失效。 */
	readonly productVersion?: string;
	/** 仅测试使用：覆盖托管运行时根目录（默认 `<userData>/dsh-runtime`）。 */
	readonly managedRoot?: string;
	/** 仅测试使用：覆盖下载实现（默认 `electron.net.fetch`，走系统代理）。 */
	readonly fetch?: FetchLike;
	/** 更新服务器基址；缺省时只识别随包组件，不自动下载。 */
	readonly updateUrl?: string;
	/** 仅测试使用：关闭首启组件自动安装（默认开启）。 */
	readonly componentAutoInstall?: boolean;
	/** 是否允许需要管理员权限的 Linux 包管理器自动安装；默认 false。 */
	readonly componentAllowElevation?: boolean;
	/** 仅测试使用：覆盖随包兼容清单路径。 */
	readonly compatBundledPath?: string;
	/** 仅测试使用：覆盖**随包插件根**（默认 `<appPath>/dsh-plugins`；`vssaros-bridge` / 模块插件都在这一层）。 */
	readonly bundledPluginsPath?: string;
	/**
	 * **请求应用退出**（2026-10-27）：由 `app.ts` 注入 `ILifecycleMainService.quit`，
	 * 返回值 = 有没有被 veto（`true` = 用户还得先处理弹窗）。
	 *
	 * 为什么必须注入而不是继续"等窗口自己关掉"：见 `_requestAppQuit` 的注释 —— 真机上
	 * 「点关闭按钮 ⇒ 应用不退」正是因为那条路径只会干等一个永不发生的 `closed`。
	 */
	readonly requestQuit?: (willRestart: boolean) => Promise<boolean>;
	readonly isQuitRequested?: () => boolean;
	/**
	 * 「检查更新」（2026-11-24）：desktop-only 壳不加载 workbench ⇒ caption 菜单没有
	 * `IDshHarnessService.getUpgradeState`，只能让主进程代为触发应用更新检查。
	 * 由 `app.ts` 注入原生更新控制器；反馈统一走 dsh 通知卡片，不弹 messagebox。
	 */
	readonly checkForUpdates?: () => Promise<void>;
	readonly desktopUpdates?: Pick<DshDesktopUpdateController, 'snapshot' | 'onDidChange' | 'checkForUpdates' | 'confirmUpdate' | 'restartUpdate' | 'restartAfterStoppingSessions' | 'retry' | 'skip'>;
	/** Native update service feed; preserves the installed user/system/archive target. */
	readonly getAppUpdateFeedUrl?: () => string | undefined;
	/**
	 * 「意见反馈」（2026-12-11）：desktop-only 壳不加载 workbench ⇒ 页面桥命令
	 * `openFeedback` 到不了渲染侧的 `DshPageCommandContribution`（fire 了事件没人订阅，
	 * 但 IPC 仍回 true ⇒ 用户看到「点了没反应」）。由 `app.ts` 注入主进程的反馈窗口能力，
	 * 这里直接处理，绝不依赖 IDE 主窗口。
	 */
	readonly openFeedback?: () => Promise<void>;
}

// ★ 2026-11-09：`readBridgeInfo()`（读伴生插件 peer 范围做「运行时升级预检」）随版本发现下线。

interface IAppUpdatePreparation {
	readonly settled: Promise<void>;
	restoreHost?: () => Promise<IDshHostStatus | undefined>;
	aborting?: Promise<void>;
}

/** 从 registry spec / target 里提取包名（tarball / 路径形态返回 undefined，无法可靠识别）。 */
function marketplacePluginName(value: string | undefined): string | undefined {
	const spec = String(value ?? '').trim();
	if (!spec) { return undefined; }
	if (/^(?:file:|https?:|git:|github:|ssh:|[A-Za-z]:[\\/]|\/|\.)/i.test(spec)) { return undefined; }
	const scoped = /^(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*)(?:@.*)?$/i.exec(spec);
	if (scoped) { return scoped[1]; }
	if (spec.startsWith('@')) { return undefined; }
	const plain = /^([a-z0-9][a-z0-9._-]*)(?:@.*)?$/i.exec(spec);
	return plain?.[1];
}

export class DshHarnessChannel<TContext> extends Disposable implements IServerChannel<TContext> {

	private readonly _runtime: DshRuntimeManager;
	private readonly _supervisor: DshHostSupervisor;
	private readonly _views: DshViewHost;
	private readonly _components: DshComponentManager;
	private readonly _pluginPatches: DshPluginPatchManager;
	/** 已应用的插件补丁（版本覆盖真源）；构造时读一次，启动清单与界面清单都用它。 */
	private _pluginOverrides: readonly IDshPluginOverride[];
	private _pluginPatchStarted = false;
	/** Host 至少成功运行过一次：用来区分「首次冷启动」与「跑着跑着重启/被重拉」。 */
	private _hostWasRunning = false;
	private readonly _pluginActivation: DshPluginActivationStore;
	private readonly _fetch: FetchLike;
	private readonly _onDidChangeStatus = this._register(new Emitter<IDshHostStatus>());
	private readonly _onDidProgress = this._register(new Emitter<string>());
	/** 插件启停变化（方案 6.4 步骤 3/4 的 `plugins.changed` 雏形）。 */
	private readonly _onDidChangePlugins = this._register(new Emitter<void>());
	/** Host 里的插件请求 IDE 能力（已授权）：renderer 执行后经 `ResolveIdeRequest` 交回。 */
	private readonly _onDidIdeRequest = this._register(new Emitter<IDshIdeRequest>());
	/** dsh 侧企业身份变了（Host 反向通知 `tof.changed`；2026-10-22）⇒ 各窗口的 TofAuthService 重读。 */
	private readonly _onDidChangeTof = this._register(new Emitter<void>());
	/** 在途的 IDE 能力请求：id → 等 renderer 回执。 */
	private readonly _idePending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; grace?: ReturnType<typeof setTimeout> }>();
	/**
	 * 谁认领了哪次请求（多窗口下 `OnIdeRequest` 是广播，没有它同一个请求会被执行 N 次）。
	 * 认领在 renderer 执行**之前**，失败者不执行也不回执（详见 `common/dshIdeClaims.ts`）。
	 */
	private readonly _ideClaims = new IdeRequestClaims();
	/**
	 * 定向投递后的"**宽限广播**"窗口（毫秒）：这么久没人认领就退回广播一次。
	 *
	 * 为什么不直接信任定向：`sendWhenReady` 只保证"窗口就绪就发"，不保证那个窗口的
	 * `DshHarnessService` 已经注册了监听（窗口刚开、视图在重建时会漏）⇒ 请求会一直挂到超时。
	 * 宽限广播是纯保险：认领簿保证同一个请求只执行一次，重复投递只会被丢弃。
	 */
	private readonly _ideTargetedGraceMs = 1_500;
	private _ideSeq = 0;
	private _bootstrapping: Promise<IDshHostStatus> | undefined;
	/**
	 * 「真·积分」探针代理（2026-10-11）：把 dsh 路由的 baseURL 改指本地代理，代理转发到真实网关时
	 * 读出 SSE 末块的 `usage.credit` —— dsh 内部（`dsh-llm-pi-ai` 的 `mapUsage` + `TurnTokenUsage`）
	 * 只保留 token 桶，积分在底层就被丢掉了，只能在链路上抓。见 `dshCreditProxy.ts` 文件头。
	 */
	private readonly _creditProxy: DshCreditProxy;
	/**
	 * 主窗口服务（守卫要用：desktop 模式下 IDE 主窗口的 show/focus 事件只有这里看得到 ✓）。
	 */
	private readonly _windowsMainService: IWindowsMainService;
	/**
	 * 「desktop 模式 ⇒ IDE 主窗口不露面」的守卫（2026-10-21）。
	 *
	 * 背景（用户报障："在 desktop 模式下，点击登录，不要显示 ide 模式的窗口"）：desktop 模式把 IDE
	 * 主窗口整个藏起来了；用户在桌面窗口点「登录」⇒ 走 TOF 浏览器流程 ⇒ **窗口层面**的外部动作
	 * （系统把焦点还给本应用的窗口）会把 IDE 主窗口拉到前台（真机日志：桌面窗口 BLUR 后 1.6s
	 * IDE 主窗口 FOCUS ✗）⇒ 只在命令分发处拦**拦不住**（那不是命令）⇒ 只能在这里守着那个窗口 ✓。
	 *
	 * 状态在**主进程**（那边才观察得到窗口事件）；渲染进程用通道命令同步"我们藏起来了"这个事实 ✓。
	 */
	private _ideWindowGuard: { windowId: number; dispose: () => void } | undefined;
	/**
	 * IDE 主窗口是不是**我们**为 desktop 模式藏起来的（2026-10-26）。
	 *
	 * 用途：这条为真时"把桌面窗口提到前台"才是用户想要的（屏幕上只有桌面窗口）；
	 * 用户主动回到 IDE 模式后必须为假 ⇒ 绝不跟他抢焦点 ✗。
	 */
	private _ideHiddenByUs = false;
	/**
	 * 应用是不是**正在退出**（`before-quit` 之后）。
	 *
	 * 用途（2026-10-23 "各关各的"）：关窗拦截只看"还剩几个可见窗口"，但**真退出**时
	 * 必须整体放行，否则关不掉应用 ✗。
	 */
	private _nativeQuitRequested = false;
	private readonly _isQuitRequested: () => boolean;
	/** 注入的"请求应用退出"（`ILifecycleMainService.quit`；见 `IDshHarnessChannelOptions.requestQuit`）。 */
	private readonly _requestQuit: ((willRestart: boolean) => Promise<boolean>) | undefined;
	/** desktop-only caption 菜单的「检查更新」（见 `IDshHarnessChannelOptions.checkForUpdates`）。 */
	private readonly _checkForUpdates: (() => Promise<void>) | undefined;
	/** 「意见反馈」：desktop-only 下由主进程直接开反馈窗口，不依赖 workbench 贡献点。 */
	private readonly _openFeedback: IDshHarnessChannelOptions['openFeedback'];
	private readonly _desktopUpdates: IDshHarnessChannelOptions['desktopUpdates'];
	private _appUpdatePreparation: IAppUpdatePreparation | undefined;
	private readonly _getAppUpdateFeedUrl: (() => string | undefined) | undefined;
	/** 「最后一个界面 ⇒ 退出」这件事**只武装一次**（见 `_requestAppQuit`）。 */
	private _quitRequested = false;
	/** 强退兜底定时器（退出流程没往下走时的最后手段）。 */
	// ⚠ 不用 `NodeJS.Timeout` 标注：CI 全量编译时全局 setTimeout 可能解析到
	//   src/typings/base-common.d.ts 的 `TimeoutHandle`（空接口）⇒ 赋值报 TS2741。
	//   用 ReturnType 跟随实际解析到的签名，两种解析下都成立。
	private _forceQuitTimer: ReturnType<typeof setTimeout> | undefined;
	/** 已经给哪些桌面窗口挂过 `once('closed')`（避免反复关/开 IDE 时重复挂 ⇒ 重复 quit ✓）。 */
	private readonly _desktopCloseWatch = new WeakSet<object>();
	/**
	 * 哪些 IDE 窗口已经做过「启动自动开桌面窗口」（2026-10-27）。
	 * 进程级 ⇒ **渲染进程重载不会清零** ⇒ 重载后不会再开第二扇（见 `ClaimDesktopAutoOpen`）。
	 */
	private readonly _desktopAutoOpened = new Set<number>();
	/**
	 * 「启动自动开桌面窗口」**应用级**只认领一次（2026-10-31）。
	 *
	 * 为什么不能按 windowId 记：真机一次启动被开了**两个 IDE 窗口**（第二次启动请求经单实例
	 * handoff ⇒ `startOpenWindow` 又开一个空窗）⇒ 两个窗口里的 `DshFullWindowContribution`
	 * **各自 claim 成功** ⇒ 各开一扇桌面窗口 ⇒ 用户面前两扇 `VsSaros — Desktop` ✗✗
	 * （`main(8).log`：id=1/2 是 IDE，id=3/4 都是 Desktop）。
	 * ⇒ 谁先来谁赢；`_desktopAutoOpened` 只留作诊断（谁认领过）。
	 */
	private _desktopAutoOpenClaimed = false;

	constructor(
		options: IDshHarnessChannelOptions,
		windowsMainService: IWindowsMainService,
		auxiliaryWindowsMainService: IAuxiliaryWindowsMainService,
		private readonly _logService: ILogService,
	) {
		super();
		this._windowsMainService = windowsMainService;
		this._requestQuit = options.requestQuit;
		this._checkForUpdates = options.checkForUpdates;
		this._desktopUpdates = options.desktopUpdates;
		this._getAppUpdateFeedUrl = options.getAppUpdateFeedUrl;
		this._openFeedback = options.openFeedback;
		// 真退出时放行 IDE 主窗口的 close（否则"只隐藏"会把退出流程卡死 ✗）。
		// `before-quit` 在关闭窗口之前触发 ⇒ 这里置位就够；用 `on`（不是 `once`）因为 quit 可能被取消后重来。
		this._isQuitRequested = options.isQuitRequested ?? (() => this._nativeQuitRequested);
		if (!options.isQuitRequested) {
			app.on('before-quit', () => { this._nativeQuitRequested = true; });
		}
		// 退出流程真的往下走了（VS Code 的 will-quit）⇒ 撤掉强退兜底（见 `_requestAppQuit`）。
		app.on('will-quit', () => { this._cancelForceQuit(); });
		const log = (line: string) => this._logService.info(`[dshHarness] ${line}`);
		this._fetch = options.fetch ?? ((url: string) => net.fetch(url));
		// 插件补丁覆盖表：读不动/不存在 ⇒ 空数组，老客户端行为完全不变。
		this._pluginOverrides = readOverrides(options.userDataPath);
		if (this._pluginOverrides.length) {
			log(`plugin patch overrides: ${this._pluginOverrides.map(o => `${o.name}@${o.version}`).join(', ')}`);
		}
		// bundled 版本 pin：与**打包侧 / strip 自愈 / verify-staging 同源**（dsh-compat.json 的 bundled）。
		// ★ 2026-11-09 单版本模型：它是运行期**唯一**的版本来源，构建期由 check-dsh-release.mjs 校验。
		const bundledPin = (() => {
			try {
				const manifestPath = options.compatBundledPath ?? join(app.getAppPath(), 'dsh-plugins', 'dsh-compat.json');
				if (!existsSync(manifestPath)) {
					return undefined;
				}
				const v = (JSON.parse(readFileSync(manifestPath, 'utf8')) as { bundled?: unknown }).bundled;
				return typeof v === 'string' && v.trim() ? v.trim() : undefined;
			} catch {
				return undefined;
			}
		})();
		/**
		 * 内置运行时根目录（构建期 prepack，见 build/prepack-dsh-runtime.mjs）。
		 *
		 * ★★ 2026-11-09：删掉 managed 多版本后，这是 dsh 的**唯一**来源 ⇒ dev 也必须能找到。
		 *   打包版：`<appPath>/dsh-runtime/<pin>/` ✓
		 *   dev：`app.getAppPath()` = `<repo>/.build/electron/resources/app`，那里**没有** dsh-runtime，
		 *        但构建期产物在**仓库根** `<repo>/dsh-runtime/<pin>/`。旧的 seed 查找已验证从
		 *        `.build/.../dsh-plugins` 逐级向上 3 级可命中仓库根 ⇒ 这里用同一策略。
		 *   判据要严：只有候选目录里**真的有 pin 版本的 bin.js** 才认，避免命中空的 dsh-runtime 壳。
		 *   找不到就留 undefined ⇒ `_requireBundled()` 会给出明确的「安装包不完整」错误，不再悄悄降级。
		 */
		const bundledRuntime = (() => {
			if (!bundledPin) {
				return undefined;
			}
			const tail = ['node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'];
			let dir = app.getAppPath();
			for (let i = 0; i < 6; i++) {
				const candidate = join(dir, 'dsh-runtime');
				if (existsSync(join(candidate, bundledPin, ...tail))) {
					return candidate;
				}
				const parent = dirname(dir);
				if (parent === dir) {
					break;
				}
				dir = parent;
			}
			return undefined;
		})();
		this._runtime = new DshRuntimeManager(options.managedRoot ?? join(options.userDataPath, 'dsh-runtime'), log, bundledRuntime, bundledPin);
		// 随包插件根：`vssaros-bridge` / `vssaros-chat-surface` / **模块插件**都在这一层。
		// 伴生插件的解析与插件中心「随包」段的枚举**必须同源**（否则会出现"列表里有、装的时候找不到"）。
		this._bundledPluginsRoot = options.bundledPluginsPath ?? join(app.getAppPath(), 'dsh-plugins');
		const bundledBridge = join(this._bundledPluginsRoot, 'vssaros-bridge');
		const bundledChatSurface = join(this._bundledPluginsRoot, 'vssaros-chat-surface');
		// 知识库 `@` 引用源（2026-10-14 P1-1，纯客户端）：与 chat-surface 同一条"存在才装"路径 ✓。
		const bundledKbRefs = join(this._bundledPluginsRoot, 'vssaros-kb-refs');
		// Host 侧的 `browser` / `unreal_*` 插件（README 4.69 Step 1）：与上面两个伴生插件**同一条路径规则**
		// （都在随包 `dsh-plugins/` 那一层，由伴生段逐个装 —— 它们没有 `vssaros.module`，不进模块自发现）。
		const bundledBrowser = join(this._bundledPluginsRoot, 'vssaros-browser');
		const bundledUnreal = join(this._bundledPluginsRoot, 'vssaros-unreal');
		// 随包 **vendored 第三方技能包**（archify，MIT）：与上面几个同一条"存在才装"路径 ✓。
		// 它没有 `vssaros.module`（技能 bundle，不是我们的 UI 模块）⇒ 不进模块自发现，也不算进「随包」列表 ✓。
		const bundledArchify = join(this._bundledPluginsRoot, 'vssaros-archify');
		// 随包 vendored 的第三方 `dsh-ego-browser`（2026-11-19 起内置）：与上面几个同一条"存在才装"路径。
		// 它自带 ego-lite 运行时 + Chrome/CDP ⇒ 不再依赖用户另装第三方 app；包名与目录名都是
		// `dsh-ego-browser`（保留上游名），所以这里不能按 `vssaros-*` 前缀拼。
		const bundledEgoBrowser = join(this._bundledPluginsRoot, 'dsh-ego-browser');
		// 随包 vendored 的第三方 `dsh-vision-router`（2026-11-19 起内置）：同一条"存在才装"路径。
		// 与 `vssaros-media` 的 `vision_analyze` 不重名 ⇒ 并存；隐私/依赖口径见该目录 VENDOR.md。
		const bundledVisionRouter = join(this._bundledPluginsRoot, 'dsh-vision-router');
		// 随包 vendored 的第三方 `dsh-better-sidebar`（2026-11-19 起内置）：同一条"存在才装"路径。
		// 它会接管宿主原生右栏 tab / 起始页，冲突面与权限口径见该目录 VENDOR.md。
		const bundledBetterSidebar = join(this._bundledPluginsRoot, 'dsh-better-sidebar');
		// 随包 vendored 的第三方 `dsh-deep-ptc-mode`（2026-11-21 起默认安装）：同一条"存在才装"路径。
		// ⚠ 它只是多一个 Agent 预设，装上不等于启用；与官方 PTC 预设的派生关系见该目录 VENDOR.md。
		const bundledDeepPtcMode = join(this._bundledPluginsRoot, 'dsh-deep-ptc-mode');
		// 随包 vendored 的第三方 `@nanmicoder/dsh-agent-teams`（2026-12-14 起默认安装且默认开启）：
		// 保留上游包名，但目录按本仓约定命名为 `agent-teams-vendored`；provenance 见该目录 VENDOR.md。
		const bundledAgentTeams = join(this._bundledPluginsRoot, 'agent-teams-vendored');
		// work item 内核（2026-10-31）+ 无人值守循环（2026-10-30）：与上面几个同一条"存在才装"路径
		// （都没有 `vssaros.module` ⇒ 不进模块自发现，必须显式登记伴生）。
		// 顺序由 supervisor 的伴生清单决定（workitem 先于 loop）；这里只负责把目录找出来。
		const bundledFolio = join(this._bundledPluginsRoot, 'vssaros-folio');
		const bundledWorkItem = join(this._bundledPluginsRoot, 'vssaros-workitem');
		const bundledLoop = join(this._bundledPluginsRoot, 'vssaros-loop');
		// 共享运行时服务插件（重构 1.3）：所有模块插件的底座（dataRoot/dshHome/pageShell/lock 的唯一真源），
		// 同一条"存在才装"路径；安装顺序上它排在模块插件之前（见 supervisor 的插件清单）。
		const bundledFoundation = join(this._bundledPluginsRoot, 'vssaros-foundation');
		const bundledPluginResources = join(this._bundledPluginsRoot, 'vssaros-plugin-resources');
		// 工作台宿主（2026-10-22）：同一条"存在才装"路径；没有 `vssaros.module` ⇒ 模块自发现不会装它。
		const bundledWorkbenches = join(this._bundledPluginsRoot, 'vssaros-workbenches');
		// 模块插件（agents / skills / mcp / kb / memory / codebase / kanban / workflow / dashboard / ide）：
		// **全部随包自动安装**（2026-10-11 用户要求）。清单**自发现**而不是在这里列名 —— 判据是插件自己的
		// `vssaros.module` 清单（`listBundledPlugins`，与插件中心「随包」段、容器聚合表同一真源）
		// ⇒ 将来新增模块只需把包放进 `dsh-plugins/`，不必再改宿主三处（硬编码清单的漂移不报错 ✗）。
		const bundled = listBundledPlugins(this._bundledPluginsRoot);
		// 插件补丁（P2）：已被补丁覆盖的包**不能**进启动清单。`_ensurePlugin` 在
		// `installed !== bundled` 时会按随包目录的旧版本重装（dshHostSupervisor.ts:3133-3163），
		// 那会把刚装进 profile 的新版本冲掉。传 `dir: undefined` 走同函数 `:3120-3126` 的
		// 「随包没这个包 ⇒ 保留已装版本」分支，正是我们要的语义。
		const patchedNames = new Set(this._pluginOverrides.map(o => o.name));
		const patchedDirs = overriddenDirNames(this._pluginOverrides);
		const bundledDir = (dirName: string, dir: string): string | undefined =>
			patchedDirs.has(dirName) ? undefined : (existsSync(join(dir, 'package.json')) ? dir : undefined);
		const modulePluginDirs = startupPackages(bundled.packages, this._pluginOverrides).map(p => [p.name, p.dir] as const);
		log(`bundled module plugins: ${modulePluginDirs.map(([n]) => n).join(', ') || '(none)'}`);
		// 「非模块插件」是 bridge / chat-surface 被跳过的正常情况，不刷日志；其余（坏 package.json 等）留痕。
		for (const problem of bundled.problems.filter(p => !p.includes('非模块插件'))) {
			log(`bundled plugin scan: ${problem}`);
		}
		this._supervisor = this._register(new DshHostSupervisor({
			runtime: this._runtime,
			runDir: join(options.userDataPath, 'dsh-run'),
			// 全部经 `bundledDir()`：被插件补丁覆盖的目录返回 undefined，避免 `_ensurePlugin` 降级重装。
			bridgePluginDir: bundledDir('vssaros-bridge', bundledBridge),
			foundationPluginDir: bundledDir('vssaros-foundation', bundledFoundation),
			pluginResourcesPluginDir: bundledDir('vssaros-plugin-resources', bundledPluginResources),
			workbenchesPluginDir: bundledDir('vssaros-workbenches', bundledWorkbenches),
			chatSurfacePluginDir: bundledDir('vssaros-chat-surface', bundledChatSurface),
			kbRefsPluginDir: bundledDir('vssaros-kb-refs', bundledKbRefs),
			browserPluginDir: bundledDir('vssaros-browser', bundledBrowser),
			// Office 模板（用户自带 docx）：纯 host 工具插件 ⇒ 必须显式给目录（模块自发现看不到它）。
			// 目录不存在（旧构建 / 干净检出）⇒ 不装；overlay 里那行也会因为 `office` 配置缺席而不渲染，
			// 两侧都不会出现"插入了不存在的包"这种启动失败。
			officeTemplatePluginDir: bundledDir('vssaros-office-template', join(this._bundledPluginsRoot, 'vssaros-office-template')),
			unrealPluginDir: bundledDir('vssaros-unreal', bundledUnreal),
			archifyPluginDir: bundledDir('vssaros-archify', bundledArchify),
			egoBrowserPluginDir: bundledDir('dsh-ego-browser', bundledEgoBrowser),
			visionRouterPluginDir: bundledDir('dsh-vision-router', bundledVisionRouter),
			betterSidebarPluginDir: bundledDir('dsh-better-sidebar', bundledBetterSidebar),
			folioPluginDir: bundledDir('vssaros-folio', bundledFolio),
			deepPtcModePluginDir: bundledDir('dsh-deep-ptc-mode', bundledDeepPtcMode),
			agentTeamsPluginDir: bundledDir('agent-teams-vendored', bundledAgentTeams),
			workItemPluginDir: bundledDir('vssaros-workitem', bundledWorkItem),
			loopPluginDir: bundledDir('vssaros-loop', bundledLoop),
			modulePluginDirs,
			// 静态真源对账（2026-10-28）：扫目录丢掉的模块要让 supervisor **点名报错**，
			// 而不是静静地从安装清单里消失（`planned` 的预留位不算缺失）。
			// 被补丁覆盖的模块已从启动清单摘掉 ⇒ 静态真源对账同步排除，否则 supervisor 会误报「缺模块插件」。
		expectedModulePlugins: DSH_BUILTIN_MODULES.filter(m => m.planned !== true && !patchedNames.has(m.pluginName)).map(m => m.pluginName),
			// ★★ 2026-10-28（最终形态：**userData 按形态分开**，DSH_HOME 统一规则）。
			//
			// 演进过程（三个方案都试过，别改回去）：
			//   ①`isBuilt ? undefined : join(userDataPath,'dsh-home')` —— 打包版**不给** DSH_HOME
			//     ⇒ dsh 回落 `~/.dsh` ⇒ 同名 profile 两份、版本不同（`~/.dsh` 0.2.259 / dev 0.2.269）
			//     ⇒ 旧的一侧启动时"降级重装"（一条命令装 8 个包、跑满 4 分钟超时 + 逐项回退）✗。
			//   ②两种形态共用 `<userData>/dsh-home`：版本只有一个真相 ✓，但**不能同时跑**（抢单实例锁）、
			//     dev 升上去的插件让打包版的新包永远装不进来、dev 脏数据进生产会话 ✗。
			//   ③userData 共用 + DSH_HOME 按形态分（`dsh-home` / `dsh-home-dev`）：插件隔离开了 ✓，
			//     但**仍然不能同时跑** —— 单实例锁由 **userData** 决定，不是 DSH_HOME ✗。
			//   ⇒ 现在：**userData 本身就是两套**（`~/.vssaros` = 打包版、`~/.vssaros-dev` = 开发版，
			//     见 `.vscode/launch.json` 与 `scripts/start-dev-app.mjs`）。
			//     于是 DSH_HOME 回到**一条统一规则** `<userData>/dsh-home` —— 隔离由 userData 承担，
			//     不再需要任何 `-dev` 特例 ✓（这也是 VS Code 自己的做法：`code` / `code-insiders` /
			//     `code-oss-dev` 三份目录，每份里面结构完全相同）。
			defaultDshHome: join(options.userDataPath, 'dsh-home'),
			// 首启后台安装的 Office 组件（<userData>/components/office/current）；
			// 随包 offline 构建仍由 supervisor 的 appRoot 候选兜底。
			componentRoot: join(options.userDataPath, 'components'),
			instanceId: `vssaros-${process.pid}-${generateUuid().slice(0, 8)}`,
			log,
			// 启动阶段进度透传到状态区（profile 初始化/伴生插件 i/n/Host 启动）。
			onProgress: line => this._onDidProgress.fire(line),
			// 反向通道（Host → IDE）的处理器：**在桥客户端创建时**注册（不是等状态变化）——
			// 早先写在下面 `_applyConnection` 里，而桥客户端建好前状态可能已是 running 且之后不再变，
			// 于是处理器被永久跳过：真机 e2e 里客户端回"IDE 侧没有处理 ide.request"（README 4.55）。
			reverseRequestHandler: request => request.method === DshBridgeReverseMethod.CreditRoute
				// 计费代理路由登记（2026-10-22）：主进程**就地**应答 —— 代理本来就在主进程，
				// 不下发渲染进程、也不过 IDE 能力闸（它不驱动 IDE 界面）✓。
				? this._handleCreditRoute(request)
				: request.method === DshBridgeReverseMethod.TofChanged
					// 企业身份变了（2026-10-22）：只是通知（不带票据、不驱动 IDE 界面）⇒ 主进程就地应答并广播 ✓
					? this._handleTofChanged()
					: this._ideGate.handle(request),
		}));
		this._views = this._register(new DshViewHost(windowsMainService, auxiliaryWindowsMainService, _logService, options.preloadPath, {
			productVersion: options.productVersion,
			// H-1：按实际插件内容 + profile 已装副本动态刷新指纹（惰性缓存，插件变更/Host 重启后失效）。
			pluginsFingerprint: () => this._getPluginsFingerprint(),
		}));
		this._register(this._onDidChangePlugins.event(() => { this._pluginsFingerprintDirty = true; }));
		// 可选组件：首启后台下载媒体/Office/Whisper；页面设置菜单通过页面桥读写状态。
		this._components = this._register(new DshComponentManager({
			userDataPath: options.userDataPath,
			updateUrl: options.updateUrl,
			fetch: this._fetch,
			log,
			appPath: app.getAppPath(),
			resourcesPath: (process as unknown as { resourcesPath?: string }).resourcesPath,
			// 开发版不自动下大包；设置页仍可手动安装。安装版首启自动补齐。
			autoInstall: options.isBuilt && options.componentAutoInstall !== false,
			// 官方媒体组件优先 winget/brew/apt；默认不静默提权。
			officialProviders: true,
			allowElevation: options.componentAllowElevation === true || process.env.VSSAROS_ALLOW_ELEVATION === '1',
		}));
		if (options.desktopUpdates) {
			this._views.pushDesktopUpdate(options.desktopUpdates.snapshot);
			this._register(options.desktopUpdates.onDidChange(snapshot => {
				this._views.pushDesktopUpdate(snapshot);
			}));
		}
		this._views.setPageCommandHandler(async command => {
			// ★ desktop-only（B 方案）没有 workbench ⇒ 页面桥命令到不了渲染侧贡献。
			//   「新增一个聊天窗口」由壳页通过 SplitDesktopChat 通道自己加一栏（它才知道 #root 矩形）；
			//   这里只留痕，不改变命令去向。
			// ★★ 2026-12-11（用户报「dev 中点击反馈按钮仍然没有反应」）：`openFeedback` 原先只在
			//   渲染层 `DshPageCommandContribution` 里处理；desktop-only 没有 workbench ⇒ 事件无人订阅，
			//   IPC 仍回 true、页面拿不到任何失败提示 ⇒ 死按钮。这里在主进程直接开窗（不拉起 IDE 主窗口）。
			if (command.method === 'openFeedback') {
				if (!this._openFeedback) { throw new Error('反馈窗口服务不可用'); }
				await this._openFeedback();
				return { handled: true };
			}
			if (command.method === 'openSessionWorkspace') {
				await this._openSessionWorkspace(command.path, command.kind);
				return { handled: true };
			}
			if (command.method === 'pickProjectFolders') {
				const picked = await dialog.showOpenDialog({
					title: '选择源文件夹',
					buttonLabel: '添加',
					properties: ['openDirectory', 'multiSelections'],
				});
				return { handled: true, result: picked.canceled ? [] : picked.filePaths };
			}
			if (command.method === 'desktopUpdateStatus') {
				return { handled: true, result: this._desktopUpdates?.snapshot.presentation ?? { phase: 'error', failure: 'configuration' } };
			}
			if (command.method === 'desktopUpdateOpen' || command.method === 'upgradeApp' || command.method === 'appUpdateInstall') {
				if (!this._desktopUpdates) { throw new Error('更新服务不可用'); }
				switch (command.method) {
					case 'desktopUpdateOpen': await this._desktopUpdates.checkForUpdates(); break;
					case 'upgradeApp': await this._desktopUpdates.confirmUpdate(); break;
					case 'appUpdateInstall':
						if (command.stopActivity === true) {
							await this._stopSessionsForAppUpdate();
							await this._desktopUpdates.restartAfterStoppingSessions();
						} else {
							await this._desktopUpdates.restartUpdate();
						}
						break;
				}
				return { handled: true };
			}
			// 「重试」：失败发生在下载/安装阶段时重做该动作，否则重新检查。
			// 面板的「检查更新」走 DshHarnessService.checkAppUpdate()（只检查），不在这里。
			if (command.method === 'appUpdateCheck') {
				if (!this._desktopUpdates) { throw new Error('更新服务不可用'); }
				await this._desktopUpdates.retry();
				return { handled: true };
			}
			if (command.method === 'appUpdateSkip') {
				await this._desktopUpdates?.skip(command.version);
				return { handled: true };
			}
			if (command.method === 'componentsStatus') {
				return { handled: true, result: await this._components.status() };
			}
			if (command.method === 'installComponent') {
				await this._components.install(command.id as DshComponentId, { allowElevation: command.allowElevation === true });
				return { handled: true, result: await this._components.status() };
			}
			return { handled: false };
		});
		void this._components.startAutoInstall();
		// 插件补丁（P1）：与 update feed 的整包 EXE 升级并行、互不干扰的独立通道。
		// 公钥由部署注入（VSSAROS_DSH_PLUGIN_PATCH_PUBLIC_KEY）或构建期内置；未签名清单仅内网开发开关放行。
		this._pluginPatches = new DshPluginPatchManager({
			userDataPath: options.userDataPath,
			updateUrl: options.updateUrl ?? '',
			bundledPluginsRoot: this._bundledPluginsRoot,
			clientVersion: app.getVersion(),
			bundledPin,
			platform: `${process.platform}-${process.arch}`,
			fetch: this._fetch,
			log,
			installedVersion: name => {
				try { return JSON.parse(readFileSync(join(this._supervisor.profileDirectory(), 'node_modules', ...name.split('/'), 'package.json'), 'utf8')).version; }
				catch { return undefined; }
			},
			profileDir: () => this._supervisor.profileDirectory(),
			runTransaction: apply => this._supervisor.applyPluginPatchTransaction(apply),
			publicKeyPem: process.env.VSSAROS_DSH_PLUGIN_PATCH_PUBLIC_KEY,
			allowUnsigned: !options.isBuilt && process.env.VSSAROS_ALLOW_UNSIGNED_PLUGIN_PATCH === '1',
		});
		this._workspaces = this._register(new DshWorkspaceSync(log));
		this._register(windowsMainService.onDidDestroyWindow(w => this._workspaces.removeWindow(w.id)));
		this._register(this._supervisor.onDidChangeStatus(status => {
			void this._applyConnection();
			this._onDidChangeStatus.fire(status);
			// 启动期随包同步 / 插件补丁可能改了磁盘内容 ⇒ 标记指纹缓存脏，下次建视图重算。
			if (status.state === 'running') {
				this._pluginsFingerprintDirty = true;
			}
			// ★ 2026-12-06（任务要求重启 Host 时该显示重启页，而不是空白/通用占位）：
			//   supervisor 进入 starting 就说明「后台服务正在重启／被重拉」，无论这个重启是
			//   IDE 显式命令、还是 Host 意外退出后被自动拉起；曾成功运行过 ⇒ 不是首次冷启动。
			//   这一刻就把视图切到本地重启状态页，避免冷启动那十几秒没有说明的纯白窗口。
			if (status.state === 'starting' && this._hostWasRunning) {
				this._views.beginHostRestart();
			}
			// 重启后 Host 没起来 ⇒ 状态页不能一直转圈；把 supervisor 的原因留在页面上。
			if (status.state === 'error' && status.error) {
				this._views.showHostRestartError(status.error);
			}
			// 等 Host 首次 running 再应用补丁：`installPluginSpec` 依赖 profile 已初始化，
			// 且此时不会与启动阶段的伴生插件安装互相踩依赖树。
			if (!this._pluginPatchStarted && status.state === 'running') {
				this._hostWasRunning = true;
				this._pluginPatchStarted = true;
				void this._pluginPatches.start().then(result => {
					if (result.ok && result.applied) {
						this._pluginOverrides = readOverrides(this._userDataPath);
						this._onDidChangePlugins.fire();
					}
				});
			}
		}));
		// ★ 2026-10-20：mux 路由可用 ⇒ 让页面跳过 dsh 连接剩余的退避（见 DshViewHost.notifyMuxReady）。
		this._register(this._supervisor.onMuxReady(e => this._views.notifyMuxReady(e.afterReadyMs)));
		// ★ 2026-11-24：URL 行一出现就下发连接，不等 Host running。
		//   `setConnection()` 内部仍会 prefetchAuth，且会对已创建的视图槽立即 `_load()`；
		//   running 到来时 origin 相同 ⇒ 不会二次导航，页面加载与 Host 冷启动并行。
		this._register(this._supervisor.onEarlyAuth(conn => this._views.setConnection(conn)));
		this._pluginActivation = new DshPluginActivationStore(() => this._supervisor.profileDirectory(), log);
		// ★ 2026-11-09 单版本模型：升级闸门（快照/切指针/健康检查失败回滚）、
		//   远端兼容清单缓存、伴生插件 peer 预检整体下线 ——
		//   dsh 版本随应用发版，运行期不再有「切换」这个动作，`userData/dsh-home` 也永不覆盖。
		this._userDataPath = options.userDataPath;
		// ⚠ 代理必须在构造函数体里建（不能在字段初始化里）：`userDataPath`/`log` 那时才就位 ✓。
		//   `userDataPath` 是"baseURL 跨进程稳定"的前提（2026-10-15，见 `dshCreditProxy.ts` 文件头 §2）。
		this._creditProxy = this._register(new DshCreditProxy({
			onSample: sample => this._onCreditSample(sample),
			discoverCodeBuddyModels: async (baseURL, accessToken) => {
				const bridge = this._supervisor.bridge;
				return bridge
					? bridge.call<IBridgeCodeBuddyDiscoveryResult>(DshBridgeMethod.CodeBuddyDiscoverModels, { baseURL, accessToken }, 20_000)
					: { status: 503 };
			},
			userDataPath: options.userDataPath,
			log,
			// ★ 2026-10-20（用户报「重启后积分 pill 显示 —」）：历史样本是异步读回来的，
			//   读完后给已就绪的聊天页再补发一遍（页面按样本键去重，不会重复计数 ✓）。
			onSamplesRestored: () => this._views.replayCreditsAgain(),
		}));
		// ★ 2026-10-15（用户报"积分 chip 一直 —"）：页面侧的样本池是**活推送**（chunk 级数组，
		//   页面重载即清零 ✗）⇒ 视图就绪后由 viewHost 把最近样本**回放**一遍（负载形状与
		//   `_onCreditSample` 的活推送同一份 ✓）。
		this._views.setCreditReplaySource(() => this._creditProxy.recentSamples.map(s => ({
			route: s.route,
			...(s.model === undefined ? {} : { model: s.model }),
			...(s.credit === undefined ? {} : { credit: s.credit }),
			...(s.status === undefined ? {} : { status: s.status }),
			at: s.at,
		})));
		// 仅在安装将替换运行文件时释放 Host 的 native 模块锁：新版在显式重启时准备，
		// 旧版在启动安装器前准备。platform 决定何时进入或回滚；这里只管理会话服务。
		this._register(registerBeforeUpdateInstallHook(
			token => this._prepareForAppUpdate(token),
			() => this._abortAppUpdate(),
		));
		// 抢先启动：与窗口/工作台启动并行（渲染进程那份预热抢不过"聊天框随布局挂载即启动"）。
		void this._eagerPrewarm();
	}

	/**
	 * 「停止会话并安装」：按钮本身就是用户对中断运行中会话的明确确认。
	 * 结束 Host 会中断其内存中的 job / turn（会话内容已落盘，重启后恢复），
	 * 随后的安装前钩子看到没有 Host 便放行，安装/重启不再需要二次点击。
	 */
	private async _stopSessionsForAppUpdate(): Promise<void> {
		this._logService.info('[dshHarness] app update: stopping running sessions before install');
		await this._supervisor.releaseHost();
	}

	private _prepareForAppUpdate(token: CancellationToken): Promise<void> {
		if (this._appUpdatePreparation) {
			return this._appUpdatePreparation.aborting
				? Promise.reject(new Error('stop-failed: 正在恢复会话服务，请稍后重试'))
				: this._appUpdatePreparation.settled;
		}
		const preparation: IAppUpdatePreparation = {
			settled: Promise.resolve().then(async () => {
				this._views.beginAppUpdate();
				await this._supervisor.prepareForAppUpdate(token, restore => { preparation.restoreHost = restore; });
			}),
		};
		this._appUpdatePreparation = preparation;
		return preparation.settled;
	}

	private async _abortAppUpdate(): Promise<void> {
		const preparation = this._appUpdatePreparation;
		if (!preparation) { return; }
		// The platform timeout can abort before an in-flight Host exit finishes. Let preparation
		// relinquish its lock and report its exact stop outcome before attempting to recover.
		return preparation.aborting ??= preparation.settled.catch(() => undefined).then(async () => {
			this._supervisor.resumeAfterAppUpdate();
			try {
				this._views.cancelAppUpdate();
			} finally {
				const status = await preparation.restoreHost?.();
				if (status?.state === 'error') {
					this._logService.warn(`[dshHarness] Host restore after update abort failed: ${status.error ?? 'unknown error'}`);
				}
			}
		}).finally(() => { this._appUpdatePreparation = undefined; });
	}

	// ─── 抢先启动（主进程侧）────────────────────────────────────────────────────

	private readonly _userDataPath: string;
	/** 抢先启动所用的选项；渲染进程随后的 Start 用它判断"能不能直接复用"。 */
	private _prewarmedWith: IDshHostStartOptions | undefined;

	/**
	 * 用上一次的启动选项抢先起 Host。仅当设置允许（enabled/prewarm 非 false、chatEngine≠legacy）
	 * 且存在上次选项时才做；失败只记日志——渲染进程随后的 Start 会照常走完整错误/引导路径。
	 *
	 * 选项来源：上次 Start 落盘的 `dsh-run/last-start.json`（路径类选项）+ 本次 settings.json 的
	 * 用户设置覆盖（runtimePath/nodePath/dshHome/profile 以设置为准）。
	 */
	private async _eagerPrewarm(): Promise<void> {
		try {
			const persisted = this._readLastStart();
			if (!persisted) {
				return; // 首次运行：没有可复用的选项，退回渲染进程触发
			}
			const s = this._readUserSettings();
			// ★ 2026-11-07（Step 0）：`chatEngine === 'legacy'` 判断已移除（enum 只有 ['dsh']，不可配）。
			if (s['sessions.dshHarness.enabled'] === false || s['sessions.dshHarness.prewarm'] === false) {
				return;
			}
			const opts: IDshHostStartOptions = this._persistedStartOptions(persisted, s);
			this._prewarmedWith = opts;
			this._logService.info('[dshHarness] prewarming Host from the main process (parallel to workbench startup)');
			const status = await this._supervisor.start(opts);
			this._logService.info(`[dshHarness] prewarm result: ${status.state}${status.error ? ` (${status.error})` : ''}`);
		} catch (e) {
			this._prewarmedWith = undefined;
			this._logService.warn(`[dshHarness] prewarm failed: ${String((e as Error)?.message ?? e)}`);
		}
	}

	/** 上次启动选项的落盘位置（`<userData>/dsh-run/last-start.json`）。 */
	private _lastStartFile(): string {
		return join(this._userDataPath, 'dsh-run', 'last-start.json');
	}

	private _readLastStart(): IDshHostStartOptions | undefined {
		try {
			const p = this._lastStartFile();
			if (!existsSync(p)) {
				return undefined;
			}
			const parsed = JSON.parse(readFileSync(p, 'utf8')) as IDshHostStartOptions;
			return parsed && typeof parsed === 'object' ? parsed : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * 记住本次启动选项（供下次抢先启动用）；失败不影响启动。
	 *
	 * 异步落盘（fire-and-forget）：这只是 best-effort 的备忘（写不进去 = 下次少一次抢先启动），
	 * 而**主线程上的同步写**一旦撞上 I/O 卡死（2026-10-12 三次 `NtWriteFile` 现场）就是整个 IDE
	 * 假死。本次启动的判断依据是内存里的 `_prewarmedWith` ⇒ 不需要等它落盘。
	 */
	private _rememberStart(opts: IDshHostStartOptions): void {
		const p = this._lastStartFile();
		void fsp.mkdir(join(this._userDataPath, 'dsh-run'), { recursive: true })
			.then(() => fsp.writeFile(p, JSON.stringify(opts, undefined, 2)))
			.catch(e => this._logService.warn(`[dshHarness] rememberStart failed: ${String((e as Error)?.message ?? e)}`));
	}

	/** 读 `<userData>/User/settings.json`（机器级设置就落在这份文件里）；读不到返回 {}。 */
	private _readUserSettings(): Record<string, unknown> {
		try {
			const p = join(this._userDataPath, 'User', 'settings.json');
			const parsed = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch {
			return {};
		}
	}

	/**
	 * 把上次落盘的启动选项与本次用户设置合成一份完整选项。
	 *
	 * B 方案轻量壳没有 IDE 工作区服务，只能发 `{ start: {} }`；若直接拿空选项去
	 * `supervisor.start()`，会把主进程预热时已生效的 `keepAlive` / `workspaceRoot` /
	 * `mcpConfigPath` 等覆盖成默认值，最常见后果是应用退出时杀掉常驻 Host ⇒ 下次启动
	 * 又付 16–20s 冷启动 ✗。这里统一在主进程侧补齐。
	 */
	/**
	 * 应急回退开关：环境变量优先，其次用户设置。默认 false ⇒ 只保留官方 session_search。
	 * 该值会随 `IDshHostStartOptions` 传给 supervisor，再注入 Host 子进程的 env。
	 */
	private _legacySessionSearch(s: Record<string, unknown>): boolean {
		const env = String(process.env['VSSAROS_LEGACY_SESSION_SEARCH'] ?? '').trim().toLowerCase();
		if (env === '1' || env === 'true') { return true; }
		if (env === '0' || env === 'false') { return false; }
		return s[DshHarnessSettings.LegacySessionSearch] === true;
	}

	private _persistedStartOptions(persisted: IDshHostStartOptions | undefined, s: Record<string, unknown>): IDshHostStartOptions {
		const pick = (key: DshHarnessSettings, fallback: string | undefined) => {
			const v = s[key];
			return typeof v === 'string' && v.trim() ? v.trim() : fallback;
		};
		const base = persisted ?? {};
		return {
			...base,
			runtimePath: pick(DshHarnessSettings.RuntimePath, base.runtimePath),
			nodePath: pick(DshHarnessSettings.NodePath, base.nodePath),
			dshHome: pick(DshHarnessSettings.DshHome, base.dshHome),
			profile: pick(DshHarnessSettings.Profile, base.profile),
			skipPluginInstall: s[DshHarnessSettings.SkipPluginInstall] === true,
			sidebarLayoutV1: s[DshHarnessSettings.SidebarLayoutV1] !== false,
			keepAlive: s[DshHarnessSettings.HostKeepAlive] === true,
			legacySessionSearch: this._legacySessionSearch(s),
		};
	}

	/** B 壳的空 `start` 不能覆盖预热选项；显式选项则只补缺的默认值。 */
	private _bootstrapStartOptions(requested: IDshHostStartOptions): IDshHostStartOptions {
		const s = this._readUserSettings();
		const hasExplicitOptions = Object.values(requested).some(value => value !== undefined);
		if (hasExplicitOptions) {
			return {
				...requested,
				keepAlive: requested.keepAlive ?? (s[DshHarnessSettings.HostKeepAlive] === true),
				legacySessionSearch: requested.legacySessionSearch ?? this._legacySessionSearch(s),
			};
		}
		return this._persistedStartOptions(this._prewarmedWith ?? this._readLastStart(), s);
	}

	/** 随包插件根（`<appPath>/dsh-plugins`）：伴生插件解析 + 「随包」段枚举同源。 */
	private readonly _bundledPluginsRoot: string;
	private readonly _workspaces: DshWorkspaceSync;
	private _connectionGen = 0;
	/** 构建指纹（产品版本 + 随包插件内容 + profile 已装副本内容）惰性缓存，避免每次建视图全量扫描。 */
	private _pluginsFingerprint: string | undefined;
	private _pluginsFingerprintDirty = true;

	private _getPluginsFingerprint(): string | undefined {
		if (this._pluginsFingerprintDirty) {
			this._pluginsFingerprintDirty = false;
			let profileDir: string | undefined;
			try {
				profileDir = this._supervisor.profileDirectory();
			} catch {
				profileDir = undefined;
			}
			this._pluginsFingerprint = computePluginsFingerprint(this._bundledPluginsRoot, profileDir);
		}
		return this._pluginsFingerprint;
	}

	/** H-2：商城插件安装成功后写入来源账本（source: marketplace）；失败只记日志，不阻断安装结果。 */
	private _recordMarketplacePluginInstalled(name: string, version?: string): void {
		try {
			const profileDir = this._supervisor.profileDirectory();
			recordMarketplacePluginInstall(profileDir, name, version ? { version } : undefined);
		} catch (e) {
			this._logService.warn(`[dshHarness] 写入 marketplace 来源账本失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 160)}`);
		}
	}

	private _readInstalledPluginVersion(name: string): string | undefined {
		try {
			const pkg = JSON.parse(readFileSync(join(this._supervisor.profileDirectory(), 'node_modules', ...name.split('/'), 'package.json'), 'utf8')) as { version?: unknown };
			return typeof pkg?.version === 'string' && pkg.version ? pkg.version : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * IDE → dsh 的 HTTP 客户端（懒取连接：Host 会重启换端口，缓存 connection 必然打到旧端口）。
	 * 目前只用于媒体库推送，见 {@link pushMediaToHost}。
	 */
	private readonly _hostHttp = new DshHostHttp(() => this._supervisor.connection, this._logService);

	/**
	 * 把一件**IDE 侧刚落库**的媒体资产推给 dsh 媒体库（`POST /x/media/api/import`）。
	 *
	 * 为什么要它：媒体库真源在 dsh 侧（`media-store/`），但 ComfyUI / 工作流的产出是 IDE 主进程
	 * 写进自己的 `media.db` 的。以前只靠 dsh 的 `ideSync` 在"打开页面 / 显式 sync"时**拉**，
	 * 于是页面开着时新图不出现、真源里也迟迟没有。
	 *
	 * ⚠ 三条不许破的约定：
	 *  1. **绝不抛**：IDE 侧写入是主路径，dsh 不在 / 认证失败 / 超时都只记日志（dsh 下次 sync 仍会收编）；
	 *  2. `originId` 用 **IDE 那条资产 id**（与 `ideSync` 同一约定）⇒ 推成功后 sync 不会再插一条；
	 *  3. 只有"有本地字节"的才推：仅引用资产（`/view?filename=…`）交给 `ideSync` 按 URL 收。
	 */
	async pushMediaToHost(input: {
		readonly id: string;
		readonly filePath?: string;
		readonly fileName?: string;
		readonly kind?: string;
		readonly mime?: string;
		readonly ext?: string;
		readonly provider?: string;
		readonly metaJson?: string;
	}): Promise<void> {
		if (!this._supervisor.connection) { return; }          // Host 没起：静默跳过（下次 sync 兜底）
		const filePath = input.filePath;
		if (!filePath) { return; }                              // 仅引用资产没有字节
		let bytes: Buffer;
		try {
			bytes = await fsp.readFile(filePath);
		} catch (err) {
			this._logService.warn(`[dshHarness] media push 读文件失败（跳过）：${filePath} ${String((err as Error)?.message ?? err)}`);
			return;
		}
		if (!bytes.length) { return; }
		const ext = input.ext ?? (filePath.includes('.') ? filePath.slice(filePath.lastIndexOf('.') + 1) : undefined);
		const reply = await this._hostHttp.postJson('/x/media/api/import', {
			base64: bytes.toString('base64'),
			// ★ 与 ideSync 同一约定（IDE 资产 id）⇒ 幂等：推成功过的话 sync 会命中 getByOrigin 直接跳过
			originId: input.id,
			kind: input.kind ?? 'image',
			mime: input.mime,
			ext,
			provider: input.provider ?? 'local',
			// `source` 与 `ideSync` 同口径：comfyui 的记 comfyui，其余（工作流/KB 上传/下载落盘）记 ide
			source: input.provider === 'comfyui' ? 'comfyui' : 'ide',
			fileName: input.fileName ?? (filePath.split(/[\\/]/).pop() ?? undefined),
			metaJson: input.metaJson,
			createdAt: Date.now(),
		}, 30_000);
		if (reply.ok) {
			this._logService.info(`[dshHarness] media push ok id=${input.id} bytes=${bytes.length}`);
		} else {
			this._logService.warn(`[dshHarness] media push 失败（IDE 侧已入库，dsh 稍后 sync 会收编）：status=${reply.status} ${reply.text.slice(0, 160)}`);
		}
	}

	/**
	 * ★ P2（方案 B「一套 git 源，以 dsh 侧为准」）：`vscode:execGit` → `/x/worktree/api/git`。
	 *
	 * Electron 主进程不再 spawn git；Host 插件在同一沙箱策略与同一授权根下执行并把
	 * `{success, stdout, stderr, exitCode}` 放在回复的 `result` 里。绝不抛（Host 没起时
	 * 返回 `status:0`，由 app.ts 回退本地并留痕）。
	 */
	async executeWorktreeGit(input: {
		readonly cwd: string;
		readonly args: readonly string[];
		readonly env?: Record<string, string>;
		readonly timeoutMs?: number;
	}): Promise<{ ok: boolean; status: number; text: string }> {
		if (!this._supervisor.connection) {
			return { ok: false, status: 0, text: 'dsh Host 未运行' };
		}
		const timeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
			? Math.min(600_000, Math.max(1_000, input.timeoutMs)) : 30_000;
		return this._hostHttp.postJson('/x/worktree/api/git', {
			cwd: input.cwd,
			args: input.args,
			env: input.env ?? {},
			timeoutMs,
		}, timeoutMs + 5_000);
	}

	/**
	 * 连接变化时：先把连接交给视图池（页面立刻开始加载），同时经控制桥注册各窗口的工作区
	 * （方案第 8.2 节"页面首次打开之前"）。实测注册约 20–30 ms、页面首字节约 0.5 s，
	 * 因此注册总在页面真正被服务之前完成；不阻塞页面加载可以避免 Host 起来后视图空等。
	 * 断开立即生效。没有控制桥（退回 URL 行）时只下发连接。
	 */
	private async _applyConnection(): Promise<void> {
		const gen = ++this._connectionGen;
		const conn = this._supervisor.connection;
		const state = this._supervisor.status.state;
		const bridge = conn ? this._supervisor.bridge : undefined;
		// 反向通道的处理器**不在这里注册**：`supervisor` 在桥客户端创建时就挂好了（见其 options
		// `reverseRequestHandler`）——在这里按"状态变化"注册会漏掉"客户端尚未建好"的那段时间。
		if (conn) {
			this._views.setConnection(conn);
		}
		const t0 = Date.now();
		await this._workspaces.connect(bridge ? paths => bridge.call<IBridgeWorkspace[]>(DshBridgeMethod.WorkspaceEnsure, { paths }, 30_000) : undefined);
		if (gen !== this._connectionGen) {
			return;
		}
		this._logService.info(`[dshHarness] workspace ensure: ${Date.now() - t0} ms (${this._workspaces.state.results.length} path(s))`);
		// 诊断（用户机器上"workspace 加载慢"排查）：紧跟注册之后探一次桥往返。若这里也是秒级，
		// 说明慢的不是 workspace 注册本身，而是 Host 刚 ready 时事件循环被页面/插件启动占满。
		if (this._supervisor.bridge) {
			const tp = Date.now();
			try {
				await this._supervisor.bridge.call<unknown>(DshBridgeMethod.WorkspaceList, undefined, 15_000);
			} catch { /* 探针失败不影响流程 */ }
			this._logService.info(`[dshHarness] bridge probe after ensure: ${Date.now() - tp} ms`);
		}
		// earlyAuth 已经把 URL 行连接交给视图层；starting / 中间态的 `connection === undefined`
		// 不能把它清掉，否则刚开始加载的页面会被切成 Host unavailable。只有明确终态才断开。
		if (gen === this._connectionGen && !conn && (state === 'stopped' || state === 'stopping' || state === 'error')) {
			this._views.setConnection(undefined);
		}
	}

	/**
	 * 反向请求（Host → IDE）的闸门：授权在 `DshIdeRequestGate` 里（可单测），这里只供它两个回调。
	 * `ide.echo`（自检）由桥客户端**内建**应答，到不了闸门。
	 */
	private readonly _ideGate = new DshIdeRequestGate({
		readDeclarations: () => this._readIdeDeclarations(),
		dispatch: (request, timeoutMs) => this._requestIdeInRenderer(request, timeoutMs),
		log: line => this._logService.warn(`[dshHarness] ${line}`),
		// 审计：每条已授权的 ide.request 记一行（info 级，进日志文件、不当告警）——`pluginId` 是调用方
		// 自报的，留痕至少让"哪个插件在驱动 IDE、要的是什么能力"事后可查。
		trace: line => this._logService.info(`[dshHarness] ${line}`),
	});

	/** 读 profile 里已装插件的清单，抽出各家声明的 `vssaros.ideCapabilities`（授权的数据源）。 */
	private _readIdeDeclarations(): ReturnType<typeof readCapabilityDeclarations> {
		const profileDir = this._supervisor.profileDirectory();
		const manifests = new Map<string, unknown>();
		for (const plugin of this._supervisor.listPlugins()) {
			try {
				manifests.set(plugin.name, JSON.parse(readFileSync(join(profileDir, 'node_modules', plugin.name, 'package.json'), 'utf8')));
			} catch {
				// 读不了 ⇒ 该插件零能力（不给它任何放行）
			}
		}
		return readCapabilityDeclarations(manifests);
	}

	/**
	 * 把**已授权**的请求交给 renderer 执行（IDE 状态在渲染进程），等回执。
	 * 超时/没人接都明确报错——错误文案直接指向"能力实现是否已接"，免得又变成一次无声的挂起。
	 */
	private _requestIdeInRenderer(request: Omit<IDshIdeRequest, 'id'>, timeoutMs: number): Promise<unknown> {
		// 先判目标：**同一个会话同时在两个窗口开着 ⇒ 明确拒绝**（README 4.49）。
		// 不"取第一个"也不"退回广播"：两者都是猜，猜错就是用户直接看到的错（文件开在他没看的窗口）。
		// 这种状态有据可查（会话 id 不含窗口号 ⇒ 两窗口开同一工作区就会落到同一会话），说得清就该说不清在哪。
		const pick = pickIdeTargetWindow(this._views.viewSlots(), request.sessionId);
		if (pick.kind === 'ambiguous') {
			const windows = pick.windowIds.join(' / ');
			this._logService.warn(`[dshHarness] 拒绝 IDE 能力 ${request.capability}：会话 ${String(request.sessionId)} 同时在窗口 ${windows} 打开（无法判断结果该落在哪）`);
			return Promise.reject(new Error(`会话 ${String(request.sessionId)} 同时在窗口 ${windows} 打开：无法判断 ${request.capability} 的结果该落在哪个窗口。请只在一个窗口打开这个会话（关掉其它窗口里的那个聊天），再重试`));
		}
		const id = ++this._ideSeq;
		const payload: IDshIdeRequest = { id, ...request };
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				this._idePending.delete(id);
				this._ideClaims.release(id);
				this._clearIdeGrace(id);
				reject(new Error(`IDE 能力 ${request.capability} 超时（${timeoutMs}ms）：renderer 没有回执（该能力的实现是否已接？）`));
			}, timeoutMs);
			this._idePending.set(id, { resolve, reject, timer });
			this._dispatchIdeRequest(payload, pick);
		});
	}

	/**
	 * 下发一次已授权的请求：**能定位到"正在跑这个会话的窗口"就定向投递**，否则广播（行为与从前一致）。
	 *
	 * 定位靠请求里的 `sessionId`（Host 侧从 `exec.agent.session.id` 取）+ `DshViewHost` 记的
	 * `ownerWindowId`（策略在 `common/dshIdeTargeting.ts`）。定位不到（没带 sessionId / 没有窗口绑着该会话 /
	 * 窗口已经关了）就退回广播——**新机制不会成为"请求发不出去"的故障源**。
	 */
	private _dispatchIdeRequest(payload: IDshIdeRequest, pick: IIdeTargetPick): void {
		if (pick.kind !== 'window' || !this._views.sendToWindow(pick.windowId, DSH_HARNESS_CHANNEL, DshHarnessChannelEvent.OnIdeRequest, payload)) {
			// 定位不到（没带 sessionId / 没有窗口绑着该会话）或窗口已关 ⇒ 保持广播（与从前一致）
			this._onDidIdeRequest.fire(payload);
			return;
		}
		const target = pick.windowId;
		const grace = setTimeout(() => {
			if (this._idePending.has(payload.id)) {
				this._logService.warn(`[dshHarness] 窗口 ${target} 未在 ${this._ideTargetedGraceMs}ms 内认领 ${payload.capability}（会话 ${String(payload.sessionId)}）⇒ 退回广播`);
				this._onDidIdeRequest.fire(payload);
			}
		}, this._ideTargetedGraceMs);
		const pending = this._idePending.get(payload.id);
		if (pending) {
			pending.grace = grace;
		}
	}

	/**
	 * `entryId`（宿主侧的存活条目 id，形如 `include:vssaros-chat-surface`）→ 该条目在 profile patch 里的
	 * **补丁行 id** 与**模块名**。
	 *
	 * 为什么需要：行级启停的文件级兜底写的是 profile `cordis.patch.yml` 里的**补丁行**，而 renderer 传过来
	 * 的是 `entryId`。两者不同名（前者不带 `include:` 前缀），dsh 自己也是这么换算的
	 * （`dsh-plugin-manager:1656`：`writePluginEnabled(this.profile.patchPath, row.patchId, row.moduleName, …)`）——
	 * **必须查这张表**：查不到就不写（宁可如实报失败，也不猜一个 id 写进组合）。`moduleName` 一并带走，
	 * 因为 dsh 的条目匹配还要求 `name` 对得上（同名不同模块的残留行不该被改）。
	 */
	private async _patchRowOf(entryId: string): Promise<{ readonly patchId: string; readonly moduleName?: string } | undefined> {
		const bridge = this._supervisor.bridge;
		if (!bridge) {
			return undefined;
		}
		try {
			const rows = await bridge.call<readonly IBridgePluginRow[]>(DshBridgeMethod.PluginsList, undefined, 20_000);
			const row = (rows ?? []).find(item => item.entryId === entryId && !!item.patchId);
			return row?.patchId ? { patchId: row.patchId, ...(row.moduleName ? { moduleName: row.moduleName } : {}) } : undefined;
		} catch (e) {
			this._logService.warn(`[dshHarness] 查补丁行失败（entryId=${entryId}）：${String((e as Error)?.message ?? e)}`);
			return undefined;
		}
	}

	/** 撤掉宽限广播（有人认领 / 已回执 / 已超时都不该再广播一次）。 */
	private _clearIdeGrace(id: number): void {
		const pending = this._idePending.get(id);
		if (pending?.grace !== undefined) {
			clearTimeout(pending.grace);
			pending.grace = undefined;
		}
	}

	/**
	 * ★ 2026-11-09 单版本模型：`_updateContext`（npm dist-tags 查询 + 远端兼容清单三源择新）
	 * 随「运行时版本发现/切换」一起下线。dsh 版本现在只由**随包** `dsh-compat.json` 的
	 * `bundled` 在构建期 pin 死，运行期不查 npm、不拉远端清单、不写 `compat-cache.json`。
	 */

	/**
	 * 装 / 撤「IDE 主窗口不许露面」的守卫（desktop 模式，2026-10-21）。
	 *
	 * `hidden = true` ⇒ 我们把那个窗口藏起来了 ⇒ 之后它一旦被 `show` 或拿到 `focus`
	 *   （系统把焦点还给本应用的窗口、Electron 自己把它 show 出来……）⇒ **立刻再藏回去** ✓。
	 * `hidden = false` ⇒ 撤守卫（用户点了「回到 IDE」/ 桌面窗口关了 ⇒ 窗口该露着 ✗ 不许再被藏）。
	 *
	 * ⚠ 判定走**纯函数** `ideWindowGuardAction`（common 层）⇒ 口径只有一份，且可单测 ✓。
	 */
	/**
	 * **可见**的 IDE 主窗口数（`excludeWindowId` = 正在关的那扇，不算）。
	 * 隐藏窗口对用户不可见 ⇒ 等于没有（规则里的"开着"指看得见 ✓）。
	 */
	private _visibleIdeWindows(excludeWindowId?: number): number {
		return this._windowsMainService.getWindows().filter(w => {
			if (typeof excludeWindowId === 'number' && w.id === excludeWindowId) {
				return false;
			}
			const bw = w.win;
			return !!bw && !bw.isDestroyed() && bw.isVisible();
		}).length;
	}

	/**
	 * 所有仍存活的桌面 `BrowserWindow`。
	 *
	 * A 方案里它们由 view 槽的 `ownerWindowId` 找到；B 方案里 desktop 由
	 * `DshDesktopWindowMainService` 直接创建、尚未建视图槽时不在 `_views` 里 ⇒ 必须两条源都算，
	 * 否则关 IDE 会被误判成「没有桌面窗口」而退出整个应用 ✗。
	 */
	private _desktopBrowserWindows(excludeWindowId?: number): BrowserWindow[] {
		const out: BrowserWindow[] = [];
		const add = (win?: BrowserWindow) => {
			if (win && !win.isDestroyed() && out.indexOf(win) < 0) {
				out.push(win);
			}
		};
		for (const win of this._views.desktopWindowsOtherThan(typeof excludeWindowId === 'number' ? excludeWindowId : -1)) {
			add(win);
		}
		add(getActiveDshDesktopWindow());
		return out;
	}

	/** 存活的**桌面窗口**数（`excludeWindowId` = 正在关的那扇 IDE）。 */
	private _liveDesktopWindows(excludeWindowId?: number): number {
		return this._desktopBrowserWindows(excludeWindowId).length;
	}

	/**
	 * IDE 被"隐藏式关闭"之后，盯着那些桌面窗口：**最后一扇**关掉、而 IDE 仍不可见 ⇒ 按规则退出
	 * （`common/dshAppLifecycle.ts` 规则 ①）。
	 *
	 * ⚠ 用 WeakSet 防重复挂：用户可能反复"关 IDE → 回到 IDE → 再关"，重复挂会重复 quit ✓。
	 */
	private _watchDesktopWindowsAfterIdeClose(windowId: number, ideWin: BrowserWindow): void {
		void ideWin;   // 只用于语义（IDE 那扇窗口）；判活走 facts，不看它
		for (const desktop of this._desktopBrowserWindows(windowId)) {
			if (desktop.isDestroyed() || this._desktopCloseWatch.has(desktop)) {
				continue;
			}
			this._desktopCloseWatch.add(desktop);
			desktop.once('closed', () => {
				this._desktopCloseWatch.delete(desktop);
				if (this._isQuitRequested()) {
					return;
				}
				const facts = { ideVisible: this._visibleIdeWindows(), desktop: this._liveDesktopWindows() };
				if (decideDesktopWindowClose(facts) !== 'quit') {
					this._logService.info(`[dshHarness] 桌面窗口关闭 ⇒ 应用保持（可见 IDE=${facts.ideVisible}，剩余桌面窗口=${facts.desktop}）`);
					return;
				}
				this._logService.info('[dshHarness] 桌面窗口关闭 ⇒ 它是最后一个界面，退出应用');
				app.quit();
			});
		}
	}

	/**
	 * dsh 自己的「外观」偏好 → 本视图要模拟的 palette 模式（2026-11-02，抄官方 dsh-desktop 的时序）。
	 *
	 * 读 `<dshHome>/settings.yaml` 的 `ui-theme.preference`（**只读**，设置项的真源永远是 dsh 界面）。
	 * 读不到/认不出 ⇒ `undefined`（= 不模拟、交给页面自报那条通道，行为退回旧版 ✓）。
	 *
	 * 为什么在主进程读：Windows/macOS 的 `prefers-color-scheme` 是**每张 webContents 一份**的模拟值，
	 * 只有主进程能设（`Emulation.setEmulatedMedia`）；而"建视图那一刻就要设"⇒ 决策必须发生在主进程。
	 */
	private async _dshColorScheme(): Promise<DshColorScheme | undefined> {
		try {
			const profileDir = this._supervisor.profileDirectory();       // <dshHome>/profiles/<profile>
			const dshHome = dirname(dirname(profileDir));
			const text = await fsp.readFile(join(dshHome, 'settings.yaml'), 'utf8');
			const preference = parseThemePreference(text);
			return colorSchemeForPreference(preference, nativeTheme.shouldUseDarkColors);
		} catch (e) {
			// 还没打开过 dsh 的设置界面 ⇒ 文件不存在（最常见）；其它异常也一律降级，绝不因此建不出视图 ✗
			this._logService.trace(`[dshHarness] 读 dsh 外观偏好失败（降级为页面自报）：${String((e as Error)?.message ?? e)}`);
			return undefined;
		}
	}

	private async _openSessionWorkspace(path: string, kind: 'folder' | 'workspace'): Promise<void> {
		const uri = removeTrailingPathSeparator(normalizePath(URI.file(path)));
		const stat = await fsp.stat(uri.fsPath).catch(() => undefined);
		if (!(kind === 'folder' ? stat?.isDirectory() : stat?.isFile())) {
			throw new Error(localize('dshHarness.page.sessionWorkspaceMissing', "找不到会话工作区：{0}", path));
		}

		let target = findWindowOnWorkspaceOrFolder(this._windowsMainService.getWindows(), uri);
		if (!target) {
			const opened = await this._windowsMainService.open({
				context: OpenContext.API,
				cli: { _: [] },
				urisToOpen: [kind === 'workspace' ? { workspaceUri: uri } : { folderUri: uri }],
				forceNewWindow: true,
			});
			target = findWindowOnWorkspaceOrFolder(opened, uri);
		}
		if (!target?.win) {
			throw new Error(localize('dshHarness.page.sessionWorkspaceOpenFailed', "未能打开会话工作区：{0}", path));
		}
		if (this._ideWindowGuard?.windowId === target.id) {
			this._setIdeWindowGuard(target.id, false);
		}
		if (target.win.isMinimized()) {
			target.win.restore();
		}
		target.win.show();
		target.focus({ mode: FocusMode.Force });
	}

	private _setIdeWindowGuard(windowId: number, hidden: boolean): void {
		// 先撤旧的（换窗口 / 撤守卫都走这里 ⇒ 不会留下两个守卫互相打架 ✗）。
		this._ideWindowGuard?.dispose();
		this._ideWindowGuard = undefined;
		const codeWindow = this._windowsMainService.getWindowById(windowId);
		const win = codeWindow?.win;
		if (!win) {
			// 守卫没装上 = desktop 模式下 IDE 窗口仍可能被系统拉到前台 ⇒ **必须留痕**（否则又变成"查无此因"✗）。
			this._logService.warn(`[dshHarness] desktop 守卫：找不到窗口 ${windowId} ⇒ 守卫没装上（IDE 主窗口仍可能露面 ✗）`);
			return;
		}
		/**
		 * ★★ 2026-10-23 用户口径（**三条规则，按"还剩几个可见窗口"判定**）：
		 *
		 *   ① 只开着桌面窗口 ⇒ 关桌面窗口 ⇒ 退出应用；
		 *   ② 只开着 IDE 窗口   ⇒ 关 IDE 窗口 ⇒ 退出应用；
		 *   ③ 两个都开着       ⇒ 关哪个都**只关它自己**，应用保持（另一个窗口继续可用）。
		 *
		 * ⇒ 判定标准只有一条：**关掉的这一扇是不是最后一个"可见"窗口**。
		 *   · 还有别的可见窗口 ⇒ 谁也别拦，让它**真的关掉**（以前这里 `preventDefault()+hide()`，
		 *     用户点 X 之后窗口其实还活着 ⇒ 违反"关闭 = 关闭自己的窗口"，而且之后再也没法从
		 *     任何入口把它请回来 ✗）；
		 *   · 它是最后一个可见窗口 ⇒ 允许关，关闭后 `app.quit()`（桌面模式下 IDE 主窗口可能只是
		 *     **隐藏**着 ⇒ `window-all-closed` 不会触发，必须显式退出，否则留下"没有界面却活着"的
		 *     隐形进程 ✗）。
		 *
		 * ⚠ 应用真在退出（`before-quit` 之后）⇒ 什么都别做，否则关不掉。
		 */
		const onClose = (event: Electron.Event) => {
			if (this._isQuitRequested()) {
				return;
			}
			// ★★ 2026-10-24（用户口径：app 开关三条规则）—— 判据只在 `common/dshAppLifecycle.ts` 一处：
			//   ① 只开桌面窗口 ⇒ 关它 = 退；② 只开 IDE ⇒ 关它 = 退；③ 都开着 ⇒ 关哪个都只关自己。
			const facts = {
				ideVisible: this._visibleIdeWindows(windowId),
				desktop: this._liveDesktopWindows(windowId),
			};
			const action = decideIdeWindowClose(facts);
			if (action === 'close') {
				this._logService.info(`[dshHarness] 关 IDE 主窗口 ⇒ 只关它自己（可见 IDE=${facts.ideVisible}，桌面窗口=${facts.desktop}，应用保持）`);
				return;
			}
			if (action === 'hide') {
				// 桌面窗口的 opener 就是这扇窗口 ⇒ 真关会把它带走 ✗ ⇒ 隐藏（用户视角 = 关了自己）
				event.preventDefault();
				win.hide();
				this._logService.info(`[dshHarness] 关 IDE 主窗口 ⇒ 只隐藏（桌面窗口 ${facts.desktop} 个还开着，各关各的）`);
				this._watchDesktopWindowsAfterIdeClose(windowId, win);
				return;
			}
			// 'quit'：这是最后一个界面 ⇒ 退出应用
			this._logService.info('[dshHarness] 关 IDE 主窗口 ⇒ 它是最后一个界面，退出应用');
			this._requestAppQuit();
		};
		const state = { hiddenByUs: hidden };
		const rehide = (event: 'show' | 'focus') => {
			if (ideWindowGuardAction(state, event) !== 'rehide') {
				return;
			}
			if (!win.isVisible()) {
				// 已经不可见（'focus' 可能发生在隐藏态）⇒ 不用再藏 ✓。
				return;
			}
			this._logService.info(`[dshHarness] desktop 模式：IDE 主窗口被${event === 'show' ? '显示' : '聚焦'} ⇒ 立刻再藏起来（desktop 模式下它不该露面 ✗）`);
			win.hide();
			// ★ 2026-10-26：藏回去之后**必须把焦点交还桌面窗口**。只 hide 时，系统会把前台交给
			//   z 序里的下一扇窗口 —— 常常是别的应用（用户按 F5 时所在的编辑器）⇒ 桌面窗口被压到后面，
			//   用户看到的就是"F5 后没有打开 desktop 窗口"✗（真机 2026-10-26 21:18:00：window 2 BLUR 后
			//   再没拿回焦点，直到用户 50s 后自己从任务栏点出来）。此刻本应用刚拿过前台 ⇒ 交接一定成功 ✓。
			this._raiseDesktopWindow(windowId, `IDE 主窗口被${event === 'show' ? '显示' : '聚焦'}后压回`);
		};
		const onShow = () => rehide('show');
		const onFocus = () => rehide('focus');
		win.on('close', onClose);
		win.on('show', onShow);
		win.on('focus', onFocus);
		// ★ 2026-10-26：hidden=true 只在「启动开窗成功 ⇒ 藏 IDE」时下发。
		//   F5 由后台启动器拉起（preLaunchTask → node → exe），用户此时多半还在编辑器里操作 ⇒
		//   Windows 前台锁让新窗口**建在后面**、只闪任务栏（真机 2026-10-26 21:07 那次：桌面窗口
		//   一次焦点都没拿到，直到用户 20s 后自己点出来）⇒ 主动提一次 ✓。
		//   ⚠ **必须轮询**：真机 21:59:05.3 装守卫时辅助窗口已建（21:59:04.78）但**还不可见**
		//   （页面要 21:59:25.7 才 materialize）⇒ 只提一次的写法落空，窗口被别的窗口盖住 ✗
		//   （用户报"仍然没有显示 desktop 窗口"）⇒ 8s 内每 300ms 找一次，拿到焦点即收工。
		let raiseTimer: ReturnType<typeof setInterval> | undefined;
		this._ideHiddenByUs = hidden;
		if (hidden) {
			let tries = 0;
			raiseTimer = setInterval(() => {
				tries++;
				if (this._raiseDesktopWindow(windowId, '启动：IDE 已藏，桌面窗口提到前台') || tries >= 26) {
					clearInterval(raiseTimer);
					raiseTimer = undefined;
				}
			}, 300);
		}
		this._ideWindowGuard = {
			windowId,
			dispose: () => {
				if (raiseTimer) {
					clearInterval(raiseTimer);
					raiseTimer = undefined;
				}
				win.off('close', onClose);
				win.off('show', onShow);
				win.off('focus', onFocus);
			},
		};
		this._logService.info(`[dshHarness] desktop 守卫：已装（窗口 ${windowId}, hidden=${hidden}）`);
		if (!hidden) {
			this._logService.info('[dshHarness] desktop 守卫：IDE 主窗口该露着了（只保留"关窗不带走桌面窗口"这条）');
		}
	}

	/**
	 * **请求应用退出**（2026-10-27，用户报「IDE 点关闭按钮无法关闭 app」）。
	 *
	 * ★ 为什么不能继续"挂 `win.once('closed')` 等窗口关掉再 `app.quit()`"：
	 *   VS Code 的 `LifecycleMainService` 在 `win.on('close')` 里**无条件 `preventDefault()`**，
	 *   然后走 `unload(window, CLOSE)` ⇒ 要 renderer 回话（`onBeforeUnloadWindowInRenderer`）。
	 *   renderer 忙/没响应时这个 Promise **永远不回来** ⇒ `window.close()` 永远不被调用 ⇒
	 *   `closed` 永不发生 ⇒ 我们等的那一下永远不来 ✗。真机 2026-10-27 10:18 就是这个形态：
	 *   13 秒内 22 条「关 IDE ⇒ 关闭后退出应用」，一条 `before-quit` 都没有（= app.quit 从未被调用），
	 *   直到 10:23:10 `CodeWindow: recovered from unresponsive` + 扩展宿主退出才收场。
	 *   ⇒ 我们**自己发起退出**（`ILifecycleMainService.quit`），不再干等窗口 ✗✓。
	 *
	 * 三道保险：
	 *   ① **只武装一次**（`_quitRequested`）：连点关闭不会叠加 N 个定时器/调用；
	 *   ② 退出流程真往下走（`will-quit`）⇒ 撤掉强退兜底；
	 *   ③ **超时强退**（`QUIT_FORCE_AFTER_MS`）：VS Code 的退出流程本身卡住时（renderer 不回话、
	 *      扩展宿主不退出）也要能退 —— 兜底用 `app.exit(0)`（不做清理，只在真卡住时发生）。
	 */
	private _requestAppQuit(): void {
		if (this._isQuitRequested() || this._quitRequested) {
			return;
		}
		this._quitRequested = true;
		// 超时兜底：6s 够 VS Code 走完 joiner / 弹一次确认框；再不退就强退（否则又是"点了关不掉"✗）
		this._forceQuitTimer = setTimeout(() => {
			this._forceQuitTimer = undefined;
			this._logService.warn(`[dshHarness] 退出流程 ${QUIT_FORCE_AFTER_MS}ms 内没有走完 ⇒ 强制退出（app.exit）`);
			app.exit(0);
		}, QUIT_FORCE_AFTER_MS);
		void (async () => {
			try {
				const hook = this._requestQuit;
				if (hook) {
					const veto = await hook(false);
					if (veto) {
						// 被 veto（用户还有弹窗要处理）⇒ 撤掉强退，等用户处理完再点
						this._cancelForceQuit();
						this._quitRequested = false;
						this._logService.info('[dshHarness] 退出被 veto（用户还有未完成的确认）⇒ 等用户处理后再关');
						return;
					}
					return;
				}
				// 没有注入钩子（老宿主 / 测试）⇒ 退回 Electron 原生退出
				app.quit();
			} catch (e) {
				this._logService.warn(`[dshHarness] 请求退出失败：${String((e as Error)?.message ?? e)}`);
			}
		})();
	}

	private _cancelForceQuit(): void {
		if (this._forceQuitTimer) {
			clearTimeout(this._forceQuitTimer);
			this._forceQuitTimer = undefined;
		}
	}

	/**
	 * 把桌面窗口提到最前并尽量给它焦点（desktop 模式，2026-10-26）。
	 *
	 * 候选：优先「承载 dsh 视图的窗口」（`desktopWindowsOtherThan`，最准）；启动那一刻视图可能还没
	 * attach ⇒ 退到「非 IDE 主窗口的其它窗口」（即刚建好的桌面窗口壳）。只挑**可见**的。
	 *
	 * 为什么要"置顶来回切一次"：Windows 前台锁下，后台进程的 `focus()` / `HWND_TOP` 会被系统拒绝
	 * （只闪任务栏）；切到 topmost 再切回来不受这条限制 ⇒ 至少保证窗口**在最上层看得见** ✓，
	 * 能拿到前台时 `focus()` 也会顺带生效。
	 */
	/**
	 * @returns `true` = 已经处理完（提到前台 / 它已经是前台）⇒ 调用方可以停止重试。
	 */
	/** @param preferred 已知就是桌面窗口那一扇（例如刚 attach 的视图所在窗口）⇒ 优先提它。 */
	private _raiseDesktopWindow(ideWindowId: number, reason: string, preferred?: BaseWindow): boolean {
		const ideWins = new Set<BaseWindow>();
		for (const w of this._windowsMainService.getWindows()) {
			if (w.win) {
				ideWins.add(w.win);
			}
		}
		const candidates: BaseWindow[] = [
			...(preferred ? [preferred] : []),
			...this._views.desktopWindowsOtherThan(ideWindowId),
			...BaseWindow.getAllWindows().filter(w => !ideWins.has(w)),
		].filter(w => !w.isDestroyed() && w.isVisible());
		const desk = candidates[0];
		if (!desk) {
			return false;   // 还没可见 ⇒ 继续等（启动期窗口要十几秒才 materialize）
		}
		if (desk.isFocused()) {
			return true;    // 已经是前台 ⇒ 收工
		}
		try {
			if (desk.isMinimized()) {
				desk.restore();
			}
			desk.setAlwaysOnTop(true);
			desk.focus();
			desk.setAlwaysOnTop(false);
		} catch (e) {
			this._logService.warn(`[dshHarness] desktop 模式：桌面窗口提到前台失败（${reason}）：${String((e as Error)?.message ?? e)}`);
			return true;
		}
		this._logService.info(`[dshHarness] desktop 模式：桌面窗口 ${desk.id} 提到前台（${reason}；focused=${desk.isFocused()}）`);
		return true;
	}

	/**
	 * 一键准备：缺 Node 就下载托管 Node，然后启动 Host。
	 *
	 * ★ 2026-11-09 单版本模型：不再「缺 dsh 就 npm 安装 latest 并设 current」。
	 *   dsh 随应用发版内置（构建期 pin），缺了 = 安装包不完整 ⇒ 明确报错、请重装应用，
	 *   **不联网下载、不写 userData/dsh-home**。
	 *   `_discover` / `_upgrade`（版本发现 + 快照切换闸门）已随多版本模型一起下线。
	 */
	private _bootstrap(args: IDshBootstrapArgs): Promise<IDshHostStatus> {
		if (!this._bootstrapping) {
			// B 壳只发空选项时，沿用主进程预热 / 上次落盘的完整选项；否则会把
			// `keepAlive` 降成 false，应用退出即杀 Host，下次启动永远冷启动 ✗。
			const start = this._bootstrapStartOptions(args.start);
			this._prewarmedWith = undefined;
			this._rememberStart(start);
			this._bootstrapping = (async () => {
				let node: IResolvedNode;
				try {
					node = await this._runtime.resolveNode(start.nodePath);
				} catch (e) {
					if (!(e instanceof DshRuntimeError) || e.code !== 'node-missing' || start.nodePath?.trim()) {
						throw e;
					}
					this._onDidProgress.fire('正在下载并校验托管 Node…');
					const installed = await this._runtime.installNode(this._fetch, { mirror: args.nodeMirror });
					this._onDidProgress.fire(`托管 Node ${installed.version} 已就绪`);
					node = await this._runtime.resolveNode(undefined);
				}
				// 内置 dsh 必须随包存在；缺了让 `_requireBundled()` 的明确错误直接透出。
				await this._runtime.resolveDsh(start.runtimePath, node);
				this._onDidProgress.fire('正在启动 Host…');
				return this._supervisor.start(start);
			})().finally(() => this._bootstrapping = undefined);
		}
		return this._bootstrapping;
	}

	/** 已装插件 + 启停状态（= 是否在 profile 的 `dsh.profile.bundles` 里）；插件中心的行数据。 */
	private async _listPluginsWithActivation(): Promise<IDshPluginInfo[]> {
		const pkg = await this._pluginActivation.read();
		return this._supervisor.listPlugins().map(p => {
			const json = this._readPluginPackageJson(p.name);
			return {
				...p,
				enabled: isBundleEnabled(pkg, p.name),
				// 2026-10-16（重构 1.1，清单驱动的壳）：清单一并下发，渲染端的 ActivityBar / 页面路由都按它算，
				// 不再靠壳里的硬编码表。读不动/不合法 ⇒ 不带 manifest（该插件不激活模块，不猜字段）。
				manifest: this._readPluginManifest(p.name, json),
				// 2026-10-22：已迁成 React 工作台 ⇒ 编辑区改开 'workbench' 视图（判据见 hasWorkbenchClient）
				...(hasWorkbenchClient(json) ? { workbenchClient: true } : {}),
			};
		});
	}

	/**
	 * 「以安全模式重启 / 恢复插件并重启」在 desktop-only 壳里的落地（2026-11-24）。
	 *
	 * A 方案由 IDE 渲染进程的 `DshHarnessService` 把停用清单记进 IStorageService；B 方案没有
	 * IDE 窗口 ⇒ 备份落在主进程 `<userData>/dsh-run/desktop-safe-mode.json`，读回时同样过
	 * `validateSafeModeBackup` 白名单。两条路径不会同时活跃，不会互相覆盖。
	 */
	private async _applyDesktopSafeMode(restore: boolean): Promise<void> {
		const file = join(this._userDataPath, 'dsh-run', 'desktop-safe-mode.json');
		const readBackup = async (): Promise<string[]> => {
			try {
				return validateSafeModeBackup(JSON.parse(await fsp.readFile(file, 'utf8')));
			} catch {
				return [];
			}
		};
		if (restore) {
			for (const name of await readBackup()) {
				try {
					await this._pluginActivation.setEnabled(name, true);
				} catch (e) {
					this._logService.warn(`[dshHarness] desktop safe mode: 恢复 ${name} 失败：${String((e as Error)?.message ?? e)}`);
				}
			}
			await fsp.rm(file, { force: true }).catch(() => undefined);
			return;
		}
		const plugins = await this._listPluginsWithActivation().catch(() => [] as IDshPluginInfo[]);
		const names = safeModeDisablePlan(plugins);
		const backup = [...new Set([...(await readBackup()), ...names])];
		for (const name of names) {
			try {
				await this._pluginActivation.setEnabled(name, false);
			} catch (e) {
				this._logService.warn(`[dshHarness] desktop safe mode: 停用 ${name} 失败：${String((e as Error)?.message ?? e)}`);
			}
		}
		await fsp.mkdir(join(this._userDataPath, 'dsh-run'), { recursive: true }).catch(() => undefined);
		await fsp.writeFile(file, JSON.stringify(backup)).catch(e => this._logService.warn(`[dshHarness] desktop safe mode: 备份写盘失败：${String((e as Error)?.message ?? e)}`));
	}

	private _readPluginPackageJson(name: string): unknown {
		try {
			return JSON.parse(readFileSync(join(this._supervisor.profileDirectory(), 'node_modules', ...name.split('/'), 'package.json'), 'utf8'));
		} catch {
			return undefined;
		}
	}

	/** 读一个已装插件的 `vssaros` 清单并校验；不合法返回 undefined 并记日志。 */
	private _readPluginManifest(name: string, json: unknown): IVssarosPluginManifest | undefined {
		try {
			const raw = (json as { vssaros?: unknown } | undefined)?.vssaros;
			if (raw === undefined) {
				return undefined;
			}
			const { manifest, error } = tryParseVssarosManifest(raw, { pluginName: name, builtin: isBuiltinPluginName(name) });
			if (!manifest) {
				this._logService.info(`[dshHarness] ${name} 的 vssaros 清单不合法（不激活它的模块）：${error}`);
				return undefined;
			}
			return manifest;
		} catch {
			return undefined;
		}
	}

	/**
	 * 随包模块插件清单（含 profile 里的实装版本）——插件中心「随包」段的数据源。
	 *
	 * 枚举根 = `_bundledPluginsRoot`（与 bridge / chat-surface 的解析同源，否则会出现"列表里有、
	 * 装的时候找不到"）；已装信息复用 `_listPluginsWithActivation()`（同一口径：**停用**的包也要让
	 * 界面能说清"装了但关着"）。读不动/非模块包不静默丢——`listBundledPlugins` 会把它们放进
	 * `problems`，这里落一条日志（探针排障要看得出"目录里有东西却没列出来"）。
	 */
	private async _listBundledPlugins(): Promise<IDshBundledPluginRow[]> {
		const { packages, problems } = listBundledPlugins(this._bundledPluginsRoot);
		if (problems.length) {
			this._logService.info(`[dshHarness] 随包插件目录 ${this._bundledPluginsRoot}：${problems.join('；')}`);
		}
		// 插件补丁（P2）：界面清单用提升后的版本，否则 profile 里的新版本会被判成 downgradable（「改回」）。
		return mergeBundledWithInstalled(effectivePackages(packages, this._pluginOverrides), await this._listPluginsWithActivation());
	}

	/**
	 * 把 `providers.sync` 负载里的 baseURL 换成**计费探针代理**地址（真实网关地址登记到代理表）。
	 *
	 * 失败（代理起不来）时**原样返回**：宁可这一轮没有积分，也绝不能让模型接入断掉（可降级原则）。
	 */
	private async _rewriteForCreditProxy(args: IBridgeProvidersSyncArgs): Promise<IBridgeProvidersSyncArgs> {
		try {
			const providers = await Promise.all(args.providers.map(async p => ({
				...p,
				baseURL: await this._creditProxy.routeBaseURL(p.route, p.baseURL),
			})));
			return { ...args, providers };
		} catch (e) {
			this._logService.warn(`[dshCredit] 探针代理未就绪，本次按直连下发（本轮积分不可见）: ${String((e as Error)?.message ?? e)}`);
			return args;
		}
	}

	/**
	 * 反向 `credit.route`（Host → 主进程）：dsh 侧自持的 provider（CodeBuddy，见
	 * `dsh-plugins/vssaros-bridge/lib/codebuddy.js`）登记"路由 → 真实网关"，拿回代理地址写进它自己的路由。
	 *
	 * 与 `_rewriteForCreditProxy` 同一个代理、同一套地址（固定端口 + 落盘 secret ⇒ 跨重启不变）✓。
	 * 负载不合规 ⇒ **抛**（Host 侧据此退回直连；主进程不替它猜）。
	 */
	private async _handleCreditRoute(request: IBridgeReverseRequest): Promise<IBridgeCreditRouteResult> {
		// 取证面包屑：2026-10-22 那次冻结前最后一条日志正是本方法（`credit.route 已登记`）✓
		markMainThreadPhase('credit-route');
		if (!validateCreditRouteArgs(request.params)) {
			throw new Error('credit.route: 负载未通过校验（route 须为 vssaros-*，baseURL 须为 https 或本机地址）');
		}
		const { route, baseURL } = request.params;
		const proxied = await this._creditProxy.routeBaseURL(route, baseURL);
		this._logService.info(`[dshCredit] credit.route: ${route} 已登记（dsh 侧自持 provider）`);
		return { baseURL: proxied };
	}

	/** 反向 `tof.changed`：广播给各窗口（渲染进程据此经 `tof.status` / `tof.ticket` 重读）。 */
	private async _handleTofChanged(): Promise<{ ok: true }> {
		this._onDidChangeTof.fire();
		return { ok: true };
	}

	/**
	 * 计费样本落点：① 落日志（核对"代理是否真的抓到了积分"）；② 推给 dsh 页面，
	 * 由 chat-surface 的回合页脚渲染「积分」chip（含按回合时间窗归属）。
	 *
	 * 推送负载只带展示数值与归属线索（route/model/at/credit/status），**不含**请求体或凭据。
	 */
	private _onCreditSample(sample: IDshCreditSample): void {
		const credit = sample.credit === undefined ? '(该响应无 credit 字段)' : sample.credit;
		this._logService.info(`[dshCredit] route=${sample.route} model=${sample.model ?? '?'} status=${sample.status ?? '?'} credit=${credit}`);
		const payload: IBridgeCreditRecordArgs = {
			route: sample.route,
			...(sample.model === undefined ? {} : { model: sample.model }),
			...(sample.credit === undefined ? {} : { credit: sample.credit }),
			...(sample.status === undefined ? {} : { status: sample.status }),
			at: sample.at,
		};
		// ★★ 2026-10-20：**新链路** —— 交给 Host 按 LLM 调用区间归属到 (会话, 回合)，写进会话日志，
		//   再由投影 `vssaros-credit` 推给页面（见 dsh-plugins/vssaros-bridge/lib/credit.js 文件头）。
		//   fire-and-forget：桥不在 / Host 过旧（method not found）都只记一行，不影响旧链路。
		const bridge = this._supervisor.bridge;
		if (bridge) {
			void bridge.call<IBridgeCreditRecordResult>(DshBridgeMethod.CreditRecord, payload, 5_000).then(
				r => this._logService.info(r?.matched
					? `[dshCredit] → 归属 ${r.sessionId ?? '?'} 第 ${r.turn ?? '?'} 轮${r.appended ? '' : '（未写入会话日志）'}${r.ambiguous ? '（同模型并发，取最可能的一个）' : ''}`
					: `[dshCredit] → 暂未归属（${r?.pending ? '等待调用结束' : (r?.reason ?? '未知')}）`),
				e => this._logService.info(`[dshCredit] → 桥入账失败（旧链路兜底）：${String((e as Error)?.message ?? e)}`));
		}
		// 旧链路**保留一个版本**作兜底：页面优先读投影，投影没有该回合时才用这些广播样本按时间窗估算。
		this._views.pushCredit(payload);
	}

	/** 清单 + HMR 状态（HMR 决定改完组合是热重载还是需重启）。 */
	private async _pluginActivationSnapshot(): Promise<IDshPluginActivationSnapshot> {
		return { plugins: await this._listPluginsWithActivation(), hmr: await this._pluginActivation.hmrState() };
	}

	listen<T>(_ctx: TContext, event: string): Event<T> {
		if (event === DshHarnessChannelEvent.OnDidChangeDesktopUpdate) {
			return this._desktopUpdates?.onDidChange as Event<T> ?? Event.None;
		}
		if (event === DshHarnessChannelEvent.OnDidChangeStatus) {
			return this._onDidChangeStatus.event as Event<T>;
		}
		if (event === DshHarnessChannelEvent.OnDidProgress) {
			return this._onDidProgress.event as Event<T>;
		}
		if (event === DshHarnessChannelEvent.OnDidWorkspaceSync) {
			return this._workspaces.onDidSync as Event<T>;
		}
		if (event === DshHarnessChannelEvent.OnDidPageEvent) {
			return this._views.onDidPageEvent as Event<T>;
		}
		if (event === DshHarnessChannelEvent.OnDidChangePlugins) {
			return this._onDidChangePlugins.event as Event<T>;
		}
		if (event === DshHarnessChannelEvent.OnIdeRequest) {
			return this._onDidIdeRequest.event as Event<T>;
		}
		if (event === DshHarnessChannelEvent.OnDidChangeTof) {
			return this._onDidChangeTof.event as Event<T>;
		}
		throw new Error(`[dshHarness] unknown event: ${event}`);
	}

	async call<T>(_ctx: TContext, command: string, arg?: any): Promise<T> {
		return this._call(command, arg) as Promise<T>;
	}

	private async _call(command: string, arg: any): Promise<unknown> {
		switch (command) {
			case DshHarnessChannelCommand.DesktopUpdateStatus:
				return this._desktopUpdates?.snapshot;
			case DshHarnessChannelCommand.DesktopUpdateOpen:
				// The renderer fallback carries restart intent separately from opening or advancing an update.
				if (arg?.restart === true) {
					if (arg?.stopActivity === true) {
						await this._stopSessionsForAppUpdate();
						await this._desktopUpdates?.restartAfterStoppingSessions();
					} else {
						await this._desktopUpdates?.restartUpdate();
					}
				} else if (arg?.confirm === true) {
					await this._desktopUpdates?.confirmUpdate();
				} else {
					await this._desktopUpdates?.checkForUpdates();
				}
				return undefined;
			case DshHarnessChannelCommand.DesktopUpdateSkip:
				if (typeof arg?.version === 'string') { await this._desktopUpdates?.skip(arg.version); }
				return undefined;
			case DshHarnessChannelCommand.GetStatus:
				return this._supervisor.status;
			// ★★ 2026-10-30（真机 P0：打包 exe 的更新面板红字 `Failed to fetch`）：
			//   渲染进程检查更新走的是浏览器 fetch/XHR ⇒ 更新源（内网静态托管）**不发 CORS 头**
			//   ⇒ 响应被浏览器拦掉 ⇒ JS 只能看到 "Failed to fetch"（saros-pocket 同坑有据可查）。
			case DshHarnessChannelCommand.CheckAppUpdate: {
				try {
					const feedUrl = this._getAppUpdateFeedUrl?.();
					if (!feedUrl) {
						return { ok: false, error: '这个构建没有可用的更新源，或更新已被禁用，请手动下载安装包' };
					}
					if (!/^https?:\/\//i.test(feedUrl)) {
						return { ok: false, error: '非法的更新源地址' };
					}
					const url = toAppUpdateCheckUrl(feedUrl);
					const platform = new URL(url).pathname.split('/')[3] ?? 'unknown';
					const res = await this._fetch(url);
					const body = await res.text();
					this._logService.info(`[dshHarness] app update check: platform=${platform} status=${res.status}`);
					if (!res.ok && res.status !== 204) {
						const error = res.status === 410 && /^win32-(x64|arm64|ia32)$/.test(platform)
							? '系统级安装版已停止支持，请手动迁移到 User 用户级安装版'
							: `更新源返回 HTTP ${res.status}（渠道 ${platform}）`;
						return { ok: false, status: res.status, platform, error };
					}
					return { ok: true, status: res.status, body, platform };
				} catch (e) {
					return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) };
				}
			}
			case DshHarnessChannelCommand.Start: {
				const opts = (arg ?? {}) as IDshHostStartOptions;
				// 主进程抢先启动过（`_eagerPrewarm`）：选项与抢先那次相同 → 直接复用（这正是"零等待"）；
				// 不同（用户改了 runtimePath/工作区/技能库…）→ 重启，避免"跑着旧配置却被当成新配置"。
				// running 与 starting 都算：starting 时 restart 会先取消在途启动，否则调用方会拿到
				// 旧选项起出来的 Host。
				const prewarmLive = this._supervisor.status.state === 'running' || this._supervisor.status.state === 'starting';
				if (this._prewarmedWith && prewarmLive && !sameStartOptions(this._prewarmedWith, opts)) {
					this._logService.info('[dshHarness] prewarmed Host started with different options; restarting to match the renderer request');
					this._prewarmedWith = undefined;
					const restarted = await this._supervisor.restart(opts);
					this._rememberStart(opts);
					return restarted;
				}
				this._prewarmedWith = undefined;
				const started = await this._supervisor.start(opts);
				this._rememberStart(opts);
				return started;
			}
			case DshHarnessChannelCommand.Stop:
				return this._supervisor.stop();
			// ★ 2026-10-29：升级安装前释放 native 模块的文件锁（dsh Host 是 detached 常驻的 ⇒ 锁着 koffi.node
			//   ⇒ 安装器删不掉 ⇒「错误代码 5」⇒ 半装状态）。见 supervisor 的 `releaseHost` 注释。
			case DshHarnessChannelCommand.ReleaseHost:
				return this._supervisor.releaseHost();
			case DshHarnessChannelCommand.Restart:
				try {
					return await this._supervisor.restart(arg as IDshHostStartOptions);
				} catch (error) {
					this._views.cancelHostRestart();
					throw error;
				}
			case DshHarnessChannelCommand.BeginHostRestart:
				this._views.beginHostRestart();
				return;
			case DshHarnessChannelCommand.GetLog:
				return this._supervisor.getLog();
			case DshHarnessChannelCommand.RequestActionConsent: {
				// 渲染侧 → 主进程 → 桥 → Host 的审批服务（卡片由 `dsh-client-ui-approval` 渲染）⇒ 与 dsh 侧
				// 能力**同一张**卡；fail-closed 与超时口径都在 supervisor 那一层（README 4.84 / 4.86）。
				const consent = arg as { title?: string; detail?: string } | undefined;
				const allowed = await this._supervisor.requestActionConsent({
					toolName: 'canvas',
					reason: String(consent?.title ?? 'IDE 侧能力请求执行有副作用的操作'),
					...(consent?.detail ? { displayReason: { zh: String(consent.detail) } } : {}),
				});
				return { allowed };
			}
			case DshHarnessChannelCommand.ConfirmUserAction: {
				// 用户主动发起的操作（市场「安装」）：原生模态框，挂在当前焦点窗口上（用户正在点的那个）。
				// 不走 Host 审批服务：那条要求处在 agent 回合里，界面点击没有回合 ⇒ 当场被拒（见命令定义处注释）。
				const a = (arg ?? {}) as { title?: unknown; detail?: unknown; confirmLabel?: unknown };
				const title = String(a.title ?? '确认操作').slice(0, 200);
				const detail = String(a.detail ?? '').slice(0, 4000);
				const confirmLabel = typeof a.confirmLabel === 'string' && a.confirmLabel.trim() ? a.confirmLabel.trim().slice(0, 20) : '继续';
				const options = { type: 'warning' as const, title: 'VsSaros', message: title, detail, buttons: [confirmLabel, '取消'], defaultId: 1, cancelId: 1, noLink: true };
				const parent = BaseWindow.getFocusedWindow();
				const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
				this._logService.info(`[dshHarness] confirmUserAction「${title}」⇒ ${response === 0 ? '允许' : '取消'}（父窗口 ${parent ? parent.id : '无'}）`);
				return { allowed: response === 0 };
			}
			case DshHarnessChannelCommand.ListPlugins:
				return this._listPluginsWithActivation();
			case DshHarnessChannelCommand.GetPluginActivation:
				return await this._pluginActivationSnapshot();
			case DshHarnessChannelCommand.SetPluginEnabled: {
				const { name, enabled } = (arg ?? {}) as { name?: unknown; enabled?: unknown };
				if (typeof name !== 'string' || !name.trim() || typeof enabled !== 'boolean') {
					throw new Error('[dshHarness] setPluginEnabled: 需要 { name: string, enabled: boolean }');
				}
				const pluginName = name.trim();
				// 只允许切换 profile 里真实存在的插件（防手改组合凭空塞条目）。
				if (!this._supervisor.listPlugins().some(p => p.name === pluginName)) {
					throw new Error(`[dshHarness] setPluginEnabled: profile 里没有这个插件：${pluginName}`);
				}
				const { changed } = await this._pluginActivation.setEnabled(pluginName, enabled);
				if (changed) {
					this._onDidChangePlugins.fire();
				}
				return { ...await this._pluginActivationSnapshot(), changed };
			}
			case DshHarnessChannelCommand.GetRuntimeInfo:
				return this._runtime.getInfo();
			// ★ 2026-11-09 单版本模型：`InstallRuntime` / `SetCurrentRuntime` / `Upgrade` 三个 IPC
			//   随「用户自由切 runtime」一起下线；枚举也已删除，误调用会走 default 报未知命令。
			case DshHarnessChannelCommand.InstallNode: {
				const a = (arg ?? {}) as { mirror?: string; version?: string };
				const r = await this._runtime.installNode(this._fetch, a);
				return { version: r.version, path: r.path };
			}
			case DshHarnessChannelCommand.Bootstrap:
				return this._bootstrap(arg as IDshBootstrapArgs);
			case DshHarnessChannelCommand.SetWindowWorkspaces: {
				const a = arg as { windowId: unknown; paths: unknown };
				if (typeof a?.windowId !== 'number') {
					throw new Error('[dshHarness] setWindowWorkspaces: windowId required');
				}
				return this._workspaces.setWindowWorkspaces(a.windowId, a.paths);
			}
			case DshHarnessChannelCommand.EnsureWorkspaces: {
				// ★ 2026-10-26：「从 .code-workspace 导入多根工作区」—— 登记**与窗口无关**的一批根。
				//   不能走 SetWindowWorkspaces（那条是按窗口**整体替换**的 ⇒ 会把窗口自己的目录顶掉 ✗）。
				const a = arg as { paths: unknown };
				return this._workspaces.ensurePaths(a?.paths);
			}
			case DshHarnessChannelCommand.SetWorkspaceContext: {
				// 运行期工作区上下文（2026-10-17）：形状先在这里卡住（畸形载荷不出进程 ✓），
				// 能不能**真的生效**由 Host 回执（`applied`）说了算 —— 见 supervisor 的同名方法 ✓。
				if (!validateWorkspaceContextArgs(arg)) {
					throw new Error('[dshHarness] setWorkspaceContext: 载荷形状不合法（workspaceId/workspaceRoot/relatedRoots/windowId/at）');
				}
				return this._supervisor.setWorkspaceContext(arg as IBridgeWorkspaceContextArgs);
			}
			case DshHarnessChannelCommand.GetWorkspaceSync:
				return this._workspaces.state;
			case DshHarnessChannelCommand.ListWorkspaces: {
				const bridge = this._supervisor.bridge;
				return bridge ? bridge.call<IBridgeWorkspace[]>(DshBridgeMethod.WorkspaceList, undefined, 10_000) : [];
			}
			case DshHarnessChannelCommand.StartSession: {
				const a = arg as IBridgeSessionStartArgs;
				if (a?.roots !== undefined && !validateSessionRootSet({ workspaceId: a.workspaceId, roots: a.roots, rootSetVersion: a.rootSetVersion })) {
					throw new Error('[dshHarness] startSession: workspace roots payload is invalid');
				}
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] startSession: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				// 建会话/接管会话可能要先落工作区记录，给足时间；prompt 只投递消息，不等模型跑完。
				const ts = Date.now();
				const r = await bridge.call<IBridgeSessionStartResult>(DshBridgeMethod.SessionStart, a, 120_000);
				// 诊断：这条与 workspace 注册共用 dsh 的注册表排队器，耗时能直接看出"聊天要等多久"。
				this._logService.info(`[dshHarness] session.start: ${Date.now() - ts} ms (${a?.sessionId ?? ''})`);
				return r;
			}
			case DshHarnessChannelCommand.RunSession: {
				const a = arg as IBridgeSessionRunArgs;
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] runSession: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				// 要等整个回合跑完：超时给足（桥侧 runs.run 自身有 120s 默认上限，这里再加余量）。
				const ts = Date.now();
				const r = await bridge.call<IBridgeSessionRunResult>(DshBridgeMethod.SessionRun, a, (a?.timeoutMs ?? 120_000) + 30_000);
				this._logService.info(`[dshHarness] session.run: ${Date.now() - ts} ms (${a?.sessionId ?? ''}, stop=${r?.stopReason ?? '?'})`);
				return r;
			}
			case DshHarnessChannelCommand.CancelSession: {
				const a = arg as IBridgeSessionCancelArgs;
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] cancelSession: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				return bridge.call<IBridgeSessionCancelResult>(DshBridgeMethod.SessionCancel, a, 10_000);
			}
			// ─── 插件商城（方案 5.16 批次 2，只读面）：数据源是 Host 的 pluginManager。
			// 控制桥不可用时**明确报错**（不静默返回空——UI 要能区分"没插件"与"Host 没起来"）。
			case DshHarnessChannelCommand.ListBundledPlugins:
				return await this._listBundledPlugins();
			case DshHarnessChannelCommand.InstallBundledPlugin: {
				const { name } = (arg ?? {}) as { name?: unknown };
				if (typeof name !== 'string' || !name.trim()) {
					throw new Error('[dshHarness] installBundledPlugin: 需要 { name: string }');
				}
				const row = (await this._listBundledPlugins()).find(r => r.name === name.trim());
				if (!row) {
					throw new Error(`[dshHarness] installBundledPlugin: 随包里没有这个插件：${name}`);
				}
				const result = await this._supervisor.installBundledPlugin(row.name, row.dir);
				// 装上了就该让模块 ActivityBar 重算（与插件中心的启停同一事件）。
				if (result.changed) {
					this._onDidChangePlugins.fire();
				}
				return result;
			}
			/**
			 * 本地目录安装（**不走商城那条**）。
			 *
			 * 商城那条（`InstallDshPlugin` → Host 内 pluginManager）在**全新 profile** 上会把未被
			 * lockfile 声明的那棵树剪掉（实测 `Packages: -43`）并判 `operation-error`——首启用户
			 * 点"安装"必失败（README 4.86）。本地目录改由主进程暂存 + `dsh plugin add`，与随包一键安装、
			 * 启动时装伴生插件同源，已在新 profile 上验证可用。注册表 / git / tarball 仍走商城那条。
			 */
			case DshHarnessChannelCommand.InstallLocalPlugin: {
				const { spec } = (arg ?? {}) as { spec?: unknown };
				if (typeof spec !== 'string' || !spec.trim()) {
					throw new Error('[dshHarness] installLocalPlugin: 需要 { spec: string }');
				}
				const dir = localPluginDir(spec);
				if (!dir) {
					throw new Error(`[dshHarness] installLocalPlugin: 只接受本地绝对路径（注册表 / git / tarball 请走商城那条），收到：${spec.trim().slice(0, 120)}`);
				}
				const local = await this._supervisor.installLocalPlugin(dir);
				if (local.changed) {
					this._onDidChangePlugins.fire();
				}
				return local;
			}
			/**
			 * 按 **spec** 安装（`{ spec, name }`）——**不走商城那条**，理由与 `InstallLocalPlugin` 完全相同
			 * （全新 profile 上 Host 的 pluginManager 会 `operation-error` ✗），但 spec 不限于本地目录：
			 * 注册表 / git / tarball 都交给主进程的 `dsh plugin add` ✓。
			 *
			 * `name` 必填：装完要读 `<profile>/node_modules/<name>/package.json` 核对版本 ⇒ 名字由**预检结果**
			 * 给（界面侧选路真源 `agentStudio/common/dshPluginTransport.ts` 要求 `kind==='registry'` 且有名字
			 * 才走这条 ✓）。
			 */
			case DshHarnessChannelCommand.ListThirdPartyPlugins:
				// 只读 profile 的 package.json + node_modules 版本，不碰 Host（Host 没起来也能看）✓
				return this._supervisor.listThirdPartyPlugins();
			case DshHarnessChannelCommand.UpgradeThirdPartyPlugin: {
				const a = arg as { name?: unknown };
				const name = typeof a?.name === 'string' ? a.name.trim() : '';
				if (!name) {
					throw new Error('[dshHarness] upgradeThirdPartyPlugin: 需要 { name: string }');
				}
				const upgraded = await this._supervisor.upgradeThirdPartyPlugin(name);
				// N-5：升级成功且实际发生变化时立刻置脏指纹缓存（参照相邻 InstallPluginSpec 的 changed 口径），
				// 不必等 Host 再次进入 running；否则已打开视图的下次新建视图前指纹可能仍旧。
				if (upgraded.changed) {
					this._onDidChangePlugins.fire();
				}
				return upgraded;
			}
			case DshHarnessChannelCommand.InstallPluginSpec: {
				const { spec, name } = (arg ?? {}) as { spec?: unknown; name?: unknown };
				if (typeof spec !== 'string' || !spec.trim()) {
					throw new Error('[dshHarness] installPluginSpec: 需要 { spec: string }');
				}
				if (typeof name !== 'string' || !name.trim()) {
					throw new Error('[dshHarness] installPluginSpec: 需要 { name: string }（装完用它核对版本）');
				}
				const installed = await this._supervisor.installPluginSpec(spec, name);
				if (installed.ok) {
					this._recordMarketplacePluginInstalled(name.trim(), installed.version ?? installed.bundledVersion);
				}
				if (installed.changed) {
					this._onDidChangePlugins.fire();
				}
				return installed;
			}
			case DshHarnessChannelCommand.InstallMarketplaceWorkbench: {
				// ★ 2026-10-22：装**外部发布源**的工作台（GitHub Release tarball）。
				//   主进程做「下载 → 校验 sha256 → `dsh plugin add file:<tgz>`」——
				//   renderer 侧没有 sha256 实现（算不了）且不该依赖外部扩展的下载命令 ✓。
				const { url, sha256, name, bytes } = (arg ?? {}) as { url?: unknown; sha256?: unknown; name?: unknown; bytes?: unknown };
				if (typeof url !== 'string' || !url.trim()) {
					throw new Error('[dshHarness] installMarketplaceWorkbench: 需要 { url: string }');
				}
				if (typeof name !== 'string' || !name.trim()) {
					throw new Error('[dshHarness] installMarketplaceWorkbench: 需要 { name: string }（装完用它核对版本）');
				}
				if (typeof sha256 !== 'string' || !sha256.trim()) {
					throw new Error('[dshHarness] installMarketplaceWorkbench: 需要 { sha256 }（没有校验值就不装）');
				}
				const expectedBytes = typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : undefined;
				const tmpDir = join(app.getPath('temp'), 'vssaros-marketplace');
				const downloaded = await downloadAndVerify(url.trim(), sha256.trim(), expectedBytes, tmpDir);
				if (!downloaded.ok || !downloaded.filePath) {
					// 校验没过 ⇒ 文件没落盘（下载失败/校验失败都在写盘前返回）⇒ 只需清一次（幂等）✓
					await removeDownloaded(downloaded.filePath);
					return {
						name: name.trim(), ok: false, bundledVersion: '', changed: false,
						error: downloaded.error ?? '下载或校验失败',
					};
				}
				try {
					// `file:` spec 必须是**绝对路径 + 正斜杠**（`file:G:\x` 会被 pnpm 当相对路径 ⇒ ENOENT）✓
					const spec = toFileSpec(downloaded.filePath);
					const installed = await this._supervisor.installPluginSpec(spec, name.trim());
					if (installed.ok) {
						this._recordMarketplacePluginInstalled(name.trim(), installed.version ?? installed.bundledVersion);
					}
					if (installed.changed) {
						this._onDidChangePlugins.fire();
					}
					return installed;
				} finally {
					// 临时 tarball 装完即删（不留在磁盘上）✓
					await removeDownloaded(downloaded.filePath);
				}
			}
			case DshHarnessChannelCommand.ListDshBundles: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] listDshBundles: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				return bridge.call<IBridgeBundleInfo[]>(DshBridgeMethod.BundlesList, undefined, 20_000);
			}
			case DshHarnessChannelCommand.ListDshPluginRows: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] listDshPluginRows: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				return bridge.call<IBridgePluginRow[]>(DshBridgeMethod.PluginsList, undefined, 20_000);
			}
			case DshHarnessChannelCommand.GetDshPluginRegistries: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] getDshPluginRegistries: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				return bridge.call<IBridgePluginRegistries>(DshBridgeMethod.PluginRegistries, undefined, 20_000);
			}
			case DshHarnessChannelCommand.GetDshPluginInventory: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] getDshPluginInventory: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				return bridge.call<IBridgePluginInventory>(DshBridgeMethod.PluginInventory, undefined, 20_000);
			}
			// 组合包启停（方案 5.16 批次 3）：Host 运行时经 `pluginManager.setBundleEnabled`（它自己的
			// 写锁 + application 语义）；Host 未运行时降级为直接改 profile 的 `dsh.profile.bundles` ——
			// 同一份真源、同一落盘形态，界面据 `via` 如实说明。
			case DshHarnessChannelCommand.SetDshBundleEnabled: {
				const a = arg as IBridgeBundleToggleArgs;
				if (!validateBundleToggleArgs(a)) {
					throw new Error('[dshHarness] setDshBundleEnabled: 需要 { name: string, enabled: boolean }');
				}
				const name = a.name.trim();
				if (!a.enabled && isBundleDisableForbidden(name)) {
					throw new Error(`${name} 是 Host 运行所必需（基础组合 / 控制桥），不能停用`);
				}
				// 只允许切换 profile 里真实存在的包（防手改组合凭空塞条目）。
				if (!this._supervisor.listPlugins().some(p => p.name === name)) {
					throw new Error(`[dshHarness] setDshBundleEnabled: profile 里没有这个插件：${name}`);
				}
				// 组合包启停走 Host 实时重组时可能写依赖树（文件级兜底只改 package.json，物化也无害）。
				await this._supervisor.ensureProfileWritable();
				const bridge = this._supervisor.bridge;
				if (bridge) {
					const r = await bridge.call<IBridgePluginChangeResult>(DshBridgeMethod.BundleSetEnabled, { name, enabled: a.enabled }, 60_000);
					if (r.changed) {
						this._onDidChangePlugins.fire();
					}
					// Host **没能真的应用**（`application: 'failed'`）⇒ 退回**文件级**写入（写 `dsh.profile.bundles`，
					// 我们既有的 `via: 'file'` 口径）。起因（README 4.51/4.52）：dsh 的实时重组要求 profile 有
					// root Include entry（宿主原文 `dsh: profile reload requires the root Include entry`），
					// 我们的启动路径不满足 ⇒ 实时那条必然失败。**切换不该白点一次**：写盘后 HMR 生效或下次启动生效。
					if (r.application === 'failed') {
						const { changed } = await this._pluginActivation.setEnabled(name, a.enabled);
						if (changed) {
							this._onDidChangePlugins.fire();
						}
						const snapshot = await this._pluginActivationSnapshot();
						return {
							...snapshot,
							changed: changed || r.changed,
							via: 'file' as const,
							// HMR `active` ⇒ 改 profile 组合会被串行热重载（约 2 秒）⇒ 按"已应用"报；
							// `disabled`/`unknown` ⇒ 要重启才生效（与 `IDshPluginActivationSnapshot.hmr` 的既有口径一致）。
							application: (snapshot.hmr === 'active' ? 'applied' : 'restart-required') as 'applied' | 'restart-required',
							...(r.error ? { errorCode: r.error } : {}),
							...(r.stage === undefined ? {} : { stage: r.stage }),
							...(r.diagnostic === undefined ? {} : { diagnostic: r.diagnostic }),
						} satisfies IDshPluginSetResult;
					}
					return {
						...await this._pluginActivationSnapshot(),
						changed: r.changed,
						via: 'host' as const,
						application: r.application,
						...(r.error ? { errorCode: r.error } : {}),
						// 失败在哪一步：Host 给了就透传（少了它，界面/探针只剩一个裸错误码，看不出该查哪儿）
						...(r.stage === undefined ? {} : { stage: r.stage }),
						// 原始诊断：`operation-error` 这类非预期异常只有它说得出原因（预期拒绝才有枚举码）
						...(r.diagnostic === undefined ? {} : { diagnostic: r.diagnostic }),
					} satisfies IDshPluginSetResult;
				}
				const { changed } = await this._pluginActivation.setEnabled(name, a.enabled);
				if (changed) {
					this._onDidChangePlugins.fire();
				}
				return { ...await this._pluginActivationSnapshot(), changed, via: 'file' as const, application: null } satisfies IDshPluginSetResult;
			}
			case DshHarnessChannelCommand.SetDshPluginRowEnabled: {
				const a = arg as IBridgePluginRowToggleArgs;
				if (!validatePluginRowToggleArgs(a)) {
					throw new Error('[dshHarness] setDshPluginRowEnabled: 需要 { entryId: string, enabled: boolean }');
				}
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] setDshPluginRowEnabled: 行级启停需要 Host 运行（控制桥不可用）');
				}
				const r = await bridge.call<IBridgePluginChangeResult>(DshBridgeMethod.PluginRowSetEnabled, { entryId: a.entryId.trim(), enabled: a.enabled }, 60_000);
				if (r.changed) {
					this._onDidChangePlugins.fire();
				}
				// Host **没能真的应用** ⇒ 退回**文件级**（写 profile 的 `cordis.patch.yml` 的 `disabled` 覆盖）。
				// 与组合包那条同一个起因（README 4.51/4.52：dsh 的实时重组要求 root Include entry，我们的启动
				// 路径不满足）⇒ 没有这一路，"禁用某一行"就是白点。`errorCode`/`stage`/`diagnostic` 照样带走。
				if (r.application === 'failed') {
					const row = await this._patchRowOf(a.entryId.trim());
					if (row) {
						const { changed } = await this._pluginActivation.setRowEnabled(row.patchId, a.enabled, row.moduleName);
						if (changed) {
							this._onDidChangePlugins.fire();
						}
						const snapshot = await this._pluginActivationSnapshot();
						return {
							changed: changed || r.changed,
							// 如实标注"走的是文件级"（同组合包那条）：界面据此**不会**说成"Host 热重载完成"
							via: 'file' as const,
							// 同组合包那条的口径：HMR `active` ⇒ 改 profile 组合会被热重载 ⇒ 按"已应用"报
							application: (snapshot.hmr === 'active' ? 'applied' : 'restart-required') as 'applied' | 'restart-required',
							target: r.target,
							...(r.error ? { errorCode: r.error } : {}),
							...(r.warnings ? { warnings: r.warnings } : {}),
							...(r.stage === undefined ? {} : { stage: r.stage }),
							...(r.diagnostic === undefined ? {} : { diagnostic: r.diagnostic }),
						} satisfies IDshPluginRowSetResult;
					}
				}
				return {
					changed: r.changed,
					via: 'host' as const,
					application: r.application,
					target: r.target,
					...(r.error ? { errorCode: r.error } : {}),
					...(r.warnings ? { warnings: r.warnings } : {}),
					...(r.stage === undefined ? {} : { stage: r.stage }),
					...(r.diagnostic === undefined ? {} : { diagnostic: r.diagnostic }),
				} satisfies IDshPluginRowSetResult;
			}
			// ─── 插件商城（方案 5.16 批次 4，安装面）────────────────────────────
			// 四件事都只有 Host 运行时才做得了（安装要用 profile 的写锁与 pnpm），控制桥不可用时
			// **明确报错**——不要给"装好了"的假象。超时按各自动作给：inspect 要查注册表（可能连续
			// 试几个源），install/remove 是 pnpm 长任务（首次装依赖可能几分钟）。
			case DshHarnessChannelCommand.InspectDshPlugin: {
				const a = arg as { spec?: string };
				if (!validateBundleInspectArgs(a)) {
					throw new Error('[dshHarness] inspectDshPlugin: 需要 { spec: 非空字符串（不含空白/引号） }');
				}
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] inspectDshPlugin: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				return bridge.call<IBridgeInspectResult>(DshBridgeMethod.BundleInspect, { spec: a.spec!.trim() }, 120_000);
			}
			case DshHarnessChannelCommand.InstallDshPlugin: {
				if (!validateBundleInstallArgs(arg)) {
					throw new Error('[dshHarness] installDshPlugin: 需要 { spec, requestId }（requestId 用于取消与进度关联）');
				}
				const a = arg as IBridgeInstallArgs;
				// Host 内 installBundle 直接写 profile 的 node_modules：共享态先物化，否则写进安装目录。
				await this._supervisor.ensureProfileWritable();
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] installDshPlugin: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				const r = await bridge.call<IBridgeInstallResult>(DshBridgeMethod.BundleInstall, {
					spec: a.spec.trim(),
					requestId: a.requestId,
					...(a.approvedBuilds?.length ? { approvedBuilds: a.approvedBuilds } : {}),
				}, 900_000);
				if (r.changed && !r.error) {
					// H-2：Host 内商城回退通道（pluginManager.installBundle）成功也写 marketplace 账本。
					for (const candidate of [r.target, a.spec.trim()]) {
						const name = marketplacePluginName(candidate);
						if (!name) { continue; }
						const installedVersion = this._readInstalledPluginVersion(name);
						if (!installedVersion) { continue; }
						this._recordMarketplacePluginInstalled(name, installedVersion);
						break;
					}
				}
				if (r.changed) {
					this._onDidChangePlugins.fire();
				}
				return r;
			}
			case DshHarnessChannelCommand.CancelDshPluginInstall: {
				if (!validateInstallCancelArgs(arg)) {
					throw new Error('[dshHarness] cancelDshPluginInstall: 需要 { requestId }');
				}
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] cancelDshPluginInstall: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				return bridge.call<IBridgeInstallCancelResult>(DshBridgeMethod.BundleInstallCancel, { requestId: (arg as IBridgeInstallCancelArgs).requestId }, 120_000);
			}
			case DshHarnessChannelCommand.RemoveDshPlugin: {
				if (!validateBundleRemoveArgs(arg)) {
					throw new Error('[dshHarness] removeDshPlugin: 需要 { name: 包名 }');
				}
				const a = arg as IBridgeRemoveArgs;
				// 同上：removeBundle 也会让 pnpm 重写 node_modules，共享态先物化。
				await this._supervisor.ensureProfileWritable();
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] removeDshPlugin: 控制桥不可用（Host 未运行或伴生插件未装）');
				}
				const r = await bridge.call<IBridgeInstallResult>(DshBridgeMethod.BundleRemove, { name: a.name.trim() }, 300_000);
				if (r.changed) {
					this._onDidChangePlugins.fire();
				}
				return r;
			}
			case DshHarnessChannelCommand.ProvidersSync: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] providersSync: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				if (!validateProvidersSyncArgs(arg)) {
					throw new Error('[dshHarness] providersSync: 负载未通过校验');
				}
				// 校验用**原始**负载（真实 https 网关地址）；下发前换成探针代理地址（也是校验允许的
				// `http://127.0.0.1:…`），真实地址只登记在代理表里、不进 profile。
				const rewritten = await this._rewriteForCreditProxy(arg);
				return bridge.call<IBridgeProvidersSyncResult>(DshBridgeMethod.ProvidersSync, rewritten, 60_000);
			}
			case DshHarnessChannelCommand.TofSync: {
				// 企业身份（TOF/OA 票据）同步到 dsh 侧（2026-10-21）。
				// ⚠ 票据是**凭据**：只经本机命名管道（IDE ⇄ Host，同信任域）过，绝不下发页面 ✓。
				// ⚠ 老 Host（桥里没有 tof.sync）会回 -32601 ⇒ 调用方必须能把它当"这条能力不存在"（可降级）✓。
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] tofSync: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				if (!validateTofSyncArgs(arg)) {
					throw new Error('[dshHarness] tofSync: 负载未通过校验');
				}
				return bridge.call<IBridgeTofSyncResult>(DshBridgeMethod.TofSync, arg, 30_000);
			}
			case DshHarnessChannelCommand.CodeBuddyStatus: {
				// dsh 侧 CodeBuddy 状态（2026-10-22）。老 Host 回 -32601 ⇒ 调用方当"这条能力不存在"（可降级）✓。
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] codeBuddyStatus: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				return bridge.call<IBridgeCodeBuddyStatus>(DshBridgeMethod.CodeBuddyStatus, {}, 10_000);
			}
			case DshHarnessChannelCommand.CodeBuddyImport: {
				// ⚠ token 是**凭据**：只经本机命名管道过，绝不下发页面；回执只有状态投影 ✓。
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] codeBuddyImport: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				if (!validateCodeBuddyImportArgs(arg)) {
					throw new Error('[dshHarness] codeBuddyImport: 负载未通过校验');
				}
				return bridge.call<IBridgeCodeBuddyImportResult>(DshBridgeMethod.CodeBuddyImport, arg, 60_000);
			}
			case DshHarnessChannelCommand.LightAIStatus: {
				// 状态里可能要做一次 /api/user/check（≤15s）⇒ 给 30s
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] lightAIStatus: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				return bridge.call<IBridgeLightAIStatus>(DshBridgeMethod.LightAIStatus, {}, 30_000);
			}
			case DshHarnessChannelCommand.LightAIImport: {
				// ⚠ cookie 是**凭据**：只经本机命名管道过，绝不下发页面；回执只有"导没导"✓。
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] lightAIImport: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				if (!validateLightAIImportArgs(arg)) {
					throw new Error('[dshHarness] lightAIImport: 负载未通过校验');
				}
				return bridge.call<IBridgeLightAIImportResult>(DshBridgeMethod.LightAIImport, arg, 30_000);
			}
			// ── 企业身份由 dsh 侧持有（2026-10-22，用户："登录也转移到 dsh 侧实现，ide 侧仅读取状态"）──
			// 老 Host 回 -32601 ⇒ 渲染进程据此退回旧扩展路径（版本错配时登录不至于整个消失）✓。
			case DshHarnessChannelCommand.TofStatus: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] tofStatus: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				const fresh = !!(arg && typeof arg === 'object' && (arg as { fresh?: unknown }).fresh === true);
				return bridge.call<IBridgeTofStatus>(DshBridgeMethod.TofStatus, { fresh }, 40_000);
			}
			case DshHarnessChannelCommand.TofSignIn: {
				// 浏览器登录最长 180s + whoami 30s ⇒ 给 240s（短了会在用户还在浏览器里时就报超时 ✗）
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] tofSignIn: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				return bridge.call<IBridgeTofStatus>(DshBridgeMethod.TofSignIn, {}, 240_000);
			}
			case DshHarnessChannelCommand.TofSignOut: {
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] tofSignOut: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				return bridge.call(DshBridgeMethod.TofSignOut, {}, 20_000);
			}
			case DshHarnessChannelCommand.TofTicket: {
				// ⚠ 票据是**凭据**：只到发起调用的渲染进程（商城 JWT 兑换用），绝不转发页面 / 日志 ✓
				const bridge = this._supervisor.bridge;
				if (!bridge) {
					throw new Error('[dshHarness] tofTicket: 控制桥不可用（未安装伴生插件或 Host 未运行）');
				}
				return bridge.call<IBridgeTofTicketResult>(DshBridgeMethod.TofTicket, {}, 10_000);
			}
			// ★ 2026-11-09：`DiscoverUpdates`（查询可升级的 dsh 运行时版本）已下线 ——
			//   版本随应用发版，运行期没有「可升级版本列表」。
			case DshHarnessChannelCommand.SetIdeWindowHidden: {
				// 「desktop 模式 ⇒ IDE 主窗口不露面」的守卫开关（2026-10-21）。
				// ⚠ 载荷必须先校验（跨进程边界 ⇒ 脏值不许进来 ⇒ 也不许误伤别的窗口 ✗）。
				if (!validateSetIdeWindowHiddenArgs(arg)) {
					throw new Error('[dshHarness] setIdeWindowHidden: 负载未通过校验（需要 { hidden: boolean, windowId: 正整数 }）');
				}
				this._setIdeWindowGuard(arg.windowId, arg.hidden);
				return { hidden: arg.hidden, windowId: arg.windowId };
			}
			case DshHarnessChannelCommand.ClaimIdeRequest: {
				// 多窗口下 `OnIdeRequest` 是广播：renderer 执行**之前**先认领，只放行一个（详见 `dshIdeClaims.ts`）。
				// 请求已超时/未知 id 也**不认领** —— renderer 据此不执行也不回执，免得执行一个已被放弃的请求。
				const claim = arg as { id?: unknown } | undefined;
				const id = typeof claim?.id === 'number' ? claim.id : undefined;
				const claimed = id !== undefined && this._idePending.has(id) && this._ideClaims.claim(id);
				if (claimed) {
					this._clearIdeGrace(id!);   // 有人接了 ⇒ 撤掉宽限广播（别再发一遍）
				}
				const reply: IDshIdeClaimReply = { claimed };
				return reply;
			}
			case DshHarnessChannelCommand.ResolveIdeRequest: {
				// renderer 对一次 IDE 能力请求的回执。已超时/重复回执 ⇒ 丢弃（不抛，免得渲染侧刷错误），
				// 但**必须留痕**：最常见的来源是"renderer 答得比主进程预算晚"（超时已 reject，回执才回来）。
				// 以前是裸 `return`，于是"多窗口下第二个回执被丢弃"这类事故在日志里完全不可见。
				const reply = arg as IDshIdeReply | undefined;
				const pending = typeof reply?.id === 'number' ? this._idePending.get(reply.id) : undefined;
				if (!pending) {
					this._logService.warn(`[dshHarness] 丢弃无人认领的 IDE 回执：id=${String(reply?.id)}（已超时 / 重复 / 未知 id）`);
					return;
				}
				this._clearIdeGrace(reply!.id);
				this._idePending.delete(reply!.id);
				this._ideClaims.release(reply!.id);
				clearTimeout(pending.timer);
				if (reply!.error !== undefined) {
					pending.reject(new Error(reply!.error));
				} else {
					pending.resolve(reply!.result);
				}
				return;
			}
			case DshHarnessChannelCommand.GetActivity:
				return this._supervisor.getActivity();
			case DshHarnessChannelCommand.CreateView: {
				const a = arg as IDshCreateViewArgs;
				// plugin-page / workbench 必须带合法的站内绝对路径：这条边界同时挡住 `//host`（协议相对地址）
				// 与 `..`（跨路径）。其他 surface 的 route 一律忽略（不静默改行为）。
				const takesRoute = surfaceTakesRoute(a.surface);
				const route = takesRoute ? validatePluginRoute(a.route) : undefined;
				if (takesRoute && !route) {
					throw new Error(`[dshHarness] createView: ${a.surface} 需要合法的 route（站内绝对路径，如 /x/<module>/）`);
				}
				if (!takesRoute && a.route !== undefined) {
					this._logService.warn(`[dshHarness] createView: 忽略 ${a.surface} 视图 ${a.viewId} 的 route`);
				}
				// 承载表面（2026-10-13）：只允许白名单取值，非法值当作**没给**（回落完整页）而不是抛错 ——
				// 它是"渲染哪一版"的提示，不是安全边界（真值由宿主自己传）✓。
				const pageSurface = a.pageSurface === 'sideview' || a.pageSurface === 'editor' ? a.pageSurface : undefined;
				if (!takesRoute && a.pageSurface !== undefined) {
					this._logService.warn(`[dshHarness] createView: 忽略 ${a.surface} 视图 ${a.viewId} 的 pageSurface`);
				}
				// 视图底色候选（2026-10-13：修「初次打开侧栏视图白屏一下」）——建视图时就染色 ⇒
				// 页面画出第一帧之前不会露 Electron 默认白。形状非法 ⇒ 当没给（宁可少染一次，
				// 也不把没校验过的字符串塞进原生 API ✗）。
				const backgrounds: IDshViewBackgrounds | undefined = validateViewBackgrounds(a.backgrounds) ? a.backgrounds : undefined;
				// dsh 自主窗口（桌面窗口 / 分屏 / 全窗，2026-11-02）：明暗交给 dsh「外观」，不吃 IDE 主题
				// （判据与理由见 `common/dshThemeBridge.ts::isDshOwnWindow`；主进程只按渲染侧传的布尔值执行 ✓）。
				const dshOwnWindow = a.dshOwnWindow === true;
				// ★ 2026-11-02（抄官方 dsh-desktop 的时序）：自主窗口的初始明暗**建视图时就定**，
				//   而不是等页面 `dom-ready` 后自报（那几百毫秒到几秒里，自托管页/第三方组件会先按错的明暗画一帧）。
				//   真源 = dsh 自己的 `settings.yaml → ui-theme.preference`（只读；认不出就当没配 ⇒ 不模拟）。
				const pageColorScheme = dshOwnWindow ? await this._dshColorScheme() : undefined;
				this._views.create(a.viewId, a.windowId, a.surface, a.chatOnlyUi !== false, a.sessionId || undefined, a.colorScheme, route, pageSurface, backgrounds, a.isolatedPool === true, dshOwnWindow, pageColorScheme);
				return;
			}
			case DshHarnessChannelCommand.ListDshSessions: {
				// 读 projcache（`<dshHome>/storages/session_projcache/sessions/*.json`，**明文**）。
				// 解析规则在 `common/dshSessionIndex.ts`（纯函数、有单测）；这里只负责读盘与容错：
				// 目录不存在 / 单个文件正在写（半截 JSON）/ 权限异常 ⇒ 统统降级，绝不让侧栏整块失败 ✗。
				const profileDir = this._supervisor.profileDirectory();   // <dshHome>/profiles/<profile>
				const dshHome = dirname(dirname(profileDir));
				const dir = join(dshHome, 'storages', 'session_projcache', 'sessions');
				let names: string[];
				try {
					names = (await fsp.readdir(dir)).filter(n => n.toLowerCase().endsWith('.json'));
				} catch {
					return [];   // 还没跑过任何会话（目录不存在）是最常见的正常情况 ✓
				}
				const entries: { id: string; text: string }[] = [];
				for (const n of names) {
					try {
						entries.push({ id: n, text: await fsp.readFile(join(dir, n), 'utf8') });
					} catch { /* 刚被删 / 正在写 ⇒ 跳过这一个（下一轮会再读到） */ }
				}
				return buildDshSessionList(entries);
			}
			case DshHarnessChannelCommand.LayoutView: {
				const a = arg as { viewId: string; bounds: IDshViewBounds };
				this._views.layout(a.viewId, a.bounds);
				return;
			}
			case DshHarnessChannelCommand.SplitDesktopChat: {
				const a = arg as { windowId?: unknown; mainViewId?: unknown } | undefined;
				const win = getActiveDshDesktopWindow();
				const windowId = win?.webContents.id;
				const mainViewId = a?.mainViewId;
				if (!windowId || a?.windowId !== windowId || typeof mainViewId !== 'string' || !mainViewId.startsWith(`dsh-desktop-${windowId}-`)) {
					return undefined;
				}
				const pageColorScheme = await this._dshColorScheme();
				if (getActiveDshDesktopWindow() !== win || this._views.ownerWindowOfView(mainViewId) !== win) {
					return undefined;
				}
				const prefix = `dsh-desktop-pane-${windowId}-`;
				const panes = this._views.describe().filter(v => v.ownerWindowId === windowId && v.viewId.startsWith(prefix));
				// 包含暂存以供撤销的隐藏视图；壳另外限制活跃窗格数。
				if (panes.length >= DSH_DESKTOP_SPLIT_LIMIT * 2) {
					return undefined;
				}
				const viewId = `${prefix}${generateUuid()}`;
				this._views.create(viewId, windowId, 'chat', true, undefined, undefined, undefined, undefined, undefined, true, true, pageColorScheme);
				this._logService.info(`[dshHarness] desktop split: 窗口 ${windowId} 新增一栏 ${viewId}（共 ${panes.length + 1} 栏）`);
				return viewId;
			}
			case DshHarnessChannelCommand.SetViewVisible: {
				const a = arg as { viewId: string; visible: boolean; focus?: boolean };
				this._views.setVisible(a.viewId, a.visible);
				if (a.visible && a.focus) {
					this._views.focus(a.viewId);
				}
				// ★ 2026-10-26：桌面窗口要十几秒才 materialize ⇒ "建好就提一次"会落空（用户报
				//   "仍然没有显示 desktop 窗口"）。视图 attach 在这一刻发生 ⇒ 再提一次 ✓
				//   （只在"IDE 被我们藏着"的 desktop 模式里提，正常 IDE 模式绝不抢焦点 ✗）。
				if (a.visible && this._ideHiddenByUs) {
					const guard = this._ideWindowGuard;
					const desk = this._views.ownerWindowOfView(a.viewId);
					if (guard && desk) {
						this._raiseDesktopWindow(guard.windowId, '桌面视图已就位 ⇒ 提到前台', desk);
					}
				}
				return;
			}
			case DshHarnessChannelCommand.WaitViewSelector: {
				// 等我们的换皮装好再显示视图（2026-10-28：桌面窗口第一次启动会"闪一下官方默认样式"）。
				const a = arg as { viewId?: unknown; selector?: unknown; timeoutMs?: unknown };
				const viewId = typeof a?.viewId === 'string' ? a.viewId : '';
				const selector = typeof a?.selector === 'string' ? a.selector : '';
				if (!viewId || !selector) {
					return false;
				}
				const timeoutMs = typeof a?.timeoutMs === 'number' && Number.isFinite(a.timeoutMs)
					? Math.max(0, Math.min(60_000, a.timeoutMs))
					: 9_000;
				return this._views.waitForSelector(viewId, selector, timeoutMs);
			}
			case DshHarnessChannelCommand.FreezeView: {
				// 浮层让位：**先抓一帧，再把视图藏起来**（顺序必须在主进程内保证 —— 见 `captureAndHide` 的注释）。
				// 拿不到帧（视图不存在/已销毁/抓图失败）⇒ `undefined`，调用方退回主题底色 ✓。
				const a = arg as { viewId?: unknown };
				return typeof a.viewId === 'string' ? await this._views.captureAndHide(a.viewId) : undefined;
			}
			case DshHarnessChannelCommand.ReloadView:
				this._views.reload((arg as { viewId: string }).viewId);
				return;
			// ★ 2026-11-04：桌面窗口 caption「应用 / 编辑」菜单动作。
			//   `action` 的封闭集校验在主进程 `DshViewHost.runDesktopMenuAction` 里再做一次
			//   （channel 是信任边界 ⇒ 不把 raw 裸传下去；这里也不提前断言类型）。
			case DshHarnessChannelCommand.DesktopMenuAction: {
				const a = arg as { viewId?: unknown; action?: unknown };
				if (typeof a?.viewId !== 'string' || !a.viewId) { return undefined; }
				return this._views.runDesktopMenuAction(a.viewId, a.action);
			}
			// ★ 2026-11-24：B 方案 desktop-only 壳 caption 菜单的**宿主命令**。
			//   A 方案在 IDE 渲染进程里直接调 IDshHarnessService / INativeHostService；
			//   B 方案不创建 IDE 主窗口，没有那些服务 ⇒ 全部在这里落地（不允许点了没反应）。
			case DshHarnessChannelCommand.DesktopMenuCommand: {
				const a = (arg ?? {}) as { windowId?: unknown; command?: unknown };
				// 信任边界：命令名必须命中封闭集，页面不许自造（与 DesktopMenuAction 同口径）。
				if (!isDshDesktopMenuCommand(a.command)) {
					return undefined;
				}
				switch (a.command) {
					case 'restart':
					case 'restartSafeMode':
					case 'restorePlugins':
						if (a.command !== 'restart') {
							await this._applyDesktopSafeMode(a.command === 'restorePlugins');
						}
						// 重启开始前先显示本地状态页：stopping 的通用断线出口会把非插件视图清成 about:blank，
						// 而安装版 Host 冷启动要十几秒；没有这一层用户看到的是无说明的纯白窗口。
						this._views.beginHostRestart();
						// 复用 Bootstrap 的启动选项真源：传空选项会把 keepAlive 降成 false，
						// 应用退出即杀 Host，下次启动永远冷启动 ✗（见 `_bootstrap` 注释）。
						try {
							return await this._supervisor.restart(this._bootstrapStartOptions({}));
						} catch (error) {
							this._views.cancelHostRestart();
							throw error;
						}
					case 'toggleFullscreen': {
						const win = getActiveDshDesktopWindow();
						if (win && !win.isDestroyed()) {
							win.setFullScreen(!win.isFullScreen());
						}
						return undefined;
					}
					case 'checkForUpdates':
						await this._checkForUpdates?.();
						return undefined;
					case 'about': {
						const options = {
							type: 'info' as const,
							title: 'VsSaros',
							message: 'VsSaros',
							detail: `版本 ${product.version}`,
							buttons: ['确定'],
							noLink: true,
						};
						const win = getActiveDshDesktopWindow();
						await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
						return undefined;
					}
					case 'quit':
						await this._requestQuit?.(false);
						return undefined;
				}
			}
			case DshHarnessChannelCommand.PushTheme: {
				const a = arg as { viewId: string; tokens: unknown; colorScheme?: unknown; backgrounds?: unknown };
				if (typeof a.viewId === 'string' && validateThemeTokens(a.tokens)) {
					// 底色随主题一起推（切主题时原生视图底色也要跟着变，见 dshViewHost 的 _applyViewBackground ✓）
					this._views.pushTheme(a.viewId, a.tokens, a.colorScheme === 'dark' || a.colorScheme === 'light' ? a.colorScheme : undefined, validateViewBackgrounds(a.backgrounds) ? a.backgrounds : undefined);
				}
				return;
			}
			case DshHarnessChannelCommand.PushWorktrees: {
				// worktree 列表（聊天 header 下拉）：渲染进程给的是 `IWorktreeDetail` 的**投影**，
				// 这里再校验一遍形状（主进程是信任边界；`dataset` 会被页面当作可信数据解析）。
				const a = arg as { viewId: unknown; options: unknown };
				const options = typeof a.viewId === 'string' ? validateWorktreeOptions(a.options) : undefined;
				if (options) {
					this._views.pushWorktrees(a.viewId as string, options);
				} else {
					// ⚠ 从前这里是**静默**的 ✗：形状不合法 ⇒ 页面永远拿不到列表 ⇒ worktree UI 不出现，
					//   而日志里一片安静（2026-10-13 排查"没有显示 worktree ui"的教训）⇒ 至少要留一行。
					this._logService.warn(`[dshHarness] pushWorktrees ignored: 选项形状不合法（viewId=${String(a.viewId)}）`);
				}
				return;
			}
			case DshHarnessChannelCommand.PushWorkspaces: {
				// IDE 工作区记录（多根工作区；2026-10-16）：与 PushWorktrees 同口径 —— 渲染进程给的是
				// `Workspace` 记录的**投影**，这里再校验一遍形状（主进程是信任边界；`dataset` 会被页面
				// 当作可信数据解析）。⚠ 不合法**必须留一行**：静默会让页面永远看不到多根，
				// 而日志里一片安静（2026-10-13 worktree 的教训 ✓）。
				const a = arg as { viewId: unknown; options: unknown };
				const options = typeof a.viewId === 'string' ? validateWorkspaceOptions(a.options) : undefined;
				if (options) {
					this._views.pushWorkspaces(a.viewId as string, options);
				} else {
					this._logService.warn(`[dshHarness] pushWorkspaces ignored: 选项形状不合法（viewId=${String(a.viewId)}）`);
				}
				return;
			}
			case DshHarnessChannelCommand.PushUpgrade: {
				// 升级状态（2026-10-23）：与 pushAuth 同款校验 —— 主进程是信任边界。
				const a = arg as { viewId: unknown; state: unknown };
				const state = validateUpgradeState(a.state);
				if (typeof a.viewId === 'string' && state) {
					this._views.pushUpgrade(a.viewId, state);
				} else {
					this._logService.warn(`[dshHarness] pushUpgrade ignored: 载荷形状不合法（viewId=${String(a.viewId)}）`);
				}
				return;
			}
			case DshHarnessChannelCommand.PushAuth: {
				// IDE 登录态（2026-10-21）：同款校验 —— 主进程是信任边界，页面会把 `dataset` 当可信数据解析 ✓
				const a = arg as { viewId: unknown; auth: unknown };
				const auth = validateAuthOption(a.auth);
				if (typeof a.viewId === 'string' && auth) {
					this._views.pushAuth(a.viewId, auth);
				} else {
					this._logService.warn(`[dshHarness] pushAuth ignored: 载荷形状不合法（viewId=${String(a.viewId)}）`);
				}
				return;
			}
			case DshHarnessChannelCommand.InsertReference: {
				const a = arg as { viewId: string; reference: unknown };
				if (typeof a.viewId === 'string' && validateInsertReference(a.reference)) {
					this._views.insertReference(a.viewId, a.reference);
				}
				return;
			}
			case DshHarnessChannelCommand.RebindSession: {
				const a = arg as { viewId: string; sessionId: unknown };
				if (typeof a.viewId === 'string' && isDshChatSessionId(a.sessionId)) {
					this._views.rebindSession(a.viewId, a.sessionId);
				}
				return;
			}
			case DshHarnessChannelCommand.RenameSession: {
				// 标题只承载展示文本：非空、截断到 500（与页面桥 sessionTitle 的上限一致）。
				// 未通过的负载静默丢弃（调用方是自家 UI，不构成攻击面，但保持与其它命令同风格）。
				const a = arg as { viewId: unknown; title: unknown };
				if (typeof a.viewId === 'string' && typeof a.title === 'string' && a.title.trim()) {
					this._views.renameSession(a.viewId, a.title.trim().slice(0, 500));
				}
				return;
			}
			case DshHarnessChannelCommand.DisposeView: {
				const viewId = (arg as { viewId: string }).viewId;
				this._views.disposeView(viewId);
				// This command is the only way the desktop shell retires a split pane. Do
				// not leave a hidden close-grace view in the inventory after it finishes.
				return !this._views.describe().some(view => view.viewId === viewId);
			}
			case DshHarnessChannelCommand.ListViews:
				return this._views.describe();
			case DshHarnessChannelCommand.ClaimDesktopAutoOpen: {
				// 「启动自动开桌面窗口」每窗口只一次（2026-10-27：渲染进程重载会重造贡献 ⇒ 又开一扇 ✗）。
				// ⚠ 状态必须在**主进程**（进程级）：放渲染侧会随重载丢失，正是本缺陷的成因。
				const a = arg as { windowId?: unknown };
				const windowId = typeof a?.windowId === 'number' && Number.isInteger(a.windowId) && a.windowId > 0 ? a.windowId : 0;
				if (!windowId) {
					return false;
				}
			// ⚠ 应用级闸门在前：多个 IDE 窗口同时启动时，只有第一个能开桌面窗口 ✓
			if (this._desktopAutoOpenClaimed) {
				this._logService.info(`[dshHarness] startup: 启动自动开窗已被窗口 ${[...this._desktopAutoOpened][0] ?? '?'} 认领 ⇒ 窗口 ${windowId} 不再开第二扇`);
				return false;
			}
			this._desktopAutoOpenClaimed = true;
				this._desktopAutoOpened.add(windowId);
				return true;
			}
			case DshHarnessChannelCommand.OpenIdeWindow: {
				// B 方案：启动时没有 IDE 主窗口；用户点 desktop 壳里的「IDE」时按需创建。
				// `initialStartup: false` + desktop-only 模式下 `_wantsHiddenStart()` 返回 false ⇒ 可见。
				await this._windowsMainService.openAgentsWindow({
					context: OpenContext.DESKTOP,
					cli: { _: [] },
					initialStartup: false,
					forceNewWindow: false,
				});
				return true;
			}
			case DshHarnessChannelCommand.ResetWindow: {
				const a = arg as { windowId: number; keep?: unknown };
				// keep = 派发方（当前 renderer）自己创建的视图：只回收孤儿，别把当前视图也清掉
				// （Host 抢先启动后聊天视图会在工作台启动早期就建好，见 disposeViewsOfWindow）。
				const keep = Array.isArray(a?.keep) ? a.keep.filter((v): v is string => typeof v === 'string') : undefined;
				const n = this._views.disposeViewsOfWindow(a.windowId, keep);
				if (n) {
					this._logService.info(`[dshHarness] reclaimed ${n} orphan view(s) of window ${(arg as { windowId: number }).windowId}`);
				}
				return;
			}
			// ── P1（方案 B）：worktree 唯一 git 源在 dsh Host；IDE 只拉快照 / 发意图 ──────
			case DshHarnessChannelCommand.WorktreeHostSnapshot: {
				const a = arg as { root?: unknown } | undefined;
				if (typeof a?.root !== 'string' || a.root.length === 0 || a.root.length > 1024) {
					return undefined;
				}
				const reply = await this._hostHttp.getJson(`/x/worktree/api/snapshot?root=${encodeURIComponent(a.root)}`, 15_000);
				if (!reply.ok) {
					// Host 没起 / 路由未加载 / cookie 失效：静默跳过（renderer 会回退旧列表），不刷日志。
					return undefined;
				}
				try {
					const parsed: unknown = JSON.parse(reply.text);
					if (!parsed || typeof parsed !== 'object') { return undefined; }
					const p = parsed as Record<string, unknown>;
					if (typeof p['revision'] !== 'number' || !Array.isArray(p['worktrees'])) { return undefined; }
					return p;
				} catch {
					return undefined;
				}
			}
			case DshHarnessChannelCommand.WorktreeHostCall: {
				const a = arg as { endpoint?: unknown; payload?: unknown } | undefined;
				if (typeof a?.endpoint !== 'string' || !/^[a-z][a-z0-9]{0,31}$/.test(a.endpoint)) {
					return { ok: false, error: 'INVALID_ENDPOINT' };
				}
				const reply = await this._hostHttp.postJson(`/x/worktree/api/${a.endpoint}`, a.payload ?? {}, 30_000);
				if (!reply.ok) {
					this._logService.warn(`[dshHarness] worktree ${a.endpoint} 失败：status=${reply.status} ${reply.text.slice(0, 160)}`);
				}
				try {
					return { ok: reply.ok, status: reply.status, result: JSON.parse(reply.text) };
				} catch {
					return { ok: reply.ok, status: reply.status, text: reply.text.slice(0, 500) };
				}
			}
			default:
				throw new Error(`[dshHarness] unknown command: ${command}`);
		}
	}
}
