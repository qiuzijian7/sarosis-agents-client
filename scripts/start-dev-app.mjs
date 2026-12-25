// ============================================================================
// Start the dev app and record how it dies (exit code + signal).
//
// Why Node instead of PowerShell (2026-10-24): the PowerShell recorder kept
// writing `EXIT code=(unknown)` because $proc.ExitCode was unreadable whenever
// the process was terminated by someone else / crashed hard -- exactly the
// cases we need to tell apart. Node's 'exit' event always gives (code, signal):
//
//   code=null signal=SIGTERM/SIGKILL  => killed externally (taskkill /F = code 1,
//                                        Stop-Process = code -1/signal null)
//   code=0xC000001D (3221225501)      => V8/Chromium ImmediateCrash
//   code=0xE06D7363 (3765269347)      => unhandled C++ exception
//   code=0                            => the app quit itself (window close etc.)
//
// Everything lands in ~/.vssaros/logs/app-exit.log, and the child's
// stdout/stderr go to app-stdout-<ts>.log / app-stderr-<ts>.log (the only
// place a native crash stack can appear, since WER is disabled on this box).
// ============================================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
/**
 * ★★ 2026-10-30（用户要求："开发版的 exe 改名叫 **VsSaros Dev.exe** 与打包版区分开"）。
 *
 * 为什么必须区分（今天一整天都栽在这上面）：
 *   · dev 与安装版的 exe **同名** `VsSaros.exe` ⇒ 启动器按进程名数会把**安装版那十几个进程**
 *     当成"dev 实例" ⇒ SKIP ⇒ F5 卡住（真机日志：`SKIP a dev instance is already running
 *     (visible window present)` + `RAISE NOTFOUND`，而那一刻 dev 进程是 **0** 个）；
 *   · 反过来，任何"按名字找窗口 / 杀进程 / 装安装包检测"的脚本都会误伤另一边。
 *
 * ⇒ dev 用**独立的 exe 名**：`.build/electron/VsSaros Dev.exe`。
 *   Electron 是按 **exe 同级目录**找 `resources/` 的 ⇒ 复制一份改名即可运行
 *   （实测 `VsSaros Dev.exe --version` 输出 `v39.8.8` ✓，201MB 复制 49ms ✓）。
 *   这样进程名、窗口、`Get-Process` 判定天然分开，不用再靠路径猜。
 *
 * ⚠ 旧名保留兼容：`.build/electron/` 里可能还躺着 `VsSaros.exe`（没重新编译 / 从旧分支切回来），
 *   它是**复制源**，不是启动目标。
 */
const DEV_EXE_NAME = 'VsSaros Dev.exe';
/** 源 exe 候选（按新→旧）：只用来**复制出** dev 专用 exe。 */
const SOURCE_EXE_NAMES = ['VsSaros.exe', 'Saroasis harness.exe'];
/** dev 实例的进程名（`Get-Process` / `has-visible-window.ps1` 用它）。 */
const PROC_NAMES = [DEV_EXE_NAME.replace(/\.exe$/i, '')];

/**
 * 确保 `.build/electron/VsSaros Dev.exe` 存在且**不比源 exe 旧**（源 exe 每次编译都会更新）。
 *
 * ⚠ 刻意**不改 `product.json` 的 `nameShort`**：那份是 dev 与打包版共用的，改了会连带安装版
 *   （安装器 `[Files]`、快捷方式、`AppMutex` 全都按它来）⇒ 只在这里复制一份最安全 ✓。
 * ⚠ 复制失败时**回落源 exe**（宁可名字不区分，也要让 F5 能起）✓。
 */
const ensureDevExe = () => {
	const dir = path.join(REPO, '.build', 'electron');
	const dst = path.join(dir, DEV_EXE_NAME);
	const src = SOURCE_EXE_NAMES.map(n => path.join(dir, n)).find(p => fs.existsSync(p));
	if (!src) {
		return dst;   // 源都没有 ⇒ 交给下面的 `ABORT exe not found` 报（信息更准确）
	}
	try {
		const upToDate = fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(src).mtimeMs;
		if (!upToDate) {
			fs.copyFileSync(src, dst);
		}
		return dst;
	} catch (e) {
		console.warn(`[start-dev-app] 复制 ${DEV_EXE_NAME} 失败（改用 ${path.basename(src)} 启动）：${String((e && e.message) || e)}`);
		return src;
	}
};
const EXE = ensureDevExe();
/** 当前真正在用的 exe 文件名（taskkill / 提示文案用它）。 */
const EXE_NAME = path.basename(EXE);
/** 进程名（不带 `.exe`）：`Get-Process` / `has-visible-window.ps1` 用它（见文件上方的 PROC_NAMES）。 */
/**
 * user-data-dir（`DevToolsActivePort` 也在这里，用来查真实调试端口）。
 *
 * ★★ 2026-10-28（最终形态）：**开发版与稳定版各用一套 userData** —— 这是"两个实例能同时开着"的
 *   **唯一**机制（Electron 的单实例锁绑在 userData 上，共用一份就必然互相踢掉）。
 *
 *   演化过程：曾把 dev 也指到 `~/.vssaros` 求"一份 profile"，但代价是不能同时跑、dev 升上去的
 *   插件让打包版新包装不进来、脏数据互串 ⇒ 现在回到业界标准（VS Code 自己就是 `code` /
 *   `code-insiders` / `code-oss-dev` 三份目录，结构相同、互不干扰）：
 *
 *     ~/.vssaros/       ← 稳定版（打包 exe）：dsh-home/ 在里面
 *     ~/.vssaros-dev/   ← 开发版（本启动器）
 *
 *   两者结构完全一致 ⇒ `dshHarnessChannel` 的 DSH_HOME 只需一条规则 `<userData>/dsh-home` ✓。
 */
const USER_DATA_DIR = path.join(os.homedir(), '.vssaros-dev');
const LOG_DIR = path.join(os.homedir(), '.vssaros-dev', 'logs');
const EXIT_LOG = path.join(LOG_DIR, 'app-exit.log');
fs.mkdirSync(LOG_DIR, { recursive: true });

// ★ 2026-12-01：preLaunchTask 已不再经过 start-dev-app.cmd（直接 node 启动）。
//   「任务到底有没有被调用」的唯一判据必须写在本文件最前面，否则 F5 又变成无痕失败。
try {
	fs.appendFileSync(
		path.join(LOG_DIR, 'launcher-invoked.log'),
		`[${new Date().toLocaleString('sv-SE')}] start-dev-app.mjs invoked  pid=${process.pid}\n`,
		'utf8',
	);
} catch { /* ignore */ }

const note = (line) => {
	const stamp = new Date().toLocaleString('sv-SE').replace(' ', ' ') + '.' + String(Date.now() % 1000).padStart(3, '0');
	try { fs.appendFileSync(EXIT_LOG, `${stamp}  ${line}\n`, 'utf8'); } catch { /* ignore */ }
};

