/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Windows 安装包「安装后路径长度」预算的唯一真源（2026-12-14, Build #458）。
 *
 * Inno 的 `restartreplace` 会先把旧文件改名成 `old_*` 再替换，安装根再长一点就会在用户机器上
 * 报 `MoveFile 失败；错误代码 3`。250 是留给临时名/目录尾分隔符的余量，不是 MAX_PATH 本身。
 * `check-pack-contents.mjs`（门禁）与 `strip-before-pack.mjs`（随包运行时拷贝 filter）必须同口径，
 * 否则门禁认为超限的文件会被照拷进暂存、构建必红。
 */
export const MAX_INSTALLED_PATH = 250;
export const INSTALL_ROOT_BUDGET = (process.env.VSSAROS_INSTALL_ROOT || 'C:\\Program Files\\VsSaros').replace(/[\\/]+$/, '');
export const WIN_APP_SUB = 'resources/app';

/** `rel` 是相对打包暂存根的路径（POSIX 或 Windows 分隔符都可）。 */
export function installedPathLength(rel) {
	return `${INSTALL_ROOT_BUDGET}\\${String(rel).replace(/[\\/]+/g, '\\').replace(/^\\/, '')}`.length;
}

export function withinInstalledPathBudget(rel) {
	return installedPathLength(rel) <= MAX_INSTALLED_PATH;
}
