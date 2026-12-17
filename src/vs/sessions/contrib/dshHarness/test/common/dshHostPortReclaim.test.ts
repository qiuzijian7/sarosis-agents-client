/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 「偏好端口被自己的残留 Host 占着时要回收，别人的进程不许动」的守卫（2026-11-02，P0）。
 *
 * 动机（两处实测代价，见 `dshHostPortManager.reclaimLoopbackPort` 的长注释）：
 *   ① dsh 把 `http://127.0.0.1:<port>` 写进每条 system 提示 ⇒ 端口一变，prompt 前缀缓存整段失效
 *      （真机：同一会话 6 次请求，302 行里 299 行逐字相同，唯一差异是端口 ⇒ 命中率 6.4% vs 98.6%）；
 *   ② 前端按 origin 缓存 ⇒ 端口变 ⇒ 每次冷启动重下/重解析 chunk
 *      （对比 `dsh-desktop`：固定 43129 优先，注释写明 "so Chromium can reuse the Harness frontend cache"）。
 *
 * 而 `resolveHostPort` 只在端口**空闲**时复用 ⇒ 上次 Host 没退干净（僵尸 / keepAlive 残留）就回落
 * `--port 0` ⇒ 实测四次启动拿到 4109 / 12637 / 53383 / 54980，稳定性等于没生效。
 *
 * 安全边界（本守卫重点）：**只回收命令行里含本次 dsh `bin.js` 的进程**，别人占端口一律不动。
 *
 * 运行：node src/vs/sessions/contrib/dshHarness/test/common/run-all-common-tests.mjs dshHostPortReclaim
 */

import assert from 'assert';
import fs from 'node:fs';
import path from 'node:path';

const PORT_MANAGER = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHostPortManager.ts';
const SUPERVISOR = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHostSupervisor.ts';

function read(rel: string): string {
	const abs = path.join(process.cwd(), rel);
	assert.ok(fs.existsSync(abs), 'source missing (cwd changed?): ' + abs);
	return fs.readFileSync(abs, 'utf8');
}

