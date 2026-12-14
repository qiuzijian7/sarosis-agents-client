/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 插件启停（方案 4.3「停用」）的纯逻辑。
 *
 * **真源是 dsh 原生的 profile 组合**：`<profile>/package.json` 的 `dsh.profile.bundles` 列表。
 * 依据（dsh 自带技能 `editing-cordis-compositions` / `cordis-composition-reference`，0.2.0-rc.2）：
 * profile 由「有序的 patch 层」组合而成，**列在 `dsh.profile.bundles` 里的包才会被组合**；
 * 方案 4.3 也写明「激活：加入 `dsh.profile.bundles`；停用：从 `bundles` 移出，**依赖与数据保留**」。
 *
 * 所以：
 * - 停用 = 从 `bundles` 移出（`dependencies` 不动 ⇒ 不用重装、数据不动）；
 * - 启用 = 加回 `bundles`；
 * - 变更要**重启 Host**（或 profile 启用 `dsh-hmr` 时热重载）才生效——这是 dsh 原生的口径，
 *   界面里如实提示；
 * - 基础组合与 VsSaros 控制桥不可停用（见 {@link DSH_UNDISABLABLE_BUNDLES}）：移出它们 Host
 *   要么起不来、要么 VsSaros 失去与 Host 的唯一通道。
 *
 * 本文件是纯逻辑（不改入参、无 I/O）；文件读写见 `electron-main/dshPluginActivationStore.ts`。
 */

import { DSH_BROWSER_PLUGIN_NAME, DSH_EGO_BROWSER_PLUGIN_NAME, DSH_EGO_PLUGIN_NAME, DSH_IMAGES_GEN_PLUGIN_NAME } from './dshHarness.js';

/**
 * 不可停用的 bundle：基础组合 / Web 应用 / VsSaros 控制桥 / Forge worktree 组合 / 门面插件。
 *
 * ★ 2026-11-17（官方 Forge UI）：`@deepseek-ai/dsh-experimental-forge-bundle` 是 worktree
 *   **工具 + GUI + `ctx.worktrees` 服务**的唯一装配入口；`@vssaros/dsh-worktree` 是 IDE 侧
 *   唯一 git 执行门面。停用任一，IDE 侧（已摘掉本地 `git worktree *` 执行）会静默失去能力。
 *
 * ⚠ 独立组合包 `@deepseek-ai/dsh-experimental-tool-worktree` **刻意不在此列**：它与 forge-bundle
 *   互斥，旧 profile 里残留的那一条由 {@link migrateOfficialWorktreeBundles} 移除。
 */
export const DSH_UNDISABLABLE_BUNDLES: readonly string[] = [
	'@deepseek-ai/dsh-base',
	'@deepseek-ai/dsh-web-app',
	'@vssaros/dsh-bridge',
	'@deepseek-ai/dsh-experimental-forge-bundle',
	'@vssaros/dsh-worktree',
];

/**
 * **默认不装配**的随包插件（2026-11-28，对标官方 `dsh-official-bundles` 的 `OPTIONAL_BUNDLES`）。
 *
 * 官方默认只挂 `dsh-base + dsh-web-app`，其余随包分发但默认关闭、由插件管理器开启；
 * 我们此前把 49 个随包插件全量装配 ⇒ Host 内装配 17–20 秒。这里只挑**与首屏无关**的几项：
 * 它们仍随包分发、仍装在 profile 里，用户随时可开（`VSSAROS_ENABLE_OPTIONAL_PLUGINS` 或插件管理器）。
 *
 * ⚠ 选取口径：不参与"打开窗口 → 打字"这条链，且缺省不可用时有明确降级：
 *   · browser       —— headless 浏览器（另起进程、占 9223/9224）
 *   · imagegen      —— 图像生成
 *   · kanban        —— 看板（拿不到工作区时本来就只打一行"正常不可用"）
 *   · dashboard     —— 仪表盘
 *   · loop          —— 循环编排
 *   · unreal        —— Unreal 集成
 * ⚠ 不要把 `dsh-kb` / `dsh-media` / `dsh-agents` / `dsh-mcp` / `dsh-bridge` 放进来：它们在首屏链上。
 */
