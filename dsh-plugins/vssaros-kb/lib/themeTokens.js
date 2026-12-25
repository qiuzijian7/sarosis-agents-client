/*
 * 2026-12-25（任务 20261225-vssaros-kb-theme-and-remove-feishu-cli-ui）：
 * 知识库插件页（/x/kb/、/x/kb/sideview、/x/kb/doc、/x/kb/graph）都是 Host 用 HTTP 服务的
 * **独立 iframe 文档**：父文档的 `--vscode-*` / `--dsw-alias-*` 令牌不会跨 iframe 继承，
 * 于是组件里 `var(--dsw-alias-*, var(--vscode-*, #1e1e1e))` 的最后一层深色兜底成了唯一生效值
 * ⇒ VsSaros 主界面浅色时右侧知识库面板仍是深色背景（用户反馈）。
 *
 * 修法照 homePage.js / vssaros-marketplace/lib/page.css 的同类范式：
 *   · 明暗唯一开关 = `prefers-color-scheme`；宿主 dshViewHost 用 CDP
 *     `Emulation.setEmulatedMedia` 把它模拟成当前 IDE 主题 / dsh「外观」，切主题时媒体查询实时重算；
 *   · 文档根节点注入两档 `--dsw-alias-*`（React bundle 的第一层）与 `--vscode-*`
 *     （独立文档页 / CodeMirror 的第一层），浅色档给完整浅色值，深色档保持 VS Code Dark+ 等价色；
 *   · 页内脚本还会尝试从同源父文档同步真实 `--dsw-alias-*` 令牌（见 page-boot.js 的
 *     syncHostTheme），拿不到（跨源 / sandbox）就靠两档 CSS 兜底，明暗仍由媒体查询跟随。
 *
 * ⚠ IDE 侧知识库侧栏（webview）自带 `--vscode-*` 变量，**不注入本段 CSS** ⇒ 两种主题下都不受影响。
 * 本文件是唯一真源：sync-kb-sideview.mjs（生成 sideview.html）、index.js（/x/kb/web/doc 页）、
 * graphPage.js（/x/kb/graph 页）都引用它，避免三份调色板漂移。
 */

/** 深色档（默认）：VS Code Dark+ 等价色 + dsh 官方深色。 */
const DARK = {
	'--dsw-alias-bg-base': '#1e1e1e',
	'--dsw-alias-bg-layer-1': '#252526',
	'--dsw-alias-bg-layer-2': '#2c2c2e',
	'--dsw-alias-bg-overlay': 'rgba(30,30,30,.95)',
	'--dsw-alias-border-l2': '#3c3c3c',
	'--dsw-alias-brand-primary': '#3794ff',
	'--dsw-alias-brand-primary-new-colorprimary-new-color': '#3794ff',
	'--dsw-alias-button-primary-fill': '#0e639c',
	'--dsw-alias-interactive-bg-active': '#37373d',
	'--dsw-alias-interactive-bg-hover': '#2a2d2e',
	'--dsw-alias-label-dimmed': '#6e7681',
	'--dsw-alias-label-primary': '#cccccc',
	'--dsw-alias-label-primary-inverted': '#ffffff',
	'--dsw-alias-label-secondary': '#9d9d9d',
	'--dsw-alias-link': '#3794ff',
	'--dsw-alias-state-business-primary': '#4d4d4d',
	'--dsw-alias-state-success-primary': '#4ec9b0',
	// ★ 2026-12-25（R1 M-2）：补齐 index.js / graphPage.js / client.js 引用但本表缺的令牌
	'--dsw-alias-brand-text': '#3794ff',
	'--vscode-icon-foreground': '#c5c5c5',
	'--vscode-input-border': '#3c3c3c',
	'--vscode-toolbar-hoverBackground': '#2a2d2e',
	'--vscode-widget-border': '#3c3c3c',
	'--vscode-editor-background': '#1e1e1e',
	'--vscode-editor-foreground': '#cccccc',
	'--vscode-editorCursor-foreground': '#cccccc',
	'--vscode-editorWidget-background': 'rgba(37,37,38,.92)',
	'--vscode-sideBar-background': '#252526',
	'--vscode-sideBar-foreground': '#cccccc',
	'--vscode-descriptionForeground': '#9d9d9d',
	'--vscode-textLink-foreground': '#3794ff',
	'--vscode-panel-border': '#3c3c3c',
	'--vscode-input-background': '#3c3c3c',
	'--vscode-input-foreground': '#cccccc',
	'--vscode-menu-background': '#252526',
	'--vscode-list-hoverBackground': '#2a2d2e',
	'--vscode-list-inactiveSelectionBackground': '#37373d',
	'--vscode-button-background': '#0e639c',
	'--vscode-button-foreground': '#ffffff',
	'--vscode-badge-background': '#4d4d4d',
	'--vscode-badge-foreground': '#ffffff',
	'--vscode-focusBorder': '#3794ff',
	'--vscode-disabledForeground': '#6e7681',
	'--vscode-foreground': '#cccccc',
};

