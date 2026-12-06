/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * dsh CLI 契约（依赖面 L0）的纯函数部分：参数拼装、启动输出解析、运行时指针与版本选择。
 * 不含 I/O，便于单测；每一条规则都对应 P0 实测结论（poc/dsh-p0/README.md 第 3 节）。
 */

/**
 * 拉起 Host 的参数。P0-1：`--patch` 等**启动器**参数必须写在 `--no-open` / `--port` 等**应用**
 * 参数之前，否则启动器把它当作应用参数并报 `unknown option`。
 *
 * @param port 监听端口。**缺省 0 = 由 OS 分配**（历史行为，逐字不变 ✓）。
 *
 * ⚠ 为什么调用方**应该**传一个稳定值（2026-10-14，缓存命中率实测根因）：
 * dsh 把 `http://127.0.0.1:<port>` 写进**每一条 system 提示**，而 `--port 0` 每次分配到的
 * 端口都不同 ⇒ 每次 Host 重启后 system 提示的字节都变 ⇒ provider 的 **prompt 前缀缓存
 * 整段失效**。真机实证：同一会话 6 次请求的 system 提示 302 行里 299 行逐字相同，
 * **唯一差异就是那一行的端口**，累计缓存命中率仅 6.4%（详见 `dshHostPortPreference.ts`）。
 *
 * 端口由**启动器**（supervisor）决定并复用，见 `dshHostSupervisor` 的偏好读写；
 * 本函数保持纯函数（不做 I/O、不探测占用），只负责拼装。
 */
export function buildHostArgs(bin: string, profile: string, overlays: readonly string[], port: number = 0): string[] {
	const launcher = ['--profile', profile];
	for (const overlay of overlays) {
		launcher.push('--patch', overlay);
	}
	return [bin, ...launcher, '--no-open', '--port', String(port)];
}

/** 从 web 模板初始化 profile（只在 profile 不存在时调用：对已存在的 profile 带此参数会报错）。 */
export function buildProfileInitArgs(bin: string, profile: string): string[] {
	return [bin, '--profile', profile, '--from-default-profile', 'web', '--help'];
}

/** `dsh plugin --profile <p> add <spec>`：dsh 会自动把包追加到 `dsh.profile.bundles`（不重复）。 */
export function buildPluginAddArgs(bin: string, profile: string, spec: string): string[] {
	return buildPluginAddArgsMany(bin, profile, [spec]);
}

/**
 * `dsh plugin --profile <p> add <spec> [<spec>…]`：**一次装多个**（2026-10-13 首启提速）。
 *
 * 为什么可以：dsh 只解析它**自有**的子命令（`allow-version` 等），**其余参数原样转交 pnpm**
 * （运行时源码注释原文：「Parse only DSH-owned commands; all other arguments remain pnpm's
 * responsibility」—— `@deepseek-ai/dsh/lib/plugin-BGnVfe_D.js`），而 pnpm 的 `add` 接受多包 ✓。
 *
 * 为什么要：串行装 = 每个变更插件一个 pnpm 进程。实测单次 2–5 s（node 冷启动 + 解析 + 落盘），
 * 首启改了 6 个插件就要 15–17 s 才轮到起 Host ✗（用户报"首次启动很慢：安装伴生插件→启动 host→
 * 加载工作区"）。实测时间线（2026-10-13 dev 实例 main.log）：
 *   `T+1s 安装 1/19` → `T+18s 安装 19/19`（其中 6 次真装各 2–5 s）→ `T+18s 起 Host` → `T+24s 工作区`
 * ⇒ 首启 24 s 里 **17 s 全在串行装插件**，起 Host 只占 6 s、工作区 0.3 s。收敛成一条命令后，
 * N 次进程/解析开销变 1 次 ✓。
 *
 * ⚠ 调用方必须保留**逐项复核 + 失败回退单装**：万一将来 dsh 改窄了参数（不再透传多 spec），
 * 批量那条会装不上，回退路径保证行为与旧版一致（最坏只是回到从前的速度）✓。
 */
export function buildPluginAddArgsMany(bin: string, profile: string, specs: readonly string[]): string[] {
	return [bin, 'plugin', '--profile', profile, 'add', ...specs];
}

/**
 * 本地目录 → pnpm 的 `file:` spec。必须用正斜杠：`file:G:\x\y` 会被 pnpm 当作相对 profile 目录的路径
 * （实测 ENOENT `profiles\vssaros\G:\x\y`），`file:G:/x/y` 才是绝对路径。
 */
export function toFileSpec(dir: string): string {
	return `file:${dir.replace(/\\/g, '/')}`;
}

/** `file:` 前缀 → 本地路径（覆盖 `file:G:/x`、`file:///G:/x`、`file:/abs`）。 */
function stripFileScheme(spec: string): string {
	const m = /^file:(.*)$/i.exec(spec);
	if (!m) {
		return spec;
	}
	const body = m[1].replace(/^\/+/, '');
	if (/^[A-Za-z]:/.test(body)) {
		return body;                             // file:///G:/x → G:/x
	}
	if (/^\.\.?([\\/]|$)/.test(body)) {
		return body;                             // file:./rel → ./rel（刻意保持相对：下面会被判"非绝对"）
	}
	return `/${body}`;                           // file:///home/a → /home/a
}

/**
 * 把一个 spec 归一成**本地绝对目录**；不是本地路径就返回 `undefined`。
 *
 * 为什么需要这条判定：「添加插件」里用户粘的可能是注册表名 / git / tarball，也可能是本机某个目录。
 * **本地目录**这一类不该走 Host 内的 `pluginManager`（实测：全新 profile 上那次安装会把未被
 * lockfile 声明的包剪掉 43 个并判 `operation-error`，首启用户点"安装"必失败——见
 * `test/node/dshFreshProfileInstall.test.ts`），而该由主进程走 `dsh plugin add`（与随包一键安装、
 * 启动时装伴生插件**同一条路**）。注册表 / git / tarball 仍需要 pnpm 的解析与取消 / 进度能力，
 * 留给商城那条。
 *
 * 判定口径**偏保守**（不确定就算"不是本地路径"）：
 *   · `file:` 前缀先剥掉；
 *   · 必须是**绝对路径**（Windows 盘符 / UNC / POSIX 根）——pnpm 语义下相对路径对 Host 的 cwd
 *     没有意义（探针 p3-16 也把相对路径判为 `invalid-spec`）；
 *   · 含 `://`（http / git+https / …）、以 `.tgz` / `.tar.gz` 结尾的一律不算；
 *   · `@scope/name`、`name@1.2.3` 这类注册表形态天然不满足"绝对路径"，自然被拒。
 */