/**
 * ★ 2026-12-01：干净的子进程环境必须 **删除** NODE_OPTIONS / ELECTRON_RUN_AS_NODE，
 *   不要写成 `NODE_OPTIONS: '', ELECTRON_RUN_AS_NODE: ''`（空串）。
 *
 *   · Electron 判定 `ELECTRON_RUN_AS_NODE` 只看**存在性**不看值：实测 `ELECTRON_RUN_AS_NODE=''`
 *     时 `exe --version` 会输出 `v22.22.1`（纯 Node 模式），delete 后同样命令正常启动 app；
 *     某些参数组合下空串还会让 out/main.js 的 `import ... from "electron"` 失败秒退。
 *   · 工具终端注入的 `NODE_OPTIONS=--require=...` shim 会污染所有 node 子进程。
 *   ⇒ 用 delete 把两个键彻底移除，是唯一在所有组合下都稳定启动的写法（本轮 6 组对照全通过）。
 *   ⚠ 注意：`code=5` 秒退另有一因 —— 用工具终端**短命父进程**模拟时，命令返回会清理进程树，
 *     把刚 spawn 的 Electron 一起结束；真实 F5 的父进程是常驻 IDE，不会发生（已用常驻
 *     父进程验证：READY + 可见窗口 + 父进程退出后 app 仍独立存活）。
 */
const cleanEnv = (extra = {}) => {
	const env = { ...process.env, ...extra };
	delete env.NODE_OPTIONS;
	delete env.ELECTRON_RUN_AS_NODE;
	return env;
};

// 第一行必须在**任何探测之前**写下：只要 F5 触发了 preLaunchTask，这里就一定有记录。
// 好处：以后"F5 没反应"能一眼区分——完全没有这行 ⇒ 任务没跑（IDE 侧问题）；
// 有这行却没有后续 ⇒ 卡在某一步（配下面的看门狗定位）。
note(`LAUNCH pid=${process.pid} argv=${process.argv.slice(2).join(' ').slice(0, 160) || '(none)'}`);

// 看门狗：30s 还没走到 START ⇒ 说明卡在端口探测/进程查询/编译上，把已知状态写出来。
const STAGE = { stage: 'init' };
const setStage = (s) => { STAGE.stage = s; };
const bootWatchdog = setTimeout(() => {
	note(`WATCHDOG 启动器 30s 仍停在 stage=${STAGE.stage} ⇒ 这一步卡住了（端口幽灵 / PowerShell 查询 / 编译）`);
	note(`WATCHDOG 现场：node=${process.version} pid=${process.pid}`);
}, 30000);
bootWatchdog.unref?.();