/** 浅色档：dsh 官方浅色 + VS Code Light+ 等价色；卡片/边框刻意补出层次，避免白底白卡。 */
const LIGHT = {
	'--dsw-alias-bg-base': '#ffffff',
	'--dsw-alias-bg-layer-1': '#f7f8fa',
	'--dsw-alias-bg-layer-2': '#eceff3',
	'--dsw-alias-bg-overlay': 'rgba(247,248,250,.96)',
	'--dsw-alias-border-l2': 'rgba(0,0,0,.12)',
	'--dsw-alias-brand-primary': '#2f6bff',
	'--dsw-alias-brand-primary-new-colorprimary-new-color': '#2f6bff',
	'--dsw-alias-button-primary-fill': '#2f6bff',
	'--dsw-alias-interactive-bg-active': 'rgba(47,107,255,.12)',
	'--dsw-alias-interactive-bg-hover': 'rgba(0,0,0,.05)',
	'--dsw-alias-label-dimmed': '#81858c',
	'--dsw-alias-label-primary': '#0f1115',
	'--dsw-alias-label-primary-inverted': '#ffffff',
	'--dsw-alias-label-secondary': '#61666b',
	'--dsw-alias-link': '#2f6bff',
	'--dsw-alias-state-business-primary': '#5a6b8c',
	'--dsw-alias-state-success-primary': '#1a7f37',
	// ★ 2026-12-25（R1 M-2）：与 DARK 严格同键集（浅色档给对应的高对比值）
	'--dsw-alias-brand-text': '#2f6bff',
	'--vscode-icon-foreground': '#424242',
	'--vscode-input-border': 'rgba(0,0,0,.18)',
	'--vscode-toolbar-hoverBackground': 'rgba(0,0,0,.06)',
	'--vscode-widget-border': 'rgba(0,0,0,.12)',
	'--vscode-editor-background': '#ffffff',
	'--vscode-editor-foreground': '#0f1115',
	'--vscode-editorCursor-foreground': '#0f1115',
	'--vscode-editorWidget-background': 'rgba(247,248,250,.96)',
	'--vscode-sideBar-background': '#f7f8fa',
	'--vscode-sideBar-foreground': '#0f1115',
	'--vscode-descriptionForeground': '#61666b',
	'--vscode-textLink-foreground': '#006ab1',
	'--vscode-panel-border': 'rgba(0,0,0,.12)',
	'--vscode-input-background': '#ffffff',
	'--vscode-input-foreground': '#0f1115',
	'--vscode-menu-background': '#f7f8fa',
	'--vscode-list-hoverBackground': 'rgba(0,0,0,.05)',
	'--vscode-list-inactiveSelectionBackground': 'rgba(47,107,255,.12)',
	'--vscode-button-background': '#2f6bff',
	'--vscode-button-foreground': '#ffffff',
	'--vscode-badge-background': '#5a6b8c',
	'--vscode-badge-foreground': '#ffffff',
	'--vscode-focusBorder': '#2f6bff',
	'--vscode-disabledForeground': '#81858c',
	'--vscode-foreground': '#0f1115',
};

/** 逐行 `--x: value;` ⇒ 守卫可解析、可比对两档差异。 */
function declarations(tokens) {
	return Object.entries(tokens).map(([k, v]) => `\t${k}: ${v};`).join('\n');
}

/** 直接内联进独立文档 `<style>` 的两档令牌 CSS（纯字符串，无 DOM 依赖）。 */
export function kbThemeTokensCss() {
	return ':root {\n\tcolor-scheme: dark;\n' + declarations(DARK) + '\n}\n'
		+ '@media (prefers-color-scheme: light) {\n\t:root {\n\t\tcolor-scheme: light;\n'
		+ declarations(LIGHT).replace(/^\t/gm, '\t\t') + '\n\t}\n}\n';
}

export { DARK as KB_THEME_DARK, LIGHT as KB_THEME_LIGHT };
