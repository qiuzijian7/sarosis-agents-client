/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ModuleKind, transpileModule } from 'typescript';
import { Emitter } from '../../../../../base/common/event.js';
import { IUpdateService, State, UpdateType } from '../../../../../platform/update/common/update.js';
import { UpdateChannel } from '../../../../../platform/update/common/updateIpc.js';
import { classifyDesktopUpdateFailure, desktopUpdatePresentation, DSH_DESKTOP_UPDATE_IPC, IDesktopUpdatePresentation, mergeDesktopUpdateReplica } from '../../common/dshDesktopUpdate.js';
import { validatePageCommand } from '../../common/dshPageBridgeProtocol.js';
import { DshDesktopUpdateController } from '../../electron-main/dshDesktopUpdateController.js';

const update = { version: 'commit', productVersion: '2.0.0', url: 'https://example.test/setup.exe' };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

suite('统一 Desktop 更新桥', () => {
	test('命令面板和齿轮菜单的更新 IPC 同样进入统一确认，后台查询不弹窗', async () => {
		const emitter = new Emitter<State>();
		const calls: string[] = [];
		const service: IUpdateService = {
			_serviceBrand: undefined, state: State.Idle(UpdateType.Setup), onStateChange: emitter.event,
			async checkForUpdates(explicit) { calls.push(`check:${explicit}`); },
			async downloadUpdate() { calls.push('must not download'); },
			async applyUpdate() { calls.push('must not install'); },
			async quitAndInstall() { calls.push('must not restart'); },
			async isLatestVersion() { return true; }, async _applySpecificUpdate() { }, async setInternalOrg() { },
		};
		try {
			const channel = new UpdateChannel(service, async () => { calls.push('open'); });
			for (const command of ['checkForUpdates', 'downloadUpdate', 'applyUpdate', 'quitAndInstall']) {
				await channel.call(undefined, command, true);
			}
			await channel.call(undefined, 'checkForUpdates', false);
			await channel.call(undefined, '_getInitialState');
			assert.deepStrictEqual(calls, ['open', 'open', 'open', 'open', 'check:false']);
		} finally { emitter.dispose(); }
	});

	test('原生状态映射下载、校验、安装和就绪，未知总量不伪造进度', () => {
		assert.deepStrictEqual([
			desktopUpdatePresentation(State.CheckingForUpdates(true)).phase,
			desktopUpdatePresentation(State.AvailableForDownload(update)).phase,
			desktopUpdatePresentation(State.Downloading(update, true, false, 25, 100)).percent,
			desktopUpdatePresentation(State.Downloading(update, true, false, 25)).percent,
			desktopUpdatePresentation({ ...State.Downloading(update, true, false), verifying: true }).phase,
			desktopUpdatePresentation(State.Updating(update, true, 2, 4)).percent,
			desktopUpdatePresentation(State.Ready(update, true, false)).phase,
		], ['checking', 'available', 25, undefined, 'verifying', 50, 'ready']);
	});

	test('网络、磁盘、权限、占用和安装准备错误正确分类', () => {
		assert.deepStrictEqual([
			classifyDesktopUpdateFailure('ECONNRESET', 'checking'),
			classifyDesktopUpdateFailure('ETIMEDOUT', 'downloading'),
			classifyDesktopUpdateFailure('ENOSPC', 'downloading'),
			classifyDesktopUpdateFailure('EPERM', 'downloading'),
			classifyDesktopUpdateFailure('EBUSY', 'downloading'),
			classifyDesktopUpdateFailure('tasks-changed', 'installing'),
			classifyDesktopUpdateFailure('tasks-unavailable', 'ready'),
			classifyDesktopUpdateFailure('stop-failed', 'installing'),
		], ['check-network', 'download-network', 'download-space', 'download-permission', 'download-busy', 'tasks-changed', 'tasks-unavailable', 'stop-failed']);
	});

	test('旧 renderer 快照不能覆盖 app 真源及重启范围', () => {
		const snapshot = { seq: 5, presentation: { phase: 'ready' as const }, app: { current: '1.0.0', action: 'upgrade' as const, phase: 'downloaded' as const, manual: false } };
		const state = mergeDesktopUpdateReplica({ at: 1, app: { current: '0.0.0', action: 'unknown' }, runtime: {}, bundled: [], assets: [] }, snapshot, 10);
		assert.deepStrictEqual({ app: state.app, seq: state.seq, restart: state.restart?.scope }, { app: snapshot.app, seq: 10, restart: 'ide' });
		const oldDownloaded = mergeDesktopUpdateReplica(state, { ...snapshot, restartReady: false }, 11);
		assert.strictEqual(oldDownloaded.restart?.scope, 'none', '旧投影已有原生未就绪信号时，不应显示重启提示');
	});

	test('只把实际 staged Ready 投影为重启生效；下载、校验、安装及重启中的状态不能误报重启', () => {
		const emitter = new Emitter<State>();
		const service = {
			state: State.Idle(UpdateType.Setup) as State, onStateChange: emitter.event,
			async checkForUpdates() { }, async downloadUpdate() { }, async applyUpdate() { }, async quitAndInstall() { },
		};
		const controller = new DshDesktopUpdateController(service, () => { });
		const base = { at: 1, app: { current: '1.0.0', action: 'unknown' as const }, runtime: {}, bundled: [], assets: [] };
		try {
			const cases = [
				{ state: { ...State.Downloading(update, true, false), verifying: true }, busy: 'verifying', ready: false, scope: 'none' },
				{ state: State.Downloaded(update, true, false), busy: undefined, ready: false, scope: 'none' },
				{ state: State.Updating(update, true), busy: 'installing', ready: false, scope: 'none' },
				{ state: State.Ready(update, true, false), busy: undefined, ready: undefined, scope: 'ide' },
				{ state: State.Ready(update, true, false, true), busy: undefined, ready: true, scope: 'ide' },
				{ state: State.Restarting(update), busy: 'restarting', ready: false, scope: 'none' },
			];
			for (const { state, busy, ready, scope } of cases) {
				service.state = state;
				emitter.fire(state);
				const projected = mergeDesktopUpdateReplica(base, controller.snapshot, 5);
				assert.deepStrictEqual({ busy: projected.app.busy, ready: projected.app.restartReady, scope: projected.restart?.scope }, { busy, ready, scope }, state.type);
				if (ready) {
					assert.match(projected.restart!.detail, /重启生效/);
					assert.doesNotMatch(projected.restart!.detail, /重新启动并安装/);
				}
			}
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('迟到的更新或重试不能重启，迟到的重启也不能下载或继续安装', async () => {
		const emitter = new Emitter<State>();
		const calls: string[] = [];
		const service = {
			state: State.Ready(update, true, false) as State, onStateChange: emitter.event,
			async checkForUpdates() { calls.push('check'); }, async downloadUpdate() { calls.push('download'); },
			async applyUpdate() { calls.push('install'); }, async quitAndInstall() { calls.push('restart'); },
		};
		const controller = new DshDesktopUpdateController(service, () => { });
		try {
			await controller.confirmUpdate();
			await controller.retry();
			assert.deepStrictEqual(calls, []);
			await controller.restartUpdate();
			for (const state of [State.Idle(UpdateType.Setup), State.AvailableForDownload(update), State.Downloaded(update, true, false), State.Restarting(update)]) {
				service.state = state;
				emitter.fire(state);
				await controller.restartUpdate();
			}
			assert.deepStrictEqual(calls, ['restart']);
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('停止会话并安装：Ready 直接重启、Downloaded 继续安装，其它状态不动作', async () => {
		const emitter = new Emitter<State>();
		const calls: string[] = [];
		const service = {
			state: State.Ready(update, true, false) as State, onStateChange: emitter.event,
			async checkForUpdates() { calls.push('check'); }, async downloadUpdate() { calls.push('download'); },
			async applyUpdate() { calls.push('install'); }, async quitAndInstall() { calls.push('restart'); },
		};
		const controller = new DshDesktopUpdateController(service, () => { });
		try {
			for (const state of [State.Ready(update, true, false), State.Downloaded(update, true, false),
				State.Idle(UpdateType.Setup), State.Restarting(update)]) {
				service.state = state;
				emitter.fire(state);
				await controller.restartAfterStoppingSessions();
			}
			assert.deepStrictEqual(calls, ['restart', 'install']);
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('停止会话标记只认显式 true，普通重启命令不接受额外字段', () => {
		assert.deepStrictEqual(validatePageCommand({ method: 'appUpdateInstall' }), { method: 'appUpdateInstall' });
		assert.deepStrictEqual(validatePageCommand({ method: 'appUpdateInstall', stopActivity: true }), { method: 'appUpdateInstall', stopActivity: true });
		for (const stopActivity of [false, 'true', 1, null]) {
			assert.strictEqual(validatePageCommand({ method: 'appUpdateInstall', stopActivity }), undefined);
		}
		assert.strictEqual(validatePageCommand({ method: 'appUpdateInstall', force: true }), undefined);
	});

	test('官方桥无参命令不能接受 URL、文件、窗口或 force', () => {
		for (const method of ['desktopUpdateStatus', 'desktopUpdateOpen']) {
			assert.deepStrictEqual(validatePageCommand({ method }), { method });
			for (const key of ['url', 'file', 'windowId', 'force']) {
				assert.strictEqual(validatePageCommand({ method, [key]: 'x' }), undefined);
			}
		}
	});

	test('实际 preload 官方 API：status 无副作用、open 固定命令、subscribe 可注销且不泄露 Electron 事件', async () => {
		interface Bridge {
			protocolVersion: number;
			updates: { status(): Promise<IDesktopUpdatePresentation>; open(): Promise<void>; subscribe(listener: (state: IDesktopUpdatePresentation) => void): () => void };
		}
		const source = readFileSync('src/vs/sessions/contrib/dshHarness/electron-browser/preload-dshView.ts', 'utf8');
		const start = source.indexOf("contextBridge.exposeInMainWorld('dshDesktop',");
		const end = source.indexOf("contextBridge.exposeInMainWorld('vssarosDshPrompt',", start);
		assert.ok(start > 0 && end > start);
		const events = new EventEmitter();
		const calls: object[] = [];
		let exposed: Bridge | undefined;
		const unload = new Set<() => void>();
		vm.runInNewContext(transpileModule(source.slice(start, end), { compilerOptions: { module: ModuleKind.CommonJS } }).outputText, {
			contextBridge: { exposeInMainWorld: (_name: string, api: Bridge) => { exposed = api; } },
			invoke: async (payload: object) => { calls.push(payload); return { phase: 'idle' }; },
			ipcRenderer: { on: (name: string, callback: (...args: object[]) => void) => events.on(name, callback), removeListener: (name: string, callback: (...args: object[]) => void) => events.removeListener(name, callback) },
			window: { addEventListener: (_name: string, callback: () => void) => unload.add(callback), removeEventListener: (_name: string, callback: () => void) => unload.delete(callback) },
		});
		assert.strictEqual(exposed?.protocolVersion, 1);
		const bridge = exposed!;
		await bridge.updates.status();
		await bridge.updates.open();
		assert.strictEqual(JSON.stringify(calls), JSON.stringify([{ method: 'desktopUpdateStatus' }, { method: 'desktopUpdateOpen' }]));
		const received: IDesktopUpdatePresentation[] = [];
		const dispose = bridge.updates.subscribe(state => received.push(state));
		events.emit(DSH_DESKTOP_UPDATE_IPC, { sender: 'must not escape' }, { phase: 'available', version: '2.0.0' });
		dispose();
		events.emit(DSH_DESKTOP_UPDATE_IPC, {}, { phase: 'ready' });
		assert.deepStrictEqual({ received, listeners: events.listenerCount(DSH_DESKTOP_UPDATE_IPC), unload: unload.size }, { received: [{ phase: 'available', version: '2.0.0' }], listeners: 0, unload: 0 });
	});

	test('查询快照不检查不弹窗，后台状态也广播，订阅注销后不再接收', async () => {
		const emitter = new Emitter<State>();
		const calls: string[] = [];
		const service = {
			state: State.Idle(UpdateType.Setup) as State, onStateChange: emitter.event,
			async checkForUpdates() { calls.push('check'); }, async downloadUpdate() { calls.push('download'); },
			async applyUpdate() { calls.push('install'); }, async quitAndInstall() { calls.push('restart'); },
		};
		const controller = new DshDesktopUpdateController(service, () => { }, { currentVersion: '1.0.0' });
		try {
			const first = controller.snapshot;
			const phases: string[] = [];
			const listener = controller.onDidChange(snapshot => phases.push(snapshot.presentation.phase));
			service.state = State.AvailableForDownload(update);
			emitter.fire(service.state);
			assert.ok(controller.snapshot.seq > first.seq);
			listener.dispose();
			service.state = State.Downloading(update, false, false, 50, 100);
			emitter.fire(service.state);
			assert.deepStrictEqual({ calls, phases, percent: controller.snapshot.presentation.percent, manual: controller.snapshot.app.manual }, { calls: [], phases: ['available'], percent: 50, manual: false });
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('已下载更新准备失败后可由通知卡片直接重试安装，不重新检查或下载', async () => {
		const emitter = new Emitter<State>();
		let failed = true;
		const calls: string[] = [];
		const service = {
			state: State.Downloaded(update, true, false) as State, onStateChange: emitter.event,
			async checkForUpdates() { calls.push('must not check'); },
			async downloadUpdate() { calls.push('must not download'); },
			async applyUpdate() { calls.push('apply'); if (failed) { throw new Error('tasks-changed: running'); } },
			async quitAndInstall() { calls.push('must not restart'); },
		};
		const controller = new DshDesktopUpdateController(service, () => { });
		try {
			await controller.confirmUpdate();
			assert.strictEqual(controller.snapshot.presentation.failure, 'tasks-changed');
			failed = false;
			await controller.confirmUpdate();
			assert.deepStrictEqual(calls, ['apply', 'apply']);
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('后台检查不下载；显式检查只推卡片状态；卡片确认下载失败只落快照和日志', async () => {
		const emitter = new Emitter<State>();
		const calls: string[] = [];
		const service = {
			state: State.Idle(UpdateType.Setup) as State, onStateChange: emitter.event,
			async checkForUpdates(explicit: boolean) { calls.push(`check:${explicit}`); },
			async downloadUpdate() { throw new Error('tasks-unavailable: bridge down'); },
			async applyUpdate() { }, async quitAndInstall() { },
		};
		const controller = new DshDesktopUpdateController(service, () => { });
		try {
			await controller.checkForUpdates(false);
			assert.deepStrictEqual(calls, ['check:false']);
			service.state = State.AvailableForDownload(update);
			emitter.fire(service.state);
			assert.strictEqual(controller.snapshot.app.manual, false);
			await controller.checkForUpdates();
			await flush();
			assert.deepStrictEqual(calls, ['check:false'], '显式检查不许自动下载，也不弹确认框');
			assert.strictEqual(controller.snapshot.app.manual, true);
			await controller.confirmUpdate();
			await flush();
			assert.deepStrictEqual({ phase: controller.snapshot.presentation.phase, failure: controller.snapshot.presentation.failure, error: controller.snapshot.app.error }, { phase: 'error', failure: 'tasks-unavailable', error: 'tasks-unavailable: bridge down' });
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('页面桥：更新按钮只驱动 dsh 卡片动作，不回退到 IDE 确认弹窗', () => {
		const channel = readFileSync('src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts', 'utf8');
		const openAt = channel.indexOf("command.method === 'desktopUpdateOpen'");
		const checkAt = channel.indexOf("command.method === 'appUpdateCheck'");
		assert.ok(openAt > 0 && checkAt > openAt, '页面桥必须区分「更新」动作和「重试」');
		assert.match(channel.slice(openAt, checkAt), /case 'desktopUpdateOpen':[^\n]*checkForUpdates\(\)/, '旧入口只检查或重现状态');
		assert.match(channel.slice(openAt, checkAt), /case 'upgradeApp':[^\n]*confirmUpdate\(\)/, '「更新」只推进下载或安装');
		const installBlock = channel.slice(channel.indexOf("case 'appUpdateInstall':", openAt), checkAt);
		assert.match(installBlock, /stopActivity === true/, '停止会话必须是页面桥带上的显式确认 ✗');
		assert.match(installBlock, /await this\._stopSessionsForAppUpdate\(\)/, '确认后必须先停掉运行中的会话 ✗');
		assert.match(installBlock, /restartAfterStoppingSessions\(\)/, '确认后必须自动继续安装/重启 ✗');
		assert.match(installBlock, /else \{\s*await this\._desktopUpdates\.restartUpdate\(\);/, '普通入口仍只做明确重启 ✗');
		assert.match(channel, /private async _stopSessionsForAppUpdate\(\)[\s\S]{0,400}await this\._supervisor\.releaseHost\(\);/, '停止会话必须复用释放 Host 的既有通道 ✗');
		assert.match(channel.slice(checkAt, checkAt + 500), /retry\(\)/, '「重试」必须走重试动作 ✗');
		const controller = readFileSync('src/vs/sessions/contrib/dshHarness/electron-main/dshDesktopUpdateController.ts', 'utf8');
		const code = controller.replace(/\/\*[\s\S]*?\*\//g, '').split(/\r?\n/).filter(line => !/^\s*\/\//.test(line)).join('\n');
		assert.ok(!/showMessageBox|prompt\(/.test(code), '更新控制器里不许再出现原生 messagebox ✗');
	});
});