/** 跑一条 PowerShell 表达式并取 stdout（失败返回空串，绝不抛）。 */
const powerShellSafe = (expr) => {
	const r = spawnSync('powershell', ['-NoProfile', '-Command', expr], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
	return String(r.stdout || '');
};

const portFree = (port) => new Promise((resolve) => {
	// ⚠ 必须带超时：幽灵端口上 `listen` 可能既不报 error 也不报 listening ⇒ Promise 永不
	//   settle ⇒ 启动器**在写第一条日志之前挂住** ⇒ 用户看到的就是「F5 毫无反应」，
	//   连 app-exit.log 都没有一行（2026-10-25 实测：多个 node 进程卡死在这里）✗
	let settled = false;
	const done = (v) => { if (!settled) { settled = true; resolve(v); } };
	const timer = setTimeout(() => { try { srv.close(); } catch { /* ignore */ } done(false); }, 1500);
	timer.unref?.();
	const srv = net.createServer();
	srv.once('error', () => { clearTimeout(timer); done(false); });
	srv.once('listening', () => { clearTimeout(timer); srv.close(() => done(true)); });
	try { srv.listen(port, '127.0.0.1'); } catch { clearTimeout(timer); done(false); }
});

const running = () => {
	// ★★ 2026-10-30（真机：**开着打包版 exe 时 F5 起不来 app**，日志是
	//   `SKIP a dev instance is already running (visible window present)` +
	//   `RAISE NOTFOUND`，而那时 **dev 进程是 0 个**）：
	//   原来只按**进程名**数（`tasklist /fi "IMAGENAME eq VsSaros.exe"`）
	//   ⇒ 而 **dev 的 exe 与安装版同名**（`.build\electron\VsSaros.exe` vs
	//     `D:\Program Files\VsSaros\VsSaros.exe`）
	//   ⇒ **打包版那十几个进程被当成"dev 实例"** ⇒ 下面 `if (running() > 0)` 全命中
	//   ⇒ SKIP ⇒ `raiseExistingWindow()` 又找不到 dev 窗口（RAISE NOTFOUND）
	//   ⇒ 用户看到的就是"F5 卡住/没有 app" ✗✗
	//   ⇒ 改成按**可执行文件路径**过滤：只数本仓库 `.build/electron/` 下的进程 ✓
	//   ⚠ 路径读不到时**当 0**（宁可重复起一个，也不要永远 SKIP 把 F5 锁死）。
	// ★★ 2026-12-01：不再依赖 wmic（安全软件/沙箱会直接拦掉 wmic.exe ⇒ running() 恒 0，
	//   明明有无窗口的旧 dev 实例却判定"没在跑" ⇒ 新实例单实例 handoff 秒退，F5 又没反应 ✗）。
	//   与 has-visible-window.ps1 同一口径：名字只是候选，必须再认 `.build\electron\` 路径
	//   或 `--user-data-dir=...\.vssaros-dev` 命令行，才不会把安装版 `VsSaros.exe` 算进来。
	try {
		const ps = [
			"$want = @('VsSaros Dev.exe','VsSaros.exe','Saroasis harness.exe')",
			'$n = 0',
			'Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {',
			'  $name = [string]$_.Name',
			'  if ($want -notcontains $name) { return }',
			'  $exe = [string]$_.ExecutablePath',
			'  $cmd = [string]$_.CommandLine',
			"  if ($exe -match '(?i)[\\\\/]\\.build[\\\\/]electron[\\\\/]') { $n++; return }",
			"  if ($cmd -match '(?i)--user-data-dir\\s*=?\\s*\"?[^\"\\s]*\\.vssaros-dev') { $n++ }",
			'}',
			'$n',
		].join('\n');
		const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
		const m = String(r.stdout || '').trim().match(/\d+/);
		return m ? Number(m[0]) : runningFromLock();
	} catch {
		// ⚠ 这里绝不 throw：判不出来时按"没在跑"处理，宁可多起一个也不要把 F5 锁死。
		return runningFromLock();
	}

	/**
	 * `wmic` 不可用时的兜底：`~/.vssaros-dev/code.lock` 里的 pid 还活着 ⇒ 有 dev 实例在跑。
	 *
	 * 判据取自 VS Code 自己的单实例锁（`mainLockfile`）—— 它就是 dev 实例的"在场证明"；
	 * 只认 pid 存活，不看进程名 ⇒ 改名 / 换路径都不影响 ✓。
	 */
	function runningFromLock() {
		try {
		const f = join(USER_DATA_DIR, 'code.lock');
		if (!fs.existsSync(f)) {
			return 0;
		}
		const pid = Number((fs.readFileSync(f, 'utf8').match(/\d+/) || [0])[0]);
		if (!pid) {
			return 0;
		}
		const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
		return new RegExp(`\\b${pid}\\b`).test(String(r.stdout || '')) ? 1 : 0;
	} catch {
		return 0; // 还是判不出来 ⇒ 当作"没在跑"（宁可多起一个，也不许把 F5 挡死）
	}
	};
};

if (!fs.existsSync(EXE)) {
	note('ABORT exe not found (run: npm run transpile-client)');
	process.exit(1);
}
// 已经在跑时不能无脑 SKIP：真机 2026-10-24 15:29 出现过"进程活着、窗口全隐藏"
// （桌面窗口已销毁 + IDE 主窗口被 desktop 模式藏着 ⇒ 屏幕上什么都没有），
// 此时 F5 连续三次都被 SKIP 掉 ⇒ 用户看到的就是「F5 卡住、没有 app」✗。
// ⇒ 先探一下**这本实例还有没有桌面窗口**（读 DevToolsActivePort 找真实端口，CDP 里看有没有
//   VsSaros — Desktop 页面）：没有就明确告知，并允许 `DSH_DEV_FORCE_RESTART=1` 直接换掉它。
// 「屏幕上到底有没有它的窗口」用 Win32 枚举（scripts/has-visible-window.ps1）判定。
// 不用 CDP：DevToolsActivePort 可能过期 ⇒ 连错端口误判；aux 桌面窗口也没有 MainWindowHandle。
/**
 * 把已经在跑的实例的窗口提到最前（2026-10-26）。
 *
 * ★ 为什么必须有这一步：F5 走到 SKIP 分支时**不会**起新实例，屏幕上也不会有任何变化；
 *   而那扇已存在的窗口常常被别的（最大化的）应用窗口盖住 ⇒ 用户看到的就是"按了 F5 毫无反应"
 *   （本次报障：实例在跑、桌面窗口可见，但被 CodeBuddy 最大化的窗口完全盖住 ✗）。
 *   ⇒ SKIP 时把它的窗口提上来，让"F5 ⇒ 看到 app"这件事在两种分支下都成立 ✓。
 */
const raiseExistingWindow = () => {
	const ps1 = path.join(HERE, 'raise-dev-window.ps1');
	const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
	return String(r.stdout || '').trim().split(/\r?\n/).pop() || `NO-OUTPUT(${r.status})`;
};

const hasVisibleAppWindow = () => {
	const ps1 = path.join(HERE, 'has-visible-window.ps1');
	const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
	const n = Number(String(r.stdout || '').trim().split(/\r?\n/).pop());
	return Number.isFinite(n) && n > 0;
};

if (running() > 0) {
	// 宽限期：刚启动 90 秒内**本来就没有**桌面窗口（Host 冷启动 + 页面装配要 10~40s），
	// 这时候做"有没有桌面窗口"的判定会把正常启动误报成僵尸（2026-10-24 实测：起后 4 秒
	// 再按 F5 就打印了 SKIP-ZOMBIE）✗ ⇒ 先看最早那个实例活了多久。
	// 让 PowerShell 直接算"最早那个实例活了多久"（自己做 FILETIME 换算容易被格式坑到）
	const procFilter = PROC_NAMES.map(n => `$_.ProcessName -eq '${n}'`).join(' -or ');
	const ageExpr = [
		'$p = Get-Process -ErrorAction SilentlyContinue | Where-Object { ' + procFilter + ' } | Sort-Object StartTime | Select-Object -First 1;',
		'if ($p) { [int]((Get-Date) - $p.StartTime).TotalSeconds }',
	].join(' ');
	const ageRaw = String(powerShellSafe(ageExpr)).trim();
	const ageSec = /^\d+$/.test(ageRaw) ? Number(ageRaw) : -1;
	if (ageSec >= 0 && ageSec < 90) {
		note(`SKIP a dev instance is still starting (age=${ageSec}s < 90s grace), attach to it`);
		note(`RAISE ${raiseExistingWindow()}`);
		process.exit(0);
	}
	if (hasVisibleAppWindow()) {
		note('SKIP a dev instance is already running (visible window present), attach to it');
		// ★ 2026-10-26：SKIP 也必须让用户**看到**那个已存在的窗口（否则"F5 没反应" ✗）。
		//   顺带提示"主进程代码比这个实例新"——这类改动只在重启后生效，用户往往不知道 ✗。
		note(`RAISE ${raiseExistingWindow()}`);
		process.exit(0);
	}
	// ★★ 2026-10-24（用户报「F5 无法启动」）：这里原来只**提示**、不动手，于是 F5 每次都被挡
	//   回去 —— 旧实例进程活着但桌面窗口已销毁 ⇒ 屏幕上什么都没有，新实例又不许起 ⇒ 看起来
	//   "F5 完全失效"。僵尸实例本来就没有可用界面，直接换掉没有任何损失 ⇒ **自动清理后重开**。
	//   想保留现场排查时设 `DSH_DEV_KEEP_ZOMBIE=1`。
	note('SKIP-ZOMBIE 实例在跑但**没有桌面窗口**（窗口已销毁、IDE 主窗口仍被隐藏）⇒ 屏幕上看不到 app');
	if (process.env.DSH_DEV_KEEP_ZOMBIE === '1') {
		note(`        已设 DSH_DEV_KEEP_ZOMBIE=1 ⇒ 保留僵尸实例不处理（手动结束 ${EXE_NAME} 后 F5）`);
		process.exit(0);
	}
	note('        AUTO-RESTART 结束僵尸实例后重开（DSH_DEV_KEEP_ZOMBIE=1 可关）');
	// 新旧名都杀：过渡期可能残留旧名实例（只杀新名 ⇒ 旧实例继续占着 userData 锁 ✗）
	// 只杀 **dev 专用名**：绝不 taskkill `VsSaros.exe`（那是安装版的名字，会把用户正在用的打包版杀掉 ✗）
	for (const name of [DEV_EXE_NAME]) {
		spawnSync('taskkill', ['/F', '/IM', name], { windowsHide: true });
	}
	await new Promise((r) => setTimeout(r, 4000));
}

// ── 端口：**钉死**，不再自动漂移（2026-10-24 修「F5 起了但没 attach」）──────────────
// 病根：`.vscode/launch.json` 的 attach 配置写死 `port: 9799`，而这里原来会在 9799 被
// 幽灵 socket 占住时自动换 9899/9999… ⇒ 应用在 9899 启动、调试器去连 9799 ⇒ 45s 超时，
// 表现就是"程序启动了但没 attach"（日志里 `PORTS ... debug=9899` 就是这一刻）。
// 现在：只认 9799/5888；被占就**等它释放**（幽灵通常几十秒内消失），等不到就明确失败，
// 绝不偷偷换端口 —— 宁可 F5 报错，也不要"看起来起来了其实没调试"。
// 需要换端口时显式覆盖，并同步改 launch.json：
//   $env:DSH_DEV_PORTS='9899:5890'
const PORTS_ENV = (process.env.DSH_DEV_PORTS ?? '').trim();
/**
 * ★★ 2026-12-01（F5「app 起来了但没 attach」的根因）：默认端口的真源必须是 **launch.json**。
 *
 *   VS Code 在跑 preLaunchTask **之前**就 resolve 了 debug 配置（含 port），所以启动器在任务里
 *   改写 launch.json 只对**下一次** F5 生效；本次 attach 仍连按 F5 那一刻读到的旧端口。
 *   历史现场：launch.json 停在 9444/6003，启动器却从候选里挑了 9222/5999 ⇒ 必连错。
 *   ⇒ 启动器默认直接用 launch.json 里写的那一对，两边静态一致，attach 才不会连错。
 *   launch.json 是 JSONC（带注释 / 尾逗号），不能 JSON.parse ⇒ 与 syncLaunchJsonPorts 同口径按 marker 取。
 */
const readLaunchJsonPorts = () => {
	try {
		const text = fs.readFileSync(path.join(REPO, '.vscode', 'launch.json'), 'utf8');
		const portAfter = (marker) => {
			const at = text.indexOf(marker);
			if (at < 0) { return 0; }
			const m = /"port"\s*:\s*(\d+)/.exec(text.slice(at, at + 4000));
			return m ? Number(m[1]) : 0;
		};
		const d = portAfter('Launch & Attach Dev');
		const i = portAfter('Attach to Main Process');
		return d > 0 && i > 0 ? [d, i] : null;
	} catch { return null; }
};
const LAUNCH_PAIR = readLaunchJsonPorts();
let debugPort = LAUNCH_PAIR ? LAUNCH_PAIR[0] : 9799;
let inspectPort = LAUNCH_PAIR ? LAUNCH_PAIR[1] : 5888;
if (LAUNCH_PAIR) {
	note(`PORTS 默认取 launch.json ⇒ debug=${debugPort} inspect=${inspectPort}（attach 与启动器静态一致）`);
}
if (/^\d+:\d+$/.test(PORTS_ENV)) {
	const [d, i] = PORTS_ENV.split(':').map(Number);
	debugPort = d; inspectPort = i;
	note(`PORTS override by DSH_DEV_PORTS ⇒ debug=${debugPort} inspect=${inspectPort} (launch.json must match)`);
}

const probePinnedPortOwners = (blockedPorts) => {
	const listeners = new Map(blockedPorts.map(port => [port, []]));
	const findLiveOwners = () => {
		const owners = new Map();
		for (const [port, pids] of listeners) {
			if (!pids.length || pids.some(pid => !Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fff_ffff)) { return undefined; }
			for (const pid of pids) {
				try {
					process.kill(pid, 0); // Existence check; no signal is sent.
				} catch (error) {
					if (error.code === 'ESRCH') { continue; }
					// EPERM and other uncertain results must protect the listener, not trigger cleanup.
				}
				owners.set(port, pid);
				break;
			}
		}
		return owners;
	};
	// Fast path for Windows: no PowerShell/CIM startup on ordinary listener rows.
	// No row is not proof of a dead owner (e.g. localized output or a bind race).
	const result = spawnSync('netstat.exe', ['-ano'], { encoding: 'utf8', windowsHide: true, timeout: 1500 });
	if (result.status === 0 && !result.error) {
		for (const line of result.stdout.split(/\r?\n/)) {
			const row = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
			if (row) {
				listeners.get(Number(row[1]))?.push(Number(row[2]));
			}
		}
		const owners = findLiveOwners();
		if (owners !== undefined) { return owners; }
	}
	for (const pids of listeners.values()) { pids.length = 0; }

	const out = powerShellSafe([
		'if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) { exit 1 }',
		'$socketErrors = @()',
		`$listeners = @(Get-NetTCPConnection -LocalPort ${blockedPorts.join(',')} -State Listen -ErrorAction SilentlyContinue -ErrorVariable socketErrors)`,
		"if ($socketErrors | Where-Object { $_.CategoryInfo.Category -ne 'ObjectNotFound' }) { exit 1 }",
		'foreach ($listener in $listeners) {',
		'  "{0} {1}" -f $listener.LocalPort, $listener.OwningProcess',
		'}',
		"'PORT-OWNERS-DONE'",
	].join('\n'));
	const lines = out.trim().split(/\r?\n/);
	if (lines.pop() !== 'PORT-OWNERS-DONE') { return undefined; }
	for (const line of lines) {
		const owner = /^(\d+) (\d+)$/.exec(line);
		if (!owner) { return undefined; }
		listeners.get(Number(owner[1]))?.push(Number(owner[2]));
	}
	return findLiveOwners();
};

// ── 端口：**绝对恒定，绝不漂移**（2026-12-01 真机复现后重写）──────────────────────
// 病根：VS Code 在跑 preLaunchTask **之前**就 resolve 了 debug 配置（含 port）。启动器若在
//   任务里换端口、或改写 launch.json 的 port，都只对**下一次** F5 生效；本次 attach 仍连
//   按 F5 那一刻读到的旧端口 ⇒ 90s 干等，用户看到的就是「按了完全没反应」✗。
//   真机 19:33 现场：dev app 19:23 退出后，dsh Host 孤儿继承 listening socket ⇒ 9444 变
//   幽灵（owner PID 35236 已死、端口仍 LISTEN、bind 报 EADDRINUSE）；旧逻辑漂到 9222/5999
//   并改写 launch.json ⇒ 本次 F5 必然连错（app 在 9222，调试器连 9444）。
// ⇒ 只认 launch.json 写的那一对。被幽灵占用就**清理继承 socket 的孤儿进程**再等释放；
//   实在释放不了就 ABORT（preLaunchTask 明确失败、IDE 弹窗），绝不静默换端口。
const portsOverridden = /^\d+:\d+$/.test(PORTS_ENV);

/**
 * 结束「父进程已死、却仍继承着 dev app listening socket」的 dsh-runtime 孤儿进程。
 * Windows 上只要子进程还持有 socket 句柄，端口就一直 LISTEN 且 OwningProcess 报的是已死的
 * 父 PID；只有结束这些进程才能释放端口（实测孤儿退出后 9444 立刻可 bind）。
 * 限定：命令行必须含 `.vssaros-dev`（dev 专用 userData，绝不会碰 IDE 侧 runtime），且父 PID
 * 已不存在，且此时 running()===0（没有活着的 dev 实例）⇒ 不会误杀任何在用实例。
 * 2026-12-25：进程名同时覆盖 `chrome.exe`（右栏 CDP 浏览器以 `.vssaros-dev\browser-profile`
 * 启动，实测其孤儿 50032 继承了已死父进程的 9444 listening socket ⇒ 只清 node.exe 会漏掉它，
 * 端口一直 LISTEN 导致 F5 报「9444/6003 仍被占用」ABORT）；三条安全限定完全不变。
 */
const releaseGhostSockets = () => {
	// 两轮：孤儿常是「父 dsh Host → 子 lark/CLI」两层，杀掉父后子才变成父已死的孤儿；
	// 单轮会漏掉第二层，socket 仍被它攥着。
	const ps = [
		'$total = 0',
		'1..2 | ForEach-Object {',
		'  $victims = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {',
		"    ($_.Name -eq 'node.exe' -or $_.Name -eq 'chrome.exe') -and $_.CommandLine -match '\\.vssaros-dev' -and $_.ParentProcessId -and",
		'    -not (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue)',
		'  })',
		'  $victims | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
		'  $total += $victims.Count',
		'  if ($victims.Count -gt 0) { Start-Sleep -Milliseconds 400 }',
		'}',
		'$total',
	].join('\n');
	const r = powerShellSafe(ps);
	const n = Number(String(r).trim().match(/\d+/)?.[0] ?? 0);
	note(`GHOSTCLEAN 结束 ${n} 个父进程已死的 dsh-runtime 孤儿 ⇒ 释放其继承的 listening socket`);
	return n;
};

const waitFreePair = async (d, i, ms) => {
	const t = Date.now();
	while (!(await portFree(d)) || !(await portFree(i))) {
		if (Date.now() - t > ms) { return false; }
		await new Promise((r) => setTimeout(r, 1000));
	}
	return true;
};

/** 占用默认端口时的统一处置：清理幽灵 → 等待 → 仍占用就 ABORT（绝不换端口）。 */
const ensurePinnedPorts = async (d, i) => {
	const ports = [...new Set([d, i])];
	const free = await Promise.all(ports.map(portFree));
	const blockedPorts = ports.filter((_port, index) => !free[index]);
	if (!blockedPorts.length) { return; }
	const owners = probePinnedPortOwners(blockedPorts);
	const dd = owners?.get(d), di = owners?.get(i);
	const ghostOnly = owners !== undefined && !dd && !di;
	const describe = (port, pid) => !blockedPorts.includes(port) ? 'FREE' : pid ? `pid ${pid}` : owners ? 'NO-LIVE-OWNER' : 'UNKNOWN';
	note(`PORTBUSY ${d}=${describe(d, dd)} ${i}=${describe(i, di)}${ghostOnly ? ' ⇒ 清理孤儿后等同一组端口' : ' ⇒ 等待释放'}`);
	if (ghostOnly) { releaseGhostSockets(); }
	const waitMs = ghostOnly ? 12000 : 20000;
	if (await waitFreePair(d, i, waitMs)) {
		note(`PORTFREE ${d}/${i} 已释放 ⇒ 仍用 launch.json 的端口，attach 不会连错`);
		return;
	}
	note(`ABORT launch.json 的端口 ${d}/${i} 仍被占用 ⇒ 不换端口（换了本次 F5 必然连错）；请结束占用者或重启后再按 F5`);
	process.exit(2);
};

if (!portsOverridden) {
	await ensurePinnedPorts(debugPort, inspectPort);
}

// ★★ 2026-12-01：**绝不在任务里改写 launch.json**。
//   VS Code 在跑 preLaunchTask **之前**就 resolve 了 debug 配置（含 port 和 name）；任务里改
//   文件只对**下一次** F5 生效，本次 attach 仍连旧端口 ⇒ 必然 90s 超时。真机 19:33 复现：
//   启动器把 9444 改成 9222/5999 后，本次 F5 的 attach 仍连 9444（幽灵），静默失败 ✗。
//   ⇒ 端口恒定取自 launch.json（readLaunchJsonPorts），启动器与 attach 天然一致；这里只
//   做**只读校验**，不一致就明确告警（不静默），绝不写文件、绝不改 name（改 name 会让
//   `debug.selectedconfigname` 失配 ⇒ F5 找不到选中配置，又变成「按了完全没反应」）。
/** 系统分配端口时（debugPort===0），从 DevToolsActivePort 读回真实端口。 */
const resolveRandomDebugPort = () => {
	try {
		const raw = String(fs.readFileSync(path.join(USER_DATA_DIR, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0].trim();
		const n = Number(raw);
		return Number.isFinite(n) && n > 0 ? n : 0;
	} catch { return 0; }
};

const syncLaunchJsonPorts = () => {
	try {
		const lj = path.join(REPO, '.vscode', 'launch.json');
		const text = fs.readFileSync(lj, 'utf8');
		const portAfter = (marker, src) => {
			const at = src.indexOf(marker);
			if (at < 0) { return 0; }
			const m = /"port"\s*:\s*(\d+)/.exec(src.slice(at, at + 4000));
			return m ? Number(m[1]) : 0;
		};
		const curD = portAfter('Launch & Attach Dev', text);
		const curR = portAfter('Attach to VS Code Renderer', text);
		const curI = portAfter('Attach to Main Process', text);
		if (curD === debugPort && curR === debugPort && curI === inspectPort) {
			note(`PORTS-OK launch.json 与启动器一致 debug=${debugPort} inspect=${inspectPort}（本次 F5 attach 不会连错）`);
		} else {
			note(`PORTS-WARN launch.json=${curD}/${curR}/${curI} 与启动器=${debugPort}/${inspectPort} 不一致 ⇒ 本次 F5 可能连错；请核对后重试（不要手动改 name）`);
		}
	} catch (e) {
		note(`PORTS-WARN 无法校验 launch.json: ${String(e && e.message).slice(0, 120)}`);
	}
};
note(`PORTS inspect=${inspectPort} debug=${debugPort}`);
setStage('ports');


// ── 保证「改完重启立刻生效」（2026-10-24）────────────────────────────────────────
// 两条独立的部署链，任一条没走完，重启后看到的就还是旧代码：
//   ① src/ → out/：页面与主进程读的是 out/，改了 src 不编译 = 白改；
//   ② dsh-plugins/<x> → profile/node_modules/@vssaros/<pkg>：宿主只读 profile 那份，
//      且页面 URL 的 ?rev 由入口的 (mtime,ctime,size) 决定、响应头是
//      `max-age=31536000, immutable` ⇒ 入口元数据不变时浏览器会一直吃旧 chunk。
// 这里在**启动前**把两件事做完，并把结论写进 app-exit.log，避免再靠猜。
const newestUnder = (root, re) => {
	let best = 0, name = '';
	(function walk(dir, depth) {
		if (depth > 12) { return; }
		let es;
		try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const e of es) {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') { walk(p, depth + 1); } continue; }
			if (!re.test(e.name)) { continue; }
			let st; try { st = fs.statSync(p); } catch { continue; }
			if (st.mtimeMs > best) { best = st.mtimeMs; name = path.relative(REPO, p); }
		}
	})(root, 0);
	return { t: best, name };
};

// ── 并发编译检测 + out/ 完整性预检（2026-10-25）──────────────────────────────────
// 现场：`npm run watch-client-transpile` 与启动器里的 `npm run transpile-client` **都会先
// `cleanDir(out/)`**。两者同时在跑 ⇒ out/ 被清空后只写回一两千个文件，应用起来 0.3 秒就
// `exit=1`（日志里几乎没线索），表现是"F5 起了又没了 / 完全没反应"✗。
// 这里做两道闸：
//   ① 检测到 watch 正在跑 ⇒ **跳过自己的编译**（别去跟它抢 out/），只做完整性检查；
//   ② 生成代码前先确认 out/ 真的完整（关键入口存在 + 文件数够）⇒ 不完整就明确 ABORT。
const countWatchProcs = () => {
	// ⚠ 必须排除**探测语句自身**：查询命令的命令行里也含 `watch-client-transpile` 这几个字，
	//   不加 `Get-CimInstance` 过滤会把自己（cmd + powershell 两个进程）也数进去
	//   ⇒ 曾经在 watch 已经全部结束时仍报"检测到 2 个"（2026-10-25 实测）✗
	// ★★ 2026-11-02（口径修正）：原来同时匹配 `watch-client-transpile`，**把整棵进程树数成 N 个**
	//   （npm 包装层 / `npm-run-all2 -lp watch-client-transpile …` 聚合层的命令行里都含这个词）
	//   ⇒ 真机日志出现"检测到 **13 个** transpile --watch 进程"，让人误以为有 13 个 watch 在互相清空 out/
	//   （实际只有 1 个，`Get-CimInstance` 按 `*transpile --watch*` 精确查就是 1）✗。
	//   ⇒ 只数**真正的 watcher**（`node build/next/index.ts transpile --watch`）。
	//   ⚠ 仍然排除探测语句自身（查询命令行里也含这个词）。
	const ps = "Get-CimInstance Win32_Process"
		+ " | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch 'Get-CimInstance'"
		+ " -and $_.CommandLine -like '*transpile --watch*' }"
		+ " | Measure-Object | Select-Object -ExpandProperty Count";
	const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
	const n = Number(String(r.stdout || '').trim());
	return Number.isFinite(n) ? n : 0;
};

const OUT_REQUIRED = [
	'out/main.js',
	'out/bootstrap-node.js',
	'out/vs/code/electron-main/main.js',
	'out/vs/sessions/sessions.desktop.main.js',
	'out/vs/workbench/workbench.desktop.main.js',
];
const countFiles = (root) => {
	let n = 0;
	(function walk(d) { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) { walk(p); } else { n++; } } })(root);
	return n;
};
// 正常 21800+；被并发清空时实测只剩 1300~2500。可用环境变量覆盖（便于自测这道闸）
const OUT_MIN_FILES = Number(process.env.DSH_DEV_OUT_MIN_FILES) > 0 ? Number(process.env.DSH_DEV_OUT_MIN_FILES) : 20000;

