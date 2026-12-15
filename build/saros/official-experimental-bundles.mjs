/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 安装包**默认装配**的官方实验性 bundle —— prepack-dsh-runtime.mjs、
 * incremental-profile-seed.mjs、check-dsh-release.mjs 与
 * dshSeedStartupCoverage.test.ts 的唯一真源（纯数据、无副作用）。
 *
 * 为什么需要单一真源（2026-12-11）：dev 与打包版共用
 * dsh-runtime/<pin>/profile-seed/profiles/vssaros，但「哪些官方实验 bundle
 * 进种子 / 进 dsh.profile.bundles」原先散在三个字面量清单里；dev 新装时
 * 与正式包漂移，表现为「安装包中默认开启、dev 中没有默认开启」。
 *
 * 口径来自用户截图里「实验性插件」开启的 11 项：Forge（变更请求与工作树）、会话搜索、
 * 语音输入、时间线、开发者工具（inspector）、自动授权审查、持久终端、随对话更新的标题、
 * Office 只读预览；连接器由 prepack/incremental 的 officialPluginSources 显式随包装
 * （同样进种子默认装配）。自动电脑操作（CUA）由受管 profile 的运行时迁移
 * `migrateOfficialComputerUse` 默认启用一次，不得烘进构建期种子（见 seed-package.mjs
 * 的 `assertSeedComputerUsePolicy`）。
 * 其余官方实验项（翻译、徽章、ralph、liveshare、会话续跑等）由插件管理器按需开启；
 * 追加项必须同时更新四处引用与种子，否则 dev 与安装包再次分叉。
 */
export const OFFICIAL_EXPERIMENTAL_BUNDLES = [
  '@deepseek-ai/dsh-experimental-forge-bundle',
  '@deepseek-ai/dsh-experimental-session-search',
  '@deepseek-ai/dsh-experimental-voice-input-bundle',
  '@deepseek-ai/dsh-timeline',
  '@deepseek-ai/dsh-experimental-inspector-profile',
  '@deepseek-ai/dsh-experimental-auto-review',
  '@deepseek-ai/dsh-experimental-terminal-bundle',
  '@deepseek-ai/dsh-experimental-session-titles-bundle',
  '@deepseek-ai/dsh-office-frame-forwarding-bundle',
];

/** 短名形式：OFFICIAL_BUNDLES / officialPluginSources 用目录名拼路径。 */
export const OFFICIAL_EXPERIMENTAL_BUNDLE_NAMES = OFFICIAL_EXPERIMENTAL_BUNDLES.map(name => name.replace('@deepseek-ai/', ''));

/**
 * 断言种子的 dsh.profile.bundles 与安装包默认口径一致。
 * 只查官方实验项：其余 bundle 由各自清单与种子构建流程负责。
 */
/** 断言首启必装官方清单里的实验项与安装包口径完全相同（供构建脚本对账）。 */
export function assertOfficialExperimentalNames(names) {
  const missing = OFFICIAL_EXPERIMENTAL_BUNDLE_NAMES.filter(name => !names.includes(name));
  const extra = names.filter(name => /^(dsh-experimental-(session-search|voice-input-bundle|forge-bundle|terminal-bundle|session-titles-bundle|inspector-profile|auto-review)|dsh-timeline|dsh-cua-bundle|dsh-office-frame-forwarding-bundle)$/.test(name)
    && !OFFICIAL_EXPERIMENTAL_BUNDLE_NAMES.includes(name));
  if (missing.length || extra.length) {
    throw new Error('首启必装官方实验清单漂移：缺 ' + (missing.join(', ') || '(无)') + '；多 ' + (extra.join(', ') || '(无)'));
  }
}

export function assertOfficialExperimentalBundles(bundles) {
  if (!Array.isArray(bundles)) {
    throw new Error('profile 种子的 dsh.profile.bundles 不是数组');
  }
  const missing = OFFICIAL_EXPERIMENTAL_BUNDLES.filter(name => !bundles.includes(name));
  // 只检查「默认装配的实验 bundle」；Forge bundle 的一堆 dependency（dsh-experimental-forge* /
  // dsh-experimental-worktree）是首启必装依赖，不是插件页上的默认开关项，不能在这里判为多出来的项。
  const experimentalName = /^(dsh-experimental-(session-search|voice-input-bundle|forge-bundle|session-titles-bundle|badge-skill-bundle|terminal-bundle|cot-translation-bundle|inspector-profile|plugin-market-bundle|auto-review|ralph-bundle|liveshare)|dsh-timeline|dsh-cua-bundle|dsh-deepseek-chat-import|dsh-session-auto-resume|dsh-office-frame-forwarding-bundle)$/;
  const extra = bundles.filter(name => name.startsWith('@deepseek-ai/')
    && experimentalName.test(name.replace('@deepseek-ai/', ''))
    && !OFFICIAL_EXPERIMENTAL_BUNDLES.includes(name));
  if (missing.length || extra.length) {
    throw new Error('官方实验 bundle 默认装配漂移：缺 ' + (missing.join(', ') || '(无)') + '；多 ' + (extra.join(', ') || '(无)'));
  }
}