export const DEFAULT_OFF_BUNDLED_PLUGINS: readonly string[] = [
	// ⚠ 2026-11-28：`dsh-better-sidebar` 已用**两种指标**验证过，均无收益 ⇒ 不要重复尝试：
	//   ① 页面资源数：115 → 117（不佳）；② Host 内装配：13.79s → 14.28s（不佳，波动范围内）。
	//   结论：它的 11.2MB 模块并不在冷启动装配路径上（可能按需 import），关掉只会少功能。
	// ★ 2026-12-14：`@deepseek-ai/dsh-experimental-inspector-profile`（开发者工具）不再列在这里 ——
	//   用户截图要求「实验性插件」里开启的项在安装时默认开启；它改由
	//   `migrateOfficialExperimentalDefaults` 在受管 profile 里默认启用一次，用户关闭后保留。
	//   （它曾因 Host 启动期 CPU 采样成本被归入默认关闭；这是用户明确要求开启的产品默认。）
	// ★ 2026-11-28（按 bundle 归并的 Host 启动 CPU 采样，44 个里只有少数有可测成本）：
	//   · `dsh-ego-browser` **不再默认关闭**：它的 1.8s 全是启动期子进程（FFmpeg 探测 + 录屏 worker），
	//     已按官方 `dsh-sandbox-local`「首次使用才探测」的方式延后（`common/dshEgoBrowserLazy.ts`）。
	//   · dsh-deep-ptc-mode 提供 VsSaros 的默认 deep-ptc 会话预设。它必须参与首启装配，
	//     否则新配置虽能启动 Host，却无法创建默认会话。
	//   ⚠ 刻意**不关**：`dsh-vision-router`（1.03s，纯文本模型贴图靠它）、`@vssaros/dsh-superagent`
	//     （Bot 需常驻收消息）、`@vssaros/dsh-memory`（聊天记忆）；其余 bundle 采样成本 ≈0，关了只少功能。
	'@vssaros/dsh-imagegen',
	'@vssaros/dsh-kanban',
	'@vssaros/dsh-dashboard',
	'@vssaros/dsh-loop',
	'@vssaros/dsh-unreal',
];

export const DSH_OFFICIAL_CUA_BUNDLE = '@deepseek-ai/dsh-cua-bundle';
export const DSH_RETIRED_COMPUTER_BUNDLE = '@vssaros/dsh-computer';
const OFFICIAL_CUA_DEFAULT_APPLIED = 'officialComputerUseDefaultApplied';
const IMAGES_GEN_DEFAULT_APPLIED = 'imagesGenDefaultApplied';
const BROWSER_DEFAULT_APPLIED = 'browserDefaultApplied';
const OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED = 'officialExperimentalDefaultApplied';

/**
 * 「实验性插件」页里截图开启的其余官方实验 bundle（2026-12-14）：
 * 语音输入、变更请求与工作树、连接器在种子/运行时已默认；这里补齐
 * 自动授权审查、开发者工具、持久终端、随对话更新的标题、Office 只读预览。
 * 自动电脑操作（`DSH_OFFICIAL_CUA_BUNDLE`）由 {@link migrateOfficialComputerUse} 单独默认启用。
 * 构建期默认装配由 `build/saros/official-experimental-bundles.mjs` 单一真源负责。
 */
export const DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES: readonly string[] = [
	'@deepseek-ai/dsh-experimental-auto-review',
	'@deepseek-ai/dsh-experimental-inspector-profile',
	'@deepseek-ai/dsh-experimental-terminal-bundle',
	'@deepseek-ai/dsh-experimental-session-titles-bundle',
	'@deepseek-ai/dsh-office-frame-forwarding-bundle',
];

/** 0.2.2-rc.2 官方实验会话搜索 bundle：会挂 `optional-tool-session-query` 并注册 `session_search`。 */
export const DSH_OFFICIAL_SESSION_SEARCH_BUNDLE = '@deepseek-ai/dsh-experimental-session-search';
/** 该 bundle 的顶层 group row；禁用它即可连带关掉组内的 sqlite / tool 两行。 */
export const DSH_OFFICIAL_SESSION_SEARCH_ROW_ID = 'optional-session-search';

/**
 * **一次性组合迁移**（官方升级指南 v0.2.2-alpha.2 / forge-worktree-entry）：
 * forge-bundle 与独立 `tool-worktree` 同时进 bundles 时，两份 `cordis.patch.yml` 会插出重复的
 * `worktree` / `tool-worktree` id ⇒ 组件控件只读、装配异常。
 *
 * 只在 forge-bundle **已启用**时移除独立包：用户尚未切到 Forge 的 profile 仍可继续用独立工具，
 * 不会被强行改配置。纯函数、不改入参。
 */
export function migrateOfficialWorktreeBundles(bundles: readonly string[]): { readonly next: readonly string[]; readonly removed: readonly string[] } {
	const standalone = '@deepseek-ai/dsh-experimental-tool-worktree';
	const forge = '@deepseek-ai/dsh-experimental-forge-bundle';
	if (!bundles.includes(forge)) {
		return { next: [...bundles], removed: [] };
	}
	const next = bundles.filter(b => b !== standalone);
	return { next, removed: next.length === bundles.length ? [] : [standalone] };
}

