/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 「Host 未运行」时给**插件页**显示的占位页（`data:` URL，零外部资源、不依赖 webServer）。
 *
 * ## 为什么需要它（2026-10-20 真机报障）
 *
 * Host 掉线时 `dshViewHost.setConnection(undefined)` 会把所有插件页清成 `about:blank`
 * ⇒ 用户看到的是**整片纯白**，而 `about:blank` 属于"加载成功"：
 *   · `did-fail-load` 不触发 ⇒ 有界重试（`dshViewLoadRetry`）不启动；
 *   · 白屏看门狗只挂聊天页 ⇒ 插件页没人管；
 *   · IDE 日志里**一行都没有**。
 * 现场（记忆库 sideview 空白）排查时必须靠 Host 日志 + 进程表反推"Host 早就不在了"。
 * ⇒ 换成这张占位页：**为什么空白、会怎么自动恢复**都写在页面上，日志也留一行。
 *
 * ## 为什么用 `data:` 而不是走 Host 的路由
 *
 * 这页的**前提**就是 Host 不在。任何需要 Host 提供资源的方案（静态页、插件路由）在
 * 这个场景下必然同样失败 ⇒ 只能自带内容。`data:` 不经过网络、不受 CSP/分区 cookie 影响。
 *
 * 普通掉线时**所有视图**都用（2026-12-06 起）：聊天页原来保持 `about:blank`，但 Host
 * 意外退出后的冷启动期就是纯白窗口；这张 `data:` 页不带 chat-surface 脚本，而看门狗在
 * `!connection` 时跳过体检 ⇒ 不会搅乱 `DSH_PAGE_IPC_REBIND` 状态机。
 * 用户主动「重启 Harness」是另一条路径：见 {@link hostRestartingPageHtml} 的停机状态页。
 */

export interface IUnavailablePageOptions {
	/** 插件页路由（如 `/x/memory/`）；显示在页面上，方便对着日志确认是哪个模块。 */
	readonly route?: string;
	/** 覆盖主标题（默认「页面暂时不可用」）。 */
	readonly title?: string;
}

const DEFAULT_TITLE = '页面暂时不可用';
const RESTARTING_TITLE = 'Harness 正在重启';
const RESTART_FAILED_TITLE = 'Harness 重启失败';

/** Host 启动失败文案上限：只展示一行经过 HTML 转义的原因，不把完整日志塞进 `data:` URL。 */
const RESTART_ERROR_MAX_CHARS = 240;

/** 本地状态页共用样式：零外部资源，`data:` URL 里不依赖 Host 的任何路由。 */
const LOCAL_PAGE_STYLE = [
	':root{color-scheme:light dark}',
	'html,body{height:100%;margin:0}',
	'body{display:flex;align-items:center;justify-content:center;padding:24px;',
	'font:13px/1.65 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;background:#1f1f1f;color:#c8c8c8}',
	'@media (prefers-color-scheme:light){body{background:#f3f3f3;color:#3b3b3b}}',
	'.card{max-width:560px}',
	'h1{margin:0 0 10px;font-size:14px;font-weight:600}',
	'p{margin:0 0 10px}',
	'.hint{opacity:.72}',
	'code{font-family:Consolas,"Courier New",monospace;background:rgba(127,127,127,.18);',
	'padding:1px 5px;border-radius:3px}',
	'.restart{display:inline-flex;align-items:center;gap:8px}',
	'.dot{width:7px;height:7px;border-radius:50%;background:#FF5A2E;animation:pulse 1.4s ease-in-out infinite}',
	'@keyframes pulse{0%,100%{opacity:.35}50%{opacity:1}}',
].join('');

