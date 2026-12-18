/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * B 方案的 desktop-only 壳：不加载 workbench、不创建 IDE 贡献图，只通过已有的
 * `DSH_HARNESS_CHANNEL` 启动 Host 并挂接一个 dsh `WebContentsView`。
 *
 * ★ 2026-11-24：壳自己画 caption（logo / 品牌名 / 版本号 / 「应用 · 编辑」菜单）。
 *   IDE 渲染进程里 `DshFullWindowContribution._installTitleBar` 的那套标题条只在 A 方案
 *   aux 窗口里执行；B 方案默认启动**没有 IDE 主窗口** ⇒ 必须在这里补齐，菜单动作经
 *   `DesktopMenuAction` / `DesktopMenuCommand` 两条通道命令落到主进程。
 */

import { popup } from '../../base/parts/contextmenu/electron-browser/contextmenu.js';
import { ElectronIPCMainProcessService } from '../../platform/ipc/electron-browser/mainProcessService.js';
import { getNLSMessages } from '../../nls.js';
import { webFrame } from '../../base/parts/sandbox/electron-browser/globals.js';
import { DSH_DESKTOP_CAPTION_H, DSH_DESKTOP_SPLIT_LIMIT, DSH_HARNESS_CHANNEL, DshHarnessChannelCommand, DshHarnessChannelEvent, IDshHostStatus, IDshViewBounds } from '../contrib/dshHarness/common/dshHarness.js';
import type { IDshViewInfo } from '../contrib/dshHarness/common/dshHarness.js';
import { desktopMenuLabel, desktopMenuNames, dshDesktopMenuTemplate, type DshDesktopMenuAction, type DshDesktopMenuCommand, type DshDesktopMenuName } from '../contrib/dshHarness/common/dshDesktopMenu.js';
import { ensureDesktopHostRunning } from '../contrib/dshHarness/common/dshDesktopSessionStart.js';
import { BOOT_STAGES, BOOT_STUCK_HINT_MS, BootTimeline, formatDuration, type BootStageId, type IBootStageView } from '../contrib/dshHarness/common/dshBootTimeline.js';
import type { DshPageEvent } from '../contrib/dshHarness/common/dshPageBridgeProtocol.js';
import { buildArrangedTree, canSplitRect, computeMainColumnWidth, computePaneGeometry, dockSplitLeaf, equalizeSplitNodeAt, equalizeSplitSizes, holeViewRect, insertSplitLeafBeside, moveSplitLeaf, pickSplitTarget, ratioForMainWidth, removeSplitLeaf, resizeSplitDivider, splitLeaves, swapSplitLeaves, type DshDropTarget, type DshDropZone, type DshSplitNode, type IDshSplitRect } from '../contrib/dshHarness/common/dshSplitLayout.js';
import { DESKTOP_PANE_HEAD_H, DshDesktopSplitChrome, type IDshChromePane } from '../contrib/dshHarness/electron-browser/dshDesktopSplitChrome.js';
import type { IDshChromeModel } from '../contrib/dshHarness/electron-browser/dshDesktopSplitChrome.js';

const SPLIT_GAP = 8;
const MIN_CHAT_WIDTH = 200;
const MIN_CHAT_HEIGHT = 160;
const CLOSE_GRACE_MS = 15_000;

/** B 方案轻壳由 `dshDesktopWindowMainService` 直接 `loadURL`，没有 `sessions.ts` 那步 NLS 注入
 *  ⇒ `globalThis._VSCODE_NLS_MESSAGES` 缺位，而 esbuild --nls 把文案编译成 `localize(索引, null)`。
 *  `lookupMessage` 在「消息缺失 + fallback 为 null」时会抛 `!!! NLS MISSING: n !!!`，
 *  `layout()` 正是在 `panes.push` 处被它中断 ⇒ `chrome.update` 永不执行，标题栏整条消失（安装版空条事故）。
 *  这里统一走带字符串兜底的包装：有语言包用语言包，没有就用源码里的文案，绝不抛错。 */
function shellLocalize(index: number | string, fallback: string, ...args: unknown[]): string {
	const localized = typeof index === 'number' ? getNLSMessages()?.[index] : undefined;
	const message = typeof localized === 'string' ? localized : fallback;
	return message.replace(/\{(\d+)\}/g, (match, rest: string) => {
		const value = args[Number(rest[0])];
		return typeof value === 'string' || typeof value === 'number' ? String(value) : match;
	});
}

interface ISplitSnapshot {
	readonly tree: DshSplitNode | undefined;
	readonly ratio: number;
	readonly maxId: string | undefined;
}

