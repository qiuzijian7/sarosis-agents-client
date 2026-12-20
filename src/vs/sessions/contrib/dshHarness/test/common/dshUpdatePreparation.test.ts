/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DshBridgeError } from '../../electron-main/dshBridgeClient.js';
import { IHostActivity } from '../../common/dshUpgrade.js';
import { registerBeforeUpdateInstallHook, runBeforeUpdateInstallHooks } from '../../../../../platform/update/electron-main/updateInstallHooks.js';
import { assertIdleForUpdate, IDshUpdatePreparation, prepareDshHostForUpdate } from '../../common/dshUpdatePreparation.js';

suite('安装前严格任务及 Host 检查', () => {
	const idle = { live: 1, sessions: [{ sessionId: 'scheduled', kinds: ['schedule'] }] };
	const busy = { live: 1, sessions: [{ sessionId: 'active', kinds: ['turn'] }] };
	function fixture(overrides: Partial<IDshUpdatePreparation> = {}) {
		const calls: string[] = [];
		return {
			calls,
			host: {
				hasHost: () => true, ownsHost: () => true,
				getActivity: async () => { calls.push('activity'); return idle; },
				stopHost: async () => { calls.push('stop'); },
				hostStopped: () => { calls.push('verify'); return true; },
				...overrides,
			},
		};
	}

	test('空闲两次复查通过，停止后确认退出', async () => {
		const f = fixture();
		await prepareDshHostForUpdate(f.host, CancellationToken.None);
		assert.deepStrictEqual(f.calls, ['activity', 'activity', 'stop', 'verify']);
	});

	test('已无 Host 不查询任务、不尝试停止', async () => {
		const f = fixture({ hasHost: () => false });
		await prepareDshHostForUpdate(f.host, CancellationToken.None);
		assert.deepStrictEqual(f.calls, []);
	});

	test('任务未知或正在运行均拒绝，不能把 live 数量当任务数', async () => {
		assert.doesNotThrow(() => assertIdleForUpdate({ live: 100, sessions: [] }));
		assert.throws(() => assertIdleForUpdate(undefined), /tasks-unavailable/);
		assert.throws(() => assertIdleForUpdate({ live: Number.NaN, sessions: [] }), /tasks-unavailable/);
		assert.throws(() => assertIdleForUpdate(busy), /tasks-changed: 仍有 1 个任务正在运行/);
		for (const activity of [undefined, busy]) {
			const f = fixture({ getActivity: async () => activity });
			await assert.rejects(prepareDshHostForUpdate(f.host, CancellationToken.None), /tasks-(unavailable|changed)/);
			assert.deepStrictEqual(f.calls, []);
		}
	});

	test('共享 Host 不得擅自停止', async () => {
		const f = fixture({ ownsHost: () => false });
		await assert.rejects(prepareDshHostForUpdate(f.host, CancellationToken.None), /stop-failed/);
		assert.deepStrictEqual(f.calls, []);
	});

	test('复查期间新任务出现时拒绝停止', async () => {
		let checked = 0;
		const f = fixture({ getActivity: async () => ++checked === 1 ? idle : busy });
		await assert.rejects(prepareDshHostForUpdate(f.host, CancellationToken.None), /tasks-changed/);
		assert.deepStrictEqual(f.calls, []);
	});

	test('停止失败或进程仍存活时拒绝安装', async () => {
		for (const overrides of [{ stopHost: async () => { throw new Error('stop failed'); } }, { hostStopped: () => false }]) {
			await assert.rejects(prepareDshHostForUpdate(fixture(overrides).host, CancellationToken.None), /stop/);
		}
	});

	test('准备取消后不允许继续停止 Host', async () => {
		const cancellation = new CancellationTokenSource();
		try {
			const f = fixture({ getActivity: async () => { cancellation.cancel(); return idle; } });
			await assert.rejects(prepareDshHostForUpdate(f.host, cancellation.token), /取消/);
			assert.deepStrictEqual(f.calls, []);
		} finally { cancellation.dispose(); }
	});
});