/**
 * **旧 ego 薄接入的一次性退役迁移**（2026-11-19）。
 *
 * VsSaros 改为内置第三方 `dsh-ego-browser` 后，旧 profile 的 `dsh.profile.bundles` 里可能还留着
 * `@vssaros/dsh-ego`。两者都注册 `ego_status` —— dsh 里同名工具不是"后者覆盖"，而是**整条 entry 失效**
 * ⇒ 必须摘掉旧行。与 {@link migrateOfficialWorktreeBundles} 同口径：**只有新插件已启用时才摘**，
 * 用户尚未切到新插件的 profile 不会被强行改配置。纯函数、不改入参。
 */
export function migrateRetiredEgoBundles(bundles: readonly string[]): { readonly next: readonly string[]; readonly removed: readonly string[] } {
	if (!bundles.includes(DSH_EGO_BROWSER_PLUGIN_NAME)) {
		return { next: [...bundles], removed: [] };
	}
	const next = bundles.filter(b => b !== DSH_EGO_PLUGIN_NAME);
	return { next, removed: next.length === bundles.length ? [] : [DSH_EGO_PLUGIN_NAME] };
}

export function isBundleDisableForbidden(pluginName: string): boolean {
	return DSH_UNDISABLABLE_BUNDLES.includes(pluginName.trim());
}

function readObject(value: unknown): Record<string, unknown> | undefined {
	return !!value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function withProfileBundles(pkg: Record<string, unknown>, bundles: readonly string[]): Record<string, unknown> {
	const dsh = readObject(pkg['dsh']);
	return { ...pkg, dsh: { ...dsh, profile: { ...readObject(dsh?.['profile']), bundles: [...bundles] } } };
}

/** Apply the product default once, without installing packages or changing either bundle's data or permissions. */
export function migrateOfficialComputerUse(profilePackageJson: unknown, available: boolean):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean; readonly enabled: boolean; readonly retired: boolean } {
	const pkg = readObject(profilePackageJson) ?? {};
	const current = parseProfileBundles(pkg);
	const state = readObject(pkg['vssaros']);
	const applyDefault = available && state?.[OFFICIAL_CUA_DEFAULT_APPLIED] !== true;
	const retired = current.includes(DSH_RETIRED_COMPUTER_BUNDLE);
	const enabled = applyDefault && !current.includes(DSH_OFFICIAL_CUA_BUNDLE);
	if (!retired && !applyDefault) {
		return { packageJson: pkg, changed: false, enabled, retired };
	}
	const bundles = current.filter(name => name !== DSH_RETIRED_COMPUTER_BUNDLE);
	if (enabled) {
		bundles.push(DSH_OFFICIAL_CUA_BUNDLE);
	}
	const next = enabled || retired ? withProfileBundles(pkg, bundles) : { ...pkg };
	if (applyDefault) {
		next['vssaros'] = { ...state, [OFFICIAL_CUA_DEFAULT_APPLIED]: true };
	}
	return { packageJson: next, changed: true, enabled, retired };
}

/** Seed composition is not a user choice. Transfer only the current profile's CUA membership and migration marker. */
export function preserveOfficialComputerUseChoice(seedPackageJson: Record<string, unknown>, currentPackageJson: unknown):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	return preserveBundleChoice(seedPackageJson, currentPackageJson, DSH_OFFICIAL_CUA_BUNDLE, OFFICIAL_CUA_DEFAULT_APPLIED, DSH_RETIRED_COMPUTER_BUNDLE);
}

/** Apply the creative bundle default only after the caller has confirmed installation in a managed profile. */
export function migrateImagesGenDefault(profilePackageJson: Record<string, unknown>, installed: boolean):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	return migrateInstalledBundleDefault(profilePackageJson, installed, DSH_IMAGES_GEN_PLUGIN_NAME, IMAGES_GEN_DEFAULT_APPLIED);
}

export function migrateBrowserDefault(profilePackageJson: Record<string, unknown>, installed: boolean) {
	return migrateInstalledBundleDefault(profilePackageJson, installed, DSH_BROWSER_PLUGIN_NAME, BROWSER_DEFAULT_APPLIED);
}

/**
 * Apply the product default for the remaining experimental bundles once, in a managed profile,
 * only after the caller confirmed they are shipped by the runtime (not a user install).
 * A later manual disable is preserved by the marker: `vssaros.officialExperimentalDefaultApplied`.
 */