const watchCount = countWatchProcs();
const srcNewest = newestUnder(path.join(REPO, 'src'), /\.ts$/);
const outNewest = newestUnder(path.join(REPO, 'out'), /\.js$/);

// ★ 2026-10-26：SKIP 分支看不到这里（它在上面就 exit 了）⇒ 这条只对"真起了新实例"有效：
//   `out/` 比本次启动还新 ⇒ watch 刚在编译，本次跑的可能是半新不旧的产物 ⇒ 明确留痕。
if (outNewest.t > Date.now()) {
	note(`STALE out/ 比本次启动还新（${outNewest.name}）⇒ watch 正在改产物，看到的行为可能不一致`);
}

if (watchCount > 0) {
	note(`WATCH 检测到 ${watchCount} 个 transpile --watch 进程 ⇒ 跳过启动器自己的编译（避免互相清空 out/）`);
	if (srcNewest.t > outNewest.t) {
		note(`WATCH ⚠ src 比 out 新（${srcNewest.name}）⇒ 那份改动正由 watch 编译，本次启动可能不含它`);
	}
} else if (srcNewest.t > outNewest.t) {
	note(`TRANSPILE src is newer than out (${srcNewest.name}) ⇒ running transpile-client`);
	// package.json: transpile-client = `node build/next/index.ts transpile`。
	// 直接跑 node，绕开 npm.cmd/cmd.exe；env 用 cleanEnv 真正删掉 shim（不能设空串）。
	const r = spawnSync(process.execPath, [path.join(REPO, 'build', 'next', 'index.ts'), 'transpile'], {
		cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 600000,
		env: cleanEnv(),
	});
	const tail = String(r.stdout || '').split(/\r?\n/).filter((l) => /Done in|ERROR|Build failed/.test(l)).slice(-2).join(' | ');
	note(`TRANSPILE ${r.status === 0 ? 'ok' : 'FAILED status=' + r.status} ${tail.slice(0, 180)}`);
	if (r.status !== 0) {
		note('ABORT transpile failed ⇒ refusing to start with stale out/ (see app-exit.log tail)');
		process.exit(1);
	}
} else {
	note(`TRANSPILE skipped (out is newer: ${outNewest.name})`);
}