export function localPluginDir(spec: string): string | undefined {
	const raw = spec.trim();
	if (!raw) {
		return undefined;
	}
	if (!/^file:/i.test(raw)) {
		if (/:\/\//.test(raw) || /\.(tgz|tar\.gz)$/i.test(raw)) {
			return undefined;
		}
	}
	const dir = stripFileScheme(raw);
	const absolute = /^[A-Za-z]:[\\/]/.test(dir) || /^\\\\[^\\]/.test(dir) || dir.startsWith('/');
	if (!absolute || /\.(tgz|tar\.gz)$/i.test(dir)) {
		return undefined;
	}
	// 去掉尾部分隔符；根目录 / 只剩盘符的形态**不当包目录**（交回商城那条，让拒绝理由更像样）。
	const stripped = dir.replace(/[\\/]+$/, '');
	return stripped.length >= 2 && !/^[A-Za-z]:$/.test(stripped) ? stripped : undefined;
}

/**
 * 由 dsh bin 路径推导同 scope 的兄弟包目录：
 * `<root>/node_modules/@deepseek-ai/dsh/lib/bin.js` + `@deepseek-ai/dsh-experimental-voice-input-bundle`
 * → `<root>/node_modules/@deepseek-ai/dsh-experimental-voice-input-bundle`。
 * 纯字符串运算（本文件零依赖）；包名不符或 bin 形状意外时返回 undefined（调用方按"未随包分发"跳过）。
 */
/**
 * 必须与运行时**同一模块实例**的 dsh 包（模块私有状态 = 跨实例必失效）。
 *
 * `@deepseek-ai/dsh-app-boot`：把"root Include entry"存在模块私有的 `WeakMap` 里（以 root context 为 key），
 * 而 `dsh-hmr` / `dsh-plugin-manager` 都靠 `reconcileProfilePatches()` 做**实时重组**。profile 的
 * `node_modules` 里若另有一份（pnpm 装插件时当传递依赖带进来的），则启动用运行时那份（注册进 A）、
 * 插件解析到 profile 那份（B 的 WeakMap 是空的）⇒ **每次实时重组必抛**
 * `dsh: profile reload requires the root Include entry`（README 4.58 的实测根因：两份的 URL 都打出来了）。
 */
export const DSH_SHARED_INSTANCE_PACKAGES: readonly string[] = ['@deepseek-ai/dsh-app-boot'];

export function resolveSiblingPackage(dshBin: string, pkgName: string): string | undefined {
	const m = /^@deepseek-ai\/([a-z0-9-]+)$/.exec(pkgName);
	if (!m) {
		return undefined;
	}
	const sep = dshBin.includes('\\') ? '\\' : '/';
	const parts = dshBin.split(/[\\/]/); // …, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'
	const i = parts.lastIndexOf('@deepseek-ai');
	if (i < 0 || parts[i + 1] !== 'dsh' || parts.length - i !== 4 || parts[i - 1] !== 'node_modules') {
		return undefined;
	}
	return [...parts.slice(0, i + 1), m[1]].join(sep);
}

/**
 * 从官方运行时包的文件内容里提取 `WELCOME_NOTICE_VERSION`（首启「预览版说明」的确认版本）。
 *
 * ⚠ 同一个常量在随包分发的三处**引号各不相同**：`src/onboarding-copy.ts` 单引号、
 * `lib/client.js`（minified）反引号、`lib/types/onboarding-copy.d.ts` 双引号。旧实现只认
 * 双引号且只读 `lib/client.js` ⇒ 恒读不到 ⇒ 覆盖层不写 `ui-settings-general` 行 ⇒ 首启
 * 必然弹「预览版说明」（2026-11-23 修复）。纯函数，便于用真实 bundle 形态做守卫测试。
 */