/** `navigator.windowControlsOverlay` 的投影（与 dsh-better-sidebar 的 viewport-inset 同口径）。 */
interface WindowControlsOverlayLike {
	readonly visible: boolean;
	getTitlebarAreaRect(): { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
	addEventListener(type: 'geometrychange', listener: () => void): void;
}

interface CaptionActions {
	act(action: DshDesktopMenuAction): void;
	run(command: DshDesktopMenuCommand): void;
}

function windowControlsOverlay(): WindowControlsOverlayLike | undefined {
	return (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike }).windowControlsOverlay;
}

/**
 * caption 高度的**唯一运行时真源**是 WCO 的 `getTitlebarAreaRect()`，`DSH_DESKTOP_CAPTION_H`
 * 只是下限。原生窗控带（右侧 138px）由 Electron 画在 DOM 之上，DOM 标题条只要不低于它，
 * 两者同色就会连成一条 ⇒ 最小化按钮左侧不再出现台阶；`#root` 用同一个变量让位，
 * 窗口最大化 / DPI / 缩放变化时 `geometrychange` + `resize` 都会重新校准。
 */
function syncCaptionHeight(): void {
	let height = DSH_DESKTOP_CAPTION_H;
	try {
		const overlay = windowControlsOverlay();
		if (overlay?.visible) {
			const rect = overlay.getTitlebarAreaRect();
			const bottom = Math.round(rect.y + rect.height);
			if (Number.isFinite(bottom) && bottom > height) {
				height = bottom;
			}
		}
	} catch { /* 没有 WCO（macOS / Web）⇒ 用下限 */ }
	document.documentElement.style.setProperty('--dsh-caption-h', `${height}px`);
}

function zoomFactor(): number {
	try {
		return webFrame.getZoomFactor();
	} catch {
		return 1;
	}
}

interface IBootUI {
	readonly root: HTMLElement;
	readonly title: HTMLElement;
	readonly message: HTMLElement;
	readonly total: HTMLElement;
	readonly list: HTMLElement;
	readonly hint: HTMLElement;
}

/** 页面脚本一执行就开始计时：四个阶段 + 主进程进度派生的子步骤，各自记耗时。 */
const boot = new BootTimeline();
let bootUI: IBootUI | undefined;
let bootTimer: number | undefined;

/** 伴生插件直装能刷出十几条进度，只留最近几条，否则面板会顶出屏幕。 */
const BOOT_VISIBLE_STEPS = 5;

function el(tag: string, className: string): HTMLElement {
	const node = document.createElement(tag);
	node.className = className;
	return node;
}

function renderBootStage(stage: IBootStageView): HTMLElement {
	const row = el('div', `boot-stage is-${stage.state}`);
	const head = el('div', 'boot-stage-head');
	const mark = el('span', 'boot-mark');
	mark.textContent = stage.state === 'done' ? '✓' : stage.state === 'failed' ? '✕' : stage.state === 'running' ? '●' : '○';
	const label = el('span', 'boot-stage-label');
	label.textContent = stage.label;
	const time = el('span', 'boot-stage-time');
	time.textContent = stage.state === 'pending' ? '待进行' : formatDuration(stage.elapsedMs);
	head.append(mark, label, time);
	row.append(head);

	const detail = el('div', 'boot-stage-detail');
	detail.textContent = stage.detail;
	row.append(detail);

	if (stage.steps.length) {
		const steps = el('div', 'boot-steps');
		const hidden = stage.steps.length - BOOT_VISIBLE_STEPS;
		if (hidden > 0) {
			const more = el('div', 'boot-step is-more');
			const moreLabel = el('span', 'boot-step-label');
			moreLabel.textContent = `… 此前还有 ${hidden} 条进度`;
			more.append(moreLabel);
			steps.append(more);
		}
		for (const step of stage.steps.slice(-BOOT_VISIBLE_STEPS)) {
			const line = el('div', `boot-step${step.running ? ' is-running' : ''}`);
			const text = el('span', 'boot-step-label');
			text.textContent = step.label;
			const spent = el('span', 'boot-step-time');
			spent.textContent = formatDuration(step.elapsedMs);
			line.append(text, spent);
			steps.append(line);
		}
		row.append(steps);
	}
	return row;
}

function stopBootTimer(): void {
	if (bootTimer !== undefined) {
		window.clearInterval(bootTimer);
		bootTimer = undefined;
	}
}

/** 每 250ms 重绘一次：running 阶段与最后一条子步骤的耗时是实时的，数字在跳就说明没死。 */
function renderBoot(): void {
	if (!bootUI) {
		return;
	}
	const view = boot.view();
	bootUI.root.classList.toggle('is-failed', view.failed);
	bootUI.root.classList.toggle('is-complete', view.finished);
	bootUI.title.textContent = view.failed ? 'VsSaros 启动失败' : view.finished ? 'VsSaros 启动完成' : 'VsSaros 正在启动';
	bootUI.message.textContent = view.message;
	bootUI.total.textContent = `${view.finished ? '启动完成' : '已用时'} ${formatDuration(view.totalMs)}`;
	const stageLabel = BOOT_STAGES.find(s => s.id === view.runningStageId)?.label ?? '当前阶段';
	bootUI.hint.textContent = (!view.finished && !view.failed && view.runningStageMs >= BOOT_STUCK_HINT_MS)
		? `「${stageLabel}」已停留 ${formatDuration(view.runningStageMs)}。若长时间没有变化，可点击右上角 IDE 查看日志。`
		: '';
	bootUI.list.replaceChildren(...view.stages.map(renderBootStage));
	if (view.finished || view.failed) {
		stopBootTimer();   // 耗时已冻结，不需要再重绘
	}
}

