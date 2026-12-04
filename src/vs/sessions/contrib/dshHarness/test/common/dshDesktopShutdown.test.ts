/*---------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { Barrier, Promises } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { assertReturnsDefined } from '../../../../../base/common/types.js';

const lifecycleFile = 'src/vs/platform/lifecycle/electron-main/lifecycleMainService.ts';
const desktopFile = 'src/vs/sessions/contrib/dshHarness/electron-main/dshDesktopWindowMainService.ts';
const auxiliaryFile = 'src/vs/platform/auxiliaryWindow/electron-main/auxiliaryWindowsMainService.ts';

function members(file: string, className: string, names?: readonly string[]): string {
	const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
	const declaration = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === className);
	assert.ok(declaration && ts.isClassDeclaration(declaration), 'Missing production class: ' + className);
	return declaration.members.filter(member => !ts.isConstructorDeclaration(member)
		&& (!names || (member.name && names.includes(member.name.getText(ast)))))
		.map(member => member.getText(ast)).join('\n');
}

interface CloseEvent { defaultPrevented: boolean; preventDefault(): void }
const closeEvent = (): CloseEvent => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

class TestWindow extends EventEmitter {
	readonly id: number;
	readonly webContents: EventEmitter & {
		id: number; setWindowOpenHandler(): void; isDestroyed(): boolean;
	};
	private destroyed = false;
	lastClosePrevented = false;

	constructor(private readonly windows: TestWindow[]) {
		super();
		this.id = windows.length + 1;
		this.webContents = Object.assign(new EventEmitter(), {
			id: this.id, setWindowOpenHandler() {}, isDestroyed: () => this.destroyed,
		});
		windows.push(this);
	}
	isDestroyed(): boolean { return this.destroyed; }
	setMenu(): void {}
	async loadURL(): Promise<void> {}
	close(): void {
		if (this.destroyed) { return; }
		const event = closeEvent();
		this.emit('close', event);
		this.lastClosePrevented = event.defaultPrevented;
		if (event.defaultPrevented) { return; }
		this.destroyed = true;
		this.windows.splice(this.windows.indexOf(this), 1);
		this.emit('closed');
	}
}

interface Lifecycle extends Disposable {
	quitRequested: boolean;
	onWillShutdown: Event<{ join(id: string, promise: Promise<void>): void }>;
	registerListeners(): void;
	registerAuxWindow(window: { id: number; win: TestWindow; isStandalone: boolean }): void;
	quit(willRestart?: boolean): Promise<boolean>;
	handleWindowUnloadVeto(veto: boolean): boolean;
}
interface Desktop extends Disposable { openDesktopWindow(): Promise<TestWindow> }

function fixture() {
	const windows: TestWindow[] = [];
	const calls: string[] = [];
	let resolveExit!: () => void;
	const exited = new Promise<void>(resolve => { resolveExit = resolve; });
	const app = new EventEmitter() as EventEmitter & { quit(): void };
	let closing = false;
	let handlingWillQuit = false;
	let willQuitScheduled = false;
	app.quit = () => {
		if (closing || handlingWillQuit) { return; }
		closing = true;
		app.emit('before-quit');
		for (const win of [...windows]) { win.close(); }
		closing = false;
		if (windows.length === 0 && !willQuitScheduled) {
			willQuitScheduled = true;
			setImmediate(() => {
				willQuitScheduled = false;
				const event = closeEvent();
				// Electron ignores a second quit while the current will-quit is still active.
				handlingWillQuit = true;
				app.emit('will-quit', event);
				setImmediate(() => { handlingWillQuit = false; });
				if (!event.defaultPrevented) { calls.push('exit'); resolveExit(); }
			});
		}
	};
	const context = {
		Lifecycle: undefined as unknown as { new(): Lifecycle },
		Desktop: undefined as unknown as { new(): Desktop },
		AuxiliaryWindows: undefined as unknown as { new(): { registerWindow(wc: TestWindow['webContents'], options?: { isStandalone: boolean }): void } },
		Disposable, DisposableStore, toDisposable, Emitter, Event, Barrier, Promises, assertReturnsDefined, AuxiliaryWindow: {},
		electron: { app, BrowserWindow: { getAllWindows: () => windows } },
		BrowserWindow: class extends TestWindow { constructor() { super(windows); } },
		isMacintosh: false, isWindows: false,
		LifecycleMainPhase: { Starting: 1 }, ShutdownReason: { QUIT: 1 },
		LifecycleMainService: { QUIT_AND_RESTART_KEY: 'lifecycle.quitAndRestart' },
		FileAccess: { asFileUri: () => ({ fsPath: 'preload.js' }), asBrowserUri: () => ({ toString: () => 'file:///desktop.html' }) },
		product: { version: 'test', nameShort: 'test' }, activeDesktopWindow: undefined,
		setTimeout: () => 0, clearTimeout() {}, setImmediate, queueMicrotask,
	};
	const code = ts.transpileModule('class Lifecycle extends Disposable { ' + members(lifecycleFile, 'LifecycleMainService')
		+ ' } class Desktop extends Disposable { ' + members(desktopFile, 'DshDesktopWindowMainService')
		+ ' } class AuxiliaryWindows { ' + members(auxiliaryFile, 'AuxiliaryWindowsMainService', ['registerWindow'])
		+ ' } globalThis.Lifecycle = Lifecycle; globalThis.Desktop = Desktop; globalThis.AuxiliaryWindows = AuxiliaryWindows;',
	{ compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	vm.runInNewContext(code, context);
	const lifecycle = new context.Lifecycle();
	Object.assign(lifecycle, {
		logService: { info() {}, trace() {}, warn() {}, error() {} },
		environmentMainService: { args: {} },
		stateService: { setItem: (key: string) => calls.push(key), removeItem: (key: string) => calls.push('remove:' + key), async close() { calls.push('flush-state'); } },
	});
	lifecycle.registerListeners();
	lifecycle.onWillShutdown(() => calls.push('shutdown'));
	const auxiliary = new context.AuxiliaryWindows();
	const registrations: boolean[] = [];
	Object.assign(auxiliary, {
		windows: new Map(),
		instantiationService: {
			createInstance(_ctor: object, wc: TestWindow['webContents'], isStandalone: boolean) {
				registrations.push(isStandalone);
				const win = windows.find(win => win.webContents === wc)!;
				const events = { onDidClose: Event.fromNodeEventEmitter(win, 'closed') };
				lifecycle.registerAuxWindow({ id: wc.id, win, isStandalone });
				return { id: wc.id, ...events, onDidMaximize: Event.None, onDidUnmaximize: Event.None,
					onDidEnterFullScreen: Event.None, onDidLeaveFullScreen: Event.None,
					onDidChangeAlwaysOnTop: Event.None, onDidTriggerSystemContextMenu: Event.None };
			},
		},
	});
	const desktop = new context.Desktop();
	Object.assign(desktop, { windowsMainService: { getWindowCount: () => 0 }, auxiliaryWindowsMainService: auxiliary,
		lifecycleMainService: lifecycle, environmentMainService: { appRoot: 'test' }, logService: { info() {}, error() {} } });
	return { windows, calls, registrations, app, lifecycle, desktop, auxiliary, exited };
}

suite('独立桌面窗口退出与更新重启', () => {
	const fixtures: ReturnType<typeof fixture>[] = [];
	const create = () => { const f = fixture(); fixtures.push(f); return f; };
	teardown(() => {
		for (const f of fixtures.splice(0)) { f.desktop.dispose(); f.lifecycle.dispose(); f.app.removeAllListeners(); }
	});

	test('实际桌面开窗与辅助窗口注册把独立标记传给生命周期', async () => {
		const f = create();
		await f.desktop.openDesktopWindow();
		assert.deepStrictEqual(f.registrations, [true]);
	});

	test('更新重启关闭独立桌面、刷新状态，然后允许安装继续', async () => {
		const f = create();
		const win = await f.desktop.openDesktopWindow();
		const veto = await f.lifecycle.quit(true);
		if (!veto) { f.calls.push('install'); }
		await f.exited;
		assert.deepStrictEqual({ destroyed: win.isDestroyed(), veto, calls: f.calls }, {
			destroyed: true, veto: false,
			calls: ['lifecycle.quitAndRestart', 'shutdown', 'flush-state', 'install', 'exit'],
		});
	});

	test('更新已准备好但未点击重启时，右上角关闭仍退出应用', async () => {
		const f = create();
		const win = await f.desktop.openDesktopWindow();
		win.close();
		await f.exited;
		assert.deepStrictEqual({ destroyed: win.isDestroyed(), calls: f.calls },
			{ destroyed: true, calls: ['shutdown', 'flush-state', 'exit'] });
	});

	test('已有退出请求时，后续原生关闭也允许独立桌面关闭', async () => {
		const f = create();
		const win = await f.desktop.openDesktopWindow();
		f.app.emit('before-quit');
		win.close();
		assert.deepStrictEqual({ destroyed: win.isDestroyed(), prevented: win.lastClosePrevented },
			{ destroyed: true, prevented: false });
	});

	test('普通辅助窗口仍默认等待所属窗口关闭，不丢失保存状态机会', () => {
		const f = create();
		const win = new TestWindow(f.windows);
		f.auxiliary.registerWindow(win.webContents);
		f.app.emit('before-quit');
		win.close();
		assert.deepStrictEqual({ registrations: f.registrations, destroyed: win.isDestroyed(), prevented: win.lastClosePrevented },
			{ registrations: [false], destroyed: false, prevented: true });
	});

	test('普通辅助窗口在未退出时仍能单独关闭', () => {
		const f = create();
		const win = new TestWindow(f.windows);
		f.auxiliary.registerWindow(win.webContents);
		win.close();
		assert.strictEqual(win.isDestroyed(), true);
	});

	test('IDE 拒绝退出时仍取消重启请求，恢复 quitRequested', async () => {
		const f = create();
		const owner = new TestWindow(f.windows);
		owner.on('close', event => event.preventDefault());
		const promise = f.lifecycle.quit(true);
		f.lifecycle.handleWindowUnloadVeto(true);
		assert.deepStrictEqual({ veto: await promise, quitRequested: f.lifecycle.quitRequested, calls: f.calls },
			{ veto: true, quitRequested: false, calls: ['lifecycle.quitAndRestart', 'remove:lifecycle.quitAndRestart'] });
	});
});