export function migrateOfficialExperimentalDefaults(profilePackageJson: unknown, available: boolean):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean; readonly enabled: readonly string[] } {
	const pkg = readObject(profilePackageJson) ?? {};
	const state = readObject(pkg['vssaros']);
	if (!available || state?.[OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED] === true) {
		return { packageJson: pkg, changed: false, enabled: [] };
	}
	const current = parseProfileBundles(pkg);
	const enabled: string[] = [];
	for (const bundle of DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES) {
		if (!current.includes(bundle)) {
			current.push(bundle);
			enabled.push(bundle);
		}
	}
	const next = enabled.length ? withProfileBundles(pkg, current) : { ...pkg };
	next['vssaros'] = { ...state, [OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED]: true };
	return { packageJson: next, changed: true, enabled };
}

export function preserveBrowserChoice(seedPackageJson: Record<string, unknown>, currentPackageJson: unknown) {
	return preserveBundleChoice(seedPackageJson, currentPackageJson, DSH_BROWSER_PLUGIN_NAME, BROWSER_DEFAULT_APPLIED);
}

/**
 * Seed composition must not turn the experimental defaults into a user-visible switch again:
 * carry the current profile's membership and the one-shot marker for all five bundles.
 */
export function preserveOfficialExperimentalChoice(seedPackageJson: Record<string, unknown>, currentPackageJson: unknown):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	const seedBundles = parseProfileBundles(seedPackageJson);
	const current = readObject(currentPackageJson);
	const currentApplied = readObject(current?.['vssaros'])?.[OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED] === true;
	const seedState = readObject(seedPackageJson['vssaros']);
	const cleaned = seedBundles.filter(name => !DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES.includes(name));
	for (const bundle of DSH_OFFICIAL_EXPERIMENTAL_DEFAULT_BUNDLES) {
		if (isBundleEnabled(current, bundle)) {
			cleaned.push(bundle);
		}
	}
	const bundlesChanged = cleaned.length !== seedBundles.length || cleaned.some((name, i) => name !== seedBundles[i]);
	const markerChanged = currentApplied || (seedState !== undefined && OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED in seedState);
	if (!bundlesChanged && !markerChanged) {
		return { packageJson: seedPackageJson, changed: false };
	}
	const next = bundlesChanged ? withProfileBundles(seedPackageJson, cleaned) : { ...seedPackageJson };
	if (markerChanged) {
		const state = { ...seedState };
		if (currentApplied) {
			state[OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED] = true;
		} else {
			delete state[OFFICIAL_EXPERIMENTAL_DEFAULT_APPLIED];
		}
		if (Object.keys(state).length) {
			next['vssaros'] = state;
		} else {
			delete next['vssaros'];
		}
	}
	return { packageJson: next, changed: true };
}

function migrateInstalledBundleDefault(profilePackageJson: Record<string, unknown>, installed: boolean, bundle: string, marker: string):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	const state = readObject(profilePackageJson['vssaros']);
	if (!installed || state?.[marker] === true) {
		return { packageJson: profilePackageJson, changed: false };
	}
	const result = setBundleEnabled(profilePackageJson, bundle, true);
	return { packageJson: { ...result.packageJson, vssaros: { ...state, [marker]: true } }, changed: true };
}

/** The current profile, not the runtime seed, owns the creative bundle switch. */
export function preserveImagesGenChoice(seedPackageJson: Record<string, unknown>, currentPackageJson: unknown):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	return preserveBundleChoice(seedPackageJson, currentPackageJson, DSH_IMAGES_GEN_PLUGIN_NAME, IMAGES_GEN_DEFAULT_APPLIED);
}

function preserveBundleChoice(seedPackageJson: Record<string, unknown>, currentPackageJson: unknown, bundle: string, marker: string, retiredBundle?: string):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	const seedBundles = parseProfileBundles(seedPackageJson);
	const current = readObject(currentPackageJson);
	const currentEnabled = isBundleEnabled(current, bundle);
	const currentApplied = readObject(current?.['vssaros'])?.[marker] === true;
	const seedState = readObject(seedPackageJson['vssaros']);
	const cleaned = seedBundles.filter(name => name !== bundle && name !== retiredBundle);
	if (currentEnabled) {
		cleaned.push(bundle);
	}
	const bundlesChanged = cleaned.length !== seedBundles.length || cleaned.some((name, i) => name !== seedBundles[i]);
	const markerChanged = currentApplied || (seedState !== undefined && marker in seedState);
	if (!bundlesChanged && !markerChanged) {
		return { packageJson: seedPackageJson, changed: false };
	}
	const next = bundlesChanged ? withProfileBundles(seedPackageJson, cleaned) : { ...seedPackageJson };
	if (markerChanged) {
		const state = { ...seedState };
		if (currentApplied) {
			state[marker] = true;
		} else {
			delete state[marker];
		}
		if (Object.keys(state).length) {
			next['vssaros'] = state;
		} else {
			delete next['vssaros'];
		}
	}
	return { packageJson: next, changed: true };
}