function installBootUI(): void {
	const root = document.getElementById('booting');
	if (!root) {
		return;
	}
	const card = el('div', 'boot-card');
	const title = el('div', 'boot-title');
	title.textContent = 'VsSaros 正在启动';
	const message = el('div', 'boot-message');
	const total = el('div', 'boot-total');
	const list = el('div', 'boot-stages');
	const hint = el('div', 'boot-hint');
	card.append(title, message, total, list, hint);
	root.replaceChildren(card);
	bootUI = { root, title, message, total, list, hint };
	renderBoot();
	bootTimer = window.setInterval(renderBoot, 250);
}

function beginStage(id: BootStageId): void {
	boot.begin(id);
	renderBoot();
}

function showBooting(message: string): void {
	if (bootUI) {
		boot.setMessage(message);
		renderBoot();
		return;
	}
	const booting = document.getElementById('booting');
	if (booting) {
		booting.textContent = message;
	}
}

/** 把阶段耗时也写进日志：面板消失后仍能回溯「这次首启慢在哪」。 */
function logBootSummary(): void {
	const view = boot.view();
	console.info(`[dshDesktopOnly] 启动耗时 ${formatDuration(view.totalMs)}：${view.stages.map(s => `${s.label}=${formatDuration(s.elapsedMs)}`).join('，')}`);
	for (const stage of view.stages) {
		for (const step of stage.steps) {
			console.info(`[dshDesktopOnly]   ${stage.label} · ${step.label} ${formatDuration(step.elapsedMs)}`);
		}
	}
}

/** 弹 caption 菜单：与 A 方案 `_openDesktopMenu` 同口径（同步打开 + 原生 popup + aria 兜底复位）。 */
function openDesktopMenu(name: DshDesktopMenuName, button: HTMLButtonElement, actions: CaptionActions): void {
	const now = Date.now();
	if (now - Number(button.getAttribute('data-vssaros-menu-opened-at') || 0) < 250) {
		return;
	}
	button.setAttribute('data-vssaros-menu-opened-at', String(now));
	const zoom = zoomFactor();
	const items = dshDesktopMenuTemplate(name, 'zh', zoom, {
		act: action => actions.act(action),
		run: command => actions.run(command),
	});
	const rect = button.getBoundingClientRect();
	const reset = () => button.setAttribute('aria-expanded', 'false');
	button.setAttribute('aria-expanded', 'true');
	try {
		// `popup()` 是 Electron 原生菜单，画在所有 WebContentsView 之上；DOM 菜单会被盖住 ✗。
		popup(items, { x: Math.round(rect.left * zoom), y: Math.round(rect.bottom * zoom) }, reset);
	} catch (error) {
		reset();
		console.warn('[dshDesktopOnly] caption menu: 原生菜单弹不出来', error);
	}
	// onHide 没回发时兜底复位，否则 aria 永久卡 true（A 方案真机踩过）。
	window.setTimeout(() => {
		if (button.getAttribute('aria-expanded') === 'true') {
			reset();
		}
	}, 15_000);
}

function installCaption(version: string, brand: string, actions: CaptionActions): void {
	const brandEl = document.getElementById('dsh-brand');
	if (brandEl) {
		brandEl.textContent = brand;
	}
	const versionEl = document.getElementById('dsh-version');
	if (versionEl) {
		versionEl.textContent = version ? `v${version}` : '';
	}

	syncCaptionHeight();
	windowControlsOverlay()?.addEventListener('geometrychange', syncCaptionHeight);
	window.addEventListener('resize', syncCaptionHeight);

	const menubar = document.getElementById('dsh-menubar');
	if (!menubar) {
		return;
	}
	const buttons: HTMLButtonElement[] = [];
	for (let i = 0; i < desktopMenuNames.length; i++) {
		const name: DshDesktopMenuName = desktopMenuNames[i];
		const btn = document.createElement('button');
		btn.className = 'menu-btn';
		btn.type = 'button';
		btn.setAttribute('role', 'menuitem');
		btn.setAttribute('aria-haspopup', 'menu');
		btn.setAttribute('aria-expanded', 'false');
		btn.setAttribute('data-vssaros-desktop-menu', name);
		btn.tabIndex = i === 0 ? 0 : -1;
		btn.textContent = desktopMenuLabel(name, 'zh');
		// 打开菜单不抢走 composer 焦点：编辑菜单的按键由主进程 `sendInputEvent` 送回聚焦视图。
		btn.addEventListener('pointerdown', e => e.preventDefault());
		btn.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
		btn.addEventListener('click', () => openDesktopMenu(name, btn, actions));
		btn.addEventListener('keydown', e => {
			if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
				e.preventDefault();
				const next = buttons[i === 0 ? 1 : 0];
				if (next) {
					btn.tabIndex = -1;
					next.tabIndex = 0;
					next.focus();
				}
			} else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				openDesktopMenu(name, btn, actions);
			}
		});
		buttons.push(btn);
		menubar.appendChild(btn);
	}
}

