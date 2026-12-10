/*---------------------------------------------------------------------------------------------
 * Copyright (c) Saros. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { normalizePath, removeTrailingPathSeparator } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { findWindowOnWorkspaceOrFolder } from '../../../../../platform/windows/electron-main/windowsFinder.js';
import { Emitter } from '../../../../../base/common/event.js';
import { State } from '../../../../../platform/update/common/update.js';
import { IDesktopUpdateSnapshot, mergeDesktopUpdateReplica } from '../../common/dshDesktopUpdate.js';
import { DshPageCommand, IDshUpgradeState, validatePageCommand } from '../../common/dshPageBridgeProtocol.js';
import { DSH_UPDATE_STANDBY_ACTION, isUpdateStandbyAction, updateStandbyHtml, updateStandbyUrl } from '../../common/dshUpdateStandby.js';
import { shouldReloadHostUnavailableView } from '../../common/dshViewHostUnavailable.js';
import { prepareDshHostForUpdate } from '../../common/dshUpdatePreparation.js';
import { DshDesktopUpdateController } from '../../electron-main/dshDesktopUpdateController.js';

const VIEW = 'src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts';
const CHANNEL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts';
const source = readFileSync(VIEW, 'utf8');
const snapshot = (phase: IDesktopUpdateSnapshot['presentation']['phase'], restartReady = false): IDesktopUpdateSnapshot => ({ seq: 1, presentation: { phase, version: '2.2.26295' }, restartReady, app: { current: '2.2.26294', action: 'upgrade' } });

function methods(file: string, names: readonly string[]): string {
	const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
	const found = new Map<string, string>();
	const visit = (node: ts.Node): void => {
		if (ts.isMethodDeclaration(node)) {
			const name = node.name.getText(ast);
			if (names.includes(name)) { found.set(name, node.getText(ast)); }
		}
		ts.forEachChild(node, visit);
	};
	visit(ast);
	for (const name of names) { assert.ok(found.has(name), `Missing actual method: ${name}`); }
	return names.map(name => found.get(name)).join('\n');
}

function registrationArguments(call: string): string[] {
	const ast = ts.createSourceFile(CHANNEL, readFileSync(CHANNEL, 'utf8'), ts.ScriptTarget.Latest, true);
	let args: string[] | undefined;
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && node.expression.getText(ast) === call) {
			args = node.arguments.map(argument => argument.getText(ast));
		}
		ts.forEachChild(node, visit);
	};
	visit(ast);
	assert.ok(args, 'Missing actual registration: ' + call);
	return args;
}

function mainFrameHandler(): string {
	const ast = ts.createSourceFile(VIEW, source, ts.ScriptTarget.Latest, true);
	let handler: string | undefined;
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && node.expression.getText(ast) === 'wc.on' && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'will-frame-navigate') {
			handler = node.arguments[1].getText(ast);
		}
		ts.forEachChild(node, visit);
	};
	visit(ast);
	assert.ok(handler, 'Actual navigation handler missing');
	return handler;
}

function pageInvokeHandler(): string {
	const ast = ts.createSourceFile(VIEW, source, ts.ScriptTarget.Latest, true);
	let handler: string | undefined;
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && node.expression.getText(ast) === 'wc.ipc.handle'
			&& node.arguments[0].getText(ast) === 'DSH_PAGE_IPC_INVOKE') {
			handler = node.arguments[1].getText(ast);
		}
		ts.forEachChild(node, visit);
	};
	visit(ast);
	assert.ok(handler, 'Actual page IPC handler missing');
	return handler;
}

interface PageEvent { senderFrame: { origin: string; parent: object | null } | null }
interface PageHost {
	_connection?: { origin: string }; _lastHostOrigin?: string; _appUpdateSuspended: boolean;
	_pageCommandHandler?: (command: DshPageCommand, viewId: string) => Promise<{ handled: boolean; result?: object }>;
}

function pageCommandFixture() {
	const events: object[] = [];
	const context = {
		Host: undefined as unknown as { new(): PageHost },
		createHandler: undefined as unknown as (this: PageHost) => (event: PageEvent, raw: object) => Promise<object | string | boolean | undefined>,
		validatePageCommand, slot: { id: 'desktop' },
	};
	const code = ts.transpileModule(`class Host { ${methods(VIEW, ['_isTrustedSender', '_isTrustedPageCommandSender'])} }
		globalThis.Host = Host; globalThis.createHandler = function () { return ${pageInvokeHandler()}; };`,
	{ compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
	vm.runInNewContext(code, context);
	const host = new context.Host();
	Object.assign(host, { _lastHostOrigin: 'http://127.0.0.1:12333', _appUpdateSuspended: true,
		_logService: { warn() {} }, _onDidPageEvent: { fire: (event: object) => events.push(event) } });
	const invoke = context.createHandler.call(host);
	const event: PageEvent = { senderFrame: { origin: 'http://127.0.0.1:12333', parent: null } };
	return { host, invoke, event, events };
}

function fixture() {
	let url = 'http://127.0.0.1:12333/';
	let probes = 0;
	let loads = 0;
	let reloads = 0;
	const sends: Array<[string, unknown]> = [];
	const upgrades: string[] = [];
	const names = ['beginAppUpdate', 'cancelAppUpdate', 'pushDesktopUpdate', 'pushUpgrade', 'setConnection', '_showHostUnavailable', '_checkPageAlive', '_pageOrigin', '_pushAppUpdateToSlot', '_isTrustedPageSender'];
	const code = ts.transpileModule(`class Host { ${methods(VIEW, names)} } globalThis.Host = Host;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
	interface Slot { id: string; visible: boolean; view: { webContents: object }; blankChecks?: number; updateStandbyUrl?: string }
	interface Host {
		_views: Map<string, Slot>; _connection: object | undefined; _lastHostOrigin?: string; _appUpdateSuspended: boolean; _desktopUpdate?: IDesktopUpdateSnapshot;
		beginAppUpdate(): void; cancelAppUpdate(): void; pushDesktopUpdate(value: IDesktopUpdateSnapshot): void;
		setConnection(value: object | undefined): void; _checkPageAlive(slot: Slot): Promise<void>;
		_isTrustedPageSender(event: { senderFrame?: { parent: object | null; origin: string } }): boolean;
		pushUpgrade(viewId: string, value: IDshUpgradeState): void;
	}
	const context = {
		Host: undefined as unknown as { new(): Host },
		updateStandbyUrl, isUpdateStandbyAction, shouldReloadHostUnavailableView, sameAuthConnection: (a: object, b: object) => a === b,
		DSH_DESKTOP_UPDATE_IPC: 'vssaros:dsh:desktop-update',
		DSH_PAGE_IPC_UPGRADE: 'vssaros:dsh:upgrade', mergeDesktopUpdateReplica,
		resetViewLoadRetry: () => ({}), setInterval: () => 1, clearInterval() {}, AUTH_REFRESH_INTERVAL_MS: 100,
	};
	vm.runInNewContext(code, context);
	const host = new context.Host();
	const wc = { isDestroyed: () => false, getURL: () => url, mainFrame: { origin: 'http://127.0.0.1:12333' },
		send: (channel: string, value: unknown) => { sends.push([channel, value]); },
		loadURL: async (value: string) => { loads++; url = value; }, executeJavaScript: async () => { probes++; return false; } };
	const slot: Slot = { id: 'desktop', visible: true, view: { webContents: wc } };
	Object.assign(host, { _views: new Map([[slot.id, slot]]), _connection: { origin: 'http://127.0.0.1:12333' },
		_lastHostOrigin: 'http://127.0.0.1:12333', _appUpdateSuspended: false,
		_authWarmup: { setConnection() {} }, prefetchAuth() {}, _load() { reloads++; },
		_logService: { info() {}, warn() {} }, _upgradeSeq: 0 });
	const push = host.pushUpgrade;
	host.pushUpgrade = (viewId, value) => { upgrades.push(viewId); push.call(host, viewId, value); };
	return { host, slot, url: () => url, counts: () => ({ probes, loads, reloads }), sends, upgrades };
}

suite('更新在后台安装，不遮挡页面 UI', () => {
	test('实际页面 IPC：普通打开和推进不重启，只有显式重启按钮授权', async () => {
		const f = pageCommandFixture();
		const emitter = new Emitter<State>();
		const calls: string[] = [];
		const service = {
			state: State.Ready({ version: 'new', productVersion: 'new' }, true, false), onStateChange: emitter.event,
			async checkForUpdates() { calls.push('check'); }, async downloadUpdate() { calls.push('download'); },
			async applyUpdate() { calls.push('apply'); }, async quitAndInstall() { calls.push('restart'); },
		};
		const controller = new DshDesktopUpdateController(service, () => {});
		try {
			const [handler] = registrationArguments('this._views.setPageCommandHandler');
			const code = ts.transpileModule('globalThis.handler = function () { return ' + handler + '; };', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
			const createHandler = vm.runInNewContext(code + '\nhandler') as (this: { _desktopUpdates: typeof controller }) => NonNullable<PageHost['_pageCommandHandler']>;
			f.host._pageCommandHandler = createHandler.call({ _desktopUpdates: controller });
			const rendererFallback = vm.runInNewContext(
				ts.transpileModule('class Channel { ' + methods(CHANNEL, ['_call']) + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + '\nChannel.prototype._call',
				{ DshHarnessChannelCommand: { DesktopUpdateOpen: 'desktopUpdateOpen' } },
			) as (this: { _desktopUpdates: typeof controller }, name: string, arg?: { confirm?: boolean; restart?: boolean }) => Promise<unknown>;
			await f.invoke(f.event, { method: 'desktopUpdateOpen' });
			await f.invoke(f.event, { method: 'upgradeApp' });
			await rendererFallback.call({ _desktopUpdates: controller }, 'desktopUpdateOpen', { confirm: true });
			assert.deepStrictEqual(calls, [], '打开或推进不能授权 Ready 更新重启');
			await f.invoke(f.event, { method: 'appUpdateInstall' });
			await rendererFallback.call({ _desktopUpdates: controller }, 'desktopUpdateOpen', { restart: true });
			assert.deepStrictEqual({ calls, events: f.events }, { calls: ['restart', 'restart'], events: [] });
		} finally { controller.dispose(); emitter.dispose(); }
	});

	test('桌面页面 IPC 只显示匹配的工作区窗口，不存在则打开目标', async () => {
		const f = pageCommandFixture();
		f.host._connection = { origin: f.event.senderFrame!.origin };
		const calls: string[] = [];
		const windowAt = (id: number, configPath: string) => ({
			id, openedWorkspace: { id: String(id), configPath: URI.file(configPath) },
			win: {
				isMinimized: () => id === 2,
				restore: () => calls.push(`restore:${id}`),
				show: () => calls.push(`show:${id}`),
			},
			focus: () => calls.push(`focus:${id}`),
		});
		const matching = windowAt(2, 'F:/Project/Target.code-workspace');
		const receiver = {
			_windowsMainService: {
				getWindows: () => [windowAt(1, 'F:/Other.code-workspace'), matching],
				open: async ({ urisToOpen, forceNewWindow }: { urisToOpen: [{ folderUri: URI }]; forceNewWindow: boolean }) => {
					const folderUri = urisToOpen[0].folderUri;
					calls.push(`open:${folderUri.toString()}:${forceNewWindow}`);
					return [{ ...windowAt(3, ''), openedWorkspace: { id: '3', uri: folderUri } }];
				},
			},
			_ideWindowGuard: { windowId: 2 },
			_setIdeWindowGuard: (id: number, hidden: boolean) => calls.push(`guard:${id}:${hidden}`),
		};
		const [handler] = registrationArguments('this._views.setPageCommandHandler');
		const code = ts.transpileModule(`class Channel { ${methods(CHANNEL, ['_openSessionWorkspace'])} }
			Object.assign(receiver, {_openSessionWorkspace: Channel.prototype._openSessionWorkspace});
			globalThis.handler = (function () { return ${handler}; }).call(receiver);`,
		{ compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
		const sandbox = {
			handler: undefined as PageHost['_pageCommandHandler'], receiver, URI, normalizePath, removeTrailingPathSeparator, findWindowOnWorkspaceOrFolder,
			fsp: { stat: async (path: string) => {
				if (path.includes('missing')) { throw new Error('missing'); }
				return { isDirectory: () => !path.endsWith('.code-workspace'), isFile: () => path.endsWith('.code-workspace') };
			} },
			OpenContext: { API: 1 }, FocusMode: { Force: 1 }, localize: (_key: string, text: string) => text,
		};
		vm.runInNewContext(code, sandbox);
		f.host._pageCommandHandler = sandbox.handler;
		const method = 'openSessionWorkspace';
		await f.invoke(f.event, { method, path: 'F:/Project/./Target.code-workspace', kind: 'workspace' });
		await f.invoke(f.event, { method, path: 'G:/Standalone/', kind: 'folder' });
		await assert.rejects(f.invoke(f.event, { method, path: 'G:/missing', kind: 'folder' }), /找不到会话工作区/);
		assert.deepStrictEqual(calls, ['guard:2:false', 'restore:2', 'show:2', 'focus:2', `open:${URI.file('G:/Standalone').toString()}:true`, 'show:3', 'focus:3']);
		assert.deepStrictEqual(f.events, [], '主进程直返，不广播给其他 IDE 窗口');
	});

	test('保留页面只可查询、推进或重试更新；旧桥安装按钮也可用', async () => {
		const f = pageCommandFixture();
		const calls: string[] = [];
		f.host._pageCommandHandler = async command => { calls.push(command.method); return { handled: true }; };
		const allowed = ['desktopUpdateStatus', 'desktopUpdateOpen', 'upgradeApp', 'appUpdateInstall', 'appUpdateCheck'];
		for (const method of allowed) { await f.invoke(f.event, { method }); }
		for (const command of [{ method: 'ping' }, { method: 'openSettings' }, { method: 'signInIde' },
			{ method: 'upgradeRefresh' }, { method: 'upgradeAll' }, { method: 'appUpdateSkip', version: 'new' },
			{ method: 'openFile', path: 'C:/repo/test.ts' }]) {
			await assert.rejects(f.invoke(f.event, command), /untrusted sender/);
		}
		await assert.rejects(f.invoke(f.event, { method: 'runCommand', command: 'anything' }), /invalid command/);
		assert.deepStrictEqual({ calls, events: f.events }, { calls: allowed, events: [] });
	});

	test('更新暂停特例拒绝子帧、外来origin、data页、非更新断线及恢复后的旧origin', async () => {
		const f = pageCommandFixture();
		const calls: string[] = [];
		f.host._pageCommandHandler = async command => { calls.push(command.method); return { handled: true }; };
		const command = { method: 'desktopUpdateOpen' };
		for (const senderFrame of [null, { origin: 'http://127.0.0.1:12333', parent: {} },
			{ origin: 'http://127.0.0.1:12334', parent: null }, { origin: 'http://127.0.0.1:12333.evil', parent: null },
			{ origin: 'null', parent: null }, { origin: 'data:text/html,anything', parent: null }]) {
			await assert.rejects(f.invoke({ senderFrame }, command), /untrusted sender/);
		}
		f.host._appUpdateSuspended = false;
		await assert.rejects(f.invoke(f.event, command), /untrusted sender/);
		f.host._appUpdateSuspended = true;
		f.host._lastHostOrigin = undefined;
		await assert.rejects(f.invoke(f.event, command), /untrusted sender/);
		f.host._lastHostOrigin = f.event.senderFrame!.origin;
		f.host._connection = { origin: 'http://127.0.0.1:12334' };
		await assert.rejects(f.invoke(f.event, command), /untrusted sender/);
		await f.invoke({ senderFrame: { origin: f.host._connection.origin, parent: null } }, command);
		assert.deepStrictEqual(calls, ['desktopUpdateOpen']);
	});

	test('暂停期间更新处理器缺失时明确失败，不转交IDE页面命令事件', async () => {
		const f = pageCommandFixture();
		await assert.rejects(f.invoke(f.event, { method: 'desktopUpdateOpen' }), /update service unavailable/);
		f.host._pageCommandHandler = async () => ({ handled: false });
		await assert.rejects(f.invoke(f.event, { method: 'appUpdateInstall' }), /update service unavailable/);
		assert.deepStrictEqual(f.events, []);
		f.host._appUpdateSuspended = false;
		f.host._connection = { origin: f.event.senderFrame!.origin };
		await f.invoke(f.event, { method: 'openSettings' });
		assert.strictEqual(f.events.length, 1, '运行中的普通页面命令继续转交');
	});

	test('停止 Host 前暂停模型操作；快照或相同连接刷新不能结束准备，取消后原地恢复', () => {
		const f = fixture();
		const paused = () => f.sends.filter(([channel]) => channel === 'vssaros:dsh:upgrade').map(([, value]) => (value as { app: { sessionServicePaused?: boolean } }).app.sessionServicePaused);
		f.host.pushDesktopUpdate(snapshot('installing'));
		f.host.beginAppUpdate();
		assert.deepStrictEqual(paused(), [false, true]);
		f.host.setConnection(f.host._connection);
		f.host.pushDesktopUpdate(snapshot('idle'));
		assert.strictEqual(paused().at(-1), true, '相位或相同连接刷新不是事务结果');
		f.host.cancelAppUpdate();
		assert.strictEqual(paused().at(-1), false);
		assert.strictEqual(f.counts().reloads, 0, '健康页面应就地恢复');
	});

	test('Host停止、更新Ready但未点击任何按钮都保留原页面，状态只推给页内通知卡片', async () => {
		const f = fixture();
		f.host.pushDesktopUpdate(snapshot('installing'));
		f.host.beginAppUpdate();
		f.host.setConnection(undefined);
		assert.strictEqual(f.url(), 'http://127.0.0.1:12333/');
		assert.strictEqual(f.counts().loads, 0, '后台安装不许加载全屏本地状态页');
		f.host.pushDesktopUpdate(snapshot('ready', true));
		for (let i = 0; i < 10; i++) { await f.host._checkPageAlive(f.slot); }
		assert.deepStrictEqual(f.counts(), { probes: 0, loads: 0, reloads: 0 });
		assert.ok(f.sends.some(([channel, value]) => channel === 'vssaros:dsh:desktop-update' && (value as { phase?: string }).phase === 'ready'));
		assert.ok(f.upgrades.includes('desktop'), '全量升级状态必须推给页面（通知卡片据此重画）');
	});

	test('后台安装Host停止后，同一顶层页面仍可下发重新启动并安装命令', () => {
		const f = fixture();
		f.host.pushDesktopUpdate(snapshot('ready', true));
		f.host.beginAppUpdate();
		f.host.setConnection(undefined);
		const trusted = { senderFrame: { parent: null, origin: 'http://127.0.0.1:12333' } };
		assert.strictEqual(f.host._isTrustedPageSender(trusted), true, '同一Host顶层页面在安装期间必须能触发更新命令');
		assert.strictEqual(f.host._isTrustedPageSender({ senderFrame: { parent: {}, origin: trusted.senderFrame.origin } }), false, '子帧仍拒绝');
		assert.strictEqual(f.host._isTrustedPageSender({ senderFrame: { parent: null, origin: 'http://127.0.0.1:9999' } }), false, '其它origin仍拒绝');
		assert.strictEqual(f.host._isTrustedPageSender({}), false, '缺失frame仍拒绝');
		f.host.setConnection({ origin: 'http://127.0.0.1:12334' });
		assert.strictEqual(f.host._isTrustedPageSender(trusted), false, '恢复新Host后旧页面不再可信');
	});

	test('断线时取消待机即撤销旧 origin 特例；新连接走正常回连', () => {
		const f = fixture();
		f.host.pushDesktopUpdate(snapshot('installing'));
		f.host.beginAppUpdate();
		f.host.setConnection(undefined);
		f.host.cancelAppUpdate();
		assert.strictEqual(f.host._appUpdateSuspended, false);
		assert.strictEqual(f.host._isTrustedPageSender({ senderFrame: { parent: null, origin: 'http://127.0.0.1:12333' } }), false);
		assert.strictEqual(f.host._desktopUpdate?.presentation.phase, 'installing', '视图不自行制造失败快照');
		f.host.setConnection({ origin: 'http://127.0.0.1:12334' });
		assert.strictEqual(f.counts().reloads, 1);
	});

	test('页面本身已不可用时也不换页（绝不加载全屏状态页）', () => {
		const f = fixture();
		f.host.pushDesktopUpdate(snapshot('installing'));
		f.host.beginAppUpdate();
		(f.slot.view.webContents as { mainFrame: { origin: string } }).mainFrame.origin = 'about:blank';
		f.host.setConnection(undefined);
		assert.strictEqual(f.url(), 'http://127.0.0.1:12333/');
		assert.strictEqual(f.counts().loads, 0);
		assert.strictEqual(f.slot.updateStandbyUrl, undefined);
	});

	test('Downloaded与安装Ready不同；本地页无脚本/网络资源和假进度', () => {
		assert.ok(!updateStandbyHtml(snapshot('ready')).includes('更新已安装'));
		for (const phase of ['installing', 'ready', 'error', 'idle'] as const) {
			const html = updateStandbyHtml(snapshot(phase, phase === 'ready'));
			assert.ok(html.includes('data-vssaros-update-standby'));
			assert.ok(html.includes('default-src \'none\''));
			assert.ok(!/<script|<iframe|<img|<meta[^>]+refresh|\bonclick=/i.test(html));
			assert.ok(!html.includes('<progress'));
		}
		const html = updateStandbyHtml({ ...snapshot('installing'), presentation: { phase: 'installing', percent: 45, version: '<script>bad</script>' } });
		assert.ok(html.includes('value="45"'));
		assert.ok(!html.includes('<script>'));
		assert.ok(html.includes('&lt;script&gt;'));
	});

	test('固定操作仅由精确本地页顶层触发，不授权任意data页/子帧/外链或已恢复Host', () => {
		const url = updateStandbyUrl(snapshot('ready', true));
		const input = { target: DSH_UPDATE_STANDBY_ACTION, current: url, expected: url, mainFrame: true, connected: false };
		assert.strictEqual(isUpdateStandbyAction(input), true);
		for (const changed of [{ current: 'about:blank' }, { expected: undefined }, { mainFrame: false }, { connected: true }, { target: DSH_UPDATE_STANDBY_ACTION + '?force=1' }, { current: url + '#other' }]) {
			assert.strictEqual(isUpdateStandbyAction({ ...input, ...changed }), false);
		}
	});

	test('实际导航事件只拦截精确固定操作并打开确认，不会重新启动Host或导航空页', async () => {
		const current = updateStandbyUrl(snapshot('ready', true));
		const calls: unknown[] = [];
		let prevented = 0;
		const context = {
			wc: { getURL: () => current }, slot: { id: 'desktop', updateStandbyUrl: current },
			URL, isUpdateStandbyAction, lastUserInputAt: 0, readEnvFlag: () => false,
			decideMainFrameNavigation: () => 'block',
			_logService: { info() {}, warn() {} },
			_pageCommandHandler: async (command: object, id: string) => { calls.push([command, id]); },
		};
		const js = ts.transpileModule(`globalThis.handler = ${mainFrameHandler()};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
		const script = vm.runInNewContext(js + '\nhandler', context) as (details: { isMainFrame: boolean; url: string; preventDefault(): void }) => void;
		script.call(context, { isMainFrame: true, url: DSH_UPDATE_STANDBY_ACTION, preventDefault() { prevented++; } });
		await Promise.resolve();
		assert.strictEqual(JSON.stringify(calls), JSON.stringify([[{ method: 'desktopUpdateOpen' }, 'desktop']]));
		assert.strictEqual(prevented, 1);
		script.call(context, { isMainFrame: false, url: DSH_UPDATE_STANDBY_ACTION, preventDefault() { prevented++; } });
		assert.strictEqual(calls.length, 1);
	});

	test('真实接线先标记更新再停止Host，待机页动作仅打开原生确认，IPC信任边界不放宽', () => {
		const prepare = methods(CHANNEL, ['_prepareForAppUpdate']);
		assert.ok(prepare.indexOf('this._views.beginAppUpdate();') < prepare.indexOf('await this._supervisor.prepareForAppUpdate(token,'));
		assert.match(source, /_appUpdateSuspended && !this\._connection/);
		assert.match(source, /isUpdateStandbyAction\(/);
		assert.ok(!methods(VIEW, ['_showHostUnavailable']).includes('updateStandbyUrl('),
			'后台安装路径不许再生成/加载全屏状态页 ✗');
		assert.match(source, /_pageCommandHandler\?\.\(\{ method: 'desktopUpdateOpen' \}, slot\.id\)/);
		assert.match(source, /frame\.parent === null && frame\.origin === this\._connection\.origin/);
		assert.match(source, /private _isTrustedPageSender\(/);
		assert.match(source, /const origin = this\._pageOrigin\(\)/);
		assert.match(source, /frame\.parent === null && frame\.origin === origin/);
		assert.match(pageInvokeHandler(), /_isTrustedPageCommandSender\(event, command\)/,
			'更新暂停时必须按经过校验的命令限制页面权限');
	});
});

suite('更新重启取消恢复', () => {
	test('实际注册的 abort 等待准备收尾且一次恢复，包含停机后的迟到取消', async () => {
		const args = registrationArguments('registerBeforeUpdateInstallHook');
		assert.strictEqual(args.length, 2, 'actual registration must provide an abort callback');
		const channel = {
			_views: { beginAppUpdate() { calls.push('suspend'); }, cancelAppUpdate() { calls.push('resume view'); } },
			_supervisor: {
				async prepareForAppUpdate(_token: CancellationToken, stopped: (restore: () => Promise<void>) => void) {
					await exited;
					stopped(async () => { calls.push('restore Host'); });
					throw new Error('stop-failed: cancelled after exit');
				},
				resumeAfterAppUpdate() { calls.push('resume supervisor'); },
			},
		};
		const calls: string[] = [];
		let signalExit!: () => void;
		const exited = new Promise<void>(resolve => { signalExit = resolve; });
		const js = ts.transpileModule('const helpers = class { ' + methods(CHANNEL, ['_prepareForAppUpdate', '_abortAppUpdate']) + ' }; globalThis.createHooks = function () { Object.setPrototypeOf(this, helpers.prototype); return [' + args.join(',') + ']; };',
			{ compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
		const createHooks = vm.runInNewContext(js + '\ncreateHooks') as (this: typeof channel) => [(token: CancellationToken) => Promise<void>, () => Promise<void>];
		const [prepare, abort] = createHooks.call(channel);
		const failed = assert.rejects(prepare(CancellationToken.None), /cancelled after exit/);
		const recovery = abort();
		await Promise.resolve();
		assert.deepStrictEqual(calls, ['suspend']);
		signalExit();
		await Promise.all([failed, recovery, abort()]);
		await abort();
		assert.deepStrictEqual(calls, ['suspend', 'resume supervisor', 'resume view', 'restore Host']);
	});

	test('仅恢复本次实际安全停掉的 Host，沿用原启动选项且不覆盖后续代次', async () => {
		const file = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts';
		const code = ts.transpileModule('class Host { ' + methods(file, ['prepareForAppUpdate', 'releaseHost', '_releaseHost', 'resumeAfterAppUpdate']) + ' } globalThis.Host = Host;',
			{ compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
		for (const mode of ['owned', 'cancel-after-stop', 'shared', 'still-alive', 'empty', 'different-generation', 'unknown-pid', 'vanished'] as const) {
			interface Host {
				_generation: number; _status: { state: string; pid?: number };
				prepareForAppUpdate(token: CancellationToken, stopped: (restore: () => Promise<unknown>) => void): Promise<void>;
				resumeAfterAppUpdate(): void;
			}
			let alive = mode !== 'empty';
			let stops = 0;
			const originalOptions = { profile: 'original', workspaceRoot: 'C:/original', keepAlive: true };
			const starts: object[] = [];
			const cts = new CancellationTokenSource();
			const context = { Host: undefined as unknown as { new(): Host }, prepareDshHostForUpdate, pidAlive: (pid: number) => pid === 123 && alive,
				existsSync: () => false, join: () => '', DSH_PLUGIN_PATCH_LOCK: '', localize: (_key: string, message: string) => message };
			vm.runInNewContext(code, context);
			const host = new context.Host();
			const pid = mode === 'unknown-pid' ? undefined : 123;
			Object.assign(host, { _generation: 1, _child: alive ? { pid } : undefined, _requestedOptions: originalOptions,
				_status: alive ? { state: 'running', pid } : { state: 'stopped' }, _runDisposables: { clear() {} },
				_connection: alive ? { origin: 'http://127.0.0.1:12333' } : undefined, bridge: {},
				profileDirectory: () => '', _appendLog() {}, _mayStopHostForUpdate: () => mode !== 'shared',
				_setStatus(value: Host['_status']) { host._status = value; },
				async _getActivityForUpdate() { if (mode === 'vanished') { alive = false; } return { live: 0, sessions: [] }; },
				async _killChild() { stops++; if (mode !== 'still-alive') { alive = false; } if (mode === 'cancel-after-stop') { cts.cancel(); } },
				async start(opts: object) { starts.push(opts); return { state: 'running' }; },
			});
			let restore: (() => Promise<unknown>) | undefined;
			const preparation = host.prepareForAppUpdate(cts.token, callback => restore = callback);
			if (mode === 'shared' || mode === 'cancel-after-stop' || mode === 'still-alive' || mode === 'unknown-pid' || mode === 'vanished') {
				await assert.rejects(preparation, /stop-failed/, mode);
			} else {
				await preparation;
			}
			host.resumeAfterAppUpdate();
			if (mode === 'owned' || mode === 'cancel-after-stop' || mode === 'different-generation') {
				assert.ok(restore, mode);
				if (mode === 'different-generation') { host._generation++; }
				await restore();
				assert.strictEqual(starts[0], mode === 'different-generation' ? undefined : originalOptions, mode);
			} else {
				assert.strictEqual(restore, undefined, mode);
				assert.strictEqual(stops, mode === 'still-alive' ? 1 : 0, mode);
				if (mode === 'still-alive') { assert.strictEqual(host._status.state, 'running'); }
			}
			cts.dispose();
		}
	});
});

suite('更新准备真实状态转换', () => {
	test('停止Host之前已经发布Updating，准备失败发布错误且不启动安装器', async () => {
		const file = 'src/vs/platform/update/electron-main/updateService.win32.ts';
		const code = ts.transpileModule(`class Installer { ${methods(file, ['doApplyUpdate'])} } globalThis.Installer = Installer;`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
		interface Installer { state: { type: string; update?: object; explicit?: boolean; error?: string }; availableUpdate?: object; preparingInstall: boolean; doApplyUpdate(): Promise<void> }
		let aborted = 0;
		const context = {
			Installer: undefined as unknown as { new(): Installer },
			StateType: { Downloaded: 'downloaded', Updating: 'updating' },
			State: { Updating: (update: object, explicit: boolean) => ({ type: 'updating', update, explicit }), Downloaded: (update: object, explicit: boolean) => ({ type: 'downloaded', update, explicit }) },
			getUpdateType: () => 'setup', runBeforeUpdateInstallHooks: async () => { assert.strictEqual(installer.state.type, 'updating'); throw new Error('stop-failed: interrupted'); },
			runAfterUpdateInstallAbortHooks: async () => { aborted++; },
			spawn() { assert.fail('Must not start installer on veto'); },
		};
		vm.runInNewContext(code, context);
		const installer = new context.Installer();
		Object.assign(installer, { state: { type: 'downloaded', update: { version: 'new' }, explicit: true }, availableUpdate: { packagePath: 'unused' }, setState(value: Installer['state']) { installer.state = value; } });
		await assert.rejects(installer.doApplyUpdate(), /stop-failed/);
		assert.strictEqual(installer.state.type, 'downloaded');
		assert.deepStrictEqual(installer.availableUpdate, { packagePath: 'unused' });
		assert.strictEqual(installer.preparingInstall, false);
		assert.strictEqual(aborted, 1, '旧安装准备失败时也必须回滚');
	});

	test('计划释放Host在kill前标为stopping，不触发意外退出日志清理', () => {
		const supervisor = readFileSync('src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts', 'utf8');
		const start = supervisor.indexOf('private async _releaseHost(');
		const end = supervisor.indexOf('private async _ensurePlugin', start);
		const release = supervisor.slice(start, end);
		assert.ok(release.indexOf("state: 'stopping'") < release.indexOf('await this._killChild()'));
		assert.ok(release.includes('this._runDisposables.clear()'));
		assert.ok(!release.includes('_cleanupRunFiles'));
	});
});