/** 读 profile 组合里的 bundle 列表（`dsh.profile.bundles`）；缺省 / 非法一律当作空列表。 */
export function parseProfileBundles(profilePackageJson: unknown): string[] {
	const dsh = readObject(readObject(profilePackageJson)?.['dsh']);
	const profile = readObject(dsh?.['profile']);
	const bundles = profile?.['bundles'];
	if (!Array.isArray(bundles)) {
		return [];
	}
	return bundles.filter((b): b is string => typeof b === 'string' && !!b.trim()).map(b => b.trim());
}

/** 该包当前是否参与 profile 组合（= 是否启用）。 */
export function isBundleEnabled(profilePackageJson: unknown, pluginName: string): boolean {
	return parseProfileBundles(profilePackageJson).includes(pluginName.trim());
}

/**
 * 把 `desired` 里**还没登记**的包追加到 `dsh.profile.bundles`（2026-10-30，外部机器 P0）。
 *
 * ★ 为什么需要：dsh **只组合 `bundles` 里列出的包** —— 不在列表里的，即使 `node_modules` 装着、
 *   `dependencies` 也登记了，**一个都不会加载** ⇒ 界面退回 dsh 原生形态（没有 chat-surface / brand，
 *   `vssaros-bridge` 也不起来 ⇒ `bridge handshake did not complete`）。而真正会追加 bundles 的只有
 *   `dsh plugin add`（pnpm 那条路）：直装只写 `dependencies`，且插件"已装"时连装都不跑 ⇒
 *   bundles 永远停在模板那几项 ✗✗。
 *
 * 语义：
 *   · **只追加、不删除、不重排** ⇒ 幂等；用户手工停用（= 从 bundles 移出）不会被动回来，
 *     除非它本来就在 `desired`（随包必装清单）里 —— 那种情况本来就应该加载；
 *   · `desired` 里的空串 / 重复项自动忽略。
 */
export function mergeMissingBundles(
	profilePackageJson: unknown,
	desired: readonly string[],
): { readonly added: readonly string[]; readonly next: readonly string[]; readonly changed: boolean } {
	const current = parseProfileBundles(profilePackageJson);
	const have = new Set(current);
	const added: string[] = [];
	for (const raw of desired) {
		const name = typeof raw === 'string' ? raw.trim() : '';
		if (!name || have.has(name)) {
			continue;
		}
		have.add(name);
		added.push(name);
	}
	return { added, next: [...current, ...added], changed: added.length > 0 };
}

/**
 * **写入归属**（README 5.64）：把清单的 `owns` 声明与**当前启用状态**合起来，回答"这条数据路径现在谁在写"。
 *
 * 为什么放这里：本模块本来回答的就是"谁参与了 profile 组合" ✓ —— 写入归属是**同一个问题的另一半** ✓
 *（`owns` 的注释原文："独占写入的数据路径（单写者声明，方案 6.8）"、"插件启用时触发所有权切换" ✓）。
 *
 * ⚠ **本函数只做判定，不做执行**（别误读 ✗）：`owns` 至今**没有任何执行点**（README 5.60 的摸底 ✓）⇒
 * 这里给的是"**应当**谁在写" ✓;"IDE 侧到底停写了没有"要等各写服务的开关分支落地 ✓（README 5.64 的"仍未做"✓）。
 */
export interface IWriteOwnershipEntry {
	/** 被声明的数据路径（清单 `owns` 的原文，原样带回 ✓）。 */
	readonly path: string;
	/** 声明者（插件包名）。 */
	readonly owner: string;
	/** 对应的旧模块 id（清单 `legacyCounterpart`；没有则不带这个字段 ✓）。 */
	readonly legacyCounterpart?: string;
	/** `dsh` = 声明者已启用（由它写）；`ide` = 未启用（旧模块仍写 ✓）。 */
	readonly writer: 'dsh' | 'ide';
	/** 人读依据（界面 / 日志 / 报错直接显示 ✓）。 */
	readonly reason: string;
}

/**
 * 派生写入归属表（按插件名、再按路径**排序** ⇒ 同输入同输出，可断言 ✓）。
 *
 * `isEnabled` 用注入的判据（生产里就是本模块的 {@link isBundleEnabled} + profile 组合 ✓）⇒ 纯函数、
 * 无 I/O ✓，测试可直接喂 `() => true/false` 覆盖两条分支 ✓。
 */