async function main(): Promise<void> {
	installBootUI();
	beginStage('shell');

	const params = new URLSearchParams(location.search);
	const windowId = Number(params.get('windowId'));
	if (!Number.isInteger(windowId) || windowId <= 0) {
		const message = '启动失败：缺少合法的 windowId';
		boot.failCurrent(message);
		showBooting(message);
		return;
	}

	const mainProcessService = new ElectronIPCMainProcessService(windowId);
	window.addEventListener('beforeunload', () => mainProcessService.dispose());
	const channel = mainProcessService.getChannel(DSH_HARNESS_CHANNEL);
	// 主进程的启动进度（Node 下载、profile 种子复制、伴生插件 i/n、Host 启动）切成
	// 「准备运行环境」的子步骤并逐条计时 —— 卡住时能直接看出卡在哪条进度上。
	channel.listen<string>(DshHarnessChannelEvent.OnDidProgress)(line => {
		boot.note(line);
		renderBoot();
	});

	const claimed = await channel.call<boolean>(DshHarnessChannelCommand.ClaimDesktopAutoOpen, { windowId });
	if (!claimed) {
		const message = '已经有一扇 dsh 桌面窗口，本窗口不再重复创建';
		boot.failCurrent(message);
		showBooting(message);
		return;
	}

	const root = document.getElementById('root');
	const caption = document.getElementById('caption');
	if (!root || !caption) {
		const message = '启动失败：缺少视图容器';
		boot.failCurrent(message);
		showBooting(message);
		return;
	}

	const viewId = `dsh-desktop-${windowId}-${Date.now().toString(36)}`;
	// 品牌名 / 版本号由主进程随 URL 下发（轻量页没有 IProductService）。
	installCaption(params.get('version') ?? '', params.get('brand') || 'VsSaros', {
		act: action => {
			void channel.call(DshHarnessChannelCommand.DesktopMenuAction, { viewId, action }).catch(() => undefined);
		},
		run: command => {
			void channel.call(DshHarnessChannelCommand.DesktopMenuCommand, { windowId, command }).catch(() => undefined);
		},
	});

	// 先建视图槽：DshViewHost 在没有连接时会保留 slot，等 `_applyConnection()`
	// 下发连接后立即加载 ⇒ 不必等 Bootstrap 返回才开始创建 WebContentsView ✓。
	beginStage('view');
	showBooting('正在准备 dsh 桌面视图…');
	await channel.call<void>(DshHarnessChannelCommand.CreateView, {
		viewId,
		windowId,
		surface: 'chat',
		// ★ B 方案是产品主界面，不是 IDE 内嵌聊天框：必须保留 dsh 官方左侧栏/右栏/品牌头。
		// `chatOnlyUi: true` 会让 preload 注入 `[data-slot="sidebar"] { display:none }`，
		// 并把 `data-vssaros-chat-only=1`，侧栏与多根工作区换皮 chunk 都不会加载 ✗。
		chatOnlyUi: false,
		isolatedPool: true,
		// 自主窗口的明暗交给 dsh「外观」；不要再传 IDE 的 colorScheme 覆盖它。
		dshOwnWindow: true,
	});

	let lastLayoutKey = '';
	let paneHeadRetries = 0;
	let lastChromeModel: IDshChromeModel | undefined;
	/** 标题栏 DOM 自愈：原生视图盖在 DOM 上，缺一个就只剩一条空深色条（安装版现场）。
	 *  ⚠ 不能挂在 layout() 里 —— 它有 lastLayoutKey 防抖，几何不变时直接 return，
	 *  首帧或外部原因丢 DOM 后永远不会再有机会；故并入已有的 500ms 巡检，正常路径只读一次 DOM。 */
	const checkPaneHeads = () => {
		const model = lastChromeModel;
		if (!model || model.panes.length === 0 || paneHeadRetries >= 3) { return; }
		const heads = Array.from(root.querySelectorAll<HTMLElement>('[data-vssaros-pane-head]'));
		// DOM 数量够也可能仍是「空深色条」：head 被建成 display:none / 0 尺寸 / 透明，或内联样式没生效。
		const drawn = heads.filter(head => {
			const cs = getComputedStyle(head);
			return cs.display !== 'none' && head.getBoundingClientRect().height > 0 && cs.visibility !== 'hidden';
		}).length;
		if (drawn >= model.panes.length && heads.every(head => head.querySelector('[data-vssaros-pane-act]'))) { return; }
		paneHeadRetries++;
		log(`[dshDesktopOnly] pane head missing: panes=${model.panes.length} drawn=${drawn} heads=${heads.length} retry=${paneHeadRetries}`);
		chrome.update(model);
	};
	/** ★ 安装版现场（v2.2.26457 实测）：壳页 `chrome.update` 收到 `panes: []`、标题栏 DOM 全无，
	 *  但主进程已有 `dsh-desktop-pane-${windowId}-...` 视图 ⇒ 本地 `tree` 与真实视图脱节。
	 *  500ms 巡检里用 `ListViews` 反查一次，缺谁补进 `tree` 再 `layout()`，让 chrome 画出标题栏。
	 *  只在本地树为空且远端有 pane 时动手，正常路径只是一次 IPC；`paneHeadRetries` 共用上限防抖。 */
	const reconcilePanes = async () => {
		if (disposed || adding || !viewVisible || tree || paneHeadRetries >= 3) { return; }
		const prefix = `dsh-desktop-pane-${windowId}-`;
		const views = await channel.call<IDshViewInfo[]>(DshHarnessChannelCommand.ListViews).catch(() => undefined);
		const orphan = views?.find(v => v.ownerWindowId === windowId && v.viewId.startsWith(prefix)
			&& !titles.has(v.viewId) && !closing.has(v.viewId) && !retiredPanes.has(v.viewId));
		if (!orphan || tree || disposed) { return; }
		paneHeadRetries++;
		log(`[dshDesktopOnly] orphan pane ${orphan.viewId}: rebuilding tree from ListViews`);
		tree = { type: 'leaf', viewId: orphan.viewId };
		lastLayoutKey = '';
		layout();
	};
	let tree: DshSplitNode | undefined;
	let ratio = 0.5;
	let maxId: string | undefined;
	let hole: { id: string; zone: DshDropTarget } | undefined;
	let resizeBase: ISplitSnapshot | undefined;
	let adding = false;
	let disposed = false;
	let viewVisible = false;
	let activeViewId = viewId;
	let sequence = 0;
	let viewGeneration = 0;
	const titles = new Map<string, string>();
	const shown = new Set<string>();
	const closing = new Map<string, number>();
	// An explicitly closed view stays retired while its native cleanup is pending.
	const retiredPanes = new Set<string>();
	const history: ISplitSnapshot[] = [];
	const log = (error: unknown) => console.warn('[dshDesktopOnly] split:', error);
	const snapshot = (): ISplitSnapshot => ({ tree, ratio, maxId });
	const remember = (previous = snapshot()) => {
		history.push(previous);
		if (history.length > 30) { history.shift(); }
	};
	const leaves = () => tree ? splitLeaves(tree) : [];
	const getAreas = (hasPanes: boolean) => {
		const { x, y, width, height } = root.getBoundingClientRect();
		const mainWidth = computeMainColumnWidth(width, ratio, hasPanes);
		return {
			main: { x, y, width: mainWidth, height },
			content: { x: x + mainWidth + SPLIT_GAP, y, width: Math.max(1, Math.round(width) - mainWidth - SPLIT_GAP), height },
		};
	};
	const place = (id: string, rect: IDshSplitRect, zoom: number) => {
		const bounds: IDshViewBounds = { ...rect, windowId, zoomFactor: zoom };
		void channel.call<void>(DshHarnessChannelCommand.LayoutView, { viewId: id, bounds }).catch(log);
	};
	const setVisible = (id: string, visible: boolean) => {
		if (shown.has(id) === visible) { return; }
		if (visible) { shown.add(id); } else { shown.delete(id); }
		const generation = viewGeneration;
		void channel.call<void>(DshHarnessChannelCommand.SetViewVisible, { viewId: id, visible }).catch(log).then(() => {
			if (generation !== viewGeneration || disposed || closing.has(id) || retiredPanes.has(id)) { return; }
			// A hide sent before close may finish after another pane has been shown.
			if ((!visible || !leaves().includes(id)) && shown.has(id)) { setVisible(id, false); }
		});
	};
	const layout = () => {
		const { main, content } = getAreas(!!tree);
		if (main.width < 1 || main.height < 1) { return; }
		const zoom = zoomFactor();
		const key = JSON.stringify([main, content, zoom, tree, maxId, hole]);
		if (key === lastLayoutKey) {
			return;
		}
		lastLayoutKey = key;
		place(viewId, main, zoom);
		const displayTree = maxId ? { type: 'leaf' as const, viewId: maxId } : tree;
		const geometry = displayTree && computePaneGeometry(displayTree, content, SPLIT_GAP, DESKTOP_PANE_HEAD_H);
		const panes: IDshChromePane[] = [];
		for (const id of leaves()) {
			const geo = geometry ? geometry.panes.get(id) : undefined;
			if (!geo) {
				setVisible(id, false);
				continue;
			}
			const rect = hole?.id === id ? holeViewRect(geo, hole.zone) : geo.view;
			if (rect) { place(id, rect, zoom); }
			setVisible(id, !!rect);
			panes.push({ id, title: titles.get(id) ?? shellLocalize('dsh.desktop.chatPane', "聊天"), meta: '', geo });
		}
		const model: IDshChromeModel = { origin: main, zoom, main,
			mainDivider: tree ? { x: main.x + main.width, y: main.y, width: SPLIT_GAP, height: main.height } : undefined,
			panes, dividers: geometry ? geometry.dividers : [], maxId, count: leaves().length, maxCount: DSH_DESKTOP_SPLIT_LIMIT, narrowTip: undefined };
		chrome.update(model);
		lastChromeModel = model;
	};
	const noRoom = () => chrome.toast(shellLocalize('dsh.desktop.noSplitRoom', "空间不足，无法拆分窗格。"), false);
	const fits = (candidate: DshSplitNode) => {
		const { content } = getAreas(true);
		return [...computePaneGeometry(candidate, content, SPLIT_GAP, DESKTOP_PANE_HEAD_H).panes.values()]
			.every(({ box }) => box.width >= MIN_CHAT_WIDTH && box.height >= MIN_CHAT_HEIGHT);
	};
	const focusView = () => {
		if (!viewVisible || disposed) { return; }
		const id = shown.has(activeViewId) ? activeViewId : viewId;
		const generation = viewGeneration;
		if (id !== viewId && (retiredPanes.has(id) || leaves().includes(id))) { return; }
		void channel.call<void>(DshHarnessChannelCommand.SetViewVisible, { viewId: id, visible: true, focus: true }).catch(log).then(() => {
			if (generation !== viewGeneration || disposed || !viewVisible) { return; }
			if (id !== viewId && !shown.has(id)) { setVisible(id, false); }
		});
	};
	const addChatPane = async (target?: string, zone?: DshDropZone) => {
		if (adding || !viewVisible || disposed) { return; }
		if (leaves().length >= DSH_DESKTOP_SPLIT_LIMIT) {
			chrome.toast(shellLocalize('dsh.desktop.splitLimit', "最多可打开 {0} 个附加聊天窗格。", DSH_DESKTOP_SPLIT_LIMIT), false);
			return;
		}
		const makeTree = (id: string) => {
			if (!tree) { return target ? undefined : { type: 'leaf' as const, viewId: id }; }
			const { content } = getAreas(true);
			const rects = new Map([...computePaneGeometry(tree, content, SPLIT_GAP, DESKTOP_PANE_HEAD_H).panes].map(([id, { box }]) => [id, box]));
			const choice = target && zone ? { viewId: target, zone } : pickSplitTarget(rects, MIN_CHAT_WIDTH + SPLIT_GAP, MIN_CHAT_HEIGHT + SPLIT_GAP);
			const rect = choice && rects.get(choice.viewId);
			return choice && rect && canSplitRect(rect, choice.zone, MIN_CHAT_WIDTH, MIN_CHAT_HEIGHT)
				? insertSplitLeafBeside(tree, choice.viewId, id, choice.zone) : undefined;
		};
		const candidate = makeTree('new-pane');
		if (!candidate || !fits(candidate)) { noRoom(); return; }
		adding = true;
		try {
			const id = await channel.call<string | undefined>(DshHarnessChannelCommand.SplitDesktopChat, { windowId, mainViewId: viewId });
			if (!id) { throw new Error('SplitDesktopChat did not create a view'); }
			const next = makeTree(id);
			if (disposed || !next || !fits(next)) {
				await channel.call<void>(DshHarnessChannelCommand.DisposeView, { viewId: id });
				if (!disposed) { noRoom(); }
				return;
			}
			remember();
			tree = next;
			maxId = undefined;
			titles.set(id, shellLocalize('dsh.desktop.numberedChatPane', "聊天 {0}", ++sequence));
			retiredPanes.delete(id);
			shown.delete(id);
			viewGeneration++;
			layout();
			activeViewId = id;
			focusView();
		} catch (error) {
			log(error);
			chrome.toast(shellLocalize('dsh.desktop.splitFailed', "无法打开新的聊天窗格。"), false);
		} finally {
			adding = false;
		}
	};
	const retire = (id: string) => {
		retiredPanes.add(id);
		viewGeneration++;
		setVisible(id, false);
		if (activeViewId === id) { activeViewId = viewId; }
		closing.set(id, window.setTimeout(() => {
			closing.delete(id);
			titles.delete(id);
			if (disposed || leaves().includes(id) || !retiredPanes.has(id)) { return; }
			const generation = viewGeneration;
			void channel.call<boolean>(DshHarnessChannelCommand.DisposeView, { viewId: id }).catch(log).then(removed => {
				if (removed === false) {
					log(`聊天窗格 ${id} 已关闭，但后台视图未能销毁，保留状态以重试`);
					return;
				}
				if (generation === viewGeneration && !disposed && !leaves().includes(id) && retiredPanes.has(id)) {
					shown.delete(id);
				}
			});
		}, CLOSE_GRACE_MS));
	};
	const undo = () => {
		const previous = history.pop();
		if (!previous) { return; }
		const currentIds = leaves();
		const nextIds = previous.tree ? splitLeaves(previous.tree).filter(id => titles.has(id)) : [];
		for (const id of currentIds) {
			if (!nextIds.includes(id)) { retire(id); }
		}
		for (const id of nextIds) {
			window.clearTimeout(closing.get(id));
			closing.delete(id);
			retiredPanes.delete(id);
		}
		tree = previous.tree;
		for (const id of tree ? splitLeaves(tree) : []) {
			if (!nextIds.includes(id)) { tree = removeSplitLeaf(tree!, id); }
		}
		ratio = previous.ratio;
		maxId = previous.maxId && nextIds.includes(previous.maxId) ? previous.maxId : undefined;
		layout();
	};
	const close = (ids: string[]) => {
		const targets = ids.filter(id => leaves().includes(id));
		if (!targets.length) { return; }
		remember();
		for (const id of targets) {
			tree = removeSplitLeaf(tree!, id);
			if (maxId === id) { maxId = undefined; }
			retire(id);
		}
		layout();
		focusView();
		chrome.toast(shellLocalize('dsh.desktop.paneClosed', "已关闭窗格，会话仍保留。"), true);
	};
	const changeTree = (next: DshSplitNode | undefined) => {
		if (!next) { return; }
		if (!fits(next)) { noRoom(); return; }
		remember();
		tree = next;
		layout();
	};
	const toggleMax = (id: string) => {
		remember();
		maxId = maxId === id ? undefined : id;
		layout();
	};
	const chrome = new DshDesktopSplitChrome(window, root, {
		move: (source, target, zone) => {
			if (tree) { changeTree(zone === 'center' ? swapSplitLeaves(tree, source, target) : moveSplitLeaf(tree, source, target, zone)); }
		},
		close: id => close([id]),
		split: (id, zone) => { void addChatPane(id, zone); },
		toggleMax,
		resizeDivider: (divider, pointer, commit) => {
			if (!tree) { return; }
			resizeBase ??= snapshot();
			const next = resizeSplitDivider(tree, divider.path, divider.index, pointer, divider.node, (divider.dir === 'h' ? MIN_CHAT_WIDTH : MIN_CHAT_HEIGHT) + SPLIT_GAP);
			if (next && fits(next)) { tree = next; layout(); }
			if (commit) { if (resizeBase.tree !== tree) { remember(resizeBase); } resizeBase = undefined; }
		},
		equalizeDivider: divider => { if (tree) { changeTree(equalizeSplitNodeAt(tree, divider.path)); } },
		resizeMain: (width, commit) => {
			resizeBase ??= snapshot();
			const previous = ratio;
			ratio = ratioForMainWidth(root.getBoundingClientRect().width, width);
			if (tree && !fits(tree)) { ratio = previous; }
			layout();
			if (commit) { if (resizeBase.ratio !== ratio) { remember(resizeBase); } resizeBase = undefined; }
		},
		resetMain: () => { remember(); ratio = 0.5; layout(); },
		cancelResize: () => {
			if (resizeBase) { tree = resizeBase.tree; ratio = resizeBase.ratio; resizeBase = undefined; layout(); }
		},
		hole: next => { hole = next; layout(); },
		menuItems: id => {
			const multiple = leaves().length > 1;
			const dock = (zone: DshDropZone) => { if (tree) { changeTree(dockSplitLeaf(tree, id, zone)); } };
			return [
				{ label: shellLocalize('dsh.desktop.splitRight', "向右拆分"), click: () => { void addChatPane(id, 'right'); } },
				{ label: shellLocalize('dsh.desktop.splitDown', "向下拆分"), click: () => { void addChatPane(id, 'bottom'); } },
				{ label: maxId === id ? shellLocalize('dsh.desktop.restorePane', "还原窗格") : shellLocalize('dsh.desktop.maximizePane', "最大化窗格"), click: () => toggleMax(id) },
				{ type: 'separator' },
				{ label: shellLocalize('dsh.desktop.dockLeft', "停靠左侧"), enabled: multiple, click: () => dock('left') },
				{ label: shellLocalize('dsh.desktop.dockRight', "停靠右侧"), enabled: multiple, click: () => dock('right') },
				{ label: shellLocalize('dsh.desktop.dockTop', "停靠上方"), enabled: multiple, click: () => dock('top') },
				{ label: shellLocalize('dsh.desktop.dockBottom', "停靠下方"), enabled: multiple, click: () => dock('bottom') },
				{ label: shellLocalize('dsh.desktop.equalize', "平均分配"), enabled: multiple, click: () => { if (tree) { changeTree(equalizeSplitSizes(tree)); } } },
				{ label: shellLocalize('dsh.desktop.arrange', "自动排列"), enabled: multiple, click: () => {
					const { content } = getAreas(true);
					changeTree(buildArrangedTree(leaves(), content.width / Math.max(1, content.height)));
				} },
				{ type: 'separator' },
				{ label: shellLocalize('dsh.desktop.closeOtherPanes', "关闭其他窗格"), enabled: multiple, click: () => close(leaves().filter(other => other !== id)) },
				{ label: shellLocalize('dsh.desktop.closePane', "关闭窗格"), click: () => close([id]) },
			];
		},
		undo,
		log,
	}, caption);
	// 页头已通过通道广播用户的分屏意图；仅消费自己的视图事件。
	const pageEventDisposable = channel.listen<DshPageEvent>(DshHarnessChannelEvent.OnDidPageEvent)(event => {
		if (event.viewId !== viewId && !leaves().includes(event.viewId)) { return; }
		if (event.kind === 'focus') {
			activeViewId = event.viewId;
		} else if (event.kind === 'command' && event.command.method === 'splitChatPane') {
			void addChatPane();
		}
	});

	layout();
	const observer = new ResizeObserver(layout);
	observer.observe(root);
	window.addEventListener('resize', layout);
	const layoutTimer = window.setInterval(() => { layout(); checkPaneHeads(); void reconcilePanes(); }, 500);
	window.addEventListener('focus', focusView);
	window.addEventListener('beforeunload', () => {
		disposed = true;
		pageEventDisposable.dispose();
		observer.disconnect();
		window.clearInterval(layoutTimer);
		for (const timer of closing.values()) { window.clearTimeout(timer); }
		chrome.dispose();
	}, { once: true });

	document.getElementById('open-ide')?.addEventListener('click', () => {
		void channel.call<boolean>(DshHarnessChannelCommand.OpenIdeWindow).catch(error => {
			showBooting(`打开 IDE 失败：${String((error as Error)?.message ?? error)}`);
		});
	});

	beginStage('runtime');
	showBooting('正在准备 dsh 运行环境…');
	const hostReady = await ensureDesktopHostRunning(
		() => channel.call<IDshHostStatus>(DshHarnessChannelCommand.Bootstrap, { start: {} }),
		async message => {
			boot.failCurrent(message);
			viewVisible = false;
			await channel.call<void>(DshHarnessChannelCommand.DisposeView, { viewId }).catch(() => undefined);
			console.error(`[dshDesktopOnly] 后台服务启动失败：${message}`);
			showBooting(`dsh 运行环境启动失败：${message}\n请关闭窗口后重新启动，或点击右上角 IDE 查看日志。`);
		},
	);
	if (!hostReady) {
		return;
	}

	// 两个换皮锚点用一次 querySelector 并集等待：旧版页签条 / 新版 guide 根节点谁先出现都算就绪。
	// 旧壳串行 1.5s + 7.5s；这里单次 5s 有界等待，超时照常显示，避免白屏。
	// ★ 2026-11-28（真机打点：`selector timeout`，占位每次靠 5s 超时才撤）：桌面默认是**聊天视图**，
	//   上面这两个锚点**都不会出现** ⇒ 再认 `client.skin.js` 注入的 `<style data-vssaros-skin>`：
	//   由我们渲染、与皮肤生效同一时刻 ⇒ 不会闪官方默认样式。
	const skinSelector = '[data-vssaros-wb-tabstrip],[data-vssaros-guide-root],style[data-vssaros-skin]';
	beginStage('ui');
	showBooting('正在加载 dsh 桌面界面…');
	const vssarosReady = await channel.call<boolean>(DshHarnessChannelCommand.WaitViewSelector, { viewId, selector: skinSelector, timeoutMs: 5000 }).catch(() => false);
	if (!vssarosReady) {
		console.warn('[dshDesktopOnly] 换皮锚点等待超时 ⇒ 直接显示页面');
	}
	boot.finish('启动完成');
	renderBoot();
	logBootSummary();
	viewVisible = true;
	focusView();
	document.getElementById('booting')?.remove();
}

void main().catch(error => {
	const message = `dsh 桌面窗口启动失败：${String((error as Error)?.message ?? error)}`;
	boot.failCurrent(message);
	showBooting(message);
});