// ② 完整性闸：不完整就别起（否则会 0.3 秒 exit=1，且看不出原因）
{
	// out/ 里最能代表"资源已拷"的几个非 JS 文件 —— 缺了它们窗口根本加载不出来
	const OUT_RESOURCES = [
		'out/vs/sessions/electron-browser/sessions-dev.html',
		'out/vs/code/electron-browser/workbench/workbench-dev.html',
	];
	let missing = OUT_REQUIRED.filter((rel) => !fs.existsSync(path.join(REPO, rel)));
	let missingRes = OUT_RESOURCES.filter((rel) => !fs.existsSync(path.join(REPO, rel)));
	let files = countFiles(path.join(REPO, 'out'));

	// ★ 2026-10-25：JS 齐了、只缺资源 ⇒ 不是"正在编译"，而是 watch 的资源拷贝阶段失败了
	//   （`npm run watch` 启动时先 cleanDir(out/)，app 若正在跑、占着文件，copyAllNonTsFiles
	//   就会失败，watch 只打一行 "Initial build failed" 然后**永远不再补**）⇒ out/ 永久残缺，
	//   每次 F5 都 ABORT ⇒ 用户看到的就是「F5 没反应」。
	//   ⇒ 这里直接**增量补齐资源**（不清空 out/，与仍在运行的 watch 共存安全）。
	if (!missing.length && (missingRes.length || files < OUT_MIN_FILES)) {
		note(`OUT 资源缺失（文件数 ${files}${missingRes.length ? '；缺 ' + missingRes.map((r) => path.basename(r)).join(', ') : ''}）⇒ 增量补齐 src/ 非 TS 资源`);
		const r = spawnSync(process.execPath, [path.join(HERE, 'copy-src-resources.mjs')], {
			cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 300000,
		});
		const last = String(r.stdout || '').trim().split(/\r?\n/).pop() || '';
		note(`OUT ${last || 'copy-src-resources 无输出 status=' + r.status}`);
		missingRes = OUT_RESOURCES.filter((rel) => !fs.existsSync(path.join(REPO, rel)));
		files = countFiles(path.join(REPO, 'out'));
	}

	missing = OUT_REQUIRED.filter((rel) => !fs.existsSync(path.join(REPO, rel)));
	if (missing.length || missingRes.length || files < OUT_MIN_FILES) {
		const gone = [...missing, ...missingRes];
		note(`ABORT out/ 不完整（文件数 ${files} < ${OUT_MIN_FILES}${gone.length ? '；缺 ' + gone.join(', ') : ''}）`);
		note(watchCount > 0
			? '        原因：transpile --watch 正在重建 out/ ⇒ 等它跑完再按 F5（或结束 watch 进程后由本启动器编译）'
			: '        处理：npm run transpile-client（完整编译后再 F5）');
		process.exit(1);
	}
	note(`OUT ok (${files} 个文件，关键入口与资源齐全)`);
	setStage('out');
}