export function resolveWriteOwnership(
	plugins: readonly { readonly name: string; readonly owns?: readonly string[]; readonly legacyCounterpart?: string }[],
	isEnabled: (pluginName: string) => boolean,
): readonly IWriteOwnershipEntry[] {
	const out: IWriteOwnershipEntry[] = [];
	for (const plugin of [...plugins].sort((a, b) => a.name.localeCompare(b.name))) {
		const owns = plugin.owns ?? [];
		if (!owns.length) { continue; }
		const enabled = isEnabled(plugin.name);
		for (const path of [...owns].sort()) {
			out.push({
				path,
				owner: plugin.name,
				...(plugin.legacyCounterpart ? { legacyCounterpart: plugin.legacyCounterpart } : {}),
				writer: enabled ? 'dsh' : 'ide',
				reason: enabled
					? `${plugin.name} 已启用 ⇒ 由 dsh 写${plugin.legacyCounterpart ? `，${plugin.legacyCounterpart} 应停写` : ''}`
					: `${plugin.name} 未启用 ⇒ 仍由旧模块写${plugin.legacyCounterpart ? `（${plugin.legacyCounterpart}）` : ''}`,
			});
		}
	}
	return out;
}

/**
 * 同一路径被**两个**声明者声明 ⇒ 归属无法成立（返回冲突描述，交调用方如实报错 ✓，绝不"取第一个" ✗）。
 * 返回空数组 = 无冲突 ✓。
 */
export function findWriteOwnershipConflicts(entries: readonly IWriteOwnershipEntry[]): readonly string[] {
	const seen = new Map<string, string>();
	const conflicts: string[] = [];
	for (const entry of entries) {
		const previous = seen.get(entry.path);
		if (previous && previous !== entry.owner) {
			conflicts.push(`${entry.path}：${previous} 与 ${entry.owner} 同时声明`);
		}
		seen.set(entry.path, entry.owner);
	}
	return conflicts;
}

/**
 * 启停某个包：在 `dsh.profile.bundles` 里增删。
 *
 * 返回新的 package.json 对象（**不改入参**）与是否发生了变化；其它字段、`dependencies`
 * 与既有顺序都保留（启用时追加到末尾；禁用时保留其余项的相对顺序）。
 * `pluginName` 为空或属于 {@link DSH_UNDISABLABLE_BUNDLES} 时不改动（调用方据此报错）。
 */
export function setBundleEnabled(profilePackageJson: unknown, pluginName: string, enabled: boolean):
	{ readonly packageJson: Record<string, unknown>; readonly changed: boolean } {
	const pkg = readObject(profilePackageJson) ?? {};
	const name = pluginName.trim();
	if (!name || isBundleDisableForbidden(name)) {
		return { packageJson: pkg, changed: false };
	}
	const bundles = parseProfileBundles(pkg);
	const has = bundles.includes(name);
	if (enabled === has) {
		return { packageJson: pkg, changed: false };
	}
	const next = enabled ? [...bundles, name] : bundles.filter(b => b !== name);
	return { packageJson: withProfileBundles(pkg, next), changed: true };
}

// ─── HMR（改完组合是"热重载"还是"需重启"的判断依据）─────────────────────────────

/** HMR 的 loader 行 id（由 base bundle 提供；见 `@deepseek-ai/dsh-hmr` README）。 */
export const DSH_HMR_ENTRY_ID = 'hmr';

/**
 * - `active`：HMR 生效——改 profile 组合会被串行热重载（约 2 秒：chokidar 写稳定窗口 + debounce）；
 * - `disabled`：profile patch 显式停用了 `hmr` 行（或未提供 profileContext）→ 改动要重启 Host 才生效；
 * - `unknown`：patch 里没有相关条目，无法从文件判断（界面按"若未生效请重启"提示）。
 */
export type DshHmrState = 'active' | 'disabled' | 'unknown';

/**
 * 从 profile 的 `cordis.patch.yml` **文本**判断 HMR 行是否被显式覆盖。
 *
 * 只做行级扫描、不解析 YAML（我们不引 YAML 依赖）：定位 `- id: <hmr>` 条目，然后在它之后
 * 直到下一个同级条目之前找 `disabled:`；`true` → 停用，`false`/缺省 → 启用，`!!js` 表达式 → unknown。
 * 没有任何 `hmr` 条目时返回 `unknown`（条目来自 base bundle，patch 里看不到）。
 */