export function parseWelcomeNoticeVersion(source: string): string | undefined {
	return /\bWELCOME_NOTICE_VERSION\s*=\s*(['"`])([^'"`]+)\1/.exec(source)?.[2];
}

export function buildVersionArgs(bin: string): string[] {
	return [bin, '--version'];
}

export interface IAuthUrl {
	readonly authUrl: string;
	readonly origin: string;
}

/**
 * 从启动输出中取认证 URL（控制桥不可用时的兜底）。只接受回环地址上的 http，
 * 避免把输出中偶然出现的其他链接当成 Host 地址。
 */
export function parseAuthUrl(text: string): IAuthUrl | undefined {
	const re = /(https?:\/\/[^\s"'<>]+\?token=[^\s"'<>]+)/g;
	for (const m of text.matchAll(re)) {
		let url: URL;
		try {
			url = new URL(m[1]);
		} catch {
			continue;
		}
		if (url.protocol === 'http:' && isLoopbackHostname(url.hostname) && url.port) {
			return { authUrl: url.href, origin: url.origin };
		}
	}
	return undefined;
}

export function isLoopbackHostname(hostname: string): boolean {
	return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

/** 视图导航围栏：只允许停留在当前 Host 的 origin 上。 */
export function isSameOrigin(url: string, origin: string): boolean {
	try {
		return new URL(url).origin === origin;
	} catch {
		return false;
	}
}

// ─── Node 版本 ────────────────────────────────────────────────────────────────

export interface ISemver {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
	/** 预发布标识，如 `rc.2`；正式版为空串。 */
	readonly pre: string;
}

export function parseSemver(raw: string): ISemver | undefined {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(raw.trim());
	if (!m) {
		return undefined;
	}
	return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? '' };
}

/** semver 优先级比较（预发布低于对应正式版，预发布段按 `.` 分段、数字段按数值比较）。 */
export function compareSemver(a: string, b: string): number {
	const x = parseSemver(a);
	const y = parseSemver(b);
	if (!x || !y) {
		return a < b ? -1 : a > b ? 1 : 0;
	}
	for (const k of ['major', 'minor', 'patch'] as const) {
		if (x[k] !== y[k]) {
			return x[k] - y[k];
		}
	}
	if (x.pre === y.pre) {
		return 0;
	}
	if (!x.pre) {
		return 1;
	}
	if (!y.pre) {
		return -1;
	}
	const xs = x.pre.split('.');
	const ys = y.pre.split('.');
	for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
		if (xs[i] === undefined) {
			return -1;
		}
		if (ys[i] === undefined) {
			return 1;
		}
		const xn = /^\d+$/.test(xs[i]) ? Number(xs[i]) : NaN;
		const yn = /^\d+$/.test(ys[i]) ? Number(ys[i]) : NaN;
		if (!isNaN(xn) && !isNaN(yn)) {
			if (xn !== yn) {
				return xn - yn;
			}
		} else if (xs[i] !== ys[i]) {
			return xs[i] < ys[i] ? -1 : 1;
		}
	}
	return 0;
}

/**
 * dsh 运行时对 Node 的要求（**单一常量**；升 dsh 时只改这里 + `dsh-compat.json` 对应条目的 notes）。
 * · 0.2.2 系列（含 bundled `0.2.2-rc.5`）：`>=24.9.0`
 * · 0.2.3-alpha.2 起上游为 `^24.22.3 || >=26.13.1` ⇒ 写成 `>=24.22.3 <25.0.0 || >=26.13.1`
 *   （bundled `0.2.3-alpha.4` 起采用此门槛）
 *
 * ★ 2026-11-24：门槛从「写死在函数体里的 major/minor 判断」改成可传入的范围表达式，
 *   升级到 0.2.3 时不必再翻遍调用方，改这一个常量即可。
 */
export const DSH_NODE_REQUIREMENT = '>=24.22.3 <25.0.0 || >=26.13.1';

/** 支持 `>=a <b || >=c` 形式的范围；无法解析的子句按「不满足」处理（保守）。 */
export function isSupportedNodeVersion(raw: string, requirement: string = DSH_NODE_REQUIREMENT): boolean {
	const v = parseSemver(raw);
	if (!v) {
		return false;
	}
	const version = raw.trim();
	for (const clause of requirement.split('||')) {
		const parts = clause.trim().split(/\s+/).filter(Boolean);
		if (!parts.length) {
			continue;
		}
		let ok = true;
		for (const part of parts) {
			const m = /^(>=|<=|>|<|=)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(part);
			if (!m) {
				ok = false;
				break;
			}
			const c = compareSemver(version, m[2]);
			const op = m[1] ?? '=';
			const pass = op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : op === '<' ? c < 0 : c === 0;
			if (!pass) {
				ok = false;
				break;
			}
		}
		if (ok) {
			return true;
		}
	}
	return false;
}

// ─── 运行时版本目录名 ─────────────────────────────────────────────────────────
//
// ★★ 2026-11-09：**收敛成单版本模型**（对标 dsh-desktop）。
//   原先这里有 `IRuntimeState` / `parseRuntimeState` / `withCurrent` / `selectRuntimeVersion`
//   四个符号，服务于 `<userData>/dsh-runtime/state.json` 的 `current` 指针、history 回滚、
//   以及 11-09 临时加的 `profileRebuildPending`。那一整套「用户自由切 runtime / 运行时
//   按版本重建 profile」已经被产品否掉：
//     · 版本只由 `dsh-plugins/dsh-compat.json` 的 `bundled` 在**构建期** pin 死；
//     · 版本升级 = 应用发版；`userData/dsh-home` 永不覆盖；
//     · 构建期由 `build/saros/check-dsh-release.mjs` 校验包内只有一个、且是 pin 的版本。
//   ⇒ 运行时不再有「当前版本」这个概念，也不再读写 state.json。
//   这里只保留版本目录名的纯校验（构建期脚本与 bundled pin 校验共用）。

const VERSION_DIR_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function isRuntimeVersionDir(name: string): boolean {
	return VERSION_DIR_RE.test(name);
}

// ─── 控制桥覆盖层 ─────────────────────────────────────────────────────────────

/** YAML 单引号标量：内部单引号写成两个单引号；反斜杠按字面保留（Windows 命名管道路径安全）。 */
function yamlSingleQuoted(value: string): string {
	return `'${value.replace(/'/g, '\'\'')}'`;
}

/**
 * 只经 `--patch` 覆盖层把管道路径与一次性 token 交给伴生插件，从不修改用户的 profile 或配置文件。
 * 伴生插件在 bundle patch 里以 id `vssaros-bridge` 插入自己，这里只覆盖它的 config。
 *
 * 同一次覆盖层里还关掉 dsh 官方模型插件的**首启引导弹窗**（「Add an API key to get started」）：
 * `dsh-client-ui-settings-models` 的 Host 侧 Config 就是为此留的官方开关
 * （`credentialOnboarding: boolean = true`，注释原文 "Offer the browser API-key step when no native
 * shell owns credential onboarding"）。VsSaros 自己拥有一整套凭据/模型配置 UX（Agent Studio →
 * Model Providers，含 codebuddy 登录态与自定义 BYOK），官方那套"宿主不存在才需要"的引导属重复且
 * 挡视线（实测会盖住聊天框）。行 id `ui-settings-models` 取自官方 bundle patch
 * （`@deepseek-ai/dsh-web-app/cordis.patch.yml`：`- id: ui-settings-models`）。
 */
export function renderBridgeOverlay(pipe: string, token: string, hideOfficialDeepseek: boolean, welcomeNoticeVersion?: string, idleTtlMs?: number, workspaceRoot?: string): string {
	const rows = [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'- id: vssaros-bridge',
		'  config:',
		`    pipe: ${yamlSingleQuoted(pipe)}`,
		`    token: ${yamlSingleQuoted(token)}`,
		// ★ 2026-10-15（首启慢的解法 A：Host 驻留更久 ⇒ 二次启动 ~0s）：把空闲自退 TTL 显式传下去 ——
		//   桥插件默认只有 30 分钟（`IDLE_TTL_DEFAULT_MS`），IDE 重启间隔稍长（吃顿饭/开个会）
		//   Host 就已自杀 ⇒ 下次又是一次 ~27s 冷启 ✗（2026-10-15 实测分解）。
		//   不传则不写这行（回落桥插件默认，语义不变 ✓）。
		...(typeof idleTtlMs === 'number' && idleTtlMs > 0 ? [`    idleTtlMs: ${Math.floor(idleTtlMs)}`] : []),
		// VsSaros 自带凭据 UX ⇒ 关掉官方首启引导（见上方函数注释）。
		'- id: ui-settings-models',
		'  config:',
		'    credentialOnboarding: false',
	];
	// 没配 DeepSeek Key 才隐藏官方 provider（**条件化**，判定见 supervisor 的 `_hasDeepseekCredential`）。
	// 依据：dsh-llm-deepseek 的 config 有 `models` 字段（config.d.ts：「Advisory models shown by
	// discovery consumers; defaults to V41 Flash and V4 Pro」）——置空即无可展示模型，provider 行
	// 因 unusable 而不进选择器。行 id `llm-deepseek` 取自 dsh-base/cordis.patch.yml:525。
	// 注意：provider 的**注册**保持不动（不影响凭据形态），只是"没配 Key 时没模型可展示"；
	// 哪天配了 Key，下一次 Host 启动这行就不再出现（覆盖层每次启动重新生成）。
	if (hideOfficialDeepseek) {
		rows.push(
			'- id: llm-deepseek',
			'  config:',
			'    models: []',
		);
	}
	// 官方「Preview Notice」首启弹窗（settings.onboarding 的 welcome-notice 步骤）会盖住聊天框：
	// 其可见性由「已确认的文案版本」控制（WelcomeNoticeStore 比对 ui-settings-general 的
	// welcomeNoticeVersion），预置成当前版本即永不出现。版本从运行时包读（dsh 升级自动跟随），
	// 读不到就不写这一行（退回"弹一次、点 Continue"的官方行为）。
	if (welcomeNoticeVersion) {
		rows.push(
			'- id: ui-settings-general',
			'  config:',
			`    welcomeNoticeVersion: ${yamlSingleQuoted(welcomeNoticeVersion)}`,
		);
	}
	// ★ 2026-10-15（用户报 "This turn failed: unknown prompt variable {{cwd}}…"）：官方 dsh-web-app
	//   的默认补丁把 personaSuffix 写成 `Your working directory is {{cwd}}.` —— 而 **子代理
	//   （deployment）作用域**的变量表里没有 cwd（只有 provider/model ✗）⇒ 子代理每一轮都被
	//   dsh-system-prompt 的插值器抛错中止 ✗（dsh-system-prompt/lib/index.js:169；证据链见
	//   memory: reference_dsh_prompt_variable_cwd）。
	//   修法：把后缀**烘焙成字面量** —— 我们是一个窗口一个工作区 ⇒ 与根会话里变量求值的结果一致 ✓；
	//   拿不到工作区根时给空串（也绝不能留 {{cwd}} —— 那是必炸的 ✗）。
	// ⚠ cordis patch 行**整份替换**目标行 config（web-app 补丁头注释明说）⇒ personaPrefix 必须
	//   **原文复述**（含 {{model}} —— 那个变量在 agent-loop 有注册 ✓），否则 prefix 被清空 ✗✓。
	// ⚠ 我们的 --patch 覆盖层在 web-app 自带补丁**之后**应用 ⇒ 这行稳赢 ✓。
	rows.push(
		'- id: system-prompt',
		'  config:',
		`    personaSuffix: ${yamlSingleQuoted(workspaceRoot ? `Your working directory is ${workspaceRoot}.` : '')}`,
		`    personaPrefix: ${yamlSingleQuoted('You are a coding agent powered by the {{model}} model.')}`,
	);
	rows.push('');
	return rows.join('\n');
}

export function bridgePipePath(platform: string, id: string, socketDir: string): string {
	return platform === 'win32' ? `\\\\.\\pipe\\vssaros-dsh-${id}` : `${socketDir.replace(/\/+$/, '')}/vssaros-dsh-${id}.sock`;
}

// ─── 代码图谱插件的工作区根覆盖层 ────────────────────────────────────────────

/**
 * 把"当前工作区根目录"经 `--patch` 覆盖层交给代码图谱插件（`config.workspaceRoot`）。
 *
 * 为什么非注入不可：模块按 `<root>/.codebase-memory/` 定位清单与图谱，而 Host 进程的 cwd **不是**工作区
 * ⇒ 不注入时就只能报"未配置"（页面会如实显示"工作区 (未配置)"、工具报错），而不是去猜别人的图。
 * ⚠ 行 id 必须是 **`vssaros-codebase`** —— 插件自带 `cordis.patch.yml` 插入的就是这一行；名字不一致会
 * **打空**并**静默**回到"没配"路径（与看板 `workspaceId`、bridge 同一条教训，见 README 4.79）。
 *
 * ★ 2026-10-20 起这行还携带**甲档·所有权交接**的三键（`indexTarget` / `indexWatch` / `indexMaxFiles`）——
 * 语义与"为什么必须三条一起"写在下面的行注释里 ✓。交接是**可逆**的：删掉这三键就回到"IDE 产图"✓。
 */
export function renderCodebaseOverlay(workspaceRoot: string, relatedRoots: readonly string[] = []): string {
	const rows = [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'- id: vssaros-codebase',
		'  config:',
		`    workspaceRoot: ${yamlSingleQuoted(workspaceRoot)}`,
		// ★★ 甲档·所有权交接（2026-10-20 用户拍板，见 doc/codebase-full-port-feasibility.html 的"所有权最终态"）：
		//   · `indexTarget: workspace` ⇒ dsh **写工作区**的 `.codebase-memory/`，并在清单里自称
		//     `producer: 'vssaros-dsh'` ⇒ **IDE 侧见它就不扫描、不落盘**（`_refuseSaveForDshOwned`），
		//     只保留"读 + 发现外部变化就重载" ✓ —— 这样两侧智能体看到的是**同一份事实** ✓；
		//   · `indexWatch: true` ⇒ dsh 常驻保鲜（**交接的前提**：不开就没人自动更新图 ✗）；
		//   · `indexMaxFiles` ⇒ watcher 每次运行的**扫描预算**。⚠ 不许小于工作区源文件数：
		//     甲档下一次"增量"也按它扫描，预算太小会把全量图**缩掉**（真机 2.3 万源文件的仓，默认 1500 ✗）
		//     ⇒ 这里给 20000（插件侧上限，`INDEX_MAX_FILES_CAP`）。
		'    indexTarget: workspace',
		'    indexWatch: true',
		'    indexMaxFiles: 20000',
		// ★ 2026-10-21：防抖 15s（缺省 5s 在"多人并发编辑"的仓库里会让 watcher 几乎一直忙；
		//   上限仍是 60s ✓。想更快就调小，想更省就调大 —— 这一行是**唯一**的旋钮 ✓）。
		'    debounceMs: 15000',
		// ★ 2026-10-20（真机事故）：**显式钉死档位**。watcher 的运行不传 parser ⇒ 走 `auto` ⇒ 上次实测文件数
		//   超阈值就**静默降成 regex 快档**，把 treesitter 建的 39 万节点图覆盖成 9.9 万（方法/调用边整族消失 ✗✗）。
		//   插件侧已补"沿用上次档位"的规则，这里再从**部署侧**钉死：交接的图就该是高保真的那份 ✓。
		'    parser: treesitter',
	];
	// 图谱**相关根**（主根之外的其余根，跨根只读查询用；主根仍在 `workspaceRoot`）。
	// 只在非空时写这一行：缺它 ⇒ 插件按"只有主根"处理（与旧行为一致 ✓），不会把 undefined 写进 YAML。
	const others = relatedRoots
		.filter(root => typeof root === 'string' && root.trim().length > 0 && root !== workspaceRoot);
	if (others.length) {
		rows.push('    relatedRoots:');
		for (const root of others) {
			rows.push(`      - ${yamlSingleQuoted(root)}`);
		}
	}
	rows.push('');
	return rows.join('\n');
}

// ─── 沙箱模式覆盖层（本机写不了完整性标签时的降级）────────────────────────────

/**
 * 把沙箱模式显式写到 dsh 的 `sandbox-policy` 行（`config.mode` / `config.workspaceRoot`）。
 *
 * 为什么要有（2026-10-13 用户机器实测，完整缘由见 `common/dshSandboxCompat.ts`）：
 * dsh 默认 `workspace-write` 在 Windows 上走 `windows-acl` 档 —— **每次命令调用**都要给工作区根
 * 同时写 DACL + **Low 完整性标签**（`setNamedSecurityInfoW(path, 1, 20, …)`），而这台机器上写标签
 * 被系统拒绝（连自己新建的目录都 `Access is denied`）⇒ dsh 那次合并调用整体失败 ⇒ 每个走沙箱的
 * 工具都报 `SetNamedSecurityInfoW failed (Win32 5): grantWrite(<workspace>)` ✗✗
 * （runner 的设计是"绝不无沙箱启动子进程" ⇒ 它**不降级**）。启动期探针探不通时用本覆盖层降级 ✓。
 *
 * ⚠ 行 id 必须逐字等于 **`sandbox-policy`** / **`permission`**（`@deepseek-ai/dsh-base/cordis.patch.yml:229`
 *   与 `:250` 定义的两行）；不一致就**打空**且不报错（与 `renderCodebaseOverlay` 同一条教训）。
 *
 * ## 为什么必须**同时**打两行（2026-10-13 实测，第一版只打第一行 ⇒ 弄坏了插件 ✗✗）
 *
 * 只打 `sandbox-policy` 时，Host 日志会出现：
 * ```
 * dsh: warning: 1 entry did not activate
 * permission (@deepseek-ai/dsh-permission-presets): Error: permission: composed sandbox and
 * approval defaults match no preset; configure defaultPreset explicitly
 * ```
 * —— preset 服务把「沙箱模式 + 审批策略」**组合**起来要求命中某个 preset（`:180` 处 `throw`），
 * 而原表里 `danger-full-access` 配的审批是 `never` ⇒ 组合 `(danger-full-access, ask)` **谁都对不上**
 * ⇒ 构造函数抛错 ⇒ `permission` 插件**整个不激活** ⇒ 沙箱策略退回默认（`workspace-write`）⇒
 * 报错照旧、还白坏一个插件 ✗✗。
 *
 * ⇒ 本覆盖层把 `danger-full-access` 这个 preset 的审批**改回 `ask`**（并显式 `defaultPreset`），
 * 让组合自洽。**注意仍不动 `approval` 行、也不动 `DSH_PERMISSION_MODE` 环境变量** ——
 * 动那个变量会让审批策略一起变成 `never` ✗（等于把审批闸也拆了，而沙箱已经关了 ⇒ 再无兜底 ✗）。
 * `permission` 行的 config 是**整体替换** ⇒ 三个 preset 必须一起写全 ✓。
 */
export function renderSandboxOverlay(mode: string, workspaceRoot: string): string {
	return [
		'# Generated by VsSaros for one Host run (sandbox downgrade; reason logged by dshSandboxProbe).',
		'# danger-full-access removes the file fence: cross-root shell writes are not sandboxed, and approval is the only remaining gate.',
		'- id: sandbox-policy',
		'  config:',
		`    mode: ${yamlSingleQuoted(mode)}`,
		`    workspaceRoot: ${yamlSingleQuoted(workspaceRoot)}`,
		// 第二行：让「沙箱 + 审批」的组合命中 preset（见上面那段注释；缺它会让 permission 插件抛错不激活 ✗）
		'- id: permission',
		'  config:',
		'    defaultPreset: ' + yamlSingleQuoted(mode),
		'    presets:',
		'      read-only:',
		'        sandbox: read-only',
		'        approval: ask',
		'      workspace-write:',
		'        sandbox: workspace-write',
		'        approval: ask',
		`      ${mode}:`,
		`        sandbox: ${mode}`,
		// ★ 审批策略保持 `ask`：沙箱已被降级 ⇒ 审批是唯一兜底，绝不能跟着变成 `never` ✗
		'        approval: ask',
		'',
	].join('\n');
}

// ─── 看板插件的当前工作区覆盖层 ──────────────────────────────────────────────

/**
 * 把"当前 Agent Studio 工作区 id"经 `--patch` 覆盖层交给看板插件（`config.workspaceId`）。
 * 为什么非注入不可：IDE 侧 `agentTaskBoardService.getTasks(workspaceId)` 会按它过滤，
 * 空/错值的卡片在看板界面里**不可见**（只能直接读 JSON 才发现）。
 * 与 bridge 覆盖层同机制、同约束：只覆盖插件行的 config，绝不改用户的 profile 文件。
 * 已知边界：这是**启动时的快照**——Host 运行期间切换工作区不会更新它（真到位需要运行时解析，
 * 见方案 6.8 的待办）。插件侧在拿不到 id 时 fail-closed，不会静默写错工作区。
 */
export function renderKanbanOverlay(workspaceId: string, dataRoot?: string): string {
	// `dataRoot` 也在这里注入（2026-10-12）：看板文件在 `<数据根>/<TASKBOARD_FILE>`
	// （`dsh-plugins/vssaros-kanban/lib/store.js` 的 `taskboardPath`），而模块兜底是 `~/.vssaros`
	// ⇒ dev 实例会**读写生产看板** ✗ —— 比只读的那几个更糟（这是**写**路径 ✓）。
	//
	// ⚠ 为什么必须是**同一个**条目（不能另起一个覆盖层去打同一行）：实测（`--patch a.yml --patch b.yml`
	// 都打 `vssaros-kanban`）**后一个覆盖层把整份 `config` 替换掉** ⇒ 先写的 `workspaceId` 直接消失 ✗
	// （2026-10-12 用 `--dump-config` 验证 ✓）。⇒ **一行只能有一个覆盖层**：要加键就加在同一份里。
	return [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'- id: vssaros-kanban',
		'  config:',
		`    workspaceId: ${yamlSingleQuoted(workspaceId)}`,
		...(dataRoot ? [`    dataRoot: ${yamlSingleQuoted(dataRoot)}`] : []),
		'',
	].join('\n');
}

// ─── agents 模块的 agent 目录覆盖层 ──────────────────────────────────────────

/**
 * 把 VsSaros 的 agent 目录交给 agents 模块（`config.agentsRoot`，行 id `vssaros-agents`）。
 *
 * 为什么非注入不可：模块自身的口径是 `config.dataRoot` → 环境变量 `VSSAROS_DATA_ROOT` → `~/.vssaros`
 * （`dsh-plugins/vssaros-agents/lib/store.js`），而**用户数据根在 dev 模式下是 `~/.vssaros-dev`**
 * （`agentStudioService._getGlobalDataUri()` 的注释原话：".vssaros/ or .vssaros-dev/ in dev mode"）
 * ⇒ 不注入时 dev 实例会把**生产**目录的 agent 列进聊天框（2026-10-11 实测：`~/.vssaros-dev/agents`
 * 里那 5 个 agent 一个都没出现），而生产两者恰好同路径、这类错配被完全掩盖 ✗。
 *
 * 与 bridge / kanban / codebase 同机制、同约束：只覆盖插件行的 config，绝不改用户的 profile 文件；
 * Host 停止时删掉覆盖层。⚠ 行 id 必须是 **`vssaros-agents`** —— 插件自带 `cordis.patch.yml` 插入的
 * 就是这一行，名字不一致会**打空**并**静默**退回模块自己的默认口径（同一条教训见 README 4.79）。
 *
 * ⚠ 2026-10-27「数据源统一」：**这里不再注入任何 IM 凭据**。飞书入站凭据的真源是
 *   dsh 侧 `<dataRoot>/agent-im-accounts.json`（在 dsh 设置 → 渠道 里填，走插件自己的
 *   `POST /api/bindings {action:'credentials'}`）。原先那条"IDE 设置 → 覆盖层 →
 *   `config.feishu`"的链路已下线；启动期由插件的 `migrateLegacyFeishu()` 做一次性搬运。
 */
export function renderAgentsOverlay(agentsRoot: string | undefined, agentsBuiltinRoot?: string): string {
	const lines = [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'- id: vssaros-agents',
		'  config:',
	];
	// 自定义根（`<数据根>/agents`）：dev / 生产不同，必须注入。
	if (agentsRoot) {
		lines.push(`    agentsRoot: ${yamlSingleQuoted(agentsRoot)}`);
	}
	// ★ 2026-10-19：内置 agent 目录（启动期由代码真源 `builtinAgents.ts` 生成到 runDir 的 md 副本）。
	//   没有它 ⇒ dsh 侧的 Agents 页 / 聊天框**只能看到自定义 agent**（内置一个都列不出来 ✗）。
	//   ⚠ 真源仍是代码；这里只是"Host 读不到产品源码"的产物交付（与 `bundledSkillDir` 同一类道理）。
	if (agentsBuiltinRoot) {
		lines.push(`    agentsBuiltinRoot: ${yamlSingleQuoted(agentsBuiltinRoot)}`);
	}
	lines.push('');
	return lines.join('\n');
}

// ─── 数据根覆盖层（读 `<数据根>` 的那几个模块）────────────────────────────────

/**
 * 把 VsSaros 的**数据根**（以及 MCP 配置路径）交给**读它的那几个模块**——一份覆盖层、多条行。
 *
 * 为什么非注入不可：这几个模块的兜底口径都是 `config.*` → 环境变量 → `~/.vssaros`，而
 * **用户数据根在 dev 模式下是 `~/.vssaros-dev`**（见 `agentStudioService._getGlobalDataUri()`）⇒
 * 不注入时 dev 实例读的是**生产**数据：资料库/画布/工作流页列生产库、技能页列生产技能目录、
 * MCP 页看生产 `mcp.json`（于是"页面说的文件"与"Host 真挂载用的文件"**是两个**）✗ —— 而生产
 * 两者恰好同路径，这类错配在生产上**完全被掩盖** ✓（2026-10-11 agents 那次实测就是这么发现的）。
 *
 * ⚠ 行 id 必须与插件自带 `cordis.patch.yml` 插入的**完全一致** —— 名字不一致会**打空**、
 * 并**静默**退回模块自己的默认口径（教训见 README 4.79 / 5.84）。注意 `canvas` / `mcp` 两个
 * 比同族多一个 `dsh-`（历史遗留），**不是笔误** ✓。行 id 由 `dshOverlayRowIds.test.ts`
 * 与插件补丁逐条对账，改名必须两边一起改 ✓。
 */
export function renderDataRootOverlay(dataRoot: string, mcpConfigPath?: string, extra: IDshOverlayExtras = {}): string {
	const lines = [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'# 一份覆盖层里按行 id 覆盖多个模块 —— 每行读什么见下面的注释。',
	];
	// ⚠ 这份名单 = "读 `config.dataRoot` 的模块"，由 `dshPluginPackages.test.ts` 的
	// 「数据根覆盖层：行 id 落在真插件行上，且『读数据根的模块』一个不漏」那条**按源码实际读法对账**
	// ⇒ 新增一个读数据根的模块时**必须**同步这里，否则 dev 实例会去读生产数据。
	// media（2026-10-12）读它来定位 `<数据根>/media` 与 `media-store-config.json`。
	// dashboard（2026-10-13，P2 起）：它**写** `<数据根>/dashboard/layout.json`（首页编排）⇒ 也读
	// `dataRoot` ✓。⚠ 不加这行的话，dev 实例会把编排**写进生产数据根**（而且读也在生产）—— 比"读到旧数据"
	// 更糟 ✗（本插件此前全只读，所以它是新进入这份名单的）。
	// marketplace（2026-10-22）：**读写都最重的一个** —— 它把商城安装的 skill/workflow **落盘**到
	// `<数据根>/skills|workflows`，还**写** `<数据根>/installed-packages.json` 台账。
	// ⚠ 不加这行：dev 实例会把商城下载的包与台账写进**生产数据根**（且 `installed` 页签读到生产的台账）✗✗
	//   —— 比只读的那几个危险得多，这条由 `dshPluginPackages.test.ts` 按源码实际读法对账兜住。
	// ⚠ kb / canvas 单独两行（不放进上面的循环）：它们除了数据根，还要**各自的根** —— 见下。
	// xhs-note（2026-10-28）：草稿落 `<数据根>/xhs-note/` ⇒ 也读 `config.dataRoot`。
	// ⚠ 不加这行：dev 实例的草稿会写进**生产数据根**（与 marketplace 那类同病）。
	// loop（2026-10-31）：ledger / store 落在 `<数据根>/loop/` ⇒ 也读 `config.dataRoot`，
	//   否则 dev 实例会写进**生产**数据根（与 marketplace / xhs-note 同病）。
	// scheduler（2026-11-06）：`lib/sessionBinding.js` 用 `config.dataRoot` 判断任务绑定的会话是否属于**本数据根**
	//   （`<数据根>/dsh-home/sessions/...`）。经 VsSaros 启动时它靠子进程 env `VSSAROS_DATA_ROOT` 兜底也能拿对，
	//   但那只是第二道口径（不经 supervisor 起的 Host、或 env 被清掉时就退回 `~/.vssaros`，dev 任务会被判成别的数据根的）
	//   ⇒ 与其它读数据根的模块一样走 config。与 loop 同形态：这一行只有本覆盖层写（补丁里 `config: {}`），
	//   它另读的 notifyWebhook / allowTools / itemTimeoutMs / cwd 没有任何地方写入 ⇒ 整体替换不会抹掉什么。
	for (const id of ['vssaros-workflow', 'vssaros-skills', 'vssaros-media', 'vssaros-dashboard', 'vssaros-marketplace', 'vssaros-loop', 'vssaros-scheduler']) {
		lines.push(`- id: ${id}`);
		lines.push('  config:');
		lines.push(`    dataRoot: ${yamlSingleQuoted(dataRoot)}`);
	}
	// ★ 2026-11-10（用户裁决「以 dsh 侧配置为准、移除 IDE 侧配置和逻辑」）：
	//   `vssaros-kb` 与 `vssaros-web-content-import` 两行**只注入 dataRoot**。
	//   原先的 `kbRoot`（幽灵设置 `agentStudio.knowledge.storage.path`）、`kbVaults`、`kbActiveVaultId`
	//   三键全部移除 —— 知识库根由 dsh 插件自持的 `<数据根>/.kb-root.json` 决定，IDE 不再参与。
	lines.push('- id: vssaros-kb');
	lines.push('  config:');
	lines.push(`    dataRoot: ${yamlSingleQuoted(dataRoot)}`);
	lines.push('- id: vssaros-web-content-import');
	lines.push('  config:');
	lines.push(`    dataRoot: ${yamlSingleQuoted(dataRoot)}`);
	if (mcpConfigPath) {
		lines.push('- id: vssaros-dsh-mcp');
		lines.push('  config:');
		lines.push(`    path: ${yamlSingleQuoted(mcpConfigPath)}`);
	}
	// unreal：本文件里唯一**无文件**的一条（HTTP bridge ✓）—— 用户在 IDE 设置里改过 bridge 地址时，dsh 侧
	// 过去**没有等价配置键** ✗（只能靠环境变量 `VSSAROS_UNREAL_BRIDGE_URL` ✓）⇒ 设置改了、Host 仍连 8765 ✓。
	// 设置**留空**时不渲染 ✓（插件自带默认与 IDE 默认同值 `http://127.0.0.1:8765` ✓）。
	const unrealBridgeUrl = extra.unrealBridgeUrl?.trim();
	if (unrealBridgeUrl) {
		lines.push('- id: vssaros-unreal');
		lines.push('  config:');
		lines.push(`    bridgeUrl: ${yamlSingleQuoted(unrealBridgeUrl)}`);
	}
	// browser（2026-10-14）：同一条缺口 —— IDE 侧那三个设置（`sessions.agentStudio.browserCdp.{port,
	// launchDedicated,headless}`）本来**到不了 Host** ✗：Host 插件只读自己的 `config`（补丁里是 `{}`）或
	// `VSSAROS_BROWSER_*` 环境变量 ⇒ 用户在设置里关掉「自动拉起调试实例」**不生效**，插件照旧拉起一个
	// **空 profile** 的专属实例，于是"你自己的 Chrome（带登录态）"那条路被静默绕过 ✗
	//（现场＝用工具抓已登录站点时先撞登录墙，脚本侧表现为"它说我没登录"）。
	//
	// ⚠ 只写**用户显式改过**的键（`browser` 整体缺省 ⇒ 一条都不渲染）：插件自带默认与 IDE 默认同值，
	//   无差别地全写一遍会让"插件改了默认值"这件事在 Host 侧被静默钉死 ✗（与 unreal 那条同一口径 ✓）。
	const browser = extra.browser;
	if (browser && (browser.port !== undefined || browser.launchDedicated !== undefined || browser.headless !== undefined)) {
		lines.push('- id: vssaros-browser');
		lines.push('  config:');
		if (browser.port !== undefined) { lines.push(`    port: ${browser.port}`); }
		if (browser.launchDedicated !== undefined) { lines.push(`    launchDedicated: ${browser.launchDedicated}`); }
		if (browser.headless !== undefined) { lines.push(`    headless: ${browser.headless}`); }
	}
	return [...lines, ''].join('\n');
}

/**
 * {@link renderDataRootOverlay} 里的**额外行**。
 *
 * 为什么它们挤在同一份文件里（而不是各写一份覆盖层 ✗）：**同一行被两份覆盖层打时 `config` 是整体替换**
 * （README 5.101 实测 ✓）⇒ 每行必须**恰好**被写一次 ✓；而这几条（mcp / unreal / kb 与 canvas 的专属根 ✓）
 * 都只能和"它们那一行的数据根"写在**同一份**里 ✓。
 */
export interface IDshOverlayExtras {
	// ★ 2026-11-10：`kbRoot` / `kbVaults` / `kbActiveVaultId` 已删除（知识库根以 dsh 侧配置为准）。
	/** Unreal bridge 基址（IDE 设置为空时不给 ⇒ 插件用自带默认 8765 ✓）。 */
	readonly unrealBridgeUrl?: string;
	/**
	 * `browser` 插件的三个旋钮（**每个键都只在用户显式改过时才给** ⇒ 否则插件用自己的默认 ✓）。
	 *
	 * 为什么需要它：这三个键在 IDE 设置里早就有（`sessions.agentStudio.browserCdp.{port,launchDedicated,
	 * headless}`），但 Host 是独立进程、读不到 IDE 设置 ⇒ 改了**不生效** ✗（与 unreal bridge 同一条缺口，
	 * 2026-10-14 一并补上）。
	 *
	 * 为什么先管 `launchDedicated`：它决定"端口不可达时要不要自己拉起一个**空 profile** 的专属实例"。
	 * 想在**你自己那个 Chrome**（带登录态）里干活的人必须能关掉它 —— 否则登录态那条路被静默绕过 ✗。
	 */
	readonly browser?: IDshBrowserOverlayConfig;
}

/** {@link IDshOverlayExtras.browser} 的形状（三键都可选；缺省 = 不写该键）。 */
export interface IDshBrowserOverlayConfig {
	/** Chrome 远程调试端口（`--remote-debugging-port`；专属实例跑在它 +1 上）。 */
	readonly port?: number;
	/** 端口不可达时是否自己拉起专属实例（关掉 = 只在你自己那个 Chrome 里干活）。 */
	readonly launchDedicated?: boolean;
	/** 专属实例是否无头（无头下无法交互式登录）。 */
	readonly headless?: boolean;
}


// ─── Office 运行时（官方 office 技能 + 自带 Python 负载）──────────────────────

/**
 * 覆盖 dsh 0.2.2-rc.2 **官方 bundle 已插入**的 Office 行（2026-11-21）。
 *
 * `@deepseek-ai/dsh-web-app` / `dsh-sdk-app` 的 `cordis.patch.yml` 已经插入：
 * `skill-office`、`workspace-dependencies`、`office-kit`。旧实现又用 `- insert:` 挂了一份
 * `@deepseek-ai/dsh-skill-office` ⇒ 两个实例都 `registerProvider({ name: 'dsh-office' })`，
 * 真机日志 `a skill provider named "dsh-office" is already registered`，整个 entry 失效 ✗。
 *
 * 现在只按 row id 覆盖 config / disabled：
 *   · `skill-office.assetRoot` 指向随包 office 技能，`pythonEnvironment` 用随包 primary-runtime；
 *   · `workspace-dependencies.disabled=false` 顶掉官方"仅 desktop profile"的 JS 表达式，
 *     `source` 指向随包 primary-runtime，`root` 沿用官方的 DSH_HOME 安装位置；
 *   · `vssaros-office-template.runtimePath` 仍按 id 覆盖本仓插件自己的行。
 *
 * `office.node` / `office.cli` 保留在入参里兼容主进程旧装配链；0.2.2-rc.2 的
 * `dsh-skill-office` / `dsh-office-kit` schema 不再消费这两个字段，故不写进 config。
 */
export function renderOfficeOverlay(office: { readonly base: string; readonly node: string; readonly cli: string | false }): string {
	const base = office.base.replace(/[\\/]+$/, '');
	const under = (name: string) => yamlSingleQuoted(`${base}/${name}`);
	void office.node;
	void office.cli;
	return [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'# Overrides the Office rows already inserted by the official dsh-web-app / dsh-sdk-app bundles.',
		'- id: skill-office',
		'  config:',
		`    assetRoot: ${under('office-skills')}`,
		"    pythonEnvironment: 'workspace-dependencies'",
		'- id: workspace-dependencies',
		'  disabled: false',
		'  config:',
		`    source: ${under('primary-runtime')}`,
		"    root: !!js dshHomePath('dsh-runtimes', 'dsh-primary-runtime')",
		// 本仓自己的模板插件（用户自带 .docx）：它**自己**的 `cordis.patch.yml` 用 `- insert:` 建行
		// （随包安装时打进 profile）⇒ 这里只能按 id **覆盖** config，不能重复 insert（会撞行）。
		// ⚠ 顺序要求：`dshHostSupervisor` 的伴生插件清单必须在起 Host **之前**把它装进 profile，
		//   否则这一行会打印 `patch: entry "…" not found`（2026-11-02 实测：那是"没装"，不是配置错）。
		'- id: vssaros-office-template',
		'  config:',
		`    runtimePath: ${yamlSingleQuoted(base)}`,
		'',
	].join('\n');
}

/**
 * P3 侧栏布局覆盖层（默认生成；`vssaros.config.json` 里显式 `sidebarLayoutV1:false` 才不生成）。
 *
 * 同一份覆盖层做三件事，且都按 **id 覆盖已有行**（不是 `- insert:` ⇒ 不会与插件自带 patch 撞）：
 *   ① `better-sidebar` 尽力释放 vendored 的 `sidebar.right.tab.guide`：只给 `guideTakeover:false`；
 *      其余字段由上游 PrefsSchema / settings 的 volatile 值补齐。用户 live 设置仍把它改回 `true`
 *      时，VsSaros 主页仍以 `priority:-10` 的 chain entry 接管开始页，不反复写回用户设置
 *      （见 `vssaros-workbenches` 的 `installVsSarosHomeGuide`）。
 *   ② `vssaros-chat-surface` 与 ③ `vssaros-workbenches` 同步拿到同一个 `sidebarLayoutV1` 开关：
 *      前者跳过旧中栏 TabStrip / 左主页行；后者注册自家 guide 并启用 P2 右栏目录适配器。
 *      workbenches 行必须保留 `root`（同一行的 config 是整体替换 ⇒ 漏掉会让 state.json 换默认目录）。
 */
export function renderSidebarLayoutOverlay(): string {
	return [
		'# Generated by VsSaros for one Host run. Removed when the Host stops.',
		'# P3: single conversation center + VsSaros-owned right start page.',
		'- id: better-sidebar',
		'  config:',
		'    guideTakeover: false',
		'- id: vssaros-chat-surface',
		'  config:',
		'    sidebarLayoutV1: true',
		'- id: vssaros-workbenches',
		'  config:',
		"    root: !!js dshHomePath('vssaros-workbenches')",
		'    sidebarLayoutV1: true',
		'',
	].join('\n');
}


