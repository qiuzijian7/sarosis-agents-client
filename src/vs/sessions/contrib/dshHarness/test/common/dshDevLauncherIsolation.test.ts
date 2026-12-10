/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 「开着打包版时 F5 必须能起 dev」的守卫（2026-10-30）。
 *
 * 真机症状：**打包版 exe 已启动**，在 IDE 里按 F5 ⇒ **app 起不来/卡住**，界面毫无变化。
 *
 * 日志（`~/.vssaros-dev/logs/app-exit.log`）：
 *
 *     2026-10-30 10:01:02.493  LAUNCH pid=28800 argv=(none)
 *     2026-10-30 10:01:03.983  SKIP a dev instance is already running (visible window present), attach to it
 *     2026-10-30 10:01:04.305  RAISE NOTFOUND
 *
 * 而那一刻 **dev 进程是 0 个**（`pid=28800` 已不存在）⇒ "已有实例"是**误判**。
 *
 * 根因（`scripts/start-dev-app.mjs` 的 `running()`）：
 *
 * ```js
 * // 旧：只按**进程名**数
 * tasklist /fi "IMAGENAME eq VsSaros.exe"
 * ```
 *
 * ⇒ **dev 的 exe 与安装版同名**（`.build\electron\VsSaros.exe` vs `D:\Program Files\VsSaros\VsSaros.exe`）
 * ⇒ 打包版那十几个进程被当成"dev 实例" ⇒ `if (running() > 0)` 命中 ⇒ SKIP
 * ⇒ `raiseExistingWindow()` 又找不到 dev 窗口（`RAISE NOTFOUND`）⇒ **F5 卡住、没有 app** ✗✗
 *
 * 修法：`running()` 改成按 **`ExecutablePath`（可执行文件路径）** 过滤，只数本仓库
 * `.build/electron/` 下的进程；**探测失败当 0**（宁可重复起一个，也不要永远 SKIP 把 F5 锁死）。
 *
 * 运行：node src/vs/sessions/contrib/dshHarness/test/common/run-all-common-tests.mjs dshDevLauncherIsolation
 */

import assert from 'assert';
import fs from 'node:fs';
import path from 'node:path';

const LAUNCHER = 'scripts/start-dev-app.mjs';

function read(rel: string): string {
	const abs = path.join(process.cwd(), rel);
	assert.ok(fs.existsSync(abs), 'source missing (cwd changed?): ' + abs);
	return fs.readFileSync(abs, 'utf8');
}

function stripComments(s: string): string {
	return s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
}