export function parseHmrPatchState(patchText: unknown): DshHmrState {
	if (typeof patchText !== 'string' || !patchText.trim()) {
		return 'unknown';
	}
	const lines = patchText.split(/\r?\n/);
	const idRe = new RegExp(`^\\s*-\\s*id:\\s*['"]?${DSH_HMR_ENTRY_ID}['"]?\\s*(#.*)?$`);
	for (let i = 0; i < lines.length; i++) {
		if (!idRe.test(lines[i])) {
			continue;
		}
		for (let j = i + 1; j < lines.length; j++) {
			const line = lines[j];
			// 下一个条目开始 ⇒ 本条目结束
			if (/^\s*-\s/.test(line)) {
				break;
			}
			const m = /^\s*disabled:\s*(.*?)\s*$/.exec(line);
			if (!m) {
				continue;
			}
			const value = m[1];
			if (/^(true|yes)$/i.test(value)) {
				return 'disabled';
			}
			if (/^(false|no|null|~)$/i.test(value) || value === '') {
				return 'active';
			}
			// !!js 表达式等：运行期才知道
			return 'unknown';
		}
		return 'active';
	}
	return 'unknown';
}

/** 把字符串里"在正则里有意义"的字符转义（条目 id 可能带 `.` / `+` 等）。 */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 取一行的缩进（用于把新写的 `disabled:` 对齐到同一条目既有属性的缩进）。 */
function indentOf(line: string): string {
	return /^(\s*)/.exec(line)?.[1] ?? '  ';
}

/**
 * 在 profile 的 `cordis.patch.yml` **文本**里写/删某个条目的 `disabled` 覆盖（**行级启停的文件级通路**）。
 *
 * 为什么要有它：Host 的实时重组在 VsSaros 的启动路径上必然失败（README 4.51——dsh 的
 * `reconcileProfilePatches()` 要求 root Include entry），那时用户点"禁用某一行"就会**白点**。
 * 这条路与 {@link setBundleEnabled}（改 `dsh.profile.bundles`）同源：**写盘**，由 HMR 或下次启动生效。
 *
 * 落盘形态与 dsh 自己写的一致（`dsh-plugin-manager`：`setIn(["disabled"], !enabled)`）：
 * `enabled:false` ⇒ 写 `disabled: true`；`enabled:true` ⇒ **删掉**该键（回到"由 base bundle 提供"）。
 * 只认**顶层**条目（`- id:` 顶格）——与 dsh 的 `findLastIndex(… !item.has("insert"))` 同口径：
 * `insert:` 里面那一行是**补丁内容**、不是可覆盖的条目；同 id 多条时取**最后**一条、给了 {@link moduleName}
 * 时还要求条目自带的 `name` 与它一致（都是 dsh `expectedName` 判定的一部分）。
 * 另一处有意的偏离：**启用时我们删掉这个键**（条目只剩 id/name 时整条删掉），而 dsh 是写成
 * `disabled: false`——两者对 dsh 的读取完全等价（缺省即启用），但我们的写法不会在 patch 里攒下空条目。
 *
 * 与 {@link parseHmrPatchState} 同一套做法：**行级编辑、不引 YAML 依赖**，保留既有注释与缩进风格。
 * 返回 `changed:false` 表示"本来就是这个状态"（幂等；调用方据此不必写盘、也不必报变更）。
 */