// ③ 逐文件闸：src 里每个 .ts 都要有对应的 out/*.js（2026-10-25）
//   现场：`builtinAgents.ts` 里被写进了未转义的反引号（模板字符串被截断）⇒ esbuild 对这**一个**
//   文件失败，watch/transpile 都只是跳过它 ⇒ out/ 少 1 个 js、其余全部正常 ⇒ 主进程 import 时
//   ERR_MODULE_NOT_FOUND，卡在"进程在、窗口无" —— 前两道闸都看不出来 ✗。
//   这里找出缺失的 js，逐个用 esbuild 转一次：转得过就补上；转不过就 ABORT 并给出**行列号**。
{
	const missingJs = [];
	(function walk(dir, rel) {
		let es;
		try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const e of es) {
			const r = rel ? rel + '/' + e.name : e.name;
			if (e.isDirectory()) { walk(path.join(dir, e.name), r); continue; }
			if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) { continue; }
			if (!fs.existsSync(path.join(REPO, 'out', r.replace(/\.ts$/, '.js')))) { missingJs.push(r); }
		}
	})(path.join(REPO, 'src'), '');

	if (missingJs.length) {
		note(`OUT 缺 ${missingJs.length} 个转译产物：${missingJs.slice(0, 3).join(', ')}${missingJs.length > 3 ? ' …' : ''}`);
		let esbuild = null;
		try {
			const { createRequire } = await import('node:module');
			esbuild = createRequire(path.join(REPO, 'package.json'))('esbuild');
		} catch { /* 没装 esbuild 就只能报告 */ }
		const broken = [];
		for (const rel of missingJs.slice(0, 50)) {
			const src = path.join(REPO, 'src', rel);
			if (!esbuild) { broken.push(`${rel}（esbuild 不可用，无法自检）`); continue; }
			try {
				// 与 build/next/index.ts 的 transformOptions 保持一致（DI 参数装饰器需要 experimentalDecorators）
				const res = await esbuild.transform(fs.readFileSync(src, 'utf8'), {
					loader: 'ts', format: 'esm', target: 'es2024', sourcemap: 'inline', sourcesContent: false, sourcefile: rel,
					tsconfigRaw: JSON.stringify({ compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } }),
				});
				const dst = path.join(REPO, 'out', rel.replace(/\.ts$/, '.js'));
				fs.mkdirSync(path.dirname(dst), { recursive: true });
				fs.writeFileSync(dst, res.code);
			} catch (e) {
				const er = (e && e.errors && e.errors[0]) || {};
				const loc = er.location ? `${er.location.line}:${er.location.column}` : '?';
				broken.push(`src/${rel}:${loc}  ${String(er.text || e).slice(0, 120)}`);
			}
		}
		if (broken.length) {
			for (const b of broken.slice(0, 5)) { note(`ABORT 源码无法转译 ⇒ ${b}`); }
			note('        处理：修掉上面的语法错误（常见：模板字符串里写了未转义的 ` 反引号），保存后再 F5');
			process.exit(1);
		}
		note(`OUT 已就地补转 ${missingJs.length} 个文件 ✓`);
	}
}

