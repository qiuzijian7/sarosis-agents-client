/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * WebContentsView 池：承载由 dsh Host 下发的官方 Web Client（方案第 5.2、7.1 节）。
 *
 * 参照上游 `platform/browserView/electron-main/browserView.ts` 独立实现（不改上游文件）：
 * - 独立 partition、sandbox + contextIsolation、无 Node；
 * - 只允许停留在当前 Host 的 origin；新窗口与外链交给系统浏览器；
 * - 按 windowId 在主窗口与 aux 窗口之间重新挂载（layout 时检测）；
 * - 权限请求一律拒绝。
 * P0-3 验证：同一 partition 内 token 换得的 Cookie 被多视图共享，不需要认证代理。
 */

// 2026-10-28：`dialog` + `ipcMain` + `BrowserWindow`（值）—— 页面「本地载入文件夹」需要原生目录选择器
import { session as electronSession, shell, webContents, WebContentsView, BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type Session } from 'electron';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { localize } from '../../../../nls.js';
import { IAuxiliaryWindowsMainService } from '../../../../platform/auxiliaryWindow/electron-main/auxiliaryWindows.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWindowsMainService } from '../../../../platform/windows/electron-main/windows.js';
import { decideChatPartition } from '../common/dshChatPartition.js';
import { isSameOrigin } from '../common/dshCli.js';
// 主 frame 导航判据（纯函数；表驱动单测见 `test/common/dshViewNavigation.test.ts`）——
// 2026-10-23 从本文件的 `will-navigate` 里抽出来："同源非根路径要拦"这条规则此前完全没法单测。
import { decideMainFrameNavigation, isBlankPopupUrl } from '../common/dshViewNavigation.js';
import { DSH_VIEW_PARTITION, DSH_VIEW_PARTITION_CHAT_POOL_PREFIX, DSH_VIEW_PARTITION_DESKTOP, DSH_VIEW_PARTITION_DESKTOP_POOL_PREFIX, DshColorScheme, DshViewSurface, IDshViewBounds, IDshViewInfo, surfaceTakesRoute } from '../common/dshHarness.js';
import { dshDesktopEditingKeys, isDshDesktopMenuAction, type DshDesktopMenuAction } from '../common/dshDesktopMenu.js';
import { resolveViewUrl } from '../common/dshPluginPage.js';
import { DshAuthWarmup, sameAuthConnection } from '../common/dshAuthWarmup.js';
import { hostRestartingPageUrl, shouldReloadHostUnavailableView, unavailablePageUrl } from '../common/dshViewHostUnavailable.js';
import { waitForViewSelector } from '../common/dshViewSelector.js';
import { isUpdateStandbyAction } from '../common/dshUpdateStandby.js';
import { IViewLoadRetryState, isConnChurnActive, newViewLoadRetryState, onDocumentFinishedLoad, onMainFrameNavigated, planLoadRetry, resetViewLoadRetry, shouldResetRetryBudget, VIEW_LOAD_MAX_RETRIES, withAuthRetry } from '../common/dshViewLoadRetry.js';
import { DSH_PAGE_BUILD_VERSION_ARG, DSH_PAGE_CHAT_ONLY_ARG, DSH_PAGE_IPC_CREDIT, DSH_PAGE_IPC_INSERT, DSH_PAGE_IPC_INVOKE, DSH_PAGE_IPC_KEYDOWN, DSH_PAGE_IPC_REBIND, DSH_PAGE_IPC_RENAME, DSH_PAGE_IPC_RENAMED, DSH_PAGE_IPC_THEME, DSH_PAGE_IPC_THEME_SOURCE, DSH_PAGE_IPC_AUTH, DSH_PAGE_IPC_UPGRADE, DSH_PAGE_IPC_WORKSPACES, DSH_PAGE_IPC_WORKTREES, DSH_PAGE_PLUGINS_FINGERPRINT_ARG, DSH_PAGE_SESSION_ARG, DSH_PAGE_SURFACE_ARG, DSH_PAGE_VIEW_ARG, DSH_PAGE_WORKBENCH_ARG, DshPageCommand, DshPageEvent, DshPageThemeSource, IDshAuthOption, IDshCreditPush, IDshInsertReference, IDshUpgradeState, IDshWorkspaceOption, IDshWorktreeOption, validateKeyEvent, validatePageCommand } from '../common/dshPageBridgeProtocol.js';
import { DSH_DESKTOP_UPDATE_IPC, IDesktopUpdateSnapshot, mergeDesktopUpdateReplica } from '../common/dshDesktopUpdate.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { backgroundForPageSurface, DshThemeTokens, IDshViewBackgrounds } from '../common/dshThemeBridge.js';
import { IIdeViewSlotForTargeting } from '../common/dshIdeTargeting.js';
import { IDshHostConnection } from './dshHostSupervisor.js';
import { DSH_PROMPT_IPC_CALL, DSH_PROMPT_IPC_CANCEL, DshPromptTransport } from './dshPromptTransport.js';
import { markMainThreadPhase } from '../../../../code/electron-main/mainThreadBreadcrumb.js';

const PRELOAD = 'vs/sessions/contrib/dshHarness/electron-browser/preload-dshView.js';

/**
 * 随包插件指纹：按插件实际负载内容（lib/assets/locale/skills/cordis/package.json 等）聚合，
 * 可选纳入 profile 已装副本（覆盖热补丁/商城更新）；不再依赖脆弱的 mtimeMs。
 * 实现在 `common/dshPluginFingerprint.ts`（可单测）；这里 re-export 保持原调用面。
 */
export { computePluginsFingerprint } from '../common/dshPluginFingerprint.js';