export function setRowDisabledOverride(patchText: unknown, rowId: string, enabled: boolean, moduleName?: string): { readonly text: string; readonly changed: boolean } {
	const source = typeof patchText === 'string' ? patchText : '';
	const id = rowId.trim();
	if (!id) {
		return { text: source, changed: false };
	}
	const eol = source.includes('\r\n') ? '\r\n' : '\n';
	const lines = source.trim() === '' ? [] : source.split(/\r?\n/);

	/** 顶层条目的行区间终点（到下一个顶格 `- ` 为止）。 */
	const rowEnd = (start: number): number => {
		for (let j = start + 1; j < lines.length; j++) {
			if (/^-\s/.test(lines[j])) {
				return j;
			}
		}
		return lines.length;
	};
	/** 条目自己写的 `name:`（没有就是 `undefined`）。 */
	const rowName = (start: number): string | undefined => {
		for (let j = start + 1; j < rowEnd(start); j++) {
			const m = /^\s*name:\s*(.*?)\s*$/.exec(lines[j]);
			if (m) {
				return m[1].replace(/^['"]|['"]$/g, '');
			}
		}
		return undefined;
	};

	// 与 dsh 的条目匹配**同口径**：取**最后**一条满足条件的顶层条目（补丁是"后者覆盖前者"），
	// 且给了 `moduleName` 时，条目自带的 `name` 必须与它一致（dsh 的 `expectedName` 判定：
	// 同名不同 name 的行是"换过模块的残留"，不该被当成目标）。
	const idPattern = new RegExp(`^-\\s*id:\\s*['"]?${escapeRegExp(id)}['"]?\\s*(?:#.*)?$`);
	let target = -1;
	for (let i = 0; i < lines.length; i++) {
		if (!idPattern.test(lines[i])) {
			continue;
		}
		const name = rowName(i);
		if (moduleName === undefined || name === undefined || name === moduleName) {
			target = i;
		}
	}

	// 没有该条目：只有"停用"需要落一条覆盖（启用 = 没有覆盖 = 本来就启用）
	if (target < 0) {
		if (enabled) {
			return { text: source, changed: false };
		}
		const next = [...lines];
		// 先吃掉尾随空行（`'- id: other\n'` 会 split 出末尾空串），再补**恰好一个**空行作分隔
		while (next.length > 0 && next[next.length - 1].trim() === '') {
			next.pop();
		}
		if (next.length > 0) {
			next.push('');
		}
		next.push(`- id: ${id}`, '  disabled: true');
		return { text: `${next.join(eol)}${eol}`, changed: true };
	}

	// 条目的行区间 [target, end)
	const end = rowEnd(target);
	let disabledAt = -1;
	for (let j = target + 1; j < end; j++) {
		if (/^\s*disabled:\s*/.test(lines[j])) {
			disabledAt = j;
			break;
		}
	}

	if (!enabled) {
		if (disabledAt >= 0) {
			if (/^\s*disabled:\s*(?:true|yes)\s*(?:#.*)?$/i.test(lines[disabledAt])) {
				return { text: source, changed: false };   // 已经是停用态 ⇒ 幂等
			}
			const next = [...lines];
			next[disabledAt] = `${indentOf(lines[disabledAt])}disabled: true`;
			return { text: next.join(eol), changed: true };
		}
		// 追加到**条目末尾**（dsh 的 `document.setIn` 就是把键加到 map 末尾）——而不是紧跟 id，
		// 这样"同一个文件里我们写的行"和"dsh 自己写的行"长得一样（便于人工比对与 diff）
		let insertAt = end;
		while (insertAt > target + 1 && lines[insertAt - 1].trim() === '') {
			insertAt--;
		}
		const next = [...lines];
		next.splice(insertAt, 0, '  disabled: true');
		return { text: next.join(eol), changed: true };
	}

	// 启用：删掉 `disabled`；若该条目剩余内容只有 id / name（没有 config 等实质项）⇒ **连条目一起删**
	// （与 dsh 自己的清理同口径：它会把"删掉 config 后只剩 id/name"的条目整行删除）
	if (disabledAt < 0) {
		return { text: source, changed: false };
	}
	const remaining = lines.slice(target + 1, end).filter((_, offset) => target + 1 + offset !== disabledAt);
	const meaningful = remaining
		.map(line => line.trim())
		.filter(trimmed => trimmed !== '' && !trimmed.startsWith('#'));
	const onlyIdentity = meaningful.every(trimmed => /^(?:id|name):\s*/.test(trimmed));
	const next = [...lines];
	if (onlyIdentity) {
		next.splice(target, end - target);
	} else {
		next.splice(disabledAt, 1);
	}
	return { text: next.join(eol), changed: true };
}

/**
 * **官方 / legacy `session_search` 二选一**（2026-11-21，方案 A）。
 *
 * 默认 `legacySessionSearch=false`：清理历史修复写下的 `optional-session-search disabled` 覆盖，
 * 让官方 `@deepseek-ai/dsh-tool-session-query` 的内容级 `session_search` 生效；本仓
 * `vssaros-sessions` 默认不注册同名工具。
 *
 * 应急回退 `legacySessionSearch=true`：反过来禁用官方 group，避免与本仓轻量实现重名
 * （dsh 同名工具不是覆盖，而是整条 entry 失效）。不删 bundle、不动 runtime、不改用户数据。
 */
export function syncOfficialSessionSearchRows(
	patchText: unknown,
	bundles: readonly string[],
	legacySessionSearch: boolean,
): { readonly text: string; readonly changed: boolean } {
	const source = typeof patchText === 'string' ? patchText : '';
	if (!bundles.some(bundle => bundle.trim() === DSH_OFFICIAL_SESSION_SEARCH_BUNDLE)) {
		return { text: source, changed: false };
	}
	// setRowDisabledOverride(enabled=true) 会删掉旧 `disabled` 覆盖；enabled=false 会写入覆盖。
	return setRowDisabledOverride(source, DSH_OFFICIAL_SESSION_SEARCH_ROW_ID, !legacySessionSearch);
}

/** profile package.json 的落盘格式：2 空格缩进 + 末尾换行（与 dsh 自己写的形态一致）。 */
export function serializeProfilePackageJson(profilePackageJson: unknown): string {
	return `${JSON.stringify(readObject(profilePackageJson) ?? {}, null, 2)}\n`;
}