function escapeHtml(value: string): string {
	return value.replace(
		/[&<>"']/g,
		ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[ch],
	);
}

function localPageHtml(title: string, body: string, bodyAttribute = ''): string {
	const safeTitle = escapeHtml(title);
	return [
		'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width,initial-scale=1">',
		`<title>${safeTitle}</title>`,
		'<style>',
		LOCAL_PAGE_STYLE,
		`</style></head><body${bodyAttribute}>`,
		body,
		'</body></html>',
	].join('');
}

/**
 * 占位页 HTML。
 *
 * 措辞三条硬要求（都是被现场逼出来的）：
 *   ① 说清**谁**不在了（dsh Host），别让人以为插件/数据坏了；
 *   ② 说清**会怎么恢复**（Host 回来就自动重载，不用重开面板）——否则用户只会去重启 IDE；
 *   ③ 带上路由，日志与页面能对上号。
 */
export function unavailablePageHtml(options: IUnavailablePageOptions = {}): string {
	const title = options.title?.trim() || DEFAULT_TITLE;
	const safeTitle = escapeHtml(title);
	const route = escapeHtml(String(options.route ?? '').trim());
	const routeLine = route
		? `<p class="hint">页面路由 <code>${route}</code></p>`
		: '';
	return localPageHtml(title, [
		'<div class="card">',
		`<h1>${safeTitle}</h1>`,
		'<p>dsh Host 没有在运行。这个页面由 Host 提供，所以现在没有内容可显示。</p>',
		'<p>Host 恢复后本页会<b>自动重新加载</b>，不需要重开面板；若 VsSaros 已经退出，请重新打开窗口。</p>',
		routeLine,
		'<p class="hint">这条占位由 IDE 显示，不是插件页面报的错 —— 插件与它的数据都没有问题。</p>',
		'</div>',
	].join(''));
}

/** `data:` URL（HTML 需要整体 `encodeURIComponent`，否则 `#`/`&` 会被当成 URL 结构）。 */
export function unavailablePageUrl(options: IUnavailablePageOptions = {}): string {
	return `data:text/html;charset=utf-8,${encodeURIComponent(unavailablePageHtml(options))}`;
}

/**
 * **Harness 重启期间**给主窗口聊天视图显示的本地状态页（`data:` URL）。
 *
 * 为什么不能再用 `about:blank`（2026-12-01 安装版真机）：点「重启 Harness」后
 * `stopping → setConnection(undefined)` 会把非插件页整片清成 about:blank，而 Host
 * 冷启动实测 13.7~16.4s；这段时间主窗口是**原生 WebContentsView**（启动面板早已移除、
 * DOM 覆盖层被盖住）⇒ 用户看到的就是没有任何说明的纯白，日志里只有一行
 * `→ about:blank：Host 连接已消失`（现已改为走本占位页）。about:blank 还属于"加载成功"，不会触发任何
 * did-fail-load / 401 重试链。
 *
 * 这张页把"正在重启 / 会自动恢复 / 长时间不动去哪看日志"写在屏幕上，且带一个稳定
 * DOM 标记供守卫与将来自证识别。它是本地内容，不依赖正在重启的 Host。
 */
export function hostRestartingPageHtml(options: { readonly error?: string } = {}): string {
	const rawError = String(options.error ?? '').trim().slice(0, RESTART_ERROR_MAX_CHARS);
	const failed = rawError.length > 0;
	const title = failed ? RESTART_FAILED_TITLE : RESTARTING_TITLE;
	return localPageHtml(title, [
		'<div class="card">',
		failed ? `<h1>${title}</h1>` : `<h1 class="restart"><span class="dot"></span>${title}</h1>`,
		failed ? '<p>后台服务没有恢复，这个页面暂时无法重新加载。</p>' : '<p>后台服务正在重启，这个页面由它提供，所以暂时没有内容可显示。</p>',
		...(failed ? [`<p>原因：<code>${escapeHtml(rawError)}</code></p>`] : []),
		failed
			? '<p>可以再点一次「重启 Harness」，或点击右上角 IDE 查看日志；数据都还在。</p>'
			: '<p>后台服务恢复后本页会<b>自动重新加载</b>，通常不需要重新打开窗口。</p>',
		'<p class="hint">如果长时间停留在这里，请点击右上角 IDE 查看日志。</p>',
		'</div>',
	].join(''), ' data-vssaros-host-restarting="1"');
}

export function hostRestartingPageUrl(options: { readonly error?: string } = {}): string {
	return `data:text/html;charset=utf-8,${encodeURIComponent(hostRestartingPageHtml(options))}`;
}

/**
 * 连接（重）建立时，这个视图要不要重新加载。
 *
 * `changed` 为假（重启前后 origin/authUrl 恰好相同，例如接管了同一份 lease）时，
 * 停在不可用状态页的视图**仍必须**重载；否则 `setConnection` 的 `!changed` 早退会让它
 * 永远停在本地状态页上。纯函数是为了这张真值表能直接被行为级断言钉住。
 */
export function shouldReloadHostUnavailableView(changed: boolean, hostUnavailable: boolean | undefined): boolean {
	return changed || hostUnavailable === true;
}