setStage('deploy');
const deploy = spawnSync(process.execPath, [path.join(HERE, 'dsh-plugin-deploy.mjs'), '--changed'], {
	cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 300000,
});
const deployLines = String(deploy.stdout || '').split(/\r?\n/).filter((l) => /^✓|⚠/.test(l.trim()));
if (deployLines.length) {
	deployLines.forEach((l) => note('PLUGIN ' + l.trim().replace(/^✓\s*/, '')));
} else {
	note('PLUGIN no changes (all dsh plugins in profile match repo)');
}

// ── 三方差值感知（repo / Dev profile / profile-seed）────────────────────────────
// M-4：改为后台子进程异步输出，不再在 F5 启动关键路径上同步全量扫描三棵插件树。
try {
	const driftChild = spawn(process.execPath, [path.join(HERE, 'dsh-plugin-deploy.mjs'), '--check-drift'], {
		cwd: REPO, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
	});
	const emitDrift = (chunk) => {
		for (const line of String(chunk).split(/\r?\n/)) {
			if (!line.trim()) { continue; }
			note('[dev-drift] ' + line);
			console.warn('[dev-drift] ' + line);
		}
	};
	driftChild.stdout?.on('data', emitDrift);
	driftChild.stderr?.on('data', emitDrift);
	driftChild.on('error', (e) => note('[dev-drift] 检查失败（不阻塞启动）：' + String((e && e.message) || e)));
} catch (e) {
	note('[dev-drift] 检查失败（不阻塞启动）：' + String((e && e.message) || e));
}

// ── spawn 前最后复查（2026-10-25）────────────────────────────────────────────────
// "选端口 → 编译 → 部署" 期间可能已经有别的实例起来了（连按两次 F5、或另一个会话刚启动）。
// 这时若照旧 spawn，第二个实例会 `Starting inspector on 127.0.0.1:5999 failed: address
// already in use` + `Cannot start http server for devtools` ⇒ 秒退 code=1，
// 日志上极易被误读成"崩了"。⇒ 这里复查实例与端口，能复用就复用。
// ★ 2026-12-01：**绝不重选端口**（IDE 早已 resolve 旧 port，换了本次 attach 必连错）。
//   被占用时只清理幽灵 + 等待；仍不释放就 ABORT，让 F5 明确失败而不是静默超时。
if (running() > 0) {
	note('SKIP 启动前复查：已有实例在跑（并发启动/连按 F5）⇒ 直接 attach，不再起第二个');
	process.exit(0);
}
if (!portsOverridden) {
	await ensurePinnedPorts(debugPort, inspectPort);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const outLog = path.join(LOG_DIR, `app-stdout-${stamp}.log`);
const errLog = path.join(LOG_DIR, `app-stderr-${stamp}.log`);
const outFd = fs.openSync(outLog, 'a');
const errFd = fs.openSync(errLog, 'a');

const args = [
	REPO,
	`--inspect=${inspectPort}`,
	`--remote-debugging-port=${debugPort}`,
	'--no-cached-data',
	'--skip-sessions-welcome',
	`--user-data-dir=${USER_DATA_DIR}`,
];

// Extra switches without editing this file (A/B testing), e.g.
//   $env:DSH_DEV_EXTRA_ARGS='--force-device-scale-factor=1'
//
// ★ 2026-10-24（用户要求去掉）：这里曾有一条「RDP 会话自动加 `--disable-gpu`」。
//   它已被证伪，删掉：
//     · 崩溃真实原因不是 GPU，而是本机 Windows 的 USER 原子表已被别的程序耗尽
//       （16320/16384），导致 LoadCursor 加载 exe 内**资源光标**（col-resize / zoom-in /
//       grab …）失败 → Chromium CHECK → 0xC00001D 整进程退出；`--disable-gpu` 下同样崩。
//     · 真正解法在 `src/vs/code/electron-main/cursorCrashGuard.ts`：把危险 CSS 光标改写
//       成系统光标（日志里 `[CursorGuard] installed …`）。
//     · 代价只是白让渲染走软件合成，远程会话里更卡。
//   需要临时关 GPU 时仍可手动传：$env:DSH_DEV_EXTRA_ARGS='--disable-gpu'
let extra = (process.env.DSH_DEV_EXTRA_ARGS ?? '').trim();

if (extra) {
	const parts = extra.split(/\s+/).filter(Boolean);
	args.push(...parts);
	note(`EXTRA  ${parts.join(' ')}`);
}

setStage('spawn');
note(`START  port=${debugPort}`);
note(`CONSOLE ${errLog}`);

// ★ 2026-12-01：env 必须走 cleanEnv()（**删除**这两个变量，不能给空字符串）。
//   空串的 ELECTRON_RUN_AS_NODE 仍算「存在」⇒ 可能退化成纯 Node 跑 out/main.js；
//   工具终端的 NODE_OPTIONS shim 也会污染子进程。详见 cleanEnv 注释。
const child = spawn(EXE, args, {
	cwd: REPO,
	detached: true,
	stdio: ['ignore', outFd, errFd],
	windowsHide: false,
	env: cleanEnv({
		NODE_ENV: 'development',
		VSCODE_DEV: '1',
		VSCODE_CLI: '1',
		VSCODE_SKIP_PRELAUNCH: '1',
		VSSAROS_START_HIDDEN: '1',
		VSSAROS_DESKTOP_ONLY: '1',
		ELECTRON_ENABLE_LOGGING: '1',
		ELECTRON_ENABLE_STACK_DUMPING: '1',
		// 让主进程的 runJournal 把 START/EXIT/PREV-DIED 标成 launcher（与 launch.json 那两条的
		// `debug-launch` 区分开）—— 两条启动路径共用一个 app-exit.log，靠这个字段分辨来源 ✓
		DSH_LAUNCH_SRC: 'launcher',
	}),
});
note(`PID    ${child.pid}`);

// 确认 devtools 真的开始监听 —— 这是 "attach 能否成功" 的唯一可靠信号。
// 日志里出现 `READY debug=9799` ⇒ 调试器一定能连上；出现 `NOTREADY` ⇒ 一定是 app 侧没起来。
const devtoolsAlive = (port) => new Promise((resolve) => {
	const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1500 }, (res) => {
		res.resume();
		resolve(res.statusCode === 200);
	});
	req.on('timeout', () => { req.destroy(); resolve(false); });
	req.on('error', () => resolve(false));
});
const readyStart = Date.now();
const readyTimer = setInterval(async () => {
	if (child.exitCode !== null) { clearInterval(readyTimer); return; }
	if (Date.now() - readyStart > 90000) {
		clearInterval(readyTimer);
		note(`NOTREADY debug=${debugPort} 90s 内 devtools 未监听 ⇒ attach 会超时（先看 app-stderr-*.log）`);
		return;
	}
	// 系统分配端口（0）时，先从 DevToolsActivePort 读回真实端口
	if (debugPort === 0) {
		const real = resolveRandomDebugPort();
		if (real) { debugPort = real; note(`PORTRANDOM 真实调试端口 = ${real}（来自 DevToolsActivePort）`); }
	}
	if (debugPort && await devtoolsAlive(debugPort)) {
		clearInterval(readyTimer);
		clearTimeout(bootWatchdog);
		setStage('ready');
		note(`READY  debug=${debugPort} attach-ready after ${Math.round((Date.now() - readyStart) / 1000)}s`);
		// --inspect=0 时真实端口只出现在 stderr：`Debugger listening on ws://127.0.0.1:PORT/`
		if (!inspectPort) {
			try {
				const m = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(fs.readFileSync(errLog, 'utf8'));
				if (m) { inspectPort = Number(m[1]); note(`PORTRANDOM 真实 inspect 端口 = ${inspectPort}（来自 stderr）`); }
			} catch { /* ignore */ }
		}
		// 只有确认本实例真的起来了才做端口一致性校验（只读，理由见 syncLaunchJsonPorts 的注释）
		syncLaunchJsonPorts();
	}
}, 2000);