/** 读一个"真值"型环境变量（`1`/`true`/`yes`/`on`）。dsh 视图侧的小工具，避免各处自己写判断 ✓ */
function readEnvFlag(name: string): boolean {
	const v = String(process.env[name] ?? '').trim().toLowerCase();
	return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/** 页面健康看门狗：体检间隔（见 `_checkPageAlive`）。 */
const PAGE_WATCH_INTERVAL_MS = 15_000;
/** 连续几次判定"页面空白"才动手（避开路由切换/渲染中间态，防误伤）。 */
const PAGE_BLANK_STRIKES = 3;
/** 因白屏自动重载的次数上限（防"白屏 → 重载 → 又白屏"的循环）。 */
const PAGE_MAX_BLANK_RELOADS = 2;
/**
 * 页面是否"活着"的探针：**渲染进程在，但 DOM 里连 composer / 消息节点都没有** = 白屏或认证失败页。
 *
 * 锚点：`[data-composer-card]`（官方 composer 卡片的 data 钩子，我们的皮肤层一直用它 ✓ 不依赖 hash 类名）
 * 或任一 `[data-chat-flow-kind]` 消息节点（会话里已经有内容时也算活着 ✓）。
 *
 * ⚠ 2026-10-12 实测教训：这里**曾经**写成
 * `… || (window.__vssarosChatSurface && window.__vssarosChatSurface.loaded)`，
 * 而那个标志是**我们自己**插件写的 —— 认证失败页里插件照样加载、它照样是 true ⇒ 探针判"活着"，
 * 看门狗**一次都不触发**（日志实证：用户白屏时段内没有任何 `looks blank` 行）✗✗。
 * 判据必须是"**应用可用**"的信号，不能是"我们的插件加载了"。
 */
// ★ 2026-10-19（真机日志定位「打不开会话 ⇒ 判空白 ⇒ 自动 reload ⇒ 更打不开」的死循环）：
//   存活判据从"有 composer / chat-flow"扩一条 —— **页面挂着我们的连接状态条**（`#vssaros-connect-status`）
//   也算活着：那说明 chat-surface 已经在跑，只是还在等会话（`openSession` 被拒 / 等工作区 / 等待登记）。
//   若把它判成白屏去 reload，页面状态（retain / rebind / 退避计数）会被**整个丢掉** ⇒ 永远打不开 ✗✗
//   （日志实证：`Sidebar Session opening failed: Session reference "…" is released` 之后
//     `looks blank → reloading (1/2)`、`(2/2)`、`stays blank after 2 auto reloads`）。
// ★ 2026-10-23（用户报「主页显示过程中，page 突然被切换成了会话页」——日志实证是**看门狗误判**）：
//   中栏被我们的工作台面板（主页 / 工作台页签）占着时，composer **本来就不在 DOM**（main 槽是单选的）
//   ⇒ 上面那些判据全假 ⇒ 连续 3 次（45s）判"白屏" ⇒ `reload` ⇒ 页面重新引导、`activePanelId` 复位成
//   null（会话），而页签条还按 localStorage 记着「主页」⇒ 用户看到的就是"主页突然变回会话页" ✗✗。
//   补一条**面板真的渲染出来了**的判据（根标记只在被显示时挂载）。⚠ 仍不能写作"我们的插件 loaded"那种
//   在认证失败页也会为真的标志（见上一段教训）；根标记要求槽帧真的渲染成功 ⇒ 认证失败页里不存在 ✓。
// ★ 2026-12-10（用户报「打开设置 → 插件页会触发重启」——日志实证是同一看门狗误判的另一种面板）：
//   `PluginsSettingsLink` 挂载即 `close() + openPlugins()` ⇒ `ctx.layout.selectPanel('plugins')`，
//   官方布局在 `activePanelId !== null` 时给主栏挂 `[data-global-panel]`（AppFrame.tsx 的 MainPanel）。
//   main 槽单选 ⇒ composer / chat-flow 都不在 DOM，45s 后 `looks blank — reloading (1/2)`、再 45s `(2/2)`
//   ⇒ 用户看到"页面重启"并回到会话页；日志里没有应用退出 / Host 重启 / JS 错误（jsErrors:[]）。
//   这条官方锚点只在**槽帧真的渲染出来**后存在 ⇒ 认证失败页不会误判为活着（守住 2026-10-12 的教训）✓。
const PAGE_ALIVE_PROBE = '!!(document.querySelector("[data-composer-card]") || document.querySelector("[data-chat-flow-kind]") || document.getElementById("vssaros-connect-status") || document.querySelector("[data-vssaros-wb-tabs]") || document.querySelector("[data-vssaros-wb-full]") || document.querySelector("[data-global-panel]"))';
/**
 * 白屏现场诊断：把**页面自己**的可观测量抓回日志（没有 DevTools 也能事后查）。
 *
 * 为什么需要：用户报"聊天框一定时间后白屏"，而 IDE 日志、Host 日志**都零痕迹**（Host 活着、
 * 视图没被隐藏、没有加载失败）⇒ 唯一能问的就只剩"页面自己现在是什么样"。
 * 抓的量都是**一眼能判断到哪一步**的：URL / readyState / body 子节点数 / 关键 DOM 钩子是否在 /
 * chat-surface 自报状态（`loaded`·`error`·`partErrors`）/ style 与 script 数量（判断"应用到底渲染了没"）。
 */
const PAGE_BLANK_DIAGNOSTIC = `(() => { try {
  const s = window.__vssarosChatSurface || {};
  const b = document.body;
  return JSON.stringify({
    href: location.href,
    readyState: document.readyState,
    title: document.title,
    bodyChildren: b ? b.children.length : -1,
    // 顶层 DOM 骨架（tag + class 前 40 字）：判断"应用根在不在、是空的还是根本没渲染"的最小可见物。
    // 2026-10-12 实测：bodyText 空 + bodyChildren=3 时，只有这一项能区分"根在但没内容"与"根本没有应用根"。
    bodySkeleton: b ? Array.prototype.slice.call(b.children, 0, 6).map(function (c) { return c.tagName + "." + String(c.className || "").slice(0, 40); }) : [],
    bodyText: b ? String(b.innerText || "").replace(/\\s+/g, " ").slice(0, 120) : "",
    bodyDataset: b ? Object.keys(b.dataset).slice(0, 20) : [],
    hasComposer: !!document.querySelector("[data-composer-card]"),
    styleTags: document.querySelectorAll("style").length,
    scripts: document.querySelectorAll("script[src]").length,
    // ★ 页面侧 JS 错误（chat-surface 装的环形缓冲，见 client.js）：**应用自己的**异常原文。
    // 2026-10-12 白屏只看到 bodyText:""（应用整片不渲染）时，这里就是唯一能回答"为什么"的东西。
    jsErrors: Array.isArray(window.__vssarosJsErrors) ? window.__vssarosJsErrors.slice(-5) : [],
    // ★ 页面**这一版** chat-surface chunk 有哪些字段 —— 用来一眼判定"页面跑的是不是最新 chunk"。
    // 2026-10-12 实测教训：lastOpenError 为 null 而 error 非 null，就说明页面跑的是**旧 chunk**
    // （新代码两个字段一起写）；只靠"有没有报错"根本分不出"代码旧"与"真的没出错" ✗。
    // ⚠ 本段是**模板字符串**：注释里绝不能出现反引号（会提前闭合字符串 ⇒ 整个文件语法错）。
    surfaceFields: Object.keys(s).sort(),
    surface: {
      loaded: s.loaded === true, opened: s.opened === true,
      // error = 当前是否坏着（成功打开时会清空）；lastError / lastOpenError = 历史留档 ✓
      error: s.error || null, lastError: s.lastError || null, lastOpenError: s.lastOpenError || null,
      attempts: s.attempts || 0, openRetries: s.openRetries || 0, openGiveUps: s.openGiveUps || 0,
      rebinds: s.rebinds || 0, workspaceError: s.workspaceError || null,
      sessionId: s.sessionId || null, partErrors: s.partErrors || null
    }
  });
} catch (e) { return "diag failed: " + String((e && e.message) || e); } })()`;

/**
 * 页面就绪后的**页面侧自证**（一次性，见 `_reportPageSurface`）：把"数据到了没 / chip 渲染了没"直接打进日志。
 *
 * 为什么必须有（2026-10-13 复盘"没有显示 worktree ui"）：主进程那行
 * `replayed N worktree option(s) after page load` 只证明**我们发出去了** —— 从"发出"到"用户看得见"
 * 还隔着两层：preload 把负载写进 `documentElement.dataset`、页面再按 `list.length === 0` 决定渲染
 * （见 `dsh-plugins/vssaros-chat-surface/lib/client.workspace.js:308-311`）。上一轮我们能证的只有第一层，
 * 后一层全靠猜 ✗。这条探针**一次读全**：`worktrees`/`worktreeItems` = 负载到没到页面，
 * `worktreeChip` = 真实 DOM 里有没有那枚 chip ⇒ 下次"UI 没出来"能一眼归因到哪一层 ✓。
 *
 * ⚠ 本段是**模板字符串**：里面不能出现反引号（会提前闭合字符串 ⇒ 整个文件语法错，已踩过一次）。
 */
const PAGE_SURFACE_REPORT = `(() => { try {
  const s = window.__vssarosChatSurface || {};
  const d = (document.documentElement && document.documentElement.dataset) || {};
  const raw = d.vssarosWorktrees || "";
  // ★ 2026-10-16（多根工作区）：IDE 工作区记录那条推送的**到页面**自证 —— 与 worktrees 同一口径
  //   （只证明"负载进了 preload 的 dataset"，不证明面板渲染了；两者分开看才能归因 ✓）。
  //   workspaceRoots 数的是根数（每条根一个 isPrimary 字段 ✓）⇒ 多根工作区能从这行日志直接看出来。
  const wraw = d.vssarosWorkspaces || "";
  return JSON.stringify({
    worktrees: raw.length,
    worktreeItems: (raw.match(/\"path\"/g) || []).length,
    workspaces: wraw.length,
    workspaceRoots: (wraw.match(/\"isPrimary\"/g) || []).length,
    // ★ 2026-10-15：两枚 chip（🗂 工作区 / 🌿 worktree）已**合并**为单枚入口
    //   （client.workspace.js 的 vssaros-context-entry，方案 C：单 chip + 可搜索面板）
    //   ⇒ 自证只认这一个标记 ✓（旧的两个标记不再存在 ✗，认它们会永远 false ⇒ 假告警）。
    // ⚠ 本段是**模板字符串**：注释里绝不能出现反引号 ✗（会提前闭合 ⇒ 整个文件语法错；
    //   2026-10-15 我又踩了一次，被 tsgo 的 TS1005 当场抓到 ✓）。
    contextChip: !!document.querySelector("[data-vssaros-context-chip]"),
   // ★ 2026-10-16（方案 A：hero 里"借官方触发器"，用户报「工作区 UI 重复了，使用一个即可」）：
   //   hero（空白会话屏）那一行**没有我们自己的 chip** —— 官方 WorkspaceChip 是写死在 heroWorkspaceRow
   //   里的组件（走不了 slot），我们的面板挂在它的**浮层槽**上（priority -10 遮蔽）⇒
   //   只认 contextChip 会在空白会话屏报"我们的入口没出来"的**假告警** ✗
   //   ⇒ 补一个 hero 壳标记（client.workspace.js 里常驻的零尺寸 fixed 壳）。
   // ⚠ 本段是**模板字符串**：注释里绝不能出现反引号 ✗（会提前闭合整段，已踩过两次）。
   contextHeroEntry: !!document.querySelector("[data-vssaros-context-hero]"),
    presetChip: !!document.querySelector("[data-vssaros-preset-chip]"),
    // ★ 卡片动作自证（2026-10-13 用户报「点定位 / 点条目没反应」）：
    //   页面侧本来就记着计数与最近一次失败原因（client.cardActions.js 的 state.reveals /
    //   diffsOpened / lastDiffPath / terminalsOpened / cardActionError），但从前只在页面 state 里
    //   ⇒ 用户报"点了没反应"时我们连"点击到底到没到页面"都答不出，只能猜 ✗。
    //   数字 = 点了且桥调用成功（数字不动 = 没点到 / 桥调用失败 ⇒ 看 cardActionError）
    //   cardActionError = 页面侧 fail() 记的原因（它会同时弹一条 attention 通知 ✓）
    cardActions: s.cardActions === true,
    cardActionError: s.cardActionError || null,
    reveals: s.reveals || 0, lastRevealed: s.lastRevealed || null,
    diffsOpened: s.diffsOpened || 0, lastDiffPath: s.lastDiffPath || null,
    terminalsOpened: s.terminalsOpened || 0,
    // ★ 2026-10-13（用户报「Agent 人格读取失败（…不可达或未授权）—— chip 只有在选中过 agent 后才显示」）：
    //   agent chip 在不在 + 它报的是谁 + **读人格失败的真原因**，一起进快照 ⇒ 这类问题一眼归因 ✓
    //   （旧版这三样都没有：真原因只躺在页面 state 里，用户和我都只能看那句笼统通知 ✗）
    agentChip: !!document.querySelector("[data-vssaros-agent-chip]"),
    agentChipSource: s.agentChipSource || null, agentChipLabel: s.agentChipLabel || null,
    agentPreset: s.agentPreset || null, personaProbeError: s.personaProbeError || null,
    // ★ 2026-10-14（用户第二次问"chat-surface 是否缺少子智能体下拉 / 任务列表那两块 UI 的插件"）：
    //   加一条"页面**实际加载了哪些我们的 chunk**" —— 这是"插件改了却没生效"的唯一直接证据 ✓
    //   （当时的现象：仓库里源码 0.2.68 有两枚新 chunk，而页面上那两块 UI 一个都不在 ⇒ 只能靠
    //   state 字段形状 + 已装目录名**反向推**出"跑的是 0.2.66"，绕了一大圈 ✗）。
    //   为什么做在**宿主侧**、不写在插件里 ✗：那正是要诊断的东西 —— 插件旧的时候它自己也报不出
    //   版本（标记与被诊断对象一起缺失 ⇒ 盲区闭环 ✗）。这里读的是页面**真实发出的请求**，
    //   与插件新旧无关 ✓。
    //   为什么不用版本号：实测 chunk URL 形如 /plugins/@vssaros/dsh-chat-surface/client.hero.js?rev=…
    //   —— 路径里**没有版本** ✗（rev 是安装指纹，反推不出 semver ✗）⇒ 用"chunk 文件名集合"当代际
    //   证据（有没有 client.todos.js 比版本号更直接 ✓，chunk 名就是 PART_CHUNKS 里的那些名字 ✓）。
    ourChunks: (function () {
      try {
        var seen = [];
        var res = (typeof performance !== "undefined" && performance.getEntriesByType)
          ? (performance.getEntriesByType("resource") || []) : [];
        for (var i = 0; i < res.length; i++) {
          var n = String((res[i] && res[i].name) || "");
          if (n.indexOf("/@vssaros/dsh-chat-surface/") < 0) { continue; }
          var f = n.split("/").pop().split("?")[0];
          if (f && seen.indexOf(f) < 0) { seen.push(f); }
        }
        seen.sort();
        return seen;
      } catch (e) { return null; }
    })(),
    composer: !!document.querySelector("[data-composer-card]"),
    opened: s.opened === true, sessionId: s.sessionId || null,
    // ★ 2026-10-20（用户问「载入历史会话为什么这么慢」）：页面侧的**分段打点**。
    //   以前这里只报"ready in 6676 ms"这一个总数 ⇒ 6.7 秒花在哪完全靠猜 ✗。
    //   页面在 client.js 里记 state.timing = { rpc, aligned, parts, opened }（相对页面导航起始的 ms），
    //   这里原样带出；缺（老版本/未到点）⇒ null，不编造。
    timing: s.timing || null,
    // ★ 2026-10-20（量化「载入历史要 2 秒」）：页面侧的连接事件账本。
    //   真机结论：历史数据只有 512 行 / 解压 19ms ⇒ 慢的不是数据，是"第一代连接就绪"的握手。
    //   dsh 的 retry 走 500/1000/2000/4000/8000 指数退避，而首屏在 retry #1 之后就出来了 ⇒
    //   要把每次 open / 连接状态记下来，才能分清"会话还没就绪"与"mux 握手慢"✗
    connLog: s.connLog || null,
    muxKicks: typeof s.muxKicks === "number" ? s.muxKicks : 0,
    // ★ 2026-10-20：登记闸门的取证 —— 列表是否已拉到 / 拉取耗时 / 是否发生过"Host 另铸新会话"。
    rosterListed: s.rosterListed === true,
    rosterRefreshMs: typeof s.rosterRefreshMs === "number" ? s.rosterRefreshMs : null,
    registerMinted: typeof s.registerMinted === "number" ? s.registerMinted : 0,
    // ★ 2026-10-20（用户：「右侧缺少用户消息定位 UI」）：官方**轮次导航**的存在性自证。
    //   found=false ⇒ 官方压根没渲染这条 nav（组件在窄视口不建）
    //   found=true + marks=N ⇒ 渲染了、有 N 个刻度（再看 w/h 是否为 0 判断是否被藏）
    rail: s.rail || null,
    // ★ 2026-10-20（用户：「好像加载了一个已删除的会话」）：DOM 有该会话节点、但 dsh 花名册里没有
    //   ⇒ 页面显示的是残留/恢复内容（retain: unknown session）。这两个字段把这种情况**显式**标出来，
    //   不再靠人从 lastOpenError 反推。staleLastOpenError = 成功打开前的最后一条错误（历史留痕）。
    //   ⚠ 本段是模板字符串：注释里绝不能出现反引号（今天已踩九次）。
    staleOpen: s.staleOpen === true ? true : (s.staleOpen === false ? false : null),
    staleLastOpenError: s.staleLastOpenError || null,
    // ★ 2026-10-17（用户报「切工作区后聊天框里的工作区 UI 没刷新」）：页面侧那把**归因尺子** ——
    //   workspaceUi = sid 的来源（props 会遮蔽 state ✗）/ 算出的当前工作区与文案 / 三条数据源各到了几条 /
    //   宿主到底换绑过没有（rebinds）；workspaceUiLog = 最近 8 条事件（rebind / switch / switch-ok / switch-fail）。
    //   没有它，这条链（点击 → 桥 → 宿主 session.start → rebind → 页面重渲）的任何一跳出问题都只能靠猜 ✗。
    //（源码在 dsh-plugins/vssaros-chat-surface/lib/client.workspace.js 的 noteWorkspaceUi ✓）
    // ⚠ 本段是**模板字符串**：注释里绝不能出现反引号 ✗。
    workspaceUi: s.workspaceUi || null,
    workspaceUiLog: s.workspaceUiLog || null,
    interactionRecovery: s.interactionRecovery || null,
    rebinds: (typeof s.workspaceRebinds === "number" ? s.workspaceRebinds : 0),
    // ★ 2026-10-17（真机「弹窗停在 hero，选了工作区也不能输入」）：全窗视图被这条自证**跳过**了
    //   （调用点只看 surface === 'chat'）⇒ 页面侧一切判据都拿不到，只能猜 ✗。
    //   补：视图 surface / preload 给出的会话 id / 页面绑定进度 / 救援记录 / hero 是否可见。
    surface: (window.vssarosDsh && window.vssarosDsh.surface) || null,
    viewSessionId: (window.vssarosDsh && window.vssarosDsh.sessionId) || null,
    bodySessionId: (document.body && document.body.dataset.vssarosSessionId) || null,
    bodyOpened: (document.body && document.body.dataset.vssarosOpened) || null,
    autoEnter: (document.body && document.body.dataset.vssarosAutoEnter) || null,
    rescue: s.rescue || null,
   // 主包绑定轮询的进度（全窗也跑，见 client.js 的 surface 分支）——"一次都没试"与"一直在试"要分得开 ✓
   attempts: (typeof s.attempts === 'number' ? s.attempts : 0),
   openRetries: (typeof s.openRetries === 'number' ? s.openRetries : 0),
   lastOpenError: s.lastOpenError || null,
   giveUps: (typeof s.openGiveUps === 'number' ? s.openGiveUps : 0),
   rosterSize: (typeof s.rosterSize === 'number' ? s.rosterSize : null),
   rosterAfter: (typeof s.rosterSizeAfterRefresh === 'number' ? s.rosterSizeAfterRefresh : null),
   rosterVia: s.rosterRefreshVia || null,
   rosterHasList: typeof s.rosterHasList === 'boolean' ? s.rosterHasList : null,
   rosterRefreshing: typeof s.rosterRefreshing === 'boolean' ? s.rosterRefreshing : null,
   rosterState: s.rosterState || null,
   rosterPhase: s.rosterPhase || null,
   rosterTimeouts: typeof s.rosterRefreshTimeouts === 'number' ? s.rosterRefreshTimeouts : 0,
   rosterAttempts: typeof s.rosterAttempts === 'number' ? s.rosterAttempts : 0,
   // ★ 2026-10-18「登记自己的会话」（sessions.create({sessionId, workspaceId}) → 立即 merge 进 roster，
   //   不等 ~22s 的全量 refresh）。真机一眼判定修复是否生效：
   //   registered=true 且 registerMs 为秒级 ⇒ 修复生效；registerError 有值 ⇒ 看错误原文（多半是归属不符）；
   //   registerWaitingOwner=true ⇒ workspaces 快照里还没出现这条会话（在等）。
   registered: s.registered === true,
   registerMs: typeof s.registerMs === 'number' ? s.registerMs : null,
   registerError: s.registerError || null,
   registerOwner: s.registerOwner || null,
   registerWaitingOwner: s.registerWaitingOwner === true,
   registerTries: typeof s.registerTries === 'number' ? s.registerTries : 0,
   // ★ 2026-10-18「长请求熔断」（0.2.127）：连续超时说明到 Host 的连接已经没有回应，
   //   broken=true 时我们**停止发送**长请求（再发只会继续占满连接）；状态条会写明原因与出路。
   //   ⚠ 这段整体在模板字符串里 —— 注释中**不能出现反引号**（会提前截断字符串，TS1005）✗。
   longCallTimeouts: typeof s.longCallTimeouts === 'number' ? s.longCallTimeouts : 0,
   longCallsBroken: s.longCallsBroken === true,
   longCallError: s.longCallError || null,
   connectStatus: s.connectStatus || null,
   rosterRefreshError: s.rosterRefreshError || null,
    heroVisible: !!document.querySelector("[data-hero], .wSkVaW_composerHero, textarea[placeholder]"),
    inputDisabled: (function () {
      try {
        var t = document.querySelector("textarea, [contenteditable='true']");
        if (!t) { return null; }
        return t.disabled === true || t.getAttribute("aria-disabled") === "true";
      } catch (e) { return null; }
    })(),
    // ★ 2026-10-17（真机「输入框无法输入」而 disabled=false）：输入三判据一起采 ——
    //   ① 键盘事件到没到页面（inputDiag.keys；0 ⇒ 焦点根本不在这个 WebContents 上）；
    //   ② 焦点在谁身上（input.active / inputDiag.activeTag）；
    //   ③ 输入框自身是否可写（disabled/readOnly/contenteditable/pointer-events/尺寸）。
    //   缺任何一条都无法区分"没收到键盘"与"收到了但进不去"✗。
    inputDiag: s.inputDiag || null,
    input: (function () {
      try {
        var el = document.querySelector("textarea") || document.querySelector("[contenteditable='true']");
        if (!el) { return null; }
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        var cs = getComputedStyle(el);
        var a = document.activeElement;
        return {
          tag: el.tagName,
          disabled: el.disabled === true,
          readOnly: el.readOnly === true,
          ce: el.getAttribute("contenteditable"),
          pe: cs.pointerEvents,
          vis: cs.visibility,
          rect: r ? [Math.round(r.width), Math.round(r.height)] : null,
          active: a ? a.tagName + "." + String(a.className || '').slice(0, 32) : null,
          docFocus: typeof document.hasFocus === 'function' ? document.hasFocus() : null
        };
      } catch (e) { return null; }
    })()
    });
} catch (e) { return "report failed: " + String((e && e.message) || e); } })()`;

/** 页面就绪到跑 {@link PAGE_SURFACE_REPORT} 的延时：给 dsh 应用把首屏（含插件 chunk）渲染完的时间。 */
const PAGE_SURFACE_REPORT_DELAY_MS = 4_000;

/**
 * 页面侧自证的**轮询间隔**：15 秒（只在快照**变化**时写日志 ⇒ 不吵 ✓）。
 *
 * 为什么要轮询而不是"就绪后跑一次"：用户是**几分钟后**才去点卡片上的「定位 / 看改动 / 在终端打开」的
 * ✗ ⇒ 一次性探针永远采不到那些点击（计数停在 0）⇒ 等于白加 ✗（2026-10-13 自查出来的设计缺陷）。
 * 现在：首次仍在 {@link PAGE_SURFACE_REPORT_DELAY_MS} 后跑，之后每 15 秒采一次，**内容没变就不写日志**
 * （`lastSurfaceReport` 比对 ✓）⇒ 点击、失败、chip 出现/消失都会被记下来，而安静的页面不产生噪声 ✓。
 */
const PAGE_SURFACE_REPORT_INTERVAL_MS = 15_000;
/**
 * 客户端连接抖动的**静默判稳窗口**（2026-10-15）：末次抖动后这么久没有新抖动，才报"已稳定"。
 * 依据：两个实例实测 dsh 退避阶梯的最大间隔 ≈9.6s（retry #1…#7 ✓）⇒ 20s 留一倍余量 ✓。
 * ⚠ 别用"自证快照能刷新"当判据 ✗ —— 快照走主进程→渲染进程的 executeJavaScript，与
 *   页面↔Host 的客户端连接是**两条通道** ✗（第一版就这么错的：+34.9s 早报"已稳定"，
 *   实际又抖到 +50s ✗）。
 */
const CONN_CHURN_QUIET_MS = 20_000;

/**
 * 认证 cookie 的续期间隔（见 `_refreshAuth`）：3 分钟。
 * 取这么密是因为它只是本机回环的一次请求（不跟随 303，只取 Set-Cookie），代价可忽略；
 * 而 dsh 的 cookie TTL 由 `maxAgeDays` 配置（`dsh-client-connection/lib/index.js:296`），我们不去猜它。
 */
const AUTH_REFRESH_INTERVAL_MS = 3 * 60_000;
/**
 * 稳态下 `page surface` 自证的**全量**补打间隔（2026-10-19）。
 *
 * 为什么要有这个节流：该自证每 30s/视图打一条 ≈3KB JSON（实测 2978 字节），而主进程日志 flush 是
 * **同步写**。本机注入了 iOA 数据保护驱动，实测两次卡死主线程都停在 `NtWriteFile ← WriteFile ← uv_fs_write`
 * （磁盘健康，同目录 2KB 写仅 3ms）⇒ 降低写密度是唯一在**我们这一侧**能做的缓解 ✓。
 */
const SURFACE_FULL_LOG_INTERVAL_MS = 10 * 60_000;

interface IViewSlot {
	readonly id: string;
	readonly view: WebContentsView;
	readonly ownerWindowId: number;
	readonly surface: DshViewSurface;
	/**
	 * 该视图是否被显式要求**独立分区**（桌面窗口走这条；`surface=chat` 的普通聊天框不走）。
	 *
	 * 为什么要在槽上记：判定"第 2..N 扇桌面窗口该用哪个分区"必须知道**当前已有几扇**占着主桌面
	 * 分区 ⇒ 只能数视图（socket 池是 session 级的 ⇒ 跨窗口共享）✓。
	 */
	readonly isolated: boolean;
	/**
	 * 该视图实际用的**分区名**（判定结果；日志里也用它 ⇒ 现场可查）。
	 * 判"主桌面分区是否已占用"就是比它与 `DSH_VIEW_PARTITION_DESKTOP` ✓。
	 */
	readonly partition: string;
	/**
	 * 视图创建时刻（2026-10-19）：**端到端"新建聊天框慢不慢"**的唯一客观起点 ——
	 * 会话在屏的那一次上报与它相减就是用户实际等的时间（含建 WebContents / 导航 / 页面加载 /
	 * 客户端连接阶梯 / 会话进 roster），不再靠"看着像"去猜 ✗。
	 */
	readonly createdAt: number;
	/**
	 * ★ 2026-10-20：加载里程碑（相对 `createdAt` 的 ms）。
	 *
	 * 为什么需要：页面侧自测 `composer: 512ms`（文档开始后 0.5s 就可用），而主进程测到
	 * `ready in 5307ms` ⇒ 有 ~4.8s 花在**文档开始之前**（`loadURL` 排队 / 网络 / 首字节）。
	 * 这三个点能一次拆开：did-start-loading（导航真的开始）/ dom-ready / did-finish-load。
	 */
	loadMarks?: Record<string, number>;
	/** 「会话已到屏」是否已报过一次（防 15s 一轮的快照把同一条耗时刷屏 ✓）。 */
	openReported?: boolean;
	/** `surface=plugin-page` 的插件路由（方案 6.3）；其他 surface 为空。 */
	readonly route?: string;
	/**
	 * 插件页的承载表面（`sideview` / `editor`）：拼进页面 URL 的 `?surface=<值>`，让插件挑选渲染版本。
	 * ⚠ 与 `route` 分开存：`route` 必须保持"不含查询串"（`validatePluginRoute` 的口径）✓。
	 */
	readonly pageSurface?: string;
	attachedTo: BrowserWindow | undefined;
	visible: boolean;
	/**
	 * 加载重试预算 + "上一次主 frame 导航的状态码"（有界重试的真源，见 `common/dshViewLoadRetry.ts`）。
	 *
	 * 为什么要有上限：`did-fail-load` / `render-process-gone` 原来各自"只补一次"或"每次都补"——
	 * 前者一旦补的那次也失败就是**永久白屏**（用户只能看到一片空白的聊天框；2026-10-12 实测报障
	 * "dsh 聊天框启动后又消失了"），后者在页面持续崩溃时会变成**崩溃循环** ✗。
	 *
	 * 为什么还要记"上一次导航的状态码"：401 的**错误文档**也会走完 `did-finish-load`，在那里无条件
	 * 复位预算会把有界重试退化成 500ms 一次的无限循环（2026-10-12 实测 449 条 `retry 1/3`）✗。
	 */
	retry: IViewLoadRetryState;
	/**
	 * 页面健康看门狗定时器（**只在聊天页**、且首次加载成功后才挂）。
	 *
	 * 为什么需要：2026-10-12 用户报"dsh 聊天框**一定时间后**就白屏了"，而 IDE 日志里**零痕迹**
	 * （没有 did-fail-load、没有 401、没有 render-process-gone，Host 也一直活着）—— 即
	 * **页面侧**自己白掉了（dsh 应用内部的流/状态断了），而我们原来没有任何机制把它救回来，
	 * 用户只能重开 IDE ✗。这条看门狗就是那个缺失的出口。
	 */
	 watchdog?: ReturnType<typeof setInterval>;
	 /**
	 * **键盘焦点自愈**（2026-10-17 真机「输入框无法输入」第二轮）：full 视图专用。
	 *
	 * 实测：视图 `FOCUS → BLUR` 反复几次后长期 BLUR；页面侧 `keys=0`（键盘事件一个都没到）
	 * 而 `mousedown=9`（鼠标正常）⇒ 典型"窗口在前台、键盘却在窗口的 workbench 层"。
	 * 谁抢的焦点不确定（窗口自己的渲染层 / 布局回调都可能）⇒ 不猜，改成**检测并纠正**：
	 * 每秒一次，窗口前台而视图非焦点 ⇒ `webContents.focus()` 补回（日志留痕：
	 * 若每秒都在纠偏，日志本身即证据 ⇒ 有东西在持续抢焦点 ✓）。
	 */
	 refocus?: ReturnType<typeof setInterval>;
	 /** roster 拉取连续超时后是否已记过一次日志（只记一次，避免刷屏 ✓）。 */
	  rosterReloaded?: boolean;
	  /** 该视图所属的 Electron 分区（弹窗走独立分区；`_load` 查 cookie 要看**它自己**的分区 ✓）。 */
	  session?: Session;
	promptTransport?: DshPromptTransport;
	updateStandbyUrl?: string;
	 /** 上一次打全量 `page surface` 时的关键状态签名（见记录处的降量注释）。 */
	 surfaceSig?: string;
	 /** 上一次打全量的时间（稳态每 `SURFACE_FULL_LOG_INTERVAL_MS` 补一条，保证日志可回溯 ✓）。 */
	 surfaceFullAt?: number;
	 /** 页面自证连续超时（渲染线程被同步阻塞）计数；≥2 触发一次自动重载（2026-10-18）。 */
	 unresponsiveCount?: number;
	 /** 是否已因"页面无响应"重载过（只做一次，防重载风暴 ✓）。 */
	 unresponsiveReloaded?: boolean;
	 /** 是否已因"重载后仍无响应"强杀过渲染进程（只做一次，防崩溃循环 ✓）。 */
	 unresponsiveCrashed?: boolean;
	 /**
	 * **客户端连接抖动**记账（2026-10-15 加，用户报"初次启动该页面卡了一段时间才加载出 session"）。
	 *
	 * 实测这才是首启最后一段**可感知**等待：页面在 `ready+3.9s` 就加载完（`replayed … after page load` ✓）、
	 * `ready+7.9s` 连我们的合并入口 chip 都在（`contextChip: true` ✓），而后 dsh 客户端连接
	 * **阶梯重连 7 次直到 `ready+32.4s`**（退避 1/2/3/6/9/15s ✗），session 数据要等它稳下来才出来 ✓。
	 * ⇒ 不把这段记成一行账，就会误判成"页面加载慢 / 插件没生效" ✗（两者都已证伪 ✓）。
	 *
	 * ⚠ 只记账，**不动** dsh 的重试策略（那是官方 `dsh-client-connection` 的退避行为，改它=改别人的策略 ✗）。
	 */
 connChurn?: { count: number; firstAt: number; lastAt: number; lastRetry: number; timer?: ReturnType<typeof setTimeout> };
 /** 抖动小结只打一次（否则每 15 秒一轮的快照都会重复打同一句 ✗）。 */
 connChurnReported?: boolean;
 /** 抖动活跃期推迟强杀的提示只打一次（每 15 秒一轮的自证会重复进来 ✗）。 */
 churnCrashDeferred?: boolean;
	/** 计费样本已回放到本次页面加载（页面池是活推送、重载即清零 ✗ ⇒ 每次导航补一遍；did-navigate 复位 ✓）。 */
	creditsReplayedAt?: number;
	/** 连续判定"页面空白"的次数（满 `PAGE_BLANK_STRIKES` 才重载）。 */
	blankChecks?: number;
	/** 当前停在 Host 不可用的本地状态页；连接恢复时即使 origin/authUrl 相同也要重载。 */
	hostUnavailable?: boolean;
	/** 已因白屏自动重载几次（上限 `PAGE_MAX_BLANK_RELOADS`，防循环）。 */
	blankReloads?: number;
	/**
	 * 已经为"这一轮白屏"报过现场（diagnostics + error）——**给放弃之后降噪**。
	 *
	 * 为什么必须降噪：2026-10-12 实测白屏持续了 45 分钟 ⇒ 每 45 秒一条相同的 `blank diagnostics` +
	 * `stays blank …` —— 几十条同义行把真正要看的上下文（Host / session.start / reload）全埋了 ✗。
	 * 页面活过来（或换 Host 重载）时复位 ✓。
	 */
	blankReported?: boolean;
	/**
	 * 最近一次推送的 **worktree 列表 / 主题 token 快照 —— 页面就绪后补发用**。
	 *
	 * 为什么必须缓存补发（2026-10-13 用户报障"**没有显示 worktree ui**"）：渲染进程在
	 * `DshHarnessService.createView()` 的 `.then()` 里立刻推一次，而那一刻页面**刚开始加载**、
	 * preload 的 `ipcRenderer.on` 尚未注册 ⇒ 这条 `send` 被 Electron **静默丢弃** ✗ ⇒ 页面
	 * `documentElement.dataset.vssarosWorktrees` 永远是 undefined ⇒ 那枚 chip 的
	 * `if (list.length === 0) return null` 恒成立 ⇒ **UI 一直不出现，且日志里零痕迹**
	 * （成功/失败都不打：失败走 `trace`）✗✗ —— 用户报障、我们只能靠猜，就是这么来的。
	 *
	 * 现在：主进程留快照，在 `did-finish-load`（页面真正就绪）时**补发一次** ✓；
	 * 顺带覆盖"页面重载 / 白屏自愈之后"——那之后同样需要这两份数据 ✓。
	 */
	lastWorktrees?: readonly IDshWorktreeOption[];
	/**
	 * 最近一次推送的 **IDE 工作区记录**（多根工作区；与 `lastWorktrees` 同一补发口径 ✓）。
	 * ⚠ 它**不是**页面列条目的来源（那是 `workspaces.list()`）—— 只用于"把被摊平的 N 条记录合成一组"✓。
	 */
	lastWorkspaces?: readonly IDshWorkspaceOption[];
	/** 最近一次推送的 **IDE 登录态**（2026-10-21；与 lastWorkspaces 同一补发口径 ✓）。 */
	lastAuth?: IDshAuthOption;
	lastThemeTokens?: DshThemeTokens;
	/**
	 * 最近一次推送的**升级状态**（2026-10-23）：`_replayPushedSnapshots` 在页面就绪后补发 ——
	 * 否则侧栏那行「更新 · N 项可用」在重载 / 白屏自愈后永远是空的 ✗。
	 */
	lastUpgrade?: IDshUpgradeState;
	/**
	 * 最近一次 `layout()` 落地的**设备像素**矩形 + 当时的窗口内容尺寸（2026-10-24）。
	 * 用途：窗口 resize 时主进程按增量立刻缩放（见 `_followWindowSize`），不必等渲染侧下一次 IPC。
	 */
	lastBounds?: { x: number; y: number; width: number; height: number };
	lastWindowContent?: [number, number];
	lastColorScheme?: DshColorScheme;
	/** 最近一次页面侧自证的**原文**（见 `_reportPageSurface`）：内容没变就不再写日志 ⇒ 低频轮询也不吵 ✓。 */
	lastSurfaceReport?: string;
	/** 自证跑过一次没有（只打一次 START 日志，见 `_reportPageSurface`）。 */
	surfaceReportStarted?: boolean;
	/**
	 * 页面 console 里去重过的消息（只用于**降噪**：同一句错误反复刷屏时只留第一次）。
	 * 见 `_wire` 里的 `console-message` 处理器。
	 */
	consoleSeen?: Set<string>;
	/** 当前绑定的 dsh 会话（surface=chat；rebind 会更新，视图重载后按它重发）。 */
	sessionId?: string;
	/** 目标 palette 模式（IDE 主题的 light/dark；create / pushTheme 设置）。 */
	colorScheme?: DshColorScheme;
	/**
	 * 本视图是否落在 **dsh 自主窗口**里（桌面窗口 / 分屏 / 全窗；2026-11-02）。
	 *
	 * 为真 ⇒ `prefers-color-scheme` **不跟 IDE 主题**，改跟 dsh「外观」：创建时不 emulate，
	 * 等页面自报 `data-ds-theme-source` 后再对齐（见 {@link DshViewHost.applyPageThemeSource}）。
	 */
	dshOwnWindow?: boolean;
	/** 页面最近一次自报的 dsh 外观方案（仅 dsh 自主窗口有；诊断/幂等用）。 */
	lastPageThemeSource?: DshPageThemeSource;
	/**
	 * 视图底色候选（2026-10-13：修「初次打开侧栏视图会白屏一下」）。
	 *
	 * 渲染进程在 `createView` / `pushTheme` 时把「侧栏底色 + 编辑器底色」一起推来；
	 * 本进程按 `pageSurface` 挑一个，**建视图时就** `setBackgroundColor` ⇒ 页面画出第一帧之前
	 * 也不会露出 Electron 的默认白 ✗（原生视图盖在 DOM 上，用 CSS 挡不住 ✓）。
	 */
	backgrounds?: IDshViewBackgrounds;
	/** 已经过 emulation 对齐的模式（幂等用）。 */
	emulatedScheme?: DshColorScheme;
}

const OFFSCREEN = { x: -10000, y: -10000, width: 1024, height: 768 };

/**
 * 页面「本地载入文件夹」的**原生目录选择器**通道（2026-10-28）。
 *
 * 为什么必须有：Electron 32+ 移除了 `File.path`，页面里的
 * `<input type="file" webkitdirectory>` 只能给出相对路径 ⇒ 无法作为知识库 vault 的绝对目录。
 * 用 `ipcMain.handle` 返回**字符串路径**（普通页面桥只回 true/pong，拿不到值）。
 *
 * 幂等：`DshViewHost` 可能被多次实例化（测试/多窗口），重复 handle 会抛
 * "Attempted to register a second handler" ⇒ 用模块级标志只注册一次。
 */
const PICK_FOLDER_CHANNEL = 'vssaros:dsh:pick-folder';
const PICK_PROJECT_FOLDERS_CHANNEL = 'vssaros:dsh:pick-project-folders';
let pickFolderChannelReady = false;
function ensurePickFolderChannel(logService: ILogService): void {
	if (pickFolderChannelReady) { return; }
	pickFolderChannelReady = true;
	try {
		ipcMain.handle(PICK_FOLDER_CHANNEL, async (event: IpcMainInvokeEvent) => {
			const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
			const opts = {
				title: '选择知识库文件夹',
				properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
			};
			try {
				const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
				return r.canceled || !r.filePaths.length ? '' : r.filePaths[0];
			} catch (e) {
				logService.warn('[dshHarness] pickFolder 打开对话框失败', e);
				return '';
			}
		});
		ipcMain.handle(PICK_PROJECT_FOLDERS_CHANNEL, async (event: IpcMainInvokeEvent) => {
			const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
			const opts = {
				title: '选择源文件夹',
				buttonLabel: '添加',
				properties: ['openDirectory', 'multiSelections', 'createDirectory'] as Array<'openDirectory' | 'multiSelections' | 'createDirectory'>,
			};
			try {
				const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
				return r.canceled ? [] : r.filePaths;
			} catch (e) {
				logService.warn('[dshHarness] pickProjectFolders 打开对话框失败', e);
				return [];
			}
		});
	} catch (e) {
		pickFolderChannelReady = false;
		logService.warn('[dshHarness] pickFolder 通道注册失败', e);
	}
}

export class DshViewHost extends Disposable {

	/**
	 * dsh 视图用过的 Session（`session` getter 首次取用时登记）—— 供 `app.ts` 全局 `will-navigate` 守卫识别 dsh 视图。
	 *
	 * ★ 2026-10-15（用户报「记忆库『查看完整记忆』点了没反应」）：主进程日志每点一次就是一行
	 *   `webContents#will-navigate: Prevented webcontent navigation` ——`app.ts` 的 `web-contents-created`
	 *   对**所有** webContents 一律 `preventDefault`（只豁免了集成浏览器）⇒ 本类 `will-navigate` 里的
	 *   "同源放行"**从未生效** ✗ ⇒ 插件页的 `<a href>` / `<form method=get|post>` / `location.href` 全部静默失效。
	 *   ⇒ 与 `BrowserViewMainService.isBrowserViewWebContents` 同一范式：按 Session 识别、全局守卫跳过，
	 *   导航权限**完全交给本类**的守卫（同源 = Host 环回 origin 才放行；跨源 ⇒ 拒 + 外部打开；重定向同样只认同源 ✓）。
	 */
	private static readonly _knownSessions = new WeakSet<Session>();

	static isDshViewWebContents(contents: Electron.WebContents): boolean {
		return DshViewHost._knownSessions.has(contents.session);
	}

	private readonly _views = new Map<string, IViewSlot>();
	/** 认证 cookie 续期定时器（见 `_refreshAuth`；`setConnection` 重挂，断连时清掉）。 */
	private _authTimer: ReturnType<typeof setInterval> | undefined;
	private readonly _authWarmup = this._register(new DshAuthWarmup<Session>({
		exchange: async (ses, conn, signal) => {
			const response = await ses.fetch(conn.authUrl, { redirect: 'follow', signal });
			await response.body?.cancel().catch(() => undefined);
			return response.ok;
		},
		cookies: (ses, origin) => ses.cookies.get({ url: origin }),
		onEvent: (event, elapsedMs) => this._logService.info(`[dshHarness] auth warmup ${event} (${Math.round(elapsedMs)} ms)`),
	}));
	/** 本连接内是否已成功续期过一次（`setConnection` 复位）——只用于"成功也留一行痕" ✓。 */
	private _authRefreshed = false;
	private readonly _watchedWindows = new Set<BrowserWindow>();
	private _session: Session | undefined;
	/** 弹窗（拼装式 desktop）专用分区；见 `desktopSession` getter 的取证注释。 */
	private _desktopSession: Session | undefined;
	/**
	 * **并发聊天视图**的独立分区池（2026-10-21，中间栏并排多聊天）。
	 *
	 * 键 = 分区名（`vssaros-dsh-chat-<n>`），值 = 该分区的 `Session`。
	 * 每个并发聊天视图一个分区 ⇒ 各自独立的 socket 池 ⇒ 6 条连接的限制不再互相抢 ✓
	 * （取证见 `DSH_VIEW_PARTITION_DESKTOP` 的注释：同一 `host:port` 的 HTTP/1.1 并发上限是 6）。
	 *
	 * 为什么要登记在这里：认证 cookie **每 3 分钟过期**，而新分区的 cookie 是用 authUrl 现换的
	 * ⇒ 不续期就会在几分钟后变成"authentication required"黑屏 ⇒ `_refreshAuth` 必须遍历它们 ✓。
	 */
	private readonly _chatPoolSessions = new Map<string, Session>();
	/** 聊天池分区的序号（单调递增 ⇒ 分区名不复用 ⇒ 不会撞上旧 cookie）。 */
	private _chatPoolSeq = 0;
	/**
	 * **桌面窗口多开**的独立分区池（2026-10-29）。
	 *
	 * 键 = 分区名（`persist:vssaros-dsh-desktop-<n>`），值 = 该分区的 `Session`。
	 * 第 1 扇桌面窗口用主桌面分区（`DSH_VIEW_PARTITION_DESKTOP`），第 2..N 扇各占一个池分区 ⇒
	 * **独立 socket 池** ⇒ 两扇窗口不会互相饿死（6 条 HTTP/1.1 连接上限的取证见
	 * `DSH_VIEW_PARTITION_DESKTOP` 的注释）✓。
	 *
	 * 为什么要登记在这里：认证 cookie **每 3 分钟过期**，而新分区的 cookie 是用 authUrl 现换的
	 * ⇒ 不续期就会在几分钟后变成 "authentication required" 黑屏 ⇒ `_refreshAuth` 必须遍历它们 ✓。
	 */
	private readonly _desktopPoolSessions = new Map<string, Session>();
	/** 桌面池分区的序号（单调递增 ⇒ 分区名不复用 ⇒ 不会撞上旧 cookie）。 */
	private _desktopPoolSeq = 0;
	private _connection: IDshHostConnection | undefined;
	/** 最近一次 Host 连接的 origin：安装期间 Host 已停，但页面仍是它的页面 ⇒ 页内通知卡片还能收 IPC。 */
	private _lastHostOrigin: string | undefined;
	private _desktopUpdate: IDesktopUpdateSnapshot | undefined;
	private _appUpdateSuspended = false;
	/** 用户主动「重启 Harness」期间：断线出口显示"正在重启"状态页，而不是纯白 about:blank。 */
	private _hostRestarting = false;
	/** 重启后 Host 启动失败：把原因留在本地状态页，别一直显示"正在重启"。 */
	private _hostRestartError: string | undefined;
	private _upgradeSeq = 0;

	/**
	 * 桌面 caption「重启 Harness」等**预期会恢复**的停机入口；也由通道在 supervisor
	 * 进入 starting 时调用（Host 被自动重拉同样是"正在重启"）。幂等：显式重启命令
	 * 已置位时不再重复加载同一张状态页，但启动失败后再重拉会重新显示"正在重启"。
	 */
	beginHostRestart(): void {
		if (this._hostRestarting && !this._hostRestartError) {
			return;
		}
		this._hostRestarting = true;
		this._hostRestartError = undefined;
		for (const slot of this._views.values()) {
			this._showHostUnavailable(slot);
		}
	}

	/** 后台服务重启失败（supervisor 报 `state:'error'`）：展示原因，并允许下次点击重试。 */
	showHostRestartError(message: string): void {
		if (!this._hostRestarting || this._connection) {
			return;   // 普通运行中意外退出由既有重启/占位链路处理，不把整屏换成失败页
		}
		this._hostRestartError = String(message ?? '').trim().slice(0, 240);
		for (const slot of this._views.values()) {
			this._showHostUnavailable(slot);
		}
	}

	/** 重启请求在停 Host 之前就失败：撤掉状态页，连接还在则回到 Host 页面。 */
	cancelHostRestart(): void {
		if (!this._hostRestarting) {
			return;
		}
		this._hostRestarting = false;
		this._hostRestartError = undefined;
		for (const slot of this._views.values()) {
			if (!slot.hostUnavailable) {
				continue;
			}
			slot.hostUnavailable = false;
			slot.retry = resetViewLoadRetry();
			if (this._connection) {
				void this._load(slot);
			} else {
				this._showHostUnavailable(slot);
			}
		}
	}

	/** 当前页面归属的 Host：正常取连接，安装停机期间取最后一次连接。 */
	private _pageOrigin(): string | undefined {
		return this._connection?.origin ?? (this._appUpdateSuspended ? this._lastHostOrigin : undefined);
	}

	/**
	 * 后台安装：把更新状态推给**当前已加载的 dsh 页面**（页内通知卡片），不换整页。
	 * @returns 页面可接收时为 true；页面已不是 Host 页面时由调用方决定退路。
	 */
	private _pushAppUpdateToSlot(slot: IViewSlot, snapshot: IDesktopUpdateSnapshot | undefined): boolean {
		if (!snapshot) { return false; }
		const wc = slot.view.webContents;
		const origin = this._pageOrigin();
		if (wc.isDestroyed() || !origin || wc.mainFrame.origin !== origin) { return false; }
		wc.send(DSH_DESKTOP_UPDATE_IPC, snapshot.presentation);
		this.pushUpgrade(slot.id, slot.lastUpgrade ?? { at: Date.now(), app: snapshot.app, runtime: {}, bundled: [], assets: [] });
		return true;
	}

	beginAppUpdate(): void {
		this._appUpdateSuspended = true;
		for (const slot of this._views.values()) {
			if (!this._pushAppUpdateToSlot(slot, this._desktopUpdate) && !this._connection) { this._showHostUnavailable(slot); }
		}
	}

	cancelAppUpdate(): void {
		if (!this._appUpdateSuspended) { return; }
		this._appUpdateSuspended = false;
		for (const slot of this._views.values()) {
			slot.updateStandbyUrl = undefined;
			// A healthy connection resumes in place. If the Host was stopped, keep the current
			// page until setConnection reloads it; the old origin is no longer trusted.
			if (!this._pushAppUpdateToSlot(slot, this._desktopUpdate) && slot.lastUpgrade) {
				this.pushUpgrade(slot.id, slot.lastUpgrade);
			}
		}
	}

	pushDesktopUpdate(snapshot: IDesktopUpdateSnapshot): void {
		this._desktopUpdate = snapshot;
		for (const slot of this._views.values()) {
			if (this._pushAppUpdateToSlot(slot, snapshot)) { continue; }
			if (this._appUpdateSuspended && !this._connection) { this._showHostUnavailable(slot); }
		}
	}

	private readonly _onDidPageEvent = this._register(new Emitter<DshPageEvent>());
	readonly onDidPageEvent: Event<DshPageEvent> = this._onDidPageEvent.event;
	/** 可选：主进程直接处理的页面命令（组件状态/安装等需要返回值的命令）。 */
	private _pageCommandHandler?: (command: DshPageCommand, viewId: string) => Promise<{ handled: boolean; result?: unknown }>;

	setPageCommandHandler(handler: (command: DshPageCommand, viewId: string) => Promise<{ handled: boolean; result?: unknown }>): void {
		this._pageCommandHandler = handler;
	}

	constructor(
		private readonly _windowsMainService: IWindowsMainService,
		private readonly _auxiliaryWindowsMainService: IAuxiliaryWindowsMainService,
		private readonly _logService: ILogService,
		/** 测试可替换；默认为 out 目录下编译好的 preload。 */
		private readonly _preloadPath: string = FileAccess.asFileUri(PRELOAD).fsPath,
		/** 构建身份（产品版本 + 随包插件指纹）：页面侧 Bots 缓存按它失效；支持 getter 在插件变更后动态刷新。 */
		private readonly _buildInfo: { readonly productVersion?: string; readonly pluginsFingerprint?: string | (() => string | undefined) } = {},
	) {
		super();
		ensurePickFolderChannel(this._logService);
		/*
		 * 页面自报的 dsh「外观」方案（2026-11-02）。
		 *
		 * 为什么挂在**本类**而不是页面桥（`DSH_PAGE_IPC_INVOKE`）里：页面桥是**单向**的
		 * （主进程只回 true/'pong'，带不了值），而这条是页面 → 主进程的纯通知，语义上是
		 * "本地媒体特性对齐"，跟业务桥无关 ⇒ 单独一条内部通道，不走命令白名单 ✓。
		 *
		 * ⚠ 只对 `dshOwnWindow` 的视图生效（见 {@link applyPageThemeSource}）：IDE 内嵌视图的明暗
		 * 必须继续跟 IDE 主题，不能被 dsh 外观改写 ✗。
		 */
		const onThemeSource = (event: IpcMainEvent, source: unknown): void => {
			const value = source === 'light' || source === 'dark' || source === 'system' ? source : undefined;
			if (!value) {
				return;
			}
			for (const slot of this._views.values()) {
				if (!slot.view.webContents.isDestroyed() && slot.view.webContents === event.sender) {
					this.applyPageThemeSource(slot.id, value);
					return;
				}
			}
		};
		ipcMain.on(DSH_PAGE_IPC_THEME_SOURCE, onThemeSource);
		this._register(toDisposable(() => ipcMain.removeListener(DSH_PAGE_IPC_THEME_SOURCE, onThemeSource)));
	}

	private get session(): Session {
		if (!this._session) {
			// 仅测试使用：可用环境变量换成分区，避免多次运行共用持久分区里累积的 dsh-auth Cookie。
			this._session = this._configureViewSession(electronSession.fromPartition(process.env.DSH_TEST_VIEW_PARTITION || DSH_VIEW_PARTITION));
		}
		return this._session;
	}

	/**
	 * **桌面弹窗专用分区**（2026-10-18 真机定案的根治手段）。
	 *
	 * 现场证据链：弹窗页 + 主窗口两个 dsh 页同时存在时，**三个页面的 `fetch` 全部 10s 超时**；
	 * 而把弹窗窗口关掉之后，主窗口页面**立刻恢复**（`HTTP404 4ms`）；同时 Host 从外部访问一直是
	 * 40–50ms。⇒ Chromium 对同一 `host:port` 的 HTTP/1.1 并发连接上限是 **6**，而 dsh 每个页面都会
	 * 长期占住若干条连接（状态同步流）；弹窗页一进来就把这 6 条占满 ⇒ 之后**任何**新请求
	 * （`session.list` / `session.create`）只能永远排队 ⇒ 表现为"页面已加载但 create 永不返回"、
	 * "reload 也救不回来"（reload 的主文档同样排队）。
	 *
	 * 修法：让弹窗用一个**独立 partition** ⇒ 独立的 socket 池与 cookie 罐，一个页面再坏也
	 * 不会饿死其它窗口 ✓（顺带让弹窗的登录态与主窗口隔离，符合"独立会话"的产品口径）。
	 *
	 * ⚠ **persist**（2026-10-22 用户报障：「重启 app 后左侧栏里固定的工作台图标消失了」）：
	 * 桌面窗口那一整页 dsh 客户端把用户可见状态放在**页面 localStorage**（侧栏「固定行」清单
	 * `vssaros.wb.pinned` 等）⇒ 分区不 persist 的话进程一退出这些数据就没了 ⇒ 下次启动固定行
	 * 长不出来 ✗。分区隔离（socket 池）与持久化互不相干 ⇒ 改 persist 不影响上面那条根治 ✓。
	 */
	private get desktopSession(): Session {
		if (!this._desktopSession) {
			// persist：桌面窗口的页面 localStorage 必须跨重启存活（见上面的报障与常量注释）。
			// `DSH_TEST_*` 仅测试可覆盖。
			const partition = process.env.DSH_TEST_DESKTOP_PARTITION || DSH_VIEW_PARTITION_DESKTOP;
			this._desktopSession = this._configureViewSession(electronSession.fromPartition(partition));
		}
		return this._desktopSession;
	}

	/**
	 * 主分区上是否已经有**活跃的聊天视图**（决定新聊天能否继续用主分区）。
	 *
	 * 判据是"有没有视图正挂在主分区上"，而不是"总共开过几个聊天" ⇒
	 * 关掉一个聊天后再开新的，仍会回到主分区（单聊天场景行为完全不变 ✓）。
	 */
	private _hasChatViewOnMainSession(): boolean {
		const main = this._session;
		if (!main) {
			return false;   // 主分区还没建 ⇒ 没人占用它
		}
		for (const slot of this._views.values()) {
			if (slot.surface === 'chat' && slot.session === main) {
				return true;
			}
		}
		return false;
	}

	/**
	 * 该分区上是否还有**活跃视图**（没有就不必为它续期 cookie）。
	 */
	private _hasViewOnSession(ses: Session): boolean {
		for (const slot of this._views.values()) {
			if (slot.session === ses) {
				return true;
			}
		}
		return false;
	}

	/**
	 * 取一个**聊天池分区**（每个并发聊天视图一个 ⇒ 独立 socket 池）。
	 *
	 * 为什么必须独立：Chromium 对同一 `host:port` 的 HTTP/1.1 并发连接上限是 **6**
	 * （取证见 `DSH_VIEW_PARTITION_DESKTOP`），dsh 每个页面长期占住若干条 ⇒
	 * 两个聊天页面共用一个分区就会互相饿死（"第二个聊天一直转圈 / create 永不返回"）。
	 *
	 * 非 persist：进程退出即释放，不长期累积 cookie/缓存 ✓。
	 * 分区名单调递增 ⇒ 不复用 ⇒ 不会撞上旧 cookie ✓。
	 */
	private _acquireChatPoolSession(name: string): { ses: Session; name: string } {
		let ses = this._chatPoolSessions.get(name);
		if (!ses) {
			// 权限策略与导航守卫**必须**对新分区同样生效（否则麦克风/剪贴板被拒、跨源导航守卫失效）✓
			ses = this._configureViewSession(electronSession.fromPartition(name));
			this._chatPoolSessions.set(name, ses);
			// 序号推进（分区名不复用 ⇒ 不会撞上旧 cookie）✓
			const seq = Number(name.slice(DSH_VIEW_PARTITION_CHAT_POOL_PREFIX.length));
			if (Number.isFinite(seq) && seq > this._chatPoolSeq) {
				this._chatPoolSeq = seq;
			}
		}
		return { ses, name };
	}

	/**
	 * 取一个**桌面池分区**（第 2..N 扇桌面窗口各一个 ⇒ 独立 socket 池）。
	 *
	 * 与聊天池同法：权限策略与导航守卫**必须**对新分区同样生效（否则麦克风/剪贴板被拒、
	 * 跨源导航守卫失效）✓；分区名单调递增不复用 ⇒ 不会撞上旧 cookie ✓。
	 */
	private _acquireDesktopPoolSession(name: string): { ses: Session; name: string } {
		let ses = this._desktopPoolSessions.get(name);
		if (!ses) {
			ses = this._configureViewSession(electronSession.fromPartition(name));
			this._desktopPoolSessions.set(name, ses);
			const seq = Number(name.slice(DSH_VIEW_PARTITION_DESKTOP_POOL_PREFIX.length));
			if (Number.isFinite(seq) && seq > this._desktopPoolSeq) {
				this._desktopPoolSeq = seq;
			}
		}
		return { ses, name };
	}

	/**
	 * 主桌面分区（`DSH_VIEW_PARTITION_DESKTOP`）上是否已经有**另一扇**桌面窗口（2026-10-29）。
	 *
	 * 判据 = 视图槽上的 `partition` 字段（不猜、不碰 session 对象 ⇒ 无副作用 ✓）。
	 * 为什么必须数视图：socket 池是 **session 级**的 ⇒ 跨窗口共享 ⇒ "第 2 扇窗口"只能靠
	 * "主桌面分区已被占用"来识别 ✓（否则两扇窗口共用一个分区 ⇒ 互相饿死）。
	 */
	private _desktopPartitionBusy(): boolean {
		const main = process.env.DSH_TEST_DESKTOP_PARTITION || DSH_VIEW_PARTITION_DESKTOP;
		for (const slot of this._views.values()) {
			if (slot.isolated && slot.partition === main) {
				return true;
			}
		}
		return false;
	}

	/** 给一个分区配上我们的权限策略（多个分区共用同一套；见 `session` getter 的注释）。 */
	private _configureViewSession(ses: Session): Session {
		// 权限默认全拒；例外只有两个，且都只放行我们自己的 dsh Host（环回 origin）：
		// ① `media`：语音输入（voice-input bundle 的本地 SenseVoice）需要麦克风；
		// ② ★ 2026-10-15 剪贴板**写**（用户报"聊天框 copy 按钮点击没反应"）：CDP 实测 ——
		//    dsh 的复制按钮走 `navigator.clipboard.writeText`（**无降级** ✗），而本 partition 默认
		//    拒绝 ⇒ `permissions.query('clipboard-write')="denied"` + `writeText` 抛 NotAllowedError
		//    + `execCommand('copy')` 也 false ⇒ 静默失败 ✗✓。我们的皮**没有**吞点击
		//    （click path 全在 dsh 自己的 DOM、defaultPrevented=false ✓）⇒ 只能在这里放行。
		//    Chromium 新名 `clipboard-sanitized-write` / 旧名 `clipboard-write` 都要 ✓。
		const isOurHost = (requestingUrl?: string) =>
			!!this._connection && !!requestingUrl && requestingUrl.startsWith(this._connection.origin);
		const allow = (permission: string, requestingUrl?: string) =>
			isOurHost(requestingUrl) && (permission === 'media' || permission === 'clipboard-write' || permission === 'clipboard-sanitized-write');
		ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
			const d = details as { requestingUrl?: string } | undefined;
			callback(allow(permission, d?.requestingUrl));
		});
		ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allow(permission, requestingOrigin));
		DshViewHost._knownSessions.add(ses);
		return ses;
	}

	/** Host 起停或重启（端口会变）时调用；已有视图重新加载到新的 Host，或在 Host 停止时清空页面。 */
	setConnection(connection: IDshHostConnection | undefined): void {
		const changed = !sameAuthConnection(connection, this._connection);
		this._connection = connection;
		this._authWarmup.setConnection(connection);
		// 认证 cookie 续期定时器：连接（重）建立就重挂，断开就停 —— 见 `_refreshAuth` 的缘由。
		if (this._authTimer !== undefined) {
			clearInterval(this._authTimer);
			this._authTimer = undefined;
		}
		this._authRefreshed = false;
		if (connection) {
			this._lastHostOrigin = connection.origin;
			this._hostRestarting = false;
			this._hostRestartError = undefined;
			this._authTimer = setInterval(() => void this._refreshAuth(), AUTH_REFRESH_INTERVAL_MS);
			(this._authTimer as { unref?: () => void } | undefined)?.unref?.();
			// P0-3：即使早 auth 事件没赶上，也在 setConnection 时先发起交换，_load 复用 in-flight。
			this.prefetchAuth(connection);
		}
		// 停在不可用状态页的视图不能因 origin/authUrl 恰好相同而漏掉这次恢复。
		const reloadUnavailable = [...this._views.values()].some(slot => slot.hostUnavailable);
		if (!shouldReloadHostUnavailableView(changed, reloadUnavailable)) {
			return;
		}
		for (const slot of this._views.values()) {
			// 换代已使旧认证证明失效；复用新连接的预热，只有真正的 401/白屏才强制交换。
			slot.retry = resetViewLoadRetry();
			if (connection) {
				slot.hostUnavailable = false;
				void this._load(slot);
			} else {
				this._showHostUnavailable(slot);
			}
		}
	}

	has(viewId: string): boolean {
		return this._views.has(viewId);
	}

	/**
	 * 视图槽位的**快照**（只取"定位这次 IDE 请求该投给哪个窗口"需要的两格）。
	 *
	 * 请求里带 `sessionId`（Host 侧从 `exec.agent.session.id` 取）时，这里就能答出"正在跑这个会话的
	 * 窗口是哪个"；策略在 `common/dshIdeTargeting.ts`（纯逻辑、可单测）。
	 */
	viewSlots(): readonly IIdeViewSlotForTargeting[] {
		return [...this._views.values()].map(slot => ({
			ownerWindowId: slot.ownerWindowId,
			...(slot.sessionId === undefined ? {} : { sessionId: slot.sessionId }),
		}));
	}

	/**
	 * 把一条通知**定向**投给某个窗口（`channel` 上的 `notification`）。
	 *
	 * 与 `IWindowsMainService.sendToFocused` 用的是同一条原语（`ICodeWindow.sendWhenReady`：
	 * 窗口就绪才发）。窗口已经不在了（用户关了它）⇒ `false`，调用方据此**退回广播**，
	 * 不让这次能力请求挂在"发给了一个不存在的窗口"上。
	 */
	sendToWindow(windowId: number, channel: string, notification: string, payload: unknown): boolean {
		// 用 `getWindowById`（与 `_windowById` 同一个原语）：主窗口都能解出来，辅助窗口解不出时返回 false
		// ⇒ 调用方退回广播（辅助窗口里的 dsh 视图很少见，不值得为它多一条投递路径）。
		const window = this._windowsMainService.getWindowById(windowId);
		if (!window) {
			return false;
		}
		try {
			window.sendWhenReady(channel, CancellationToken.None, notification, payload);
			return true;
		} catch (e) {
			this._logService.warn(`[dshHarness] 定向投递到窗口 ${windowId} 失败：${String((e as Error)?.message ?? e)}`);
			return false;
		}
	}

	create(viewId: string, ownerWindowId: number, surface: DshViewSurface, chatOnlyUi = true, sessionId?: string, colorScheme?: DshColorScheme, route?: string, pageSurface?: string, backgrounds?: IDshViewBackgrounds, isolatedPool = false, dshOwnWindow = false, pageColorScheme?: DshColorScheme): void {
		if (this._views.has(viewId)) {
			return;
		}
		if (sessionId) {
			const other = this._sessionBoundInOtherWindow(sessionId, ownerWindowId);
			if (other) {
				// **只警告、不阻止**：这条路是派生规则落到了同一会话（两个窗口开同一工作区必然如此），
				// 拦住它等于第二个窗口的聊天面板整个打不开（`createView` 失败 ⇒ pane 停在占位状态）。
				// 代价说清楚：那个会话的 IDE 能力请求会被拒绝（README 4.49）。
				this._logService.warn(`[dshHarness] 会话 ${sessionId} 已在窗口 ${other.ownerWindowId} 打开，本窗口 ${ownerWindowId} 也开了同一个：该会话的 IDE 能力请求会被拒绝（分不清该落在哪）`);
			}
		}
		// ── 分区选择：谁需要独立的 socket 池？──────────────────────────────────
		// 判定在纯模块 `common/dshChatPartition.ts`（有单测）：判错的后果是
		// "两个聊天互相饿死"（界面像卡住，日志里几乎看不出来）✗。
		const decision = decideChatPartition({
			isolatedPool,
			surface,
			mainPartitionBusy: this._hasChatViewOnMainSession(),
			poolSeq: this._chatPoolSeq,
			desktopPartition: process.env.DSH_TEST_DESKTOP_PARTITION || DSH_VIEW_PARTITION_DESKTOP,
			mainPartition: process.env.DSH_TEST_VIEW_PARTITION || DSH_VIEW_PARTITION,
			poolPrefix: DSH_VIEW_PARTITION_CHAT_POOL_PREFIX,
			// ★ 2026-10-29（桌面窗口多开）：主桌面分区是否已被**另一扇**桌面窗口占用
			//   ⇒ 是则第 2..N 扇各占一个独立分区（独立 socket 池）✓。
			desktopBusy: this._desktopPartitionBusy(),
			desktopPoolSeq: this._desktopPoolSeq,
			desktopPoolPrefix: DSH_VIEW_PARTITION_DESKTOP_POOL_PREFIX,
		});
		let viewSession: Session;
		if (decision.kind === 'desktop') {
			viewSession = this.desktopSession;
		} else if (decision.kind === 'desktop-pool') {
			// 第 2..N 扇桌面窗口：独立分区（否则两扇窗口共用一个分区 ⇒ 互相饿死）✓
			const pool = this._acquireDesktopPoolSession(decision.partition);
			viewSession = pool.ses;
		} else if (decision.kind === 'main') {
			viewSession = this.session;
		} else if (decision.kind === 'pool') {
			const pool = this._acquireChatPoolSession(decision.partition);
			viewSession = pool.ses;
		} else {
			// 判定只有三档（desktop / main / pool）；到不了这里 ⇒ 兜底回主分区（别让视图没有 session ✗）。
			viewSession = this.session;
		}
		// 可观测 + 可断言：这是"并排聊天不再互抢 6 条连接"的唯一现场证据 ✓
		this._logService.info(`[dshHarness] view ${viewId} (${surface}) partition=${decision.partition} kind=${decision.kind}${isolatedPool ? ' [isolated]' : ''}`);
		const view = new WebContentsView({
			webPreferences: {
				session: viewSession,
				nodeIntegration: false,
				contextIsolation: true,
				sandbox: true,
				webviewTag: false,
				spellcheck: false,
				preload: this._preloadPath,
				additionalArguments: [`${DSH_PAGE_SURFACE_ARG}${surface}`, `${DSH_PAGE_CHAT_ONLY_ARG}${chatOnlyUi ? '1' : '0'}`, `${DSH_PAGE_SESSION_ARG}${sessionId ?? ''}`, `${DSH_PAGE_VIEW_ARG}${viewId}`,
					`${DSH_PAGE_BUILD_VERSION_ARG}${this._buildInfo.productVersion ?? ''}`,
					`${DSH_PAGE_PLUGINS_FINGERPRINT_ARG}${(typeof this._buildInfo.pluginsFingerprint === 'function' ? this._buildInfo.pluginsFingerprint() : this._buildInfo.pluginsFingerprint) ?? ''}`,
					// 'workbench'：模块路由只能经参数给页面（视图加载的是 dsh 客户端根路径 `/`）
					...(surface === 'workbench' && route ? [`${DSH_PAGE_WORKBENCH_ARG}${route}`] : [])],
			},
		});
		view.setBounds(OFFSCREEN);
		view.setVisible(false);
		const takesRoute = surfaceTakesRoute(surface);
		const slot: IViewSlot = { id: viewId, view, ownerWindowId, surface, createdAt: Date.now(), isolated: isolatedPool, partition: decision.partition, route: takesRoute ? route : undefined, pageSurface: takesRoute ? pageSurface : undefined, attachedTo: undefined, visible: false, retry: newViewLoadRetryState(), blankChecks: 0, blankReloads: 0, colorScheme, dshOwnWindow, lastPageThemeSource: pageColorScheme, sessionId: sessionId || undefined, backgrounds, session: viewSession };
		// ★ 染色必须在**任何一次 attach / setVisible(true) 之前**（否则中间那几毫秒照样露白 ✗）
		this._applyViewBackground(slot);
		this._wire(slot);
		this._views.set(viewId, slot);
		// ★ 2026-11-02（抄官方 dsh-desktop 的时序）：自主窗口的明暗**建视图时就设**，不等页面自报
		//   —— 自报要等页面脚本跑起来，那之前自托管页/第三方组件会按错的明暗先画一帧。
		//   设不上也不致命：`did-finish-load` 的 `_replayPushedSnapshots` 会再补一次（幂等）。
		if (dshOwnWindow && pageColorScheme) {
			void this._emulateColorScheme(slot, pageColorScheme);
		}
		if (this._connection) {
			void this._load(slot);
		}
	}

	layout(viewId: string, bounds: IDshViewBounds): void {
		const slot = this._views.get(viewId);
		if (!slot) {
			return;
		}
		// ★★ 2026-10-18 真凶（弹窗「roster 恒 0 / 会话打不开 / 输入无效 / 无右栏」的上游）：
		//   这里原来写的是 `slot.attachedTo?.id !== bounds.windowId` —— 比较的是 **BrowserWindow.id**
		//   与 **VS Code 的 windowId**，两者是**不同的 id 空间**（主窗口恰好都是 1 所以一直没暴露；
		//   aux 窗口 BrowserWindow.id=2 而 vscodeWindowId=5 ⇒ 永远不相等）。
		//   后果：弹窗视图**每次 layout 都被判成"窗口变了"**，一次次 `removeChildView → addChildView`
		//   重挂载 —— 日志里 0.1s 内 attach 了 4 次；重挂会打断页面加载（`did-finish-load` 从未触发，
		//   `surface report START` 一条都没有），页面停在半加载态（官方 shell 画得出来，连接/脚本却没跑通）。
		//   ⇒ 改为：先解析出**目标窗口对象**，再与当前挂载窗口比对象，只有真的换窗口才重挂 ✓。
		const target = this._windowById(bounds.windowId);
		const current = slot.attachedTo && !slot.attachedTo.isDestroyed() ? slot.attachedTo : undefined;
		if (!current || (target && current !== target)) {
			// ★ 2026-10-17 诊断（「点 agent 条目弹出透明窗口」，窗口里画的正是 agents 页）：视图**换挂窗口**时留一行 ——
			//   挂到了哪个 BrowserWindow（id / 标题 / 尺寸）、从哪个窗口挪过来、请求的 windowId 是多少。
			//   正常只有「首次挂到主窗口」与「dsh 全窗挂到它自己的辅助窗口」两种；出现别的就是问题现场。
			const from = current ? `${current.id}` : '(none)';
			const desc = target ? `${target.id} title=${JSON.stringify(target.getTitle())} bounds=${JSON.stringify(target.getBounds())}` : '(找不到 ⇒ 不挂)';
			this._logService.info(`[dshHarness] view ${viewId} attach: requested windowId=${bounds.windowId} from=${from} → ${desc}`);
			if (target) {
				if (current) {
					current.contentView.removeChildView(slot.view);
				}
				target.contentView.addChildView(slot.view);
				slot.attachedTo = target;
				this._watchWindow(target);
			}
		}
		const px = {
			x: Math.round(bounds.x * bounds.zoomFactor),
			y: Math.round(bounds.y * bounds.zoomFactor),
			width: Math.max(0, Math.round(bounds.width * bounds.zoomFactor)),
			height: Math.max(0, Math.round(bounds.height * bounds.zoomFactor)),
		};
		slot.view.setBounds(px);
		// ★ 2026-10-24（用户："窗口缩小时，没有及时刷新 UI，导致内容被截断"）：
		//   记下这次布局的**设备像素矩形**与**当时窗口内容尺寸** ⇒ `_watchWindow` 的 resize 跟随
		//   只要加增量就能立刻跟上窗口（不必等渲染侧下一次 IPC + rAF，那就"不及时"了 ✗）。
		slot.lastBounds = px;
		try {
			const w = slot.attachedTo && !slot.attachedTo.isDestroyed() ? slot.attachedTo : undefined;
			if (w) {
				const size = w.getContentSize();
				slot.lastWindowContent = [size[0], size[1]];
			}
		} catch { /* 窗口正在销毁 */ }
	}

	setVisible(viewId: string, visible: boolean): void {
		const slot = this._views.get(viewId);
		if (!slot || slot.visible === visible) {
			return;
		}
		slot.visible = visible;
		slot.view.setVisible(visible);
		if (!visible) {
			slot.view.setBounds(OFFSCREEN);
		}
	}

	/**
	 * 等页面里出现某个选择器（2026-10-28；见 `DshHarnessChannelCommand.WaitViewSelector`）。
	 *
	 * 用途：桌面窗口第一次启动时，dsh 页面先 paint 官方默认样式，我们的换皮 chunk 后到 ⇒
	 * 用户"闪一下默认样式"。视图在 `createView` 时就是 `setVisible(false)`，所以只要
	 * **等到换皮锚点出现再 `setVisible(true)`**，中间那段谁也看不见 ✓。
	 *
	 * @param selector CSS 选择器（调用方给的常量，不拼用户输入）。
	 * @returns `true` = 等到了；`false` = 超时 / 视图不存在 / 页面已销毁。
	 */
	async waitForSelector(viewId: string, selector: string, timeoutMs: number): Promise<boolean> {
		const slot = this._views.get(viewId);
		if (!slot || slot.view.webContents.isDestroyed()) {
			return false;
		}
		// 选择器来自调用方的常量 ⇒ 只做一次 JSON 转义，不拼进模板做二次求值
		const script = `!!document.querySelector(${JSON.stringify(selector)})`;
		const contents = slot.view.webContents;
		const startedAt = performance.now();
		// webContents.executeJavaScript waits for full load; the main frame can answer while resources are still loading.
		const ready = await waitForViewSelector(async () => (await contents.mainFrame.executeJavaScript(script)) === true,
			timeoutMs, () => contents.isDestroyed() || this._views.get(viewId) !== slot);
		this._logService.info(`[dshHarness] view ${viewId} selector ${ready ? 'ready' : 'timeout'} after ${Math.round(performance.now() - startedAt)}ms (budget ${timeoutMs}ms)`);
		return ready;
	}

	/**
	 * **抓一帧 + 把视图藏起来**（一次主进程内的原子操作），返回那一帧（JPEG data URL；抓不到 `undefined`）。
	 *
	 * 为什么需要（2026-10-15 用户报：鼠标 hover 活动栏的 workspace 图标，侧栏 sideview 内容消失）：
	 * 原生视图永远盖在 DOM 之上 ⇒ 要让 tooltip / 菜单**看得见**就只能把视图藏起来
	 * （`dshPluginViewPane._checkOverlays` 干的就是这件事，真机取证：注入一个 `.monaco-hover`
	 * 250ms 内 `data-overlay=true, data-shown=false` ✓）。而藏起来那一刻，那一块只剩一个
	 * **占位 div** ⇒ 贴一帧回占位，观感才是"内容一直在 + 浮层浮在上面" ✓。
	 *
	 * ⚠ **为什么必须合成一步（2026-10-15 真机复测的第二次失败）**：如果渲染侧先发"抓帧"、再发"藏起来"
	 * 两条 IPC，两者在主进程里**赛跑** —— `capturePage()` 是异步的（要等合成器给帧），而 `setVisible(false)`
	 * + `setBounds(OFFSCREEN)` 一旦先落地，抓到的就是**离屏空帧**（实测：`bgImage` 恒为 `none`，
	 * 表现与"完全没做这件事"一样 ✗）。所以顺序必须由主进程**在一个函数里**保证：先抓（此刻视图还可见
	 * ⇒ 一定是真画面），再藏 ✓。
	 *
	 * 失败一律 `undefined`（视图没了 / 抓图抛错）——**但让位照样执行**（浮层可见性优先于好看：
	 * 藏起来 + 主题底色，仍然比"浮层被原生视图盖住"强 ✓）。
	 */
	async captureAndHide(viewId: string): Promise<string | undefined> {
		const slot = this._views.get(viewId);
		const webContents = slot?.view.webContents;
		let frame: string | undefined;
		if (webContents && !webContents.isDestroyed()) {
			try {
				const image = await webContents.capturePage();
				if (!image.isEmpty()) {
					frame = `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`;
				}
			} catch (e) {
				this._logService.trace(`[dshHarness] captureAndHide(${viewId}) capture failed: ${String((e as Error)?.message ?? e)}`);
			}
		}
		this.setVisible(viewId, false);
		return frame;
	}

	focus(viewId: string): void {
		const slot = this._views.get(viewId);
		if (slot?.visible && !slot.view.webContents.isDestroyed()) {
			// ★ 2026-10-18（真机「输入框无法输入」第四轮）：页面本身已被证实可输入
			//   （CDP 在同一弹窗里 insertText 成功、`pageFocus` 变 true），`before-input-event`
			//   也收到过硬件按键 ⇒ 剩下的断点只可能是**窗口不是 OS 前台**：
			//   那样鼠标照样命中（窗口在光标下），硬件键盘却路由到别处 ✗。
			//   ⇒ 聚焦视图的同时把**窗口**也激活（BrowserWindow.focus() 才会真正抢到前台）。
			const win = slot.attachedTo;
			if (win && !win.isDestroyed() && !win.isFocused()) {
				win.focus();
				this._logService.info(`[dshHarness] view ${slot.id} window was not focused ⇒ BrowserWindow.focus() (after=${win.isFocused()})`);
			}
			slot.view.webContents.focus();
		}
	}

	/** 向页面推主题 token 覆盖层（方案 5.13.2 P2）；**先留快照**，页面未就绪时由 did-finish-load 补发（见 IViewSlot 注释）。 */
	pushTheme(viewId: string, tokens: DshThemeTokens, colorScheme?: DshColorScheme, backgrounds?: IDshViewBackgrounds): void {
		const slot = this._views.get(viewId);
		if (!slot) {
			return;
		}
		slot.lastThemeTokens = tokens;
		// dsh 自主窗口：明暗由 dsh「外观」决定（见 slot.dshOwnWindow 与 applyPageThemeSource），
		// 这里**不许**用 IDE 主题的明暗去盖它 —— 否则就是"一部分跟着外观变、一部分不动" ✗
		if (colorScheme && !slot.dshOwnWindow) {
			slot.lastColorScheme = colorScheme;
			slot.colorScheme = colorScheme;
			void this._emulateColorScheme(slot, colorScheme);
		}
		// ★ 主题变了 ⇒ 原生视图底色也要跟着变（否则切到浅色主题后，未画出第一帧的视图还是深色 ✗）
		if (backgrounds) {
			slot.backgrounds = backgrounds;
			this._applyViewBackground(slot);
		}
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_THEME, tokens);
		}
	}

	/**
	 * 把视图底色刷成**当前主题对应位置**的颜色（2026-10-13：修「初次打开侧栏视图白屏一下」）。
	 *
	 * 位置判据只有 `pageSurface`（`'editor'` = 编辑器区；其余 = 侧栏 —— chat / sessions / full 都落在侧栏 ✓）。
	 * 取不到色（主题没给 `sideBar.background` 之类的极端情况）⇒ **什么都不做**（保持上一次的值，而不是退回白 ✗）。
	 */
	private _applyViewBackground(slot: IViewSlot): void {
		if (slot.view.webContents.isDestroyed()) {
			return;
		}
		const color = backgroundForPageSurface(slot.backgrounds, slot.pageSurface);
		if (!color) {
			return;
		}
		slot.view.setBackgroundColor(color);
	}

	/**
	 * 周期性把 dsh 的认证 cookie 在**视图分区**里续上：用同一个 `authUrl`（带 token）发一次请求，
	 * Host 会 303 并 `Set-Cookie`（`dsh-client-connection/lib/index.js:296` 的 `dsh-auth-*`）。
	 *
	 * 为什么必须这么做（2026-10-12 用户报障 + 截图实证）：聊天页会变成**纯黑底一行灰字**
	 * `dsh web authentication required; reopen the URL printed by dsh web.` —— 页面在、Host 也在，
	 * **只是那份 cookie 失效了**；而 dsh 客户端遇到 401 只会显示这句提示，**既不重试也不产生导航**
	 * ⇒ 我们既有的 `did-navigate(401)` 恢复路径永远碰不到 ✗，用户只能"重开 IDE"（日志佐证：重启后
	 * 复用**同一个** Host、同一个 authUrl 就恢复 ⇒ token 一直有效，失效的只有 cookie ✓）。
	 * 定时续期等于把"用户重启 IDE"这件事自动化；看门狗（`_checkPageAlive`）是漏网时的兜底 ✓。
	 */
	private async _refreshAuth(): Promise<void> {
		const conn = this._connection;
		if (!conn) {
			return;
		}
		// 弹窗的独立分区也要续期（否则它自己的 cookie 过期后弹窗单独 401）✓
		if (this._desktopSession) {
			await this._refreshAuthIn(this._desktopSession, conn).catch(() => { /* warning 已在内部记 */ });
		}
		// ★ 第 2..N 扇桌面窗口的独立分区同样要续期（2026-10-29）：
		//   与聊天池同因（这些分区的 cookie 是加载时用 authUrl 现换的，**每 3 分钟过期**）
		//   ⇒ 不续期 ⇒ 第二扇窗口几分钟后变成 "authentication required" 黑屏，
		//   而 dsh 客户端遇到 401 只显示那句提示、**既不重试也不导航** ⇒ 用户只能重开 IDE ✗✗。
		//   只续**还有活跃视图**的分区（没人在看的分区续了也白续）✓。
		for (const ses of this._desktopPoolSessions.values()) {
			if (!this._hasViewOnSession(ses)) {
				continue;
			}
			await this._refreshAuthIn(ses, conn).catch(() => { /* warning 已在内部记 */ });
		}
		// ★ 并发聊天视图的独立分区同样要续期（2026-10-21）：
		//   这些分区的 cookie 是加载时用 authUrl 现换的，**每 3 分钟过期**；
		//   不续期 ⇒ 并排的第二个聊天几分钟后变成"authentication required"黑屏，
		//   而 dsh 客户端遇到 401 只显示那句提示、**既不重试也不导航** ⇒ 用户只能重开 IDE ✗✗。
		//   只续**还有活跃视图**的分区（没人在看的分区续了也白续）。
		for (const ses of this._chatPoolSessions.values()) {
			if (!this._hasViewOnSession(ses)) {
				continue;
			}
			await this._refreshAuthIn(ses, conn).catch(() => { /* warning 已在内部记 */ });
		}
		await this._refreshAuthIn(this.session, conn);
	}

	/** Refresh through the same session queue so an old Host cannot overwrite a newer exchange. */
	private async _refreshAuthIn(ses: Session, conn: IDshHostConnection): Promise<void> {
		const epoch = this._authWarmup.epoch;
		const authenticated = await this._ensureAuth(ses, conn, true);
		if (!this._authWarmup.isCurrent(conn, epoch)) {
			return;
		}
		if (!authenticated) {
			this._logService.warn('[dshHarness] auth refresh failed: exchange or cookie validation failed');
		} else if (!this._authRefreshed) {
			this._authRefreshed = true;
			this._logService.info('[dshHarness] auth cookie refreshed');
		}
	}

	/** Reuse a recent successful exchange only while its exact cookie is still present; force bypasses the proof. */
	private _ensureAuth(ses: Session, conn: IDshHostConnection, force = false): Promise<boolean> {
		return this._authWarmup.ensure(ses, conn, force);
	}

	/** 当前可能承载 dsh 视图的全部分区（主分区 / desktop 独立分区 / 池 / 每个视图自带分区）。 */
	private _authSessions(): readonly Session[] {
		const out = new Set<Session>();
		out.add(this.session);
		if (this._desktopSession) { out.add(this._desktopSession); }
		for (const ses of this._desktopPoolSessions.values()) { out.add(ses); }
		for (const ses of this._chatPoolSessions.values()) { out.add(ses); }
		for (const slot of this._views.values()) {
			if (slot.session) { out.add(slot.session); }
		}
		return [...out];
	}

	/** Prewarm each partition; navigation reuses the exchange or its short-lived, cookie-validated proof. */
	prefetchAuth(conn: IDshHostConnection): void {
		for (const ses of this._authSessions()) {
			void this._ensureAuth(ses, conn, false).catch(() => undefined);
		}
	}

	/**
	 * 向页面推 worktree 列表（dsh 聊天 header 的 worktree 下拉用；机制同 {@link pushTheme}）。
	 * 页面未加载/已销毁时静默丢弃 —— 推送是**幂等快照**，视图建立时（`createView` 之后）会再推一次 ✓。
	 */
	pushWorktrees(viewId: string, options: readonly IDshWorktreeOption[]): void {
		const slot = this._views.get(viewId);
		if (!slot) {
			return;
		}
		// 先留快照：此刻页面很可能还没就绪（渲染进程是在 createView().then() 里立刻推的，
		// preload 监听尚未注册 ⇒ send 会被丢弃）⇒ 靠 did-finish-load 补发 ✓（见 IViewSlot 注释）。
		slot.lastWorktrees = options;
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_WORKTREES, options);
		}
	}

	/**
	 * 向页面推 **IDE 工作区记录**（多根工作区：让页面把 dsh 那边被摊平的 N 条记录合成"一个工作区 + 各根"；
	 * 机制与 {@link pushWorktrees} 逐字同款：先留快照、`did-finish-load` 补发 ✓）。
	 */
	pushAuth(viewId: string, auth: IDshAuthOption): void {
		const slot = this._views.get(viewId);
		if (!slot) {
			return;
		}
		slot.lastAuth = auth;
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_AUTH, auth);
		}
	}

	/**
	 * 推**升级状态**给页面（2026-10-23；机制与 {@link pushAuth} 逐字同款）。
	 * 记快照是为了 `_replayPushedSnapshots` 在页面重载后补发（否则侧栏那行会变空 ✗）。
	 */
	pushUpgrade(viewId: string, state: IDshUpgradeState): void {
		const slot = this._views.get(viewId);
		if (!slot) {
			return;
		}
		const seq = ++this._upgradeSeq;
		state = this._desktopUpdate ? mergeDesktopUpdateReplica(state, this._desktopUpdate, seq) : { ...state, at: Date.now(), seq };
		state = { ...state, app: { ...state.app, sessionServicePaused: this._appUpdateSuspended } };
		slot.lastUpgrade = state;
		// 安装停机期间 `_connection` 为空，但页面仍是上一次 Host 的页面 ⇒ 通知卡片照样要收到状态。
		if (!slot.view.webContents.isDestroyed() && slot.view.webContents.mainFrame.origin === this._pageOrigin()) {
			slot.view.webContents.send(DSH_PAGE_IPC_UPGRADE, state);
		}
	}

	/**
	 * 窗口尺寸变化时**在主进程就地缩放视图**（2026-10-24 用户："窗口缩小时，没有及时刷新UI，导致内容被截断"）。
	 *
	 * 为什么渲染侧重排不够：那条路要「窗口 resize → 渲染侧 layout() → IPC → setBounds」，
	 * 窗口被拖动缩小的过程中至少差一帧（真机截图就是右边被窗口边缘切掉）。
	 * 这里按"上次布局时的窗口尺寸"算**增量**，立刻把挂在窗口上的视图缩到对应大小：
	 *   · 对"视图铺满窗口宽"的形态（桌面窗口 / 全窗）是**精确**的；
	 *   · 对"视图只占一部分"的形态（IDE 里的小聊天框）**不插手**（宽度对不上就跳过，交给渲染侧，避免撑歪 ✗）。
	 * ⚠ 每次只加增量并同步更新 `lastWindowContent` ⇒ 连续多次 resize 不会重复放大。
	 */
	private _followWindowSize(win: BrowserWindow): void {
		try {
			if (win.isDestroyed()) {
				return;
			}
			const size = win.getContentSize();
			for (const slot of this._views.values()) {
				if (slot.attachedTo !== win || !slot.lastBounds) {
					continue;
				}
				const lastWin = slot.lastWindowContent;
				const baseW = lastWin ? lastWin[0] : slot.lastBounds.width;
				const baseH = lastWin ? lastWin[1] : slot.lastBounds.height;
				// 只跟随"视图宽度≈窗口宽度"的形态；部分区域视图交回渲染侧（那边知道左右留白）
				if (Math.abs(slot.lastBounds.width - baseW) > 8) {
					continue;
				}
				const dw = size[0] - baseW;
				const dh = size[1] - baseH;
				if (dw === 0 && dh === 0) {
					continue;
				}
				slot.lastWindowContent = [size[0], size[1]];
				const next = {
					x: slot.lastBounds.x,
					y: slot.lastBounds.y,
					width: Math.max(1, slot.lastBounds.width + dw),
					height: Math.max(1, slot.lastBounds.height + dh),
				};
				slot.lastBounds = next;
				slot.view.setBounds(next);
			}
		} catch { /* 窗口销毁 / 尺寸瞬态，下一帧渲染侧会纠正 */ }
	}

	/**
	 * 除 `windowId` 之外，**还承载着 dsh 视图的其它窗口**（也就是"桌面窗口"）。
	 *
	 * 用途（2026-10-23 用户："关闭 ide 窗口时，连同 desktop 窗口一起关掉了，要求各关各的"）：
	 *   桌面窗口是 IDE 主窗口的**辅助窗口**（`window.open` 开的）⇒ 直接销毁主窗口，Chromium 会
	 *   把这个没有 `noopener` 的子窗口一起收掉 ⇒ 用户看到"关 IDE，desktop 也没了" ✗。
	 *   ⇒ 主进程改成"有桌面窗口时只隐藏 IDE"，本方法就是那个判据。
	 *
	 * 判据用槽的 `ownerWindowId`（chat / full / plugin-page 都算）；主窗口自己会被排除 ✓。
	 */
	desktopWindowsOtherThan(windowId: number): BrowserWindow[] {
		const out: BrowserWindow[] = [];
		for (const slot of this._views.values()) {
			if (slot.ownerWindowId === windowId) {
				continue;
			}
			const win = this._windowById(slot.ownerWindowId);
			if (win && !win.isDestroyed() && out.indexOf(win) < 0) {
				out.push(win);
			}
		}
		return out;
	}

	/**
	 * 某个视图所在的窗口（`ownerWindowId`，2026-10-26）。
	 *
	 * 用途：桌面窗口要十几秒才 materialize（页面装配），"建好就提一次"会落空 ⇒ 需要在
	 * 视图 attach 那一刻再提一次；调用方（通道）自己判"是不是该提"（守卫处于隐藏态）。
	 */
	ownerWindowOfView(viewId: string): BrowserWindow | undefined {
		const slot = this._views.get(viewId);
		if (!slot) {
			return undefined;
		}
		const win = this._windowById(slot.ownerWindowId);
		return win && !win.isDestroyed() ? win : undefined;
	}

	pushWorkspaces(viewId: string, options: readonly IDshWorkspaceOption[]): void {
		const slot = this._views.get(viewId);
		if (!slot) {
			return;
		}
		slot.lastWorkspaces = options;
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_WORKSPACES, options);
		}
	}

	/**
	 * 把页面的 prefers-color-scheme 对齐到 IDE 主题的 light/dark（方案 5.13.2 主题模式对齐）。
	 * dsh 的弹层 / 圆角 / 字体等**非 alias** token 跟随 palette 模式（`body[data-ds-dark-theme]`），
	 * overrideTokens 只覆盖 alias 层（校验只放行 `--dsw-alias-*`）、够不到它们；emulation 不写 dsh
	 * 偏好，且按幂等跳过重复设置。debugger 被占用（如打开 DevTools）时降级为仅 token 覆盖。
	 */
	private async _emulateColorScheme(slot: IViewSlot, scheme: DshColorScheme): Promise<void> {
		if (slot.emulatedScheme === scheme) {
			return;
		}
		const wc = slot.view.webContents;
		if (wc.isDestroyed()) {
			return;
		}
		try {
			if (!wc.debugger.isAttached()) {
				wc.debugger.attach('1.3');
			}
			// 超时兜底：debugger 命令在页面未就绪（about:blank）时可能挂起，超时后放弃，交给 dom-ready / 下次推送再补。
			await Promise.race([
				wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }),
				new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('emulate timeout')), 1500)),
			]);
			slot.emulatedScheme = scheme;
		} catch (e) {
			this._logService.warn(`[dshHarness] emulate prefers-color-scheme failed for ${slot.id}: ${String((e as Error)?.message ?? e)}`);
		}
	}

	/**
	 * 撤掉本视图的 `prefers-color-scheme` emulation（页面回到**真实系统值**）。
	 *
	 * 用在 dsh 自主窗口里「外观 = 跟随系统」的情形：这时任何模拟值都是错的 —— 只有让页面读到
	 * 系统的真实值，`@media (prefers-color-scheme: dark)` 才跟系统一致 ✓。
	 */
	private async _clearEmulatedColorScheme(slot: IViewSlot): Promise<void> {
		if (slot.emulatedScheme === undefined) {
			return;
		}
		const wc = slot.view.webContents;
		if (wc.isDestroyed()) {
			return;
		}
		try {
			if (!wc.debugger.isAttached()) {
				wc.debugger.attach('1.3');
			}
			// 空 features = 清空所有被模拟的媒体特性（本类只设过 prefers-color-scheme 一项）
			await Promise.race([
				wc.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] }),
				new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('emulate clear timeout')), 1500)),
			]);
			slot.emulatedScheme = undefined;
		} catch (e) {
			this._logService.warn(`[dshHarness] clear prefers-color-scheme emulation failed for ${slot.id}: ${String((e as Error)?.message ?? e)}`);
		}
	}

	/**
	 * 页面自报的 dsh **外观方案** → 对齐本视图的 `prefers-color-scheme`（2026-11-02）。
	 *
	 * 只有 **dsh 自主窗口**（桌面窗口 / 分屏 / 全窗）用这条：那里的明暗由用户在 dsh
	 * 「通用设置 → 外观」里定，与 IDE 主题无关。IDE 内嵌视图**必须忽略**这条（它们的明暗由
	 * `pushTheme` 按 IDE 主题设），否则同一条通道会把内嵌聊天框改成"跟着 dsh 外观走" ✗。
	 *
	 * @param viewId 视图 id（preload 按发送者反查出来的，见构造函数里的 ipc 注册）。
	 * @param source `light` / `dark` = 用户显式选定；`system` = 撤掉模拟、回到真实系统值。
	 */
	applyPageThemeSource(viewId: string, source: DshPageThemeSource): void {
		const slot = this._views.get(viewId);
		if (!slot || !slot.dshOwnWindow) {
			return;
		}
		slot.lastPageThemeSource = source;
		if (source === 'system') {
			void this._clearEmulatedColorScheme(slot);
			return;
		}
		void this._emulateColorScheme(slot, source);
	}

	/** 向页面发「插入文件引用」（方案 5.5 onInsertReference）。 */
	insertReference(viewId: string, reference: IDshInsertReference): void {
		const slot = this._views.get(viewId);
		if (slot && !slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_INSERT, reference);
		}
	}

	/**
	 * 同一个会话是否已经绑在**另一个窗口**的视图上（`undefined` = 没有）。
	 *
	 * 为什么会有这种状态：会话 id 是 `vssaros-chat-<chatId>`（**不含窗口号**），而视图 id 是
	 * `dsh-chat-w<窗口号>-<chatId>`（含）。所以"同一工作区开两个窗口"会自然派生**同一个会话**。
	 * 这时一次 IDE 能力请求就分不清该落在哪个窗口 ⇒ 那种请求会被**明确拒绝**（见
	 * `common/dshIdeTargeting.ts` 与通道里的 `_requestIdeInRenderer`）。
	 * 同窗口内多个视图绑同一会话**不算冲突**（都指向同一个窗口，定向仍然唯一）。
	 */
	private _sessionBoundInOtherWindow(sessionId: string, ownWindowId: number): IViewSlot | undefined {
		for (const slot of this._views.values()) {
			if (slot.surface === 'chat' && slot.sessionId === sessionId && slot.ownerWindowId !== ownWindowId) {
				return slot;
			}
		}
		return undefined;
	}

	/**
	 * ★ 2026-10-20：Host 的 mux 升级路由刚可用（supervisor 探到）⇒ 通知所有页面。
	 *
	 * 为什么：dsh 页面的实时事件连接在 Host 冷启后会走 0.5/1/2/4/8 s 退避（实测约 13 s 才连上），
	 * 原因是 mux 路由要等 `appReady` 才注册，比我们判 ready 用的 bridge hello 晚。
	 * 页面里的 chat-surface 收到这个事件后，若连接还没连上，就调官方 `connection.reconnect()`
	 * 跳过剩下的退避。
	 *
	 * 走 `executeJavaScript` 派发 DOM 事件（页面主世界，chat-surface 也在主世界），
	 * 不新增 IPC 通道，也不用改 preload。同时把结果写到 `window.__vssarosMuxReady`，
	 * 给那些事件到达时还没装好 chat-surface 的页面补读。
	 */
	notifyMuxReady(afterReadyMs: number): void {
		const detail = JSON.stringify({ afterReadyMs: Math.round(afterReadyMs) });
		const script = `(function(){var d=${detail};try{window.__vssarosMuxReady=d;}catch(e){}document.dispatchEvent(new CustomEvent('vssaros-dsh-mux-ready',{detail:d}));return true;})()`;
		let notified = 0;
		for (const slot of this._views.values()) {
			if (slot.view.webContents.isDestroyed()) {
				continue;
			}
			notified++;
			slot.view.webContents.executeJavaScript(script).catch(() => undefined);
		}
		this._logService.info(`[dshHarness] mux ready (+${Math.round(afterReadyMs)} ms after Host ready) → notified ${notified} view(s)`);
	}

	/**
	 * 重绑视图到另一个 dsh 会话（方案 5.15 切 preset）：更新 slot 记录并推给页面；
	 * 页面重载（reload / 渲染进程重建）后 dom-ready 会按 slot 记录重发，保持绑定不回落。
	 *
	 * **拒绝**绑到"另一个窗口已经在用的会话"（README 4.49）：这一步是**显式**指定一个会话
	 * （preset 切换 / 历史会话菜单 / 换 worktree），不像 `create` 那样由派生规则自动落到同一 id ⇒
	 * 拒绝的代价只是"这次换绑不生效、面板留在原会话"，而放过的代价是留下一个分不清归属的绑定。
	 */
	rebindSession(viewId: string, sessionId: string): void {
		const slot = this._views.get(viewId);
		if (!slot || slot.surface !== 'chat') {
			return;
		}
		const other = this._sessionBoundInOtherWindow(sessionId, slot.ownerWindowId);
		if (other) {
			const message = `会话 ${sessionId} 已在窗口 ${other.ownerWindowId} 打开：同一个会话不能同时绑到两个窗口（否则 IDE 能力分不清该落在哪）。请先关掉那个窗口里的该会话，或改选别的会话`;
			this._logService.warn(`[dshHarness] 拒绝重绑视图 ${viewId}：${message}`);
			throw new Error(message);
		}
		slot.sessionId = sessionId;
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_REBIND, { sessionId });
		}
	}

	/**
	 * 把「重命名会话」请求推给页面（页面侧调 dsh 的 `ctx.sessions.rename`）。
	 * 与 rebindSession 同机制同约束：只推给 chat 视图、webContents 未销毁时才发；
	 * 负载只承载展示文本（标题），不传会话内容。
	 */
	renameSession(viewId: string, title: string): void {
		const slot = this._views.get(viewId);
		if (!slot || slot.surface !== 'chat') {
			return;
		}
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.send(DSH_PAGE_IPC_RENAME, { title });
		}
	}

	/**
	 * 把一个计费样本推给**所有 chat 视图**（计费探针代理抓到的 `usage.credit`）。
	 *
	 * 为什么广播而不是定向：代理看到的是回环 HTTP 请求（只有 route/model，没有会话身份），主进程
	 * 无从判断它属于哪个视图 ⇒ 归属交给页面按**回合时间窗**做（`client.usage.js` 的 `creditInWindow`，
	 * 并用 provider/model 过滤掉其它会话的请求）。要做到精确定向需要 dsh 在请求里带会话 id，
	 * 而 pi-ai 的 openai-completions compat 目前没有会话亲和头。
	 */
	/** 计费样本回放源（channel 注入 ✓）：视图自证就绪后补发给页面（页面侧样本池是"活推送"，重载即清零 ✗）。 */
	private _creditReplaySource: (() => readonly IDshCreditPush[]) | undefined;
	setCreditReplaySource(source: () => readonly IDshCreditPush[]): void {
		this._creditReplaySource = source;
	}

	pushCredit(sample: IDshCreditPush): void {
		for (const slot of this._views.values()) {
			if (slot.surface !== 'chat' || slot.view.webContents.isDestroyed()) {
				continue;
			}
			slot.view.webContents.send(DSH_PAGE_IPC_CREDIT, sample);
		}
	}

	/**
	 * 把历史积分样本**再补发一遍**给已经就绪的聊天页（2026-10-20）。
	 *
	 * 为什么需要：主进程重启后，历史样本是**异步**从磁盘读回来的（`DshCreditProxy.onSamplesRestored`）。
	 * 而原来每页只补发一次（`creditsReplayedAt` 守卫），若那次读盘还没完成，补发的是空数组
	 * ⇒ 页面池永远空 ⇒ 历史回合的积分一直显示 — ✗。
	 *
	 * 安全：只对**已经补发过**的页重发（没补发过的会走原有流程，别抢跑）；页面侧
	 * `pushCreditSample` 按样本键去重 ⇒ 重复推送不会把积分算两次 ✓。
	 */
	replayCreditsAgain(): void {
		if (!this._creditReplaySource) {
			return;
		}
		const backlog = this._creditReplaySource();
		if (backlog.length === 0) {
			return;
		}
		for (const slot of this._views.values()) {
			if (slot.surface !== 'chat' || slot.view.webContents.isDestroyed()) {
				continue;
			}
			// 还没补发过的页交给正常流程（自证就绪后那一次），这里不抢跑。
			if (!slot.creditsReplayedAt) {
				continue;
			}
			for (const sample of backlog) {
				slot.view.webContents.send(DSH_PAGE_IPC_CREDIT, sample);
			}
			this._logService.info(`[dshHarness] view ${slot.id} 补发 ${backlog.length} 条积分样本（历史样本恢复完成）`);
		}
	}

	reload(viewId: string): void {
		const slot = this._views.get(viewId);
		if (slot) {
			slot.retry = resetViewLoadRetry();   // 手动重载 = 新一轮，重新给足重试机会（否则一次失败后手动重载也不再有救）
			void this._load(slot);
		}
	}

	/**
	 * **桌面窗口 caption 菜单的动作**（2026-11-04，参考 dsh-desktop `sendEditingKey` /
	 * `executeDesktopMenuCommand`）。
	 *
	 * 为什么编辑键走 `sendInputEvent` 而不是 `webContents.undo()`：composer / 编辑器自己实现
	 * 历史栈并监听按键，Chromium 的原生 undo 栈会跳过它们 ✗（参考工程同一段注释）。
	 * macOS 把 `control` 换成 `meta`（模板是纯函数，平台判断只在这里做）。
	 *
	 * ⚠ 发键前先 `focus(viewId)`：隐藏/失焦窗口里 `sendInputEvent` 送不进页面
	 * （`test/electron/channelProbe.ts:327` 真机证据）⇒ 先激活窗口 + 聚焦 webContents ✓。
	 *
	 * @returns 新的 zoomFactor（供「实际大小（当前 N%）」）；找不到视图时 undefined。
	 */
	runDesktopMenuAction(viewId: string, rawAction: unknown): number | undefined {
		if (!isDshDesktopMenuAction(rawAction)) { return undefined; }
		const action: DshDesktopMenuAction = rawAction;
		const slot = this._views.get(viewId);
		if (!slot || slot.view.webContents.isDestroyed()) { return undefined; }
		const wc = slot.view.webContents;

		const key = dshDesktopEditingKeys[action];
		if (key) {
			this.focus(viewId);
			const isMac = process.platform === 'darwin';
			const modifiers = key.modifiers.map(m => (isMac && m === 'control' ? 'meta' : m)) as Array<'control' | 'meta'>;
			try {
				wc.sendInputEvent({ type: 'keyDown', keyCode: key.keyCode, modifiers });
				wc.sendInputEvent({ type: 'keyUp', keyCode: key.keyCode, modifiers });
			} catch (err) {
				this._logService.warn('[dshHarness] desktop menu: sendInputEvent failed', err);
				return undefined;
			}
			return wc.getZoomFactor();
		}

		switch (action) {
			case 'reload':
				this.reload(viewId);
				break;
			case 'toggleDevTools':
				if (wc.isDevToolsOpened()) { wc.closeDevTools(); }
				else { wc.openDevTools({ mode: 'detach' }); }
				break;
			case 'zoomIn':
				wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5));
				break;
			case 'zoomOut':
				wc.setZoomLevel(Math.max(-3, wc.getZoomLevel() - 0.5));
				break;
			case 'zoomReset':
				wc.setZoomLevel(0);
				break;
			case 'zoomQuery':
				break;
		}
		return wc.getZoomFactor();
	}

	disposeView(viewId: string): void {
		const slot = this._views.get(viewId);
		if (slot?.watchdog !== undefined) {
			clearInterval(slot.watchdog);
			slot.watchdog = undefined;
		}
		// 焦点自愈定时器同样清（否则视图没了还在每秒 focus 一个死 webContents ✗）
		if (slot?.refocus !== undefined) {
			clearInterval(slot.refocus);
			slot.refocus = undefined;
		}
		// 抖动判稳的定时器也要清（否则视图没了还会去打那行小结 ✗；回调里虽有 _views 检查兜底，但别把垃圾留着 ✓）
		if (slot?.connChurn?.timer) {
			clearTimeout(slot.connChurn.timer);
			slot.connChurn.timer = undefined;
		}
		if (!slot) {
			return;
		}
		slot.promptTransport?.dispose();
		this._views.delete(viewId);
		if (slot.attachedTo && !slot.attachedTo.isDestroyed()) {
			slot.attachedTo.contentView.removeChildView(slot.view);
		}
		if (!slot.view.webContents.isDestroyed()) {
			slot.view.webContents.close({ waitForBeforeUnload: false });
		}
	}

	/**
	 * 渲染进程重载或窗口关闭后，回收该窗口**上一个 renderer 留下的**视图（它的 pane 已经不存在）。
	 *
	 * `keep` = 当前 renderer 自己创建的视图 id（`DshHarnessService._ownViews`）：**必须保留**。
	 * 这条不是优化而是修 bug——Host 被抢先启动后，聊天视图在工作台启动早期就建好了，而回收命令
	 * 在工作台 `Eventually` 相位才跑，无条件清空会把**当前**视图也一起销毁：用户看到"聊天框一闪就没了"。
	 */
	disposeViewsOfWindow(windowId: number, keep?: readonly string[]): number {
		const keepSet = new Set(keep ?? []);
		let n = 0;
		for (const slot of [...this._views.values()]) {
			if (keepSet.has(slot.id)) {
				continue;
			}
			if (slot.ownerWindowId === windowId || slot.attachedTo?.id === windowId) {
				this.disposeView(slot.id);
				n++;
			}
		}
		return n;
	}

	get size(): number {
		return this._views.size;
	}

	/** 诊断：视图池现状（不含 URL，避免泄露端口外的任何页面信息）。 */
	describe(): IDshViewInfo[] {
		return [...this._views.values()].map(s => ({
			viewId: s.id,
			surface: s.surface,
			...(s.route ? { route: s.route } : {}),
			ownerWindowId: s.ownerWindowId,
			attachedWindowId: s.attachedTo && !s.attachedTo.isDestroyed() ? s.attachedTo.id : undefined,
			...(s.sessionId ? { sessionId: s.sessionId } : {}),
			visible: s.visible,
			nativeVisible: s.view.getVisible(),
			// ★ 2026-10-29：`viewSurface`（视图**类型**）+ `focused`（原生焦点快照）
			//   ⇒ 渲染侧可校准"活动聊天视图"（focus 事件只在获得焦点时来，blur 不来 ⇒ 需要快照兜底）。
			viewSurface: s.surface,
			focused: s.view.webContents.isFocused(),
			bounds: s.view.getBounds(),
		}));
	}

	// ─── 内部 ────────────────────────────────────────────────────────────────

	/**
	 * 已有 Cookie 时直接加载 origin（plugin-page 时带上插件路由）；Host 重启后旧 Cookie 可能失效（401），
	 * 此时用带 token 的认证 URL 再试一次（token 交换同样落到该路由上）。
	 */
	/**
	 * **Host 不可用时的统一出口**：更新停机显示本地状态页；其余视图一律加载带说明的本地占位页。
	 *
	 * 为什么不能再"静默 about:blank"（2026-10-20 真机报障）：`about:blank` 属于加载**成功** ⇒
	 * `did-fail-load` 不触发、有界重试不启动、白屏看门狗只管聊天页 ⇒ 得到"整片纯白 +
	 * IDE 日志零痕迹"，用户无法区分"没数据"与"页面根本没加载"。占位页把原因与恢复方式写在页面上。
	 *
	 * ★ 2026-12-06（真机 5 次 `Host exited unexpectedly (code 4294967295)` ⇒ dsh 侧白屏）：
	 *   **意外退出**走的是这条普通断线出口，不是 `beginHostRestart` 的重启状态页；
	 *   聊天页（`pageSurface` 为空）原来被清成 about:blank，那十几秒冷启动就是纯白。
	 *   现在聊天页也加载同一张本地占位页；它是 `data:` 页、不带 chat-surface 脚本，
	 *   而 `_checkPageAlive` 在 `!this._connection` 时直接跳过体检 ⇒ 不会搅乱看门狗状态机；
	 *   `hostUnavailable` 标记保证新连接建立后由 `setConnection` 自动重载回 Host 页面。
	 */
	private _showHostUnavailable(slot: IViewSlot): void {
		const wc = slot.view.webContents;
		if (wc.isDestroyed()) {
			return;
		}
		if (this._appUpdateSuspended && !this._connection) {
			// 后台安装：**任何情况下都不再加载全屏本地状态页**（2026-11-28 用户要求）。
			// 页面仍是 Host 页面时把状态推给 dsh 页内通知卡片；页面已不可用时不换页，
			// 最多留原样（about:blank / 占位），避免整页盖住窗口、并把 100% 状态页卡住。
			slot.blankChecks = 0;
			slot.updateStandbyUrl = undefined;
			const pushed = this._pushAppUpdateToSlot(slot, this._desktopUpdate);
			this._logService.info(`[dshHarness] view ${slot.id} 保留当前页面：更新后台安装（卡片状态${pushed ? '已推送' : '不可推送，页面非 Host 页'}）`);
			return;
		}
		if (this._hostRestarting) {
			// ★ 2026-12-01（安装版 exe 点「重启 Harness」后白屏）：这里原来是 about:blank。
			//   Host 冷启动 13.7~16.4s，期间启动面板早已移除、原生视图盖住 DOM ⇒ 整片纯白。
			//   换成本地带说明与进度的状态页；Host 回来后由 setConnection 自动重载。
			slot.blankChecks = 0;
			slot.hostUnavailable = true;
			this._logService.info(`[dshHarness] view ${slot.id} → 本地重启状态页：Harness 正在重启`);
			void wc.loadURL(hostRestartingPageUrl({ error: this._hostRestartError })).catch(e => {
				this._logService.warn(`[dshHarness] view ${slot.id} 重启状态页加载失败：${String((e as Error)?.message ?? e)}`);
			});
			return;
		}
		this._logService.info(
			`[dshHarness] view ${slot.id}${slot.pageSurface ? ` (${slot.pageSurface})` : ''} → 占位页：Host 连接已消失，`
			+ '页面暂时不可用（不是页面/数据的问题；Host 恢复后会自动重载）',
		);
		void wc.loadURL(unavailablePageUrl({ route: slot.route })).catch(e => {
			// data: URL 都加载不了 ⇒ webContents 本身有问题；退回 about:blank，至少不留一个卡住的旧页
			this._logService.warn(`[dshHarness] view ${slot.id} 占位页加载失败：${String((e as Error)?.message ?? e)}`);
			if (!wc.isDestroyed()) { void wc.loadURL('about:blank').catch(() => undefined); }
		});
		slot.hostUnavailable = true;
	}

	private async _load(slot: IViewSlot): Promise<void> {
		const conn = this._connection;
		if (slot.view.webContents.isDestroyed()) {
			return;
		}
		if (!conn) {
			this._showHostUnavailable(slot);
			return;
		}
		// 401/白屏强制交换；普通导航复用本分区的预热或短期成功证明。
		const viewSession = slot.session ?? this.session;
		const epoch = this._authWarmup.epoch;
		const tAuth = Date.now();
		const hasAuth = await this._ensureAuth(viewSession, conn, slot.retry.retriedAuth === true);
		if (!this._authWarmup.isCurrent(conn, epoch) || this._views.get(slot.id) !== slot || slot.view.webContents.isDestroyed()) {
			return;
		}
		// ★ 2026-10-20：>500ms 就记一行 —— 正常应是几十毫秒，几秒说明 Host 当时忙/慢（见日志时序）。
		if (Date.now() - tAuth > 500) {
			this._logService.info(`[dshHarness] view ${slot.id} auth cookie exchange took ${Date.now() - tAuth} ms（hasAuth=${hasAuth}）— 这段发生在页面导航之前`);
		}
		const url = resolveViewUrl({
			origin: conn.origin,
			authUrl: conn.authUrl,
			// 'workbench' 加载 dsh 客户端根路径（模块路由经 preload 参数给页面）⇒ URL 逐字符同官方 Web Client ✓
			route: slot.surface === 'workbench' ? '/' : (slot.route ?? '/'),
			// `retriedAuth` 的链上面已用 fetch 重建过 cookie ⇒ 这里直接按"cookie 是否在"选：在就裸
			// origin（省一跳重定向），不在（fetch 也失败）才回退带 token 的 authUrl。
			hasAuth,
			// 承载表面 → `?surface=<值>`（只对插件页生效，官方 Web Client 那条路逐字符不变 ✓）
			surface: slot.pageSurface,
		});
		try {
			await slot.view.webContents.loadURL(url);
		} catch (e) {
			// loadURL 在重定向、被导航替换时会 reject（ERR_ABORTED），不是真正的失败。
			// Electron 这个错误可能只带 errno:-3 而没有 code（实测消息形如 " (-3) loading '…'"），
			// 两种形态都要认，否则良性中断会被记成失败、掩盖真正的失败。
			const err = e as { code?: string; errno?: number };
			const benign = err?.code === 'ERR_ABORTED' || err?.errno === -3;
			const disposed = this._views.get(slot.id) !== slot || slot.view.webContents.isDestroyed();
			if (!benign && !disposed) {
				this._logService.warn(`[dshHarness] view ${slot.id} load failed: ${String((e as Error)?.message ?? e).replace(/token=[^\s&]+/g, 'token=<redacted>')}`);
			}
		}
	}

	/**
	 * 主 frame 加载失败 / 401 / 渲染进程崩溃后的**有界重试**（线性退避：500/1000/1500ms）。
	 *
	 * `useAuthUrl`：把这次重试切到带 token 的 `authUrl`（`_load` 依据 `slot.retry.retriedAuth` 选 URL）——
	 * 401 与加载失败通常就是"cookie 失效/未建立"，带 token 是唯一有效的补法。
	 * 计数与"何时复位预算"的判据都在 `common/dshViewLoadRetry.ts`（纯逻辑 + 单测）：**只有"上一次
	 * 主 frame 导航不是 401"才算加载成功**。曾经在 `did-finish-load` 里无条件复位 ⇒ 401 的错误文档
	 * 把重试变成 500ms 一次的无限循环（2026-10-12 实测 449 条 `retry 1/3`，计数永远是 1）✗。
	 * 超过上限后**明确报 error 并停手**（不再重试 ⇒ 不会崩溃循环），但留下一句可查的日志：
	 * "白屏 + 日志里什么都没有"是更早一版最难查的形态（用户只看到一片空白，我们这边零线索 ✗）。
	 */
	private _retryLoad(slot: IViewSlot, reason: string, useAuthUrl = false): void {
		if (this._views.get(slot.id) !== slot || slot.view.webContents.isDestroyed()) {
			return;
		}
		const plan = planLoadRetry(slot.retry, { useAuthUrl });
		slot.retry = plan.state;
		if (!plan.retry) {
			this._logService.error(`[dshHarness] view ${slot.id} still blank after ${VIEW_LOAD_MAX_RETRIES} retries (${reason}) — 不再自动重试；请重开该页签或重启 Host（DevTools 可看页面异常）`);
			return;
		}
		this._logService.info(`[dshHarness] view ${slot.id} load retry ${plan.attempt}/${VIEW_LOAD_MAX_RETRIES} in ${plan.delayMs}ms (${reason})`);
		setTimeout(() => {
			if (this._views.get(slot.id) === slot && !slot.view.webContents.isDestroyed()) {
				void this._load(slot);
			}
		}, plan.delayMs);
	}

	/**
	 * 挂上"页面白屏"看门狗（**聊天页专用**，幂等；首次加载成功后由 `did-finish-load` 调用）。
	 *
	 * 起因（2026-10-12 用户报障："dsh 聊天框**一定时间后**就白屏了"）：排查时 IDE 日志里什么都没有
	 * —— 没有 `did-fail-load`、没有 401 导航、没有 `render-process-gone`，Host 进程与它的 HTTP 也一直活着
	 * ⇒ 是**页面侧**自己白掉的（dsh 应用内部的流/状态断了），而当时**没有任何机制把它救回来**，
	 * 用户只能重开 IDE（日志时间线佐证：17:39:39 的 `bridge closed` 是用户因白屏重启时的正常退出产物，
	 * 紧接着 17:40:19 就是新实例）✗。
	 *
	 * 判据：**渲染进程活着，但 DOM 里连 composer 都没有**（`PAGE_ALIVE_PROBE`）⇒ 连续
	 * `PAGE_BLANK_STRIKES` 次（≈45s）就重载一次，最多 `PAGE_MAX_BLANK_RELOADS` 次（防循环）。
	 * 重载会顺带走既有的认证回退链（cookie → `authUrl` 带 token），所以"cookie 过期型白屏"也被覆盖 ✓。
	 */
	/**
	 * 页面就绪后**补发**最近一次推送的快照（worktree / 主题）。
	 *
	 * 为什么必须有这一步：渲染进程的推送发生在 `createView().then()` —— 那一刻页面刚开始加载、
	 * preload 的 `ipcRenderer.on` 还没注册 ⇒ `webContents.send` 被**静默丢弃** ✗。表现就是
	 * "worktree 那枚 chip 从来不出现"（页面里列表恒为空 ⇒ 组件按设计 `return null`），
	 * 而日志里既没有成功行也没有失败行（失败走 `trace`）⇒ 报障时只能靠猜 ✗✗。
	 * 覆盖 `did-finish-load`（含普通重载与白屏自愈后的重载）⇒ 每次页面就绪都能拿到数据 ✓。
	 * 重复补发是安全的：preload 收到就写 dataset + 派 DOM 事件，页面按幂等快照处理 ✓。
	 */
	private _replayPushedSnapshots(slot: IViewSlot): void {
		const wc = slot.view.webContents;
		if (wc.isDestroyed() || wc.mainFrame.origin !== this._connection?.origin) {
			return;
		}
		try {
			if (this._desktopUpdate) {
				wc.send(DSH_DESKTOP_UPDATE_IPC, this._desktopUpdate.presentation);
				this.pushUpgrade(slot.id, slot.lastUpgrade ?? { at: Date.now(), app: this._desktopUpdate.app, runtime: {}, bundled: [], assets: [] });
			}
			if (slot.lastWorktrees) {
				wc.send(DSH_PAGE_IPC_WORKTREES, slot.lastWorktrees);
				this._logService.info(`[dshHarness] view ${slot.id} replayed ${slot.lastWorktrees.length} worktree option(s) after page load`);
			}
			if (slot.lastWorkspaces) {
				// 多根工作区（2026-10-16）：与 worktree 同口径补发 —— 页面据此把被摊平的记录合成"一工作区 + 各根"。
				wc.send(DSH_PAGE_IPC_WORKSPACES, slot.lastWorkspaces);
				this._logService.info(`[dshHarness] view ${slot.id} replayed ${slot.lastWorkspaces.length} workspace record(s) after page load`);
			}
			if (slot.lastAuth) {
				// IDE 登录态（2026-10-21）：与工作区记录同口径补发 —— 页面晚加载时也要拿到登录态 ✓
				wc.send(DSH_PAGE_IPC_AUTH, slot.lastAuth);
			}
			if (slot.lastUpgrade) {
				// 升级状态（2026-10-23）：同口径补发（侧栏那行「N 项可用」不能因为一次重载就变空 ✗）
				wc.send(DSH_PAGE_IPC_UPGRADE, slot.lastUpgrade);
			}
			if (slot.lastThemeTokens) {
				wc.send(DSH_PAGE_IPC_THEME, slot.lastThemeTokens);
			}
			// dsh 自主窗口：建视图时按 settings.yaml 定的明暗在这里**补一次**
			// （那时页面还是 about:blank，CDP 命令可能被丢弃；这里页面已就绪 ⇒ 一定生效 ✓；幂等）
			if (slot.dshOwnWindow && slot.lastPageThemeSource) {
				this.applyPageThemeSource(slot.id, slot.lastPageThemeSource);
			}
		} catch (e) {
			this._logService.trace(`[dshHarness] view ${slot.id} replay failed: ${String((e as Error)?.message ?? e)}`);
		}
	}

	/**
	 * 延时跑一次 {@link PAGE_SURFACE_REPORT} 并把结果写进日志（见该常量的注释）。
	 *
	 * 口径：**数据到了页面、但 chip 没渲染** ⇒ 升为 `warn`（这是"用户报 UI 没出来"时唯一要看的信号，
	 * 别的组合都是正常态：没数据没 chip 是对的）；其余打 `info` 一行 ✓。
	 */
	private async _reportPageSurface(slot: IViewSlot, delayMs: number): Promise<void> {
		// 取证面包屑：15s 周期的页面探针（冻结前最后两个动作之一，见 2026-10-22 事故）
		markMainThreadPhase('dsh-view-probe');
		await new Promise<void>(resolve => setTimeout(resolve, delayMs));
		if (this._views.get(slot.id) !== slot || slot.view.webContents.isDestroyed()) {
			return;
		}
		// ★ 2026-10-17：**先留一行"跑到了"**。此前这条自证在 dev 日志里从来没有出现过
		//   （连 chat 视图都没有），而 catch 用的是 trace 级（默认不落盘）⇒ 完全无法区分
		//   "没执行" / "执行了但抛错" ✗。这条只打一次（每个视图），不会刷屏 ✓。
		if (!slot.surfaceReportStarted) {
			slot.surfaceReportStarted = true;
			this._logService.info(`[dshHarness] view ${slot.id} surface report START (surface=${slot.surface})`);
		}
		try {
			// ★★ 2026-10-18 真机（`输入框无法输入` 的**真正**形态）：弹窗页的渲染线程会被**同步阻塞**
			//   —— `executeJavaScript` 永不 resolve、CPU 0%、`Page.enable/Debugger.enable` 全超时、
			//   无 JS 弹窗、无崩溃（另一条独立通道验证过）。此时页面侧一切逻辑（roster 拉取、openSession、
			//   键盘处理、输入框）都是死的 ⇒ 表现为"停在 hero / 打不进字" ✗✗。
			//   ⇒ 自证必须**带超时**：超时即判定"页面无响应"，记 warn（含连续次数）并触发一次自动重载；
			//   仍无响应则 dispose 由贡献重开（不无限重载）。以前这里无超时 ⇒ 自证自己永远挂住、
			//   轮询链从此断掉（日志再也不更新），现场全丢。
			const text = String(await Promise.race([
				slot.view.webContents.executeJavaScript(PAGE_SURFACE_REPORT, true),
				new Promise<string>((_, reject) => setTimeout(() => reject(new Error('surface report timeout (renderer blocked?)')), 8000)),
			]));
			// ★ 2026-10-15（用户报"积分 chip 一直 —"）：自证成功 = 页面里我们的 chunk 已挂载（监听器在 ✓）
			//   ⇒ 此刻把最近的计费样本**补发**一遍 —— 页面侧池是"活推送"、重载即清零 ✗，历史回合的
			//   「积分」chip 靠这次补发点亮 ✓。每次导航只补一次（`did-navigate` 复位 ✓；重复补发会
			//   重复计数 ✗ —— 页面是按时间窗求和的）。
			if (!slot.creditsReplayedAt && this._creditReplaySource) {
				slot.creditsReplayedAt = Date.now();
				const backlog = this._creditReplaySource();
				for (const sample of backlog) {
					slot.view.webContents.send(DSH_PAGE_IPC_CREDIT, sample);
				}
				if (backlog.length) {
					this._logService.info(`[dshHarness] view ${slot.id} 回放 ${backlog.length} 条积分样本（页面重载清空页面侧池 ⇒ 就绪补发 ✓）`);
				}
			}
			if (slot.lastSurfaceReport !== text) {
				// 只在**快照变化**时写日志 ⇒ 15 秒一轮也不吵，而"用户点了一下"必然让计数变化 ⇒ 一定被记下 ✓
				slot.lastSurfaceReport = text;
				// ★ 2026-10-19「新建聊天框窗口慢」：把**端到端耗时**钉成一行日志 ——
				//   起点 = 视图创建（`slot.createdAt`），终点 = 页面自证里 `opened:true`（会话真的在屏）。
				//   只在**首次**在屏时计一次（快照每 15s 一轮，之后每次都带 opened:true，否则会刷屏 ✗）。
				//   ⚠ 这一行必须先落到日志，再谈"要不要闸门 / 要不要视图池"——没有数就改并发等于瞎猜。
				if (!slot.openReported && /"opened":true/.test(text)) {
					slot.openReported = true;
					this._logService.info(`[dshHarness] view ${slot.id} ready in ${Date.now() - slot.createdAt} ms（视图创建 → 会话在屏；surface=${slot.surface}）`);
				}
				// ★ 2026-10-17（真机「输入框无法输入」第三轮）：全窗页在**很早期**发起的
				//   `sessions.refresh()` 可能永不返回（页面侧 `rosterRefreshing` 恒 true、roster 恒 0）
				//   ⇒ 会话进不了 roster ⇒ 停在 hero ⇒ 输入框被官方 inert 禁用。
				//   页面侧已加 8s 超时+重试；这里再兜一道**换连接**：连续多次超时且 roster 仍空
				//   ⇒ 自动 reload 该视图一次（新页面通常能重新建连），并留日志（不静默、不无限重载 ✓）。
				const timeouts = /"rosterTimeouts":(\d+)/.exec(text);
				const rosterNow = /"rosterSize":(\d+)/.exec(text);
				// ★★ 2026-10-18 **撤销**：此处曾在"roster 拉取连续 ≥3 次超时且为空"时 `_recreate` 视图。
				//   在线实测推翻了当初的前提：`sessions.refresh()` 在 757 条会话上**单次就要 ~22 秒**
				//   （主窗口 chat 页实测 `refreshMs: 22115`），并不是"连接僵死"；页面本来就活着
				//   （attach 仅 1 次、自证每 30s 更新）。而 `recreated` 标志挂在 slot 上、随重建一起清零，
				//   结果每 ~90s 把页面杀掉重来一次，页面**永远活不到 refresh 返回** ⇒ 比原问题更糟 ✗✗。
				//   这里只保留**观测**（超时计数仍写进快照，供排查），不再动视图。
				if (!slot.rosterReloaded && timeouts && Number(timeouts[1]) >= 3
					&& (!rosterNow || Number(rosterNow[1]) === 0)) {
					slot.rosterReloaded = true;
					this._logService.warn(`[dshHarness] view ${slot.id} roster 拉取已连续 ${timeouts[1]} 次未在时限内返回（仅记录，不重建；单次 refresh 在大会话量下可达 20s+）`);
				}
				const items = /"worktreeItems":(\d+)/.exec(text);
				const chip = /"contextChip":(true|false)/.exec(text);
				// ★ 2026-10-16：hero（空白会话屏）**本来就没有我们自己的 chip**（方案 A：hero 里借用官方那枚
				//   触发器，我们的面板挂在它的浮层槽上）⇒ 只认 `contextChip` 会把这一屏报成"页面侧问题"的
				//   **假告警** ✗（真机实测：用户那屏正是 hero，日志里刷的正是这条 warn —— 反而把真因盖住了）。
				//   ⇒ 必须同时看 hero 壳标记（它就是为这种"这一屏我们的入口到过没有"而加的 ✓）。
				const hero = /"contextHeroEntry":(true|false)/.exec(text);
				// 卡片动作的失败原因（页面 `fail()` 写进 state.cardActionError）——含引号也吃得下
				const cardErr = /"cardActionError":"((?:[^"\\]|\\.)*)"/.exec(text);
				if (items && chip && hero && Number(items[1]) > 0 && chip[1] === 'false' && hero[1] === 'false') {
					this._logService.warn(`[dshHarness] view ${slot.id} worktree 数据已到页面但合并入口未渲染（页面侧问题，见 client.workspace.js 的「两组长都空才不渲染」口径）: ${text}`);
				} else if (cardErr) {
					// ★ 卡片动作在页面侧失败过（2026-10-13）：这是"点了没反应"的**页面侧**答案 ——
					//   从前这类失败只弹一条通知、日志里什么都没有 ✗ ⇒ 现在升为 warn 并带上完整快照 ✓。
					this._logService.warn(`[dshHarness] view ${slot.id} 卡片动作在页面侧失败: ${cardErr[1]} —— 完整快照: ${text}`);
				} else {
					// ★ 2026-10-19 **降日志量**（真机两次卡死的同一条线索）：
					//   这段自证每 30 秒、每个视图打一条**约 3KB** 的全量 JSON（实测 2978 字节/条）。
					//   主进程日志 flush 是**同步写**（`NtWriteFile`），而本机有 iOA 数据保护驱动注入；
					//   写量越密，撞上"某次 WriteFile 不返回"的概率越高 —— 两次卡死主线程栈都停在
					//   `ntdll!NtWriteFile ← KERNELBASE!WriteFile ← uv_fs_write`，且磁盘本身健康（同目录写 2KB 仅 3ms）。
					//   ⇒ 只在**关键状态变化**时打全量，稳态每 10 分钟补一条；其余打一行精简摘要（仍可证存活）。
					//   ⚠ 不要在这里删诊断字段：`registered/registerMs/connectStatus` 是真机判定的唯一来源 ✓。
					const sig = [
						/"bodyOpened":(true|false|null)/.exec(text)?.[1] ?? '?',
						/"heroVisible":(true|false)/.exec(text)?.[1] ?? '?',
						/"rosterSize":(\d+)/.exec(text)?.[1] ?? '?',
						/"registered":(true|false)/.exec(text)?.[1] ?? '?',
						/"connectStatus":"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? '',
					].join('|');
					const nowMs = Date.now();
					const firstTime = slot.surfaceSig === undefined;
					const changed = slot.surfaceSig !== sig;
					const stale = nowMs - (slot.surfaceFullAt ?? 0) >= SURFACE_FULL_LOG_INTERVAL_MS;
					if (firstTime || changed || stale) {
						slot.surfaceSig = sig;
						slot.surfaceFullAt = nowMs;
						this._logService.info(`[dshHarness] view ${slot.id} page surface: ${text}`);
					} else {
						// 稳态：一行摘要（≈100 字节，替代 ≈3KB）；字段改动时上面那条全量会自动补上 ✓
						this._logService.trace(`[dshHarness] view ${slot.id} page surface (stable): opened=${slot.surfaceSig}`);
					}
				}
				}
		} catch (e) {
			// ★ 2026-10-17：全窗视图的失败必须是 **warn**（trace 不落盘 ⇒ 排查时什么都看不到 ✗）。
			const msg = `[dshHarness] view ${slot.id} surface report failed: ${String((e as Error)?.message ?? e)}`;
			const blocked = /timeout/i.test(String((e as Error)?.message ?? e));
			if (slot.surface === 'full') {
				this._logService.warn(msg);
			} else {
				this._logService.trace(msg);
			}
			// ★ 页面无响应（渲染线程被同步阻塞，见上面 8s 超时处的注释）⇒ 计次并**自动重载一次**。
			//   这是用户唯一能感知的坏法（"点不动、打不进字"），必须能自愈；只重载一次，不搞重载风暴 ✓。
			if (blocked) {
				slot.unresponsiveCount = (slot.unresponsiveCount || 0) + 1;
				if (slot.unresponsiveCount >= 2 && !slot.unresponsiveReloaded) {
					slot.unresponsiveReloaded = true;
					this._logService.warn(`[dshHarness] view ${slot.id} 页面连续 ${slot.unresponsiveCount} 次无响应 ⇒ 自动重载一次（渲染线程被阻塞）`);
					this.reload(slot.id);
				} else if (slot.unresponsiveCount >= 4 && !slot.unresponsiveCrashed
					&& !isConnChurnActive(slot.connChurn, Date.now())) {
					// ★ 第二级：普通 reload 对"同步阻塞"无效（实测：force-crash+reload 后仍 66s 无响应），
					//   这时只能**换掉渲染进程**：forcefullyCrashRenderer 再重载（Electron 会起新进程）。
					//   只做一次（`unresponsiveCrashed`），避免崩溃循环 ✗。
					slot.unresponsiveCrashed = true;
					try {
						this._logService.warn(`[dshHarness] view ${slot.id} 重载后仍无响应 ⇒ 强杀渲染进程再重载（第二级自愈）`);
						slot.view.webContents.forcefullyCrashRenderer();
						setTimeout(() => { if (this._views.get(slot.id) === slot) { this.reload(slot.id); } }, 1500);
					} catch (e) {
						this._logService.warn(`[dshHarness] view ${slot.id} 强杀渲染进程失败: ${String((e as Error)?.message ?? e)}`);
					}
				} else if (slot.unresponsiveCount >= 4 && !slot.unresponsiveCrashed && isConnChurnActive(slot.connChurn, Date.now())) {
					// ★ 2026-12-20：抖动活跃期强杀渲染进程会 RST 掉 /api/remote.mux ⇒ Host 侧按设计
					//   「撤销凭据先于清理 peer」⇒ 页面 cookie 立刻作废 ⇒ 新一轮 401 ⇒ 抖动更久。
					//   让位给 console-message 里的换凭据重载；窗口过去后上面的强杀仍是兜底 ✓。
					if (!slot.churnCrashDeferred) {
						slot.churnCrashDeferred = true;
						this._logService.warn(`[dshHarness] view ${slot.id} 连接抖动活跃 ⇒ 暂不强杀渲染进程（会打断 mux 长连接）；交给换凭据重载 ✓`);
					}
				}
			}
		}
		// 继续轮询：视图还在就续期（被关掉/换掉时上面已 return ⇒ 定时器自然停 ✓）
		if (this._views.get(slot.id) === slot) {
			setTimeout(() => void this._reportPageSurface(slot, PAGE_SURFACE_REPORT_INTERVAL_MS), PAGE_SURFACE_REPORT_INTERVAL_MS);
		}
	}

	/**
	 * 键盘焦点自愈（full 视图专用；见 {@link IViewSlot.refocus}）。
	 * 1s 轮询，只在"窗口前台 + 视图非焦点"时补一次；视图被释放时随 disposeView 清掉。
	 */
	private _startRefocusWatchdog(slot: IViewSlot): void {
		if (slot.surface !== 'full' || slot.refocus !== undefined) {
			return;
		}
		slot.refocus = setInterval(() => {
			try {
				const win = slot.attachedTo;
				const wc = slot.view.webContents;
				if (!win || win.isDestroyed() || wc.isDestroyed()) { return; }
				if (!win.isFocused() || wc.isFocused()) { return; }
				wc.focus();
				this._logService.info(`[dshHarness] view ${slot.id} refocused (window focused, view was not)`);
			} catch { /* 自愈失败不致命，下一轮再试 */ }
		}, 1000);
		(slot.refocus as { unref?: () => void } | undefined)?.unref?.();
	}

	private _startPageWatchdog(slot: IViewSlot): void {
		if (slot.surface !== 'chat' || slot.watchdog !== undefined) {
			return;
		}
		slot.watchdog = setInterval(() => void this._checkPageAlive(slot), PAGE_WATCH_INTERVAL_MS);
		(slot.watchdog as { unref?: () => void } | undefined)?.unref?.();
	}

	/** 看门狗的一次体检（见 `_startPageWatchdog` 的判据与阈值）。 */
	private async _checkPageAlive(slot: IViewSlot): Promise<void> {
		if (this._views.get(slot.id) !== slot || slot.view.webContents.isDestroyed()) {
			return;
		}
		// 隐藏的视图不体检（后台页不占资源、也不该被重载打断）；恢复可见时计数从头开始。
		if (!slot.visible || !this._connection || this._hostRestarting) {
			slot.blankChecks = 0;
			return;
		}
		let alive: boolean;
		try {
			alive = (await slot.view.webContents.executeJavaScript(PAGE_ALIVE_PROBE, true)) === true;
		} catch {
			// 探测本身失败（正在导航 / DOM 还没就绪 / 连接丢了）⇒ 不算白屏，交给既有的加载失败链处理。
			return;
		}
		if (alive) {
			slot.blankChecks = 0;
			slot.blankReported = false;   // 活了 ⇒ 允许下一轮白屏重新报现场 ✓
			return;
		}
		slot.blankChecks = (slot.blankChecks ?? 0) + 1;
		if (slot.blankChecks < PAGE_BLANK_STRIKES) {
			return;
		}
		slot.blankChecks = 0;
		// 已经为这一轮报过现场（含"放弃"）⇒ 不再每 45 秒刷同样的 diagnostics + error
		// （2026-10-12 实测：白屏持续 45 分钟 ⇒ 几十条同义行把要看的上下文全埋了 ✗）。
		if (slot.blankReported) {
			return;
		}
		// 先留现场（白屏往往复现不了，事后只能靠这一段）：把页面可观测量写进日志 ✓
		try {
			const diag = await slot.view.webContents.executeJavaScript(PAGE_BLANK_DIAGNOSTIC, true);
			this._logService.warn(`[dshHarness] view ${slot.id} blank diagnostics: ${String(diag).slice(0, 800)}`);
		} catch { /* 抓不到就算了，不影响"是否重载"的决定 */ }
		slot.blankReloads = (slot.blankReloads ?? 0) + 1;
		if (slot.blankReloads > PAGE_MAX_BLANK_RELOADS) {
			slot.blankReported = true;
			this._logService.error(`[dshHarness] view ${slot.id} stays blank after ${PAGE_MAX_BLANK_RELOADS} auto reloads — 停手；请重开该页签或重启 Host`);
			return;
		}
		this._logService.warn(`[dshHarness] view ${slot.id} looks blank (no composer in the page DOM for ~${PAGE_BLANK_STRIKES * PAGE_WATCH_INTERVAL_MS / 1000}s) — reloading (${slot.blankReloads}/${PAGE_MAX_BLANK_RELOADS})`);
		// 白屏最常见的形态是"认证失效"（页面显示 `dsh web authentication required…`，2026-10-12 用户截图）⇒
		// 这次重载**直接用带 token 的 authUrl**（`_load` 依据 `retry.retriedAuth` 选 URL），跳过注定 401 的 cookie 尝试 ✓。
		slot.retry = withAuthRetry(slot.retry);
		void this._load(slot);
	}

	private _wire(slot: IViewSlot): void {
		const wc = slot.view.webContents;
		let navigation = 0;
		const startupMarks = new Set<string>();
		const markStartup = (phase: string): void => {
			if (startupMarks.has(phase)) { return; }
			startupMarks.add(phase);
			this._logService.info(`[dsh-startup] ${JSON.stringify({
				phase, startupId: this._connection?.startupId, pid: process.pid, windowId: slot.ownerWindowId, webContentsId: wc.id,
				navigation, surface: slot.surface, processElapsedMs: Math.round(process.uptime() * 1_000),
			})}`);
		};
		wc.ipc.on('vssaros:dsh:startup-milestone', (event, phase: unknown) => {
			if ((slot.surface === 'chat' || slot.surface === 'full') && this._isTrustedSender(event)
				&& (phase === 'composer-editable' || phase === 'first-prompt-accepted')) {
				markStartup(phase);
			}
		});
		// ★★ 2026-10-20（拆"视图创建 → 会话在屏 5.3s"里那 4.8 秒）：
		//   页面自测 `composer: 512ms` ⇒ **文档开始之后** 0.5s 就可用；慢的是「`loadURL` → 文档开始」。
		//   实测 `auth cookie exchange` 没超过 500ms（我加的那条日志没出现）⇒ 也不是 cookie 交换。
		//   那就只剩：loadURL 排队 / 网络（1MB bundle 首字节）/ DOM 解析。
		//   这三个点各记一行（只在首次，相对 `slot.createdAt`），下次一眼能看出 4.8s 属哪一类。
		slot.loadMarks = {};
		const markLoad = (name: string, extra?: string): void => {
			if (!slot.loadMarks || slot.loadMarks[name] !== undefined) {
				return;
			}
			const ms = Date.now() - slot.createdAt;
			slot.loadMarks[name] = ms;
			this._logService.info(`[dshHarness] view ${slot.id} ${name} @ +${ms}ms（相对视图创建）${extra ?? ''}`);
		};
		wc.on('did-start-loading', () => markLoad('did-start-loading'));
		wc.on('dom-ready', () => markLoad('dom-ready'));
		wc.on('did-finish-load', () => markLoad('did-finish-load'));
		wc.on('did-fail-load', (_e: unknown, code: number, desc: string) =>
			this._logService.warn(`[dshHarness] view ${slot.id} did-fail-load ${code} ${desc} @ +${Date.now() - slot.createdAt}ms`));
		/**
		 * **页面自己的 console**（error / warning）直接进 IDE 日志 —— 这是白屏排查里最可靠的一只眼睛。
		 *
		 * 为什么不用页面插件自报（`window.__vssarosJsErrors`）：2026-10-12 实测踩到 —— 那份自报代码
		 * **自己都可能没装进页面**（安装步骤按版本号判"要不要拷"，版本没变就不拷）⇒ 于是又回到
		 * "白屏 + 零线索"，而 `jsErrors: []` 是**假空**（其实采集器压根不在）✗✗。
		 * `console-message` 是渲染进程产生、主进程接收的，**与页面跑了哪一版插件无关** ✓✓。
		 *
		 * 只记 warning/error（info 级噪音不进日志），并按内容去重（同一句反复刷时只留第一次 ——
		 * 用户已经抱怨过"日志被同义行埋掉"）。
		 */
		wc.on('console-message', (event: unknown, level?: number, message?: string, line?: number, sourceId?: string) => {
			// Electron 新旧两种签名都认：旧 = (event, level:number, message, line, sourceId)；
			// 新 = 单个 event 对象（level 是 'info'|'warning'|'error' 等字符串）。
			const e = event as { level?: string | number; message?: string; lineNumber?: number; sourceId?: string } | undefined;
			const rawLevel = e && typeof e.level !== 'undefined' ? e.level : level;
			const text = String((e && e.message) ?? message ?? '').replace(/\s+/g, ' ').trim();
			if (!text) { return; }
			// ★ 2026-10-15：dsh 客户端的「连接阶梯重连」单独记一笔账（上面 `connChurn` 的注释有实测数据 ✓）。
			//   为什么要在**去重之前**记：原句按 `retry #N` 每次都不同 ⇒ 去重拦不住（会刷 7 行 ✗）；
			//   这里把 N 次压成"第几次 + 距首次多久"两件事，既足够定位、又不淹日志 ✓。
			const churn = /\[connection\] connection lost, retry #(\d+)/.exec(text);
			if (churn) {
				const now = Date.now();
				const c = slot.connChurn ?? (slot.connChurn = { count: 0, firstAt: now, lastAt: now, lastRetry: 0 });
				c.count++;
				c.lastAt = now;
				c.lastRetry = Number(churn[1]) || c.lastRetry;
				const secs = Math.round((now - c.firstAt) / 100) / 10;
				this._logService.warn(`[dshHarness] view ${slot.id} 客户端连接抖动：第 ${c.count} 次重试（dsh 原报 retry #${c.lastRetry}），距首次已 ${secs}s —— 页面本身早已就绪，卡的是这条链路 ✓`);
				// ★ 2026-12-20：只记账，不接管官方重试策略（退避与物理载体重建归 dsh-client-connection ✓）。
				//   凭据若真被撤销，按官方方式重新打开带 token 的启动地址：既有 401 / 白屏链路负责。
				// ★ 2026-10-15（判据修正）：第一版把"自证快照能刷新"当成链路稳定 ⇒ 实测在抖动未停时就
				//   早报（+34.9s 报"已稳定 3 次/2.7s"，实际又抖到 +50s ✗）—— 快照走的是主进程→渲染
				//   进程的 executeJavaScript，与页面↔Host 的客户端连接是**两条通道** ✗。
				//   改为**静默收口**：每次抖动（重）起一个 CONN_CHURN_QUIET_MS 定时器，窗口内没有新抖动
				//   才算稳 ✓（实测退避阶梯最大间隔 ≈9.6s，取 20s 留足余量 ✓）。
				if (c.timer) { clearTimeout(c.timer); }
				c.timer = setTimeout(() => {
					// 视图没了/已报过就静默放弃（disposeView 也会 clearTimeout 兜底 ✓；unref ⇒ 不拖住进程 ✓）
					if (this._views.get(slot.id) !== slot || slot.connChurnReported) { return; }
					slot.churnCrashDeferred = false;
					slot.connChurnReported = true;
					const totalSecs = Math.round((c.lastAt - c.firstAt) / 100) / 10;
					this._logService.info(`[dshHarness] view ${slot.id} 客户端连接已稳定：共抖动 ${c.count} 次 / 历时 ${totalSecs}s（末次抖动后静默 ${CONN_CHURN_QUIET_MS / 1000}s 判稳 ✓）—— 这段就是首启"卡了一段时间才出 session"的全部来源 ✓`);
				}, CONN_CHURN_QUIET_MS);
				(c.timer as { unref?: () => void } | undefined)?.unref?.();
				return;
				}
			const isError = rawLevel === 3 || rawLevel === 'error';
			const isWarn = rawLevel === 2 || rawLevel === 'warning';
			if (!isError && !isWarn) { return; }
			const src = (e && e.sourceId) ?? sourceId;
			const ln = (e && e.lineNumber) ?? line;
			const seen = slot.consoleSeen ?? (slot.consoleSeen = new Set<string>());
			const key = (isError ? 'E' : 'W') + text;
			if (seen.has(key)) { return; }
			seen.add(key);
			const where = src ? ` @ ${String(src).slice(-60)}:${ln ?? 0}` : '';
			const line2 = `[dshHarness] page console(${isError ? 'error' : 'warn'}) ${slot.id}: ${text.slice(0, 300)}${where}`;
			if (isError) { this._logService.error(line2); } else { this._logService.warn(line2); }
		});
		wc.setWindowOpenHandler(({ url }) => {
			// ★★ 2026-10-24（用户报「登录未打开网页」）：
			//   dsh 官方账号登录的流程是 —— `popup = window.open("about:blank", "_blank")`（在用户手势的
			//   同一个同步栈里）→ 等一次 RPC 拿到 `authorizeUrl` → `popup.location = authorizeUrl`。
			//   原来这里**一律 deny** ⇒ `window.open` 返回 `null` ⇒ 后面所有 `popup.location = …` 都是空操作
			//   ⇒ 浏览器永远不开，用户只看到「没有自动打开新页面？复制登录链接」✗✗。
			//   ⇒ 占位弹窗（about:blank）**允许创建**但隐藏（不闪窗）；等它真的要去某个地址时，
			//     把地址交给系统浏览器 + 立刻销毁占位窗（用户看到的仍是"外部浏览器打开登录页" ✓）。
			if (isBlankPopupUrl(url)) {
				return {
					action: 'allow',
					overrideBrowserWindowOptions: {
						show: false,            // 占位窗不许闪一下（它只会存在几百毫秒）
						width: 480,
						height: 640,
						autoHideMenuBar: true,
					},
				};
			}
			this._openExternal(url);
			return { action: 'deny' };
		});
		// 占位弹窗的去向：第一次真正的导航 ⇒ 交给系统浏览器，然后收掉占位窗。
		wc.on('did-create-window', (child) => {
			const cwc = child.webContents;
			const kill = () => {
				try {
					if (!child.isDestroyed()) {
						child.destroy();
					}
				} catch { /* 已经没了 */ }
			};
			const handoff = (event: { preventDefault(): void }, url: string): void => {
				if (isBlankPopupUrl(url)) {
					return;   // 还在 about:blank 上打转 ⇒ 不动它
				}
				event.preventDefault();
				this._logService.info(`[dshHarness] 登录/外链弹窗 ⇒ 交给系统浏览器：${url}`);
				this._openExternal(url);
				kill();
			};
			cwc.on('will-navigate', (e, url) => handoff(e, url));
			cwc.on('will-redirect', (e, url) => handoff(e, url));
			// 兜底：页面拿不到结果（登录被取消 / 超时）时占位窗会一直留着 ⇒ 15s 后收掉（隐藏窗口用户看不见，但不能泄漏）
			const timer = setTimeout(kill, 15_000);
			(child as unknown as { once?: (ev: string, cb: () => void) => void }).once?.('closed', () => clearTimeout(timer));
		});
		// ★★ 2026-10-23 **关键修法**：改成 `will-frame-navigate` 并**只判主 frame**；
		//   **子帧（iframe）导航一律放行** —— 插件页（如记忆库）是在客户端 iframe 里渲染的，
		//   iframe 内部换页（「查看完整记忆」⇒ `/x/memory/detail`）属于**正常页面行为**。
		//   真机证据（`will-navigate` 时代）：
		//     `[nav] … current=http://127.0.0.1:7583/ target=/x/memory/detail => block`
		//   ⇒ 顶层文档是 dsh 客户端 `/`（模块页在 iframe 里）⇒ 被当成"主 frame 导航"拦掉
		//   ⇒ 用户看到的就是"点了没反应" ✗✗（连点 3 轮才定位到这一层）
		// ★ 2026-10-24：记录**最近一次用户"点击"** —— 用来区分"用户点链接"与"页面自己导航"：
		//   前者该放行（记忆库「查看完整记忆」），后者是事故来源（"主页突然变成会话页"）必须拦 ✓
		//
		// ⚠ **不能用 `before-input-event`**：它只报**键盘**事件（Electron 既有行为）⇒ 鼠标点击捕不到
		//   ⇒ 真机日志 `gesture=false` 就是这么来的（用户明明点了）✗✗
		// ⇒ 改用 `input-event`（鼠标 + 键盘都报），且**只认点击类**（`mouseDown`/`mouseUp`/`keyDown`）：
		//   忽略 `mouseMove` —— 否则鼠标划过就算"手势"⇒ 判据被稀释到等于没有 ✗
		let lastUserInputAt = 0;
		const isClickLike = (t: string) => t === 'mouseDown' || t === 'mouseUp' || t === 'keyDown' || t === 'rawKeyDown' || t === 'char';
		// ⚠ 签名是 **(event, inputEvent) 两个参数** —— `type` 在**第二个**参数上（`InputEvent.type`）
		//   ⇒ 只写 `(event) => event.type` 会永远读到空字符串 ⇒ 手势判据恒 false ⇒ 白跑一轮 ✗✗
		wc.on('input-event', (_event, inputEvent) => {
			const type = String(inputEvent?.type ?? '');
			if (isClickLike(type)) { lastUserInputAt = Date.now(); }
		});
		// 键盘兜底（`input-event` 某些平台/版本对键盘的覆盖不如它稳）
		wc.on('before-input-event', () => { lastUserInputAt = Date.now(); });
		wc.on('will-frame-navigate', (details) => {
			// ★★ 2026-10-24（第 9 轮）：**子帧导航也要留痕** —— 之前日志在 isMainFrame 早退**之后**，
			//   于是 iframe 内的导航**完全静默** ⇒ 排查时看不到"点了到底跳没跳"（踩了整整两轮 ✗）
			//   ⇒ 只对 `/x/` 下的地址打日志（避免子帧里正常业务请求刷屏 ✓）
			if (!details.isMainFrame) {
				try {
					const p = new URL(details.url).pathname;
					if (p.startsWith('/x/')) {
						this._logService.info(`[dshHarness][nav-sub] view ${slot.id} subframe -> ${p}（已放行：子帧导航不归主 frame 守卫）`);
					}
				} catch { /* 解析不了就不打 ✓ */ }
				return;
			}
			const event = details;
			const url = details.url;
			// ★ 2026-10-23：判据抽进 `common/dshViewNavigation.ts`（纯函数、有表驱动单测）——
			//   这里只做三件事的分派：放行 / 拦下并外开 / 拦下并留现场。规则本身见那个文件。
			// ★ 2026-10-23：把**当前主 frame 的 pathname** 传下去 ⇒ 同一模块子树内的下钻放行
			//   （`/x/memory/` → `/x/memory/detail` ✓），跨模块 / 从 `/` 跳模块页照旧拦 ✓。
			//   ⚠ 不能按"视图表面"判：真机上记忆库页是被宿主 `loadURL` 装进 **chat 视图**
			//     （id `dsh-desk-chat-*`）的主 frame ⇒ 表面判据覆盖不到（第一版就栽在这里 ✗）。
			// ★ 2026-10-23：传**完整 URL**（不是 pathname）—— 真机上模块页走的是 **hash 路由**
			//   （`current` 实测为 `/`，实际是 `/#/x/memory/`）⇒ 只传 pathname 会永远判 block ✗
			const currentUrl = (() => {
				try { return wc.getURL(); } catch { return slot.route ?? '/'; }
			})();
			if (isUpdateStandbyAction({ target: url, current: currentUrl, expected: slot.updateStandbyUrl, mainFrame: details.isMainFrame, connected: !!this._connection })) {
				event.preventDefault();
				void this._pageCommandHandler?.({ method: 'desktopUpdateOpen' }, slot.id).catch(error => {
					this._logService.warn(`[dshHarness] native update action failed: ${(error as Error).message}`);
				});
				return;
			}
			// "最近 1.5s 内有用户点击" ⇒ 认为这次导航是用户点出来的（正常页面行为）
			const userGestureRecently = Date.now() - lastUserInputAt < 1500;
			// ★ 2026-10-24 应急开关：`VSSAROS_DSH_ALLOW_MODULE_NAV=1` ⇒ 一律放行"到模块页"的同源导航
			//   为什么留着：手势判据依赖 Electron 的输入事件（`input-event` 的覆盖度在不同平台/版本上
			//   有过差异）⇒ 万一某台机器捕不到点击，用户可以一条环境变量先跑通，而不是卡死 ✗
			const allowModuleNavByEnv = readEnvFlag('VSSAROS_DSH_ALLOW_MODULE_NAV');
			const decision = decideMainFrameNavigation(url, this._connection?.origin, currentUrl, userGestureRecently || allowModuleNavByEnv);
			// ★ 2026-10-23 诊断：真机"点了没反应"排查用 —— 把 current / target / 判定一起打出来
			//   （只在**目标不是根路径**时打，避免刷屏；定位完可以删 ✓）
			if (!/^\/?$/.test(new URL(url).pathname)) {
				this._logService.info(`[dshHarness][nav] view ${slot.id} surface=${slot.surface} route=${slot.route ?? '-'} current=${currentUrl} target=${new URL(url).pathname} isMainFrame=${details.isMainFrame} gesture=${userGestureRecently} => ${decision}`);
			}
			if (decision === 'allow') {
				return;
			}
			event.preventDefault();
			if (decision === 'external') {
				this._openExternal(url);
				return;
			}
			// 'block'：同源非根路径（dsh 客户端是 `/` 上的 SPA，工作台页走 iframe），或非 http(s) 的地址。
			//   真机留痕（2026-10-23）：视图被整页导航到 `/x/dashboard/` ⇒ 那个文档里我们的插件不加载
			//   （`surface.loaded:false`）、没有 composer ⇒ 白屏看门狗 45s 后 reload ⇒ 用户看到
			//   "主页突然变成会话页"，中栏面板状态也一起丢了 ✗✗。**拦下 + 留现场**是唯一的止血点。
			//   ⚠ 宿主自己的加载走 `loadURL`，不经过本事件；带 token 的 authUrl 也是 `/` ⇒ 都放行 ✓。
			this._logService.warn(`[dshHarness] view ${slot.id} blocked a main-frame navigation to ${url}（dsh 客户端是 / 上的 SPA；工作台页走 iframe；非 http(s) 也不外开）`);
		});
		wc.on('will-redirect', (event, url) => {
			if (!this._connection || !isSameOrigin(url, this._connection.origin)) {
				event.preventDefault();
			}
		});
		wc.on('did-navigate', (_event, url, httpResponseCode) => {
			// 先记账：`did-finish-load` 要按"这次主 frame 导航拿到的状态码"决定算不算加载成功
			// （401 的错误文档也会走 did-finish-load —— 见 common/dshViewLoadRetry.ts 的缘由）。
			slot.retry = onMainFrameNavigated(slot.retry, httpResponseCode);
			// 新一次导航 ⇒ 页面侧样本池又空了 ⇒ 就绪后要重新回放（见 _reportPageSurface 的补发块 ✓）；
			// 不复位就会"只回放第一次"，重载后历史回合又变回"积分 —" ✗。
			slot.creditsReplayedAt = undefined;
			if (httpResponseCode === 401 && this._connection && isSameOrigin(url, this._connection.origin)) {
				// cookie 失效/未建立 ⇒ 换带 token 的 authUrl 重试（有界，见 _retryLoad）。
				this._retryLoad(slot, 'HTTP 401', true);
			}
		});
		wc.on('render-process-gone', (_event, details) => {
			this._logService.warn(`[dshHarness] view ${slot.id} renderer gone: ${details.reason}`);
			if (details.reason !== 'clean-exit') {
				this._retryLoad(slot, `renderer gone: ${details.reason}`);
			}
		});
		// 主 frame 加载失败 / 401 / 渲染进程崩溃：统一走**有界重试**（退避 + 超限报错，见 _retryLoad）。
		// 旧实现的两个坑（2026-10-12 用户报"聊天框启动后又消失了"）：`did-fail-load` **只补一次**
		// （补的那次再失败就永久白屏，且日志里一片安静 ✗）；`render-process-gone` **每次都补**
		// （页面持续崩时变成崩溃循环 ✗）。
		wc.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
			if (!isMainFrame) {
				return;
			}
			this._retryLoad(slot, `load failed (${errorCode} ${errorDescription})`, true);
		});
		// **真的**加载成功 ⇒ 复位重试预算：下一次偶发失败仍能拿到完整的 3 次机会
		// （不复位的话"白天失败过一次"会让之后所有失败都没有重试 ✗）。
		// 但 401 的错误文档同样会走 did-finish-load ⇒ 那里必须**保留**预算，否则有界重试变无限循环
		// （2026-10-12 实测 449 条 `retry 1/3`，计数永远是 1）——判据见 common/dshViewLoadRetry.ts。
		wc.on('did-finish-load', () => {
			if (shouldResetRetryBudget(slot.retry)) {
				slot.retry = onDocumentFinishedLoad(slot.retry);
			} else {
				this._logService.trace(`[dshHarness] view ${slot.id} finished a ${slot.retry.lastNavigationCode} document — 保留重试预算 (${slot.retry.loadFailures}/${VIEW_LOAD_MAX_RETRIES})`);
			}
			slot.blankChecks = 0;
			// ★ 页面**就绪**了 ⇒ 补发渲染进程早先推来的快照（那时 preload 还没注册监听 ⇒ 被丢弃）✓
			this._replayPushedSnapshots(slot);
			// ★ 稍后自证一次"页面侧到底渲染出什么"（chat 有 chip 那些字段；**full 也要**——
			//   2026-10-17：全窗「停在 hero、不能输入」排查时这条自证被跳过 ⇒ 页面侧判据全拿不到 ✗，
			//   现在 full 也跑，快照里带 surface/viewSessionId/bodyOpened/autoEnter/rescue ✓）。
			if (slot.surface === 'chat' || slot.surface === 'full') {
				void this._reportPageSurface(slot, PAGE_SURFACE_REPORT_DELAY_MS);
			}
			// 首次加载成功后才开始体检：启动期的 DOM 中间态不该被当成白屏。
			this._startPageWatchdog(slot);
			// 全窗视图：键盘焦点自愈（见 _startRefocusWatchdog 的缘由）
			this._startRefocusWatchdog(slot);
		});
		// ★ 2026-10-17（真机「输入框无法输入」第二轮：页面侧 keys=0，mousedown=9）：
		// `before-input-event` 是**键盘到达 webContents 之前**的钩子 ——
		//   · 它都不触发 ⇒ 键盘根本没进这个原生视图（OS/窗口焦点问题）；
		//   · 它触发但页面 keys=0 ⇒ 被页面里的某个监听器吞掉了。
		// 两者修法完全不同，必须分开看 ✗。只对 full 视图记（聊天视图本来就正常），节流避免刷屏。
		if (slot.surface === 'full') {
			let inputs = 0;
			wc.on('before-input-event', (_e, input) => {
				if (input.type !== 'keyDown') { return; }
				inputs += 1;
				if (inputs <= 20 || inputs % 50 === 0) {
					this._logService.info(`[dshHarness] view ${slot.id} KEY REACHED webContents #${inputs} key=${input.key} code=${input.code} ctrl=${input.control} meta=${input.meta}`);
				}
			});
		}
		// Chromium 自己的"页面卡死"信号（渲染线程长时间不响应）——比我们轮询更早、更准。
		// 2026-10-18 真机：弹窗页会进入这种状态（executeJavaScript/Page.enable 全超时、CPU 0%）⇒
		// 必须落日志（否则只能看到"输入框没反应"这种下游症状 ✗）。
		wc.on('unresponsive', () => this._logService.warn(`[dshHarness] view ${slot.id} UNRESPONSIVE (surface=${slot.surface})`));
		wc.on('responsive', () => this._logService.info(`[dshHarness] view ${slot.id} responsive again`));
		wc.on('focus', () => {
			// ★ 2026-10-17（真机「输入框无法输入」）：全窗视图的**焦点进出**必须落日志 ——
			//   页面侧 keys 恒 0 时，唯一能区分"焦点没到视图"与"到了但进不去输入框"的就是这一对 ✓。
			if (slot.surface === 'full') { this._logService.info(`[dshHarness] view ${slot.id} webContents FOCUS`); }
			// ⚠ 带上 surface（2026-10-29）：渲染侧据此决定"能不能占活动聊天位"
			//   ⇒ 桌面窗口左右分屏时，"Add File to Chat"能落到用户正在看的那一栏 ✓。
			this._onDidPageEvent.fire({ viewId: slot.id, kind: 'focus', surface: slot.surface });
		});
		wc.on('blur', () => {
			if (slot.surface === 'full') { this._logService.info(`[dshHarness] view ${slot.id} webContents BLUR`); }
		});

		// palette 模式对齐：页面 DOM 就绪后（此时 debugger 可用）再 emulation prefers-color-scheme，
		// 避免在 about:blank 上挂起。emulatedScheme 幂等，did-navigate 401 重载等重复触发安全。
		wc.on('dom-ready', () => {
			if (slot.colorScheme) {
				void this._emulateColorScheme(slot, slot.colorScheme);
			}
			// 重载后启动参数里的会话 id 是创建时的旧值：按 slot 记录重发重绑（页面幂等处理）。
			if (slot.surface === 'chat' && slot.sessionId) {
				wc.send(DSH_PAGE_IPC_REBIND, { sessionId: slot.sessionId });
			}
		});

		const promptTransport = slot.promptTransport = new DshPromptTransport({
			origin: () => this._connection?.origin,
			sessionId: () => slot.sessionId,
			cookies: origin => wc.session.cookies.get({ url: origin }),
		});
		wc.once('destroyed', () => promptTransport.dispose());
		wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
			if (isMainFrame && !isInPlace) {
				navigation++;
				startupMarks.clear();
				if ((slot.surface === 'chat' || slot.surface === 'full') && this._connection && isSameOrigin(url, this._connection.origin)) {
					markStartup('chat-navigation');
				}
				promptTransport.cancelAll();
			}
		});
		wc.ipc.handle(DSH_PROMPT_IPC_CALL, async (event, id: string, body: string) => {
			if (!this._isTrustedSender(event)) {
				throw new Error('dsh prompt: untrusted sender');
			}
			if (this._appUpdateSuspended) {
				throw new Error(localize('updateRestartBlocksNewPrompt', "应用正在准备重启，请稍后再发送消息。"));
			}
			try {
				return await promptTransport.call(id, body);
			} catch (error) {
				this._logService.warn(`[dshHarness] view ${slot.id} prompt transport failed: ${error instanceof Error ? error.message : String(error)}`);
				throw error;
			}
		});
		wc.ipc.on(DSH_PROMPT_IPC_CANCEL, (event, id: unknown) => {
			if (this._isTrustedSender(event) && typeof id === 'string') {
				promptTransport.cancel(id);
			}
		});

		// 页面桥作用域限于该视图；更新暂停期间仅允许保留页面操作主进程的更新服务。
		wc.ipc.handle(DSH_PAGE_IPC_INVOKE, async (event, raw) => {
			const command = validatePageCommand(raw);
			if (!command) {
				this._logService.warn(`[dshHarness] view ${slot.id} rejected page command ${JSON.stringify((raw as { method?: unknown })?.method ?? null)}`);
				throw new Error('vssarosDsh: invalid command');
			}
			if (!this._isTrustedPageCommandSender(event, command)) {
				throw new Error('vssarosDsh: untrusted sender');
			}
			if (command.method === 'ping') {
				return 'pong';
			}
			const handled = await this._pageCommandHandler?.(command, slot.id);
			if (handled?.handled) {
				return handled.result;
			}
			if (this._appUpdateSuspended && !this._connection) {
				throw new Error('vssarosDsh: update service unavailable');
			}
			this._onDidPageEvent.fire({ viewId: slot.id, kind: 'command', command });
			return true;
		});
		wc.ipc.on(DSH_PAGE_IPC_KEYDOWN, (event, raw) => {
			const key = this._isTrustedPageSender(event) ? validateKeyEvent(raw) : undefined;
			if (key) {
				this._onDidPageEvent.fire({ viewId: slot.id, kind: 'keydown', event: key });
			}
		});
		// ★ 2026-10-19：改名的**回执**（页面 → 工作台）。`DSH_PAGE_IPC_RENAME` 是单向推送，
		//   调用方（会话侧栏）无从知道改成了没有 ⇒ 页面改完派回执，preload 上送到这里，
		//   再 fire 成页面事件（带 viewId）⇒ 渲染进程的订阅者能对回是哪一次。
		//   ⚠ 只承载展示文本（title / error），且统一截断（与 channel 侧同一口径）。
		wc.ipc.on(DSH_PAGE_IPC_RENAMED, (event, raw) => {
			if (!this._isTrustedPageSender(event)) {
				return;
			}
			if (typeof raw !== 'object' || raw === null) {
				return;
			}
			const p = raw as { sessionId?: unknown; title?: unknown; error?: unknown };
			if (typeof p.sessionId !== 'string' || p.sessionId.length === 0) {
				return;
			}
			this._onDidPageEvent.fire({
				viewId: slot.id,
				kind: 'renamed',
				sessionId: p.sessionId,
				...(typeof p.title === 'string' ? { title: p.title.slice(0, 500) } : {}),
				...(typeof p.error === 'string' ? { error: p.error.slice(0, 500) } : {}),
			});
		});
	}

	private _isTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		const frame = event.senderFrame;
		return !!frame && !!this._connection && frame.parent === null && frame.origin === this._connection.origin;
	}

	/**
	 * 页面命令的信托边界：正常仍要求当前 Host；后台安装时 Host 已停，顶层页面却还是它，
	 * `_pageOrigin()` 仅在 `_appUpdateSuspended` 时回退到最后一次 Host origin。
	 * 只接受同一 origin 的顶层 frame，子帧、其它 origin 与恢复后的旧页面仍拒绝 ✓。
	 */
	private _isTrustedPageSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		const frame = event.senderFrame;
		const origin = this._pageOrigin();
		return !!frame && !!origin && frame.parent === null && frame.origin === origin;
	}

	/** Retained Host pages may reach the main-process updater while the session service is stopped. */
	private _isTrustedPageCommandSender(event: IpcMainInvokeEvent, command: DshPageCommand): boolean {
		if (this._isTrustedSender(event)) {
			return true;
		}
		if (!this._appUpdateSuspended || this._connection || !this._lastHostOrigin) {
			return false;
		}
		if (command.method !== 'desktopUpdateStatus' && command.method !== 'desktopUpdateOpen'
			&& command.method !== 'upgradeApp' && command.method !== 'appUpdateInstall' && command.method !== 'appUpdateCheck') {
			return false;
		}
		const frame = event.senderFrame;
		return !!frame && frame.parent === null && frame.origin === this._lastHostOrigin;
	}

	/** 窗口关闭时回收挂在它上面的视图（aux 窗口关闭不会经过 renderer 的 clearInput）。 */
	private _watchWindow(win: BrowserWindow): void {
		if (this._watchedWindows.has(win)) {
			return;
		}
		this._watchedWindows.add(win);
		const id = win.id;
		// ★ 2026-10-18：窗口级焦点记录（**主进程**是权威口径 —— 渲染进程里 aux 窗口的
		//   `window.addEventListener('focus')` 一次都没触发过，不能拿来判断）。
		//   排查「输入框无法输入」时需要回答的就是："这个窗口到底有没有成为 OS 前台"。
		win.on('focus', () => this._logService.info(`[dshHarness] window ${id} FOCUS (isFocused=${win.isFocused()})`));
		win.on('blur', () => this._logService.info(`[dshHarness] window ${id} BLUR`));
		// ★ 2026-10-24（"窗口缩小时，没有及时刷新 UI，内容被截断"）：窗口尺寸一变化，主进程**就地**跟随，
		//   不等渲染侧（那条路要一次 IPC + 一帧，拖动缩小过程中就是旧尺寸 ✗）。
		//   全屏切换、最大化/还原同样走这里（它们本质也是内容尺寸变化）。
		const follow = () => this._followWindowSize(win);
		win.on('resize', follow);
		win.on('maximize', follow);
		win.on('unmaximize', follow);
		win.on('enter-full-screen', follow);
		win.on('leave-full-screen', follow);
		win.on('restore', follow);
		win.once('closed', () => {
			this._watchedWindows.delete(win);
			for (const slot of [...this._views.values()]) {
				if (slot.attachedTo === win) {
					slot.attachedTo = undefined;
					this.disposeView(slot.id);
				}
			}
			this._logService.trace(`[dshHarness] window ${id} closed; views reclaimed`);
		});
	}

	private _openExternal(url: string): void {
		try {
			const u = new URL(url);
			if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') {
				void shell.openExternal(u.href);
			}
		} catch { /* ignore malformed */ }
	}

	private _windowById(windowId: number): BrowserWindow | undefined {
		const code = this._windowsMainService.getWindowById(windowId)?.win;
		if (code) {
			return code;
		}
		const contents = webContents.fromId(windowId);
		return contents ? this._auxiliaryWindowsMainService.getWindowByWebContents(contents)?.win ?? undefined : undefined;
	}

	override dispose(): void {
		for (const id of [...this._views.keys()]) {
			this.disposeView(id);
		}
		super.dispose();
	}
}