suite('更新前控制桥恢复与错误回执', () => {
	const idle: IHostActivity = { live: 1, sessions: [] };
	const supervisorFile = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts';
	const ast = ts.createSourceFile(supervisorFile, readFileSync(supervisorFile, 'utf8'), ts.ScriptTarget.Latest, true);
	const methodNames = ['_getActivityForUpdate', '_reconnectActivityBridge'];
	const bodies: string[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isMethodDeclaration(node) && methodNames.includes(node.name.getText(ast))) { bodies.push(node.getText(ast)); }
		ts.forEachChild(node, visit);
	};
	visit(ast);
	assert.strictEqual(bodies.length, methodNames.length);

	function fixture() {
		const calls: string[] = [];
		const lease = { pid: 42, origin: 'http://127.0.0.1:12333', pipe: 'test-pipe', bridgeToken: 'token', instanceId: 'self' };
		const hello = { pid: 42, host: { origin: lease.origin } };
		const bridge = {
			closed: false,
			async call(_method: string, _params: unknown, timeoutMs: number): Promise<IHostActivity> { calls.push(`activity:${timeoutMs}`); return idle; },
			async register(_params: object, timeoutMs: number) { calls.push(`register:${timeoutMs}`); return hello; },
			dispose() { calls.push('dispose'); },
			onDidClose(_listener: () => void) { return { dispose() {} }; },
		};
		interface Host {
			_bridge: typeof bridge | undefined;
			_generation: number;
			_reused: boolean;
			_status: { state: string; bridge: string };
			_getActivityForUpdate(token: CancellationToken): Promise<IHostActivity>;
		}
		const context = {
			Host: undefined as unknown as { new(): Host }, assertIdleForUpdate, DshBridgeError,
			DshBridgeMethod: { HostActivity: 'host.activity' },
			DshBridgeClient: { async connect(_pipe: string, timeoutMs: number) { calls.push(`connect:${timeoutMs}`); return bridge; } },
			pidAlive: () => true, redactSecrets: (message: string) => message,
			localize: (_key: string, message: string, detail: string) => message.replace('{0}', detail),
		};
		const js = ts.transpileModule(`class Host { get bridge() { return this._bridge?.closed ? undefined : this._bridge; } ${bodies.join('\n')} } globalThis.Host = Host;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
		vm.runInNewContext(js, context);
		const host = Object.assign(new context.Host(), {
			_bridge: bridge as typeof bridge | undefined, _generation: 1, _reused: false,
			_status: { state: 'running', bridge: 'connected' }, _child: { pid: 42 },
			_connection: { origin: lease.origin }, _leaseStore: { read: () => lease }, _opts: { instanceId: 'self', log() {} },
			_runDisposables: { add() {} }, _registerReverseHandler() {}, _appendLog() {},
			_setStatus(status: Host['_status']) { host._status = status; },
		});
		return { host, bridge, lease, hello, calls };
	}

	test('桥失联时核验当前 Host 身份并重连，仍进行两次任务检查', async () => {
		const f = fixture();
		f.host._bridge = undefined;
		await f.host._getActivityForUpdate(CancellationToken.None);
		await f.host._getActivityForUpdate(CancellationToken.None);
		assert.deepStrictEqual(f.calls, ['connect:3000', 'register:3000', 'activity:4000', 'activity:4000']);
		assert.strictEqual(f.host._status.bridge, 'connected');
	});

	test('任务查询暂时超时只重试一次；持续失败保留具体原因', async () => {
		const f = fixture();
		let attempts = 0;
		f.bridge.call = async () => { if (++attempts === 1) { throw new DshBridgeError(-2, 'bridge call timeout: host.activity'); } return idle; };
		assert.strictEqual(await f.host._getActivityForUpdate(CancellationToken.None), idle);
		assert.strictEqual(attempts, 2);
		attempts = 0;
		f.bridge.call = async () => { attempts++; throw new DshBridgeError(-2, 'bridge call timeout: host.activity'); };
		await assert.rejects(f.host._getActivityForUpdate(CancellationToken.None), /tasks-unavailable:.*bridge call timeout/);
		assert.strictEqual(attempts, 2);
	});

	test('共享 Host、租约 PID 错配、握手身份错配都不能授权安装', async () => {
		for (const reason of ['shared', 'lease', 'hello']) {
			const f = fixture();
			f.host._bridge = undefined;
			if (reason === 'shared') { f.host._reused = true; }
			if (reason === 'lease') { f.lease.pid++; }
			if (reason === 'hello') { f.hello.pid++; }
			await assert.rejects(f.host._getActivityForUpdate(CancellationToken.None), /tasks-unavailable|stop-failed/);
			assert.ok(!f.calls.some(call => call.startsWith('activity:')));
			if (reason === 'hello') { assert.ok(f.calls.includes('dispose')); }
		}
	});

	test('任务正在运行、结构无效、旧插件不支持接口均拒绝，不会无限重试', async () => {
		for (const result of [{ live: 1, sessions: [{ sessionId: 'active', kinds: ['turn'] }] }, undefined]) {
			const f = fixture();
			f.bridge.call = async () => result as IHostActivity;
			await assert.rejects(f.host._getActivityForUpdate(CancellationToken.None), /tasks-changed|tasks-unavailable/);
		}
		const f = fixture();
		let attempts = 0;
		f.bridge.call = async () => { attempts++; throw new DshBridgeError(-32601, 'unknown method: host.activity'); };
		await assert.rejects(f.host._getActivityForUpdate(CancellationToken.None), /tasks-unavailable:.*unknown method/);
		assert.strictEqual(attempts, 1);
	});

	test('任务查询晚到时取消或 Host 换代不能放行', async () => {
		for (const reason of ['cancel', 'generation']) {
			const f = fixture();
			const cancellation = new CancellationTokenSource();
			try {
				f.bridge.call = async () => { if (reason === 'cancel') { cancellation.cancel(); } else { f.host._generation++; } return idle; };
				await assert.rejects(f.host._getActivityForUpdate(cancellation.token), /stop-failed:.*取消/);
			} finally { cancellation.dispose(); }
		}
	});

	test('桥插件同步异常也有 RPC 回执，活动 provider 异常不能伪装空闲', async () => {
		const file = 'dsh-plugins/vssaros-bridge/lib/index.js';
		const pluginAst = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
		let branch: string | undefined;
		const findBranch = (node: ts.Node): void => {
			if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression) && node.expression.text === 'host.activity') { branch = node.statements.map(statement => statement.getText(pluginAst)).join('\n'); }
			ts.forEachChild(node, findBranch);
		};
		findBranch(pluginAst);
		assert.ok(branch);
		for (const failure of ['list', 'waterfall', 'invalid']) {
			const responses: Array<{ result?: IHostActivity; error?: { message: string } }> = [];
			vm.runInNewContext(`switch (req.method) { case 'host.activity': ${branch} }`, {
				req: { id: 7, method: 'host.activity' }, send: (response: typeof responses[number]) => responses.push(response), console: { warn() {} },
				ctx: {
					agents: { list: () => { if (failure === 'list') { throw new Error('agent service unavailable'); } return [{ id: 'active' }]; } },
					waterfall: () => { if (failure === 'waterfall') { throw new Error('provider unavailable'); } return Promise.resolve(null); },
				},
			});
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.strictEqual(responses.length, 1);
			if (failure === 'list') { assert.strictEqual(responses[0].error?.message, 'agent service unavailable'); }
			else { assert.throws(() => assertIdleForUpdate(responses[0].result), /tasks-changed/); }
		}
	});
});

suite('安装准备钩子失败阻断', () => {
	const registrations: Array<{ dispose(): void }> = [];
	teardown(() => { for (const item of registrations.splice(0)) { item.dispose(); } });

	test('串行执行，失败不运行后续钩子', async () => {
		const calls: string[] = [];
		registrations.push(registerBeforeUpdateInstallHook(async () => { calls.push('first'); await Promise.resolve(); calls.push('finished'); }));
		registrations.push(registerBeforeUpdateInstallHook(() => { throw new Error('tasks-changed'); }));
		registrations.push(registerBeforeUpdateInstallHook(() => { calls.push('must not run'); }));
		await assert.rejects(runBeforeUpdateInstallHooks(), /tasks-changed/);
		assert.deepStrictEqual(calls, ['first', 'finished']);
	});

	test('超时取消准备并拒绝安装，晚到活动结果不能继续停止 Host', async () => {
		let release: (() => void) | undefined;
		let stopped = false;
		let finished: Promise<void> | undefined;
		registrations.push(registerBeforeUpdateInstallHook(token => {
			finished = prepareDshHostForUpdate({
				hasHost: () => true, ownsHost: () => true,
				getActivity: async () => { await new Promise<void>(resolve => release = resolve); return { live: 0, sessions: [] }; },
				stopHost: async () => { stopped = true; }, hostStopped: () => true,
			}, token);
			return finished;
		}));
		await assert.rejects(runBeforeUpdateInstallHooks(undefined, 10), /timed out/);
		release?.();
		await assert.rejects(finished!, /取消/);
		assert.strictEqual(stopped, false);
	});
});