// ⚠ async：下面判"是否真的没有可见窗口"要 await（连测两次，见 HANDOFF 那段注释）
child.on('exit', async (code, signal) => {
	clearInterval(readyTimer);
	const hex = typeof code === 'number' && code !== 0 ? '0x' + (code >>> 0).toString(16).toUpperCase().padStart(8, '0') : '-';
	note(`EXIT   pid=${child.pid} code=${code} signal=${signal ?? '-'} hex=${hex}`);
	// 秒退 + 0：多半是单实例锁把启动转交给了已在跑的实例（handoff）⇒ 明确说出来，
	// 免得又变成"F5 完全没反应，也不知道为什么"。
	if (code === 0 && Date.now() - readyStart < 15000) {
		note('HANDOFF 本次 spawn 秒退(0) ⇒ 已有实例持有 profile 锁，无需再启动（attach 到已在跑的那个）');
		// ★★ 2026-10-31（真机："F5 没有启动 app 窗口"）：
		//   HANDOFF **只说明**"请求转交给已有实例了"，但那个实例可能**根本没有可见窗口** ——
		//   真机现场：IDE 窗口按设计隐藏（`wantsHiddenStart=true`），桌面窗口又被关掉了
		//   ⇒ 进程活着、屏幕上什么都没有 ⇒ F5 之后毫无变化，用户只能以为 F5 失效 ✗✗。
		//   ⇒ 两步：能把它的窗口提上来就提上来；提不上来（真的没有窗口 = 僵尸态）
		//     就**结束它并重开一次**（只想保留现场时设 `DSH_DEV_KEEP_ZOMBIE=1`）。
		//   ⚠ 重开只做一次（`DSH_DEV_HANDOFF_RESPAWNED`），避免来回重启。
		try {
			// ⚠ 判"没有可见窗口"要**连测两次**（间隔 1.2s）：真机见过一次可疑的瞬间 0
			//   （`has-visible-window.ps1` 报 0，而独立的 `MainWindowTitle` 复核却看得到
			//   `VsSaros — Desktop`）。误判的代价是**杀掉一个健康的 dev 实例** ✗✗
			//   ⇒ 两次都为 0 才当僵尸（窗口正在创建/切桌面时也能被这 1.2s 兜住）✓
			const reallyNoWindow = () => new Promise(resolve => {
				if (hasVisibleAppWindow()) { resolve(false); return; }
				setTimeout(() => resolve(!hasVisibleAppWindow()), 1200);
			});
			if (!(await reallyNoWindow())) {
				note(`HANDOFF-RAISE ${raiseExistingWindow()}`);
			} else if (process.env.DSH_DEV_KEEP_ZOMBIE === '1') {
				note('HANDOFF-ZOMBIE 已有实例**没有可见窗口**（僵尸态）；已设 DSH_DEV_KEEP_ZOMBIE=1 ⇒ 不处理（手动结束 ' + DEV_EXE_NAME + ' 后 F5）');
			} else if (process.env.DSH_DEV_HANDOFF_RESPAWNED === '1') {
				note('HANDOFF-ZOMBIE 重开后仍然没有窗口 ⇒ 不再重复（请手动结束 ' + DEV_EXE_NAME + ' 后 F5）');
			} else {
				note('HANDOFF-ZOMBIE 已有实例没有可见窗口 ⇒ 结束它并重开一次（DSH_DEV_KEEP_ZOMBIE=1 可关）');
				// 只杀 **dev 专用名**：绝不 taskkill 安装版的 `VsSaros.exe` ✗
				for (const name of [DEV_EXE_NAME]) {
					spawnSync('taskkill', ['/F', '/IM', name], { windowsHide: true });
				}
				spawn(process.execPath, [fileURLToPath(import.meta.url)], {
					detached: true,
					stdio: 'ignore',
					windowsHide: true,
					env: { ...process.env, DSH_DEV_HANDOFF_RESPAWNED: '1', DSH_LAUNCH_SRC: 'launcher-handoff-respawn' },
				}).unref();
			}
		} catch (e) {
			note('HANDOFF 僵尸处理失败（不影响本次结论）：' + String((e && e.message) || e));
		}
	}
	// 秒退且非 0：最常见是端口被别人抢了（连按 F5 / 另一会话刚起）⇒ 直接点名，别让日志像"崩溃"
	if (typeof code === 'number' && code !== 0 && Date.now() - readyStart < 15000) {
		let portClash = false;
		try {
			const tailText = fs.readFileSync(errLog, 'utf8');
			portClash = /address already in use|Cannot start http server for devtools/i.test(tailText);
			if (portClash) {
				note('PORT-CLASH 秒退原因：调试端口已被占用（另一个实例刚起来）⇒ 这不是崩溃，直接 attach 到那个实例即可');
			}
		} catch { /* 读不到就算了 */ }
		if (!portClash) {
			note('KILL? 秒退且非端口冲突 ⇒ 外部结束（taskkill / TerminateProcess 都是 code=1，且不留 dump/will-quit）');
		}
	}
	// 非零退出码 1 + 没有 dump + 没有 will-quit 收尾 ⇒ 典型"被外部 TerminateProcess"
	// 让用户直接知道去哪儿取证（审计已配好：Scripts\enable-process-audit.ps1 已执行过）
	if (code === 1) {
		note('KILL? code=1（TerminateProcess 语义）⇒ 若 app-exit.log 里没有 [run] EXIT code=1 这一行，就是被外部杀的');
		note('      取证：powershell -NoProfile -ExecutionPolicy Bypass -File scripts\\show-kill-forensics.ps1');
	}
});
child.on('error', (err) => note(`ERROR  spawn failed: ${err.message}`));