/** 只去整行 `//` 注释（源文件里可能有含 `/*` 的字符串，块注释正则会吞掉大段） */
function code(rel: string): string {
	return read(rel).split(/\r?\n/).filter(l => !/^\s*\/\//.test(l)).join('\n');
}

suite('偏好端口回收（只回收自己的残留 Host）', () => {

	test('1) 必须先判空闲、再取 owner + 命令行，且归属不匹配时**不许 kill**', () => {
		const src = code(PORT_MANAGER);
		const at = src.indexOf('export async function reclaimLoopbackPort(');
		assert.ok(at > 0, '缺少 reclaimLoopbackPort');
		const body = src.slice(at, at + 2600);
		assert.match(body, /if \(await isLoopbackPortFree\(port\)\) \{/, '必须先判空闲（空闲就不用回收）');
		assert.match(body, /if \(starting\.length === 0\) \{ return 'free'; \}/,
			'空闲且**没有正在启动的自家 Host**才允许直接 free（真机 EADDRINUSE 就是漏了这一步）');
		assert.match(body, /findLoopbackPortOwner\(port\)/, '必须取监听端口的 owner pid');
		assert.match(body, /processCommandLine\(owner\)/, '必须取 owner 的命令行做归属判断');
		// 归属判定：命令行必须含本次 dsh bin 路径；不匹配 ⇒ foreign（不动）
		assert.match(body, /norm\(cmd\)\.includes\(norm\(ownDshBinPath\)\)/, '必须按 dsh bin 路径判定"是不是我们自己的 Host"');
		const iForeign = body.indexOf("return 'foreign';");
		const iKill = body.indexOf('killTree(owner);');
		assert.ok(iForeign > 0 && iKill > iForeign,
			'归属不匹配必须先 return foreign —— 绝不能走到 killTree（杀无关进程是不可接受的副作用）');
	});

	test('2) 回收后要**轮询**等端口真正释放（不是杀完就当成功）', () => {
		const src = code(PORT_MANAGER);
		const at = src.indexOf('export async function reclaimLoopbackPort(');
		const body = src.slice(at, at + 2600);
		assert.match(body, /const deadline = Date\.now\(\) \+ \d+;/, '必须有截止时间（不能无限等）');
		assert.match(body, /while \(Date\.now\(\) < deadline\) \{/, '必须轮询等待端口释放');
		assert.match(body, /if \(await isLoopbackPortFree\(port\)\) \{\s*\n\s*return 'reclaimed';/, '只有真的空闲才返回 reclaimed');
	});

	test('3) supervisor：resolveHostPort 回落 0 时必须尝试回收偏好端口', () => {
		const src = code(SUPERVISOR);
		const iResolve = src.indexOf('let hostPort = await resolveHostPort(hostHome, dsh.bin);');
		const iReclaim = src.indexOf('await reclaimLoopbackPort(preferredPort, dsh.bin);');
		assert.ok(iResolve > 0, '找不到 resolveHostPort 调用（变量名/参数变了？）');
		assert.ok(iReclaim > iResolve, '必须在 resolveHostPort 判 0 之后尝试 reclaim');
		// 必须把 dsh.bin 传进去 —— 归属判定靠它，不能凭"端口上有进程"就杀
		assert.match(src, /await reclaimLoopbackPort\(preferredPort, dsh\.bin\);/, '必须把 dsh.bin 传进去做归属判定');
		assert.match(src, /端口会变，前端缓存与 prompt 前缀缓存可能失效/, '回落 0 时必须留下降级日志（否则现场看不出"为什么端口又变了"）');
	});

	test('4) 端口"此刻空闲"仍可能被自家 keepAlive Host 抢：必须按命令行识别竞争进程', () => {
		const src = code(PORT_MANAGER);
		const at = src.indexOf('export function findOwnHostsOnPort(');
		assert.ok(at > 0, '缺少 findOwnHostsOnPort（真机 2026-12-17：旧 Host 还没 listen，netstat 看不见它）');
		const body = src.slice(at, at + 1800);
		assert.match(body, /norm\(ownDshBinPath\)|bin = norm/, '必须按本次 dsh bin 路径判归属，绝不碰别人的进程');
		assert.match(body, /new RegExp\(`--port/, '必须按 --port <偏好端口> 构造判据（注释里出现 --port 不算）');
		assert.match(body, /declaresPort\.test\(line\)/, '必须把"声明同一端口"作为归属判据，不能只看有 node 进程');
		assert.match(body, /pid === process\.pid\) \{ continue; \}/, '不许把自己算成竞争 Host');

		const resolveAt = src.indexOf('export async function resolveHostPort(');
		const resolveBody = src.slice(resolveAt, resolveAt + 900);
		assert.match(resolveBody, /findOwnHostsOnPort\(preferred, ownDshBinPath\)/,
			'resolveHostPort 判空闲后必须再查竞争 Host，否则又会复用刚被声明的端口');
		assert.match(resolveBody, /return 0;/, '有竞争必须回落 0（交给 reclaim 回收后再复用）');
	});

	test('5) reclaim：端口空闲但有正在启动的自家 Host ⇒ 先回收，不能直接 free', () => {
		const src = code(PORT_MANAGER);
		const at = src.indexOf('export async function reclaimLoopbackPort(');
		const body = src.slice(at, at + 2600);
		assert.match(body, /findOwnHostsOnPort\(port, ownDshBinPath\)/, '空闲分支也必须查正在启动的自家 Host');
		assert.match(body, /for \(const pid of starting\) \{ killTree\(pid\); \}/,
			'有竞争必须回收它（端口此刻空闲 ≠ 安全）');
		const iFree = body.indexOf("return 'free';");
		const iKillStarting = body.indexOf('for (const pid of starting) { killTree(pid); }');
		assert.ok(iFree > 0 && iKillStarting > 0, 'free 分支与回收分支都要在');
	});

	test('6) supervisor 必须把 dsh.bin 传给 resolveHostPort', () => {
		const src = code(SUPERVISOR);
		assert.match(src, /resolveHostPort\(hostHome, dsh\.bin\)/,
			'不传 dsh.bin 就查不出哪些 node 是自家 Host（真机 EADDRINUSE 的修复入口）');
	});

	test('7) wmic 探测不出来 ⇒ 保守回落 --port 0，不许静默当成"没有竞争"', () => {
		const src = code(PORT_MANAGER);
		const at = src.indexOf('export function findOwnHostsOnPort(');
		const body = src.slice(at, at + 1800);
		assert.match(body, /if \(r\.error \|\| r\.status !== 0\) \{ return undefined; \}/,
			'wmic 不可用（ENOENT/EPERM/非 0）必须返回 undefined');
		const resolveAt = src.indexOf('export async function resolveHostPort(');
		const resolveBody = src.slice(resolveAt, resolveAt + 900);
		assert.match(resolveBody, /competing === undefined \|\| competing\.length > 0/,
			'探测失败也必须回落 0（宁可端口漂移，也不让 Host 撞 EADDRINUSE）');
		const reclaimAt = src.indexOf('export async function reclaimLoopbackPort(');
		const reclaimBody = src.slice(reclaimAt, reclaimAt + 2600);
		assert.match(reclaimBody, /if \(starting === undefined\) \{ return 'unknown'; \}/,
			'探测失败不许当成 free 直接复用偏好端口');
	});
});