suite('打包版在跑时 F5 也要能起 dev', () => {

	test('1) running() 不许按进程名数（dev 与安装版同名 VsSaros.exe ⇒ 必然误判）', () => {
		const code = stripComments(read(LAUNCHER));
		const at = code.indexOf('const running = () => {');
		assert.ok(at > 0, '找不到 running()');
		const body = code.slice(at, at + 1600);

		// ⚠ 钉**调用**：不许再用 tasklist **按名字**数进程（注释里提它是可以的，stripComments 已去掉注释）
		//   ★ 2026-11-02：允许"按 PID 查存活"的兜底（`tasklist /FI "PID eq <pid>"`）——
		//   那是 `runningFromLock()` 用的，判据是 code.lock 里的 pid，**与进程名无关** ✓。
		assert.ok(!/spawnSync\('tasklist',\s*\['\/fi',\s*`?IMAGENAME/.test(body),
			'running() 不许用 tasklist 按名字数进程（打包版同名 ⇒ 会被当成 dev 实例 ⇒ F5 永远 SKIP ✗）');
		assert.ok(!/IMAGENAME eq/.test(body),
			'running() 不许再用 IMAGENAME 过滤（那是按名字，不是按路径）');

		// 必须按可执行路径过滤
		assert.match(body, /ExecutablePath/, 'running() 必须取 ExecutablePath（按路径区分 dev 与安装版）');
		assert.ok(body.split('\n').some(line => line.includes('$exe -match') && line.includes('.build') && line.includes('electron')),
			'按 CIM 返回的可执行路径匹配 .build/electron，不得仅按进程名计数');
	});

	test('2) 探测失败必须当 0（宁可重复起，也不许永远 SKIP）', () => {
		const code = stripComments(read(LAUNCHER));
		const at = code.indexOf('const running = () => {');
		const body = code.slice(at, at + 1600);
		assert.match(body, /catch \{\s*return 0;/s,
			'探测异常必须 return 0 —— 否则一次探测失败就会把 F5 永久挡住 ✗');
	});

	test('3) SKIP 分支的入口条件仍然只看 running()（不许再加"按名字"的旁路）', () => {
		const code = stripComments(read(LAUNCHER));
		assert.match(code, /if \(running\(\) > 0\) \{/,
			'SKIP 的入口必须只由 running() 决定（它现在按路径判，是正确判据）');
		// hasVisibleAppWindow 只在这个分支内使用 ⇒ 不会单独把 F5 挡住
		const iIf = code.indexOf('if (running() > 0) {');
		const iWin = code.indexOf('hasVisibleAppWindow()', iIf);
		assert.ok(iWin > iIf, 'hasVisibleAppWindow 必须在 `running() > 0` 分支内使用');
	});

	test('4) watch 计数只数真正的 watcher（不许把 npm/聚合层的进程树数成 N 个）', () => {
		const src = read(LAUNCHER);
		const at = src.indexOf('const countWatchProcs = () => {');
		assert.ok(at > 0, '找不到 countWatchProcs');
		const body = src.slice(at, at + 1400);
		// ⚠ 2026-11-02 真机：旧口径同时匹配 `watch-client-transpile` ⇒ 把 npm 包装层 /
		//   `npm-run-all2 -lp watch-client-transpile …` 聚合层全算进去 ⇒ 日志谎报"13 个"
		//   （实际只有 1 个 node watcher）⇒ 让人误以为多实例在互相清空 out/。
		assert.ok(!/'watch-client-transpile'/.test(body),
			'watch 计数不许匹配 `watch-client-transpile`（npm 包装层/聚合层命令行里都有它 ⇒ 会把整棵树数成 N 个）');
		assert.match(body, /like '\*transpile --watch\*'/, '只数真正的 watcher：`node build/next/index.ts transpile --watch`');
	});

	test('5) 调试端口被占用时只做一次批量查询，且探测失败不触发清理', () => {
		const code = stripComments(read(LAUNCHER));
		const probe = code.slice(code.indexOf('const probePinnedPortOwners'), code.indexOf('const ensurePinnedPorts'));
		const fn = probe.slice(0, probe.indexOf('\n};'));
		assert.strictEqual((fn.match(/powerShellSafe\(/g) ?? []).length, 1);
		assert.match(fn, /Get-NetTCPConnection -LocalPort \$\{blockedPorts\.join/);
		const ensure = code.slice(code.indexOf('const ensurePinnedPorts'), code.indexOf('const resolveRandomDebugPort'));
		assert.match(ensure, /const owners = probePinnedPortOwners\(blockedPorts\)/);
		assert.match(ensure, /const ghostOnly = owners !== undefined && !dd && !di;/);
		assert.match(ensure, /await waitFreePair\(d, i, waitMs\)/);
	});

	suite('Windows pinned debug port owner probe', () => {
		function probe(stdout: string, blockedPorts: number[], states: Record<number, string>, status = 0, fallback = '9444 7\nPORT-OWNERS-DONE') {
			const code = read(LAUNCHER);
			const start = code.indexOf('const probePinnedPortOwners =');
			const end = code.indexOf('const portsOverridden =', start);
			let fallbackCalls = 0;
			const evaluate = new Function('blockedPorts', 'spawnSync', 'process', 'powerShellSafe', `${code.slice(start, end)}\nreturn probePinnedPortOwners(blockedPorts);`);
			const result: Map<number, number> | undefined = evaluate(blockedPorts, () => ({ stdout, status }), {
				kill: (pid: number) => {
					if (states[pid]) {
						throw Object.assign(new Error('process probe'), { code: states[pid] });
					}
				},
			}, () => { fallbackCalls++; return fallback; });
			return { owners: result && [...result.values()], fallbackCalls };
		}

		const header = '  Proto  Local Address          Foreign Address        State           PID';
		const dead = '  TCP    127.0.0.1:9444         0.0.0.0:0              LISTENING       81';
		const live = '  TCP    [::]:6003              [::]:0                  LISTENING       82';

		test('dead owner on the blocked port is confirmed without PowerShell', () => {
			const actual = probe([header, dead, '  TCP  127.0.0.1:9444  127.0.0.1:1234  TIME_WAIT  0'].join('\r\n'), [9444], { 81: 'ESRCH' });
			assert.deepStrictEqual(actual, { owners: [], fallbackCalls: 0 });
		});

		test('keeps live or access-denied owners, including IPv6 and another row for the same port', () => {
			const alternate = '  TCP  0.0.0.0:9444  0.0.0.0:0  LISTENING  83';
			const actual = probe([header, dead, live, alternate].join('\n'), [9444, 6003], { 81: 'ESRCH', 83: 'EPERM' });
			assert.deepStrictEqual(actual, { owners: [83, 82], fallbackCalls: 0 });
		});

		test('missing or unrecognized rows and failed commands fall back instead of assuming an orphan', () => {
			for (const [output, status] of [[header, 0], [[header, dead.replace('LISTENING', 'LOCALIZED')].join('\n'), 0], [[header, dead].join('\n'), 1]] as const) {
				assert.deepStrictEqual(probe(output, [9444], { 81: 'ESRCH' }, status), { owners: [7], fallbackCalls: 1 });
			}
		});

		test('failed fallback cannot authorize cleanup; access-denied owner stays protected', () => {
			assert.deepStrictEqual(probe(header, [9444], {}, 1, ''), { owners: undefined, fallbackCalls: 1 });
			assert.deepStrictEqual(probe(header, [9444], {}, 1, 'PORT-OWNERS-DONE'), { owners: undefined, fallbackCalls: 1 });
			assert.deepStrictEqual(probe(header, [9444], { 7: 'EPERM' }, 1), { owners: [7], fallbackCalls: 1 });
		});
	});
});
