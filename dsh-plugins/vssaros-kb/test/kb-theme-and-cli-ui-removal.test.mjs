// @vssaros/dsh-kb — 主题跟随 + 移除独立检测行回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-theme-and-cli-ui-removal.test.mjs
//
// 覆盖：
//   ① 知识库全部视图的明暗两档令牌（prefers-color-scheme 浅色档、首屏不硬编码深色、切主题实时机制）；
//   ② 移除「独立检测行」后设置页无死绑定、保存/同步链路仍在、官方连接器状态提示不回退；
//   ③ 后台仍统一使用官方 @deepseek-ai/dsh-feishu 的 lark-cli，且 /api/feishu-cli 后端路由保留。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { kbThemeTokensCss } from '../lib/themeTokens.js';
import { effectiveKbProfile } from '../lib/core/kbFeishuApp.js';

const HERE = new URL('.', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, HERE), 'utf8');
const AT_LIGHT = '@media (prefers-color-scheme: light)';
const CSS = kbThemeTokensCss();
const SIDEVIEW = read('../lib/web/sideview.html');
const PAGE_BOOT = read('../lib/web/page-boot.js');
const INDEX = read('../lib/index.js');
const GRAPH = read('../lib/graphPage.js');
const CLIENT = read('../lib/client.js');
const BUNDLE = read('../lib/web/kbSideview.js');
const CHUNK = read('../lib/client.kbview.js');
const KB_EDITOR = read('../lib/web/kbEditor.js');
const SYNC = read('../scripts/sync-kb-sideview.mjs');
const TOKENS = read('../lib/themeTokens.js');
// ★ 2026-12-25 R1 整改：CodeMirror 动态 dark、IDE 侧设置页口径也要进回归
const KB_EDITOR_TS = read('../../../src/vs/sessions/contrib/agentStudio/webview/src/kbEditor/index.ts');
const IDE_SETTINGS = read('../../../src/vs/sessions/contrib/agentStudio/browser/kbSettingsEditorPane.ts');
const PKG = JSON.parse(read('../package.json'));
const HOST = read('../../../src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts');
const TSX = read('../../../src/vs/sessions/contrib/agentStudio/webview/src/kbSideview/index.tsx');

/** 逐行解析一段 CSS 的 `--x: value;`（变量名含驼峰）。 */
function tokensOf(segment) {
	const out = {};
	for (const line of segment.split('\n')) {
		const m = /^\s*(--[A-Za-z0-9-]+)\s*:\s*(.+?)\s*;/.exec(line);
		if (m) { out[m[1]] = m[2]; }
	}
	return out;
}
const dark = tokensOf(CSS.slice(0, CSS.indexOf(AT_LIGHT)));
const light = tokensOf(CSS.slice(CSS.indexOf(AT_LIGHT)));
const KEYS = Object.keys(dark);
const SAME_IN_BOTH = ['--dsw-alias-label-primary-inverted', '--vscode-button-foreground', '--vscode-badge-foreground'];

test('主题令牌：深浅两档键集合一致、色值确实两档、color-scheme 两档声明', () => {
	assert.deepEqual(Object.keys(light).sort(), [...KEYS].sort());
	assert.ok(KEYS.length >= 35);
	let changed = 0;
	for (const k of KEYS) {
		if (SAME_IN_BOTH.includes(k)) { continue; }
		assert.notEqual(light[k], dark[k], k + ' 深浅两档相同');
		changed++;
	}
	assert.ok(changed >= 30);
	assert.equal(light['--dsw-alias-label-primary'], '#0f1115');
	assert.equal(light['--dsw-alias-bg-layer-1'], '#f7f8fa');
	assert.equal(dark['--dsw-alias-label-primary'], '#cccccc');
	assert.match(CSS.slice(0, CSS.indexOf(AT_LIGHT)), /color-scheme:\s*dark/);
	assert.match(CSS.slice(CSS.indexOf(AT_LIGHT)), /color-scheme:\s*light/);
});

test('sideview.html 首屏注入同一份两档 CSS，且不再硬编码深色', () => {
	assert.ok(SIDEVIEW.includes(CSS.trim()));
	const firstScreen = SIDEVIEW.slice(SIDEVIEW.indexOf('html, body'), SIDEVIEW.indexOf('</style>'));
	assert.match(firstScreen, /background:\s*var\(--dsw-alias-bg-base\)/);
	assert.match(firstScreen, /color:\s*var\(--dsw-alias-label-primary\)/);
	assert.doesNotMatch(firstScreen, /#[0-9a-fA-F]{3,8}/);
	assert.ok(SYNC.includes('kbThemeTokensCss'));
});

test('运行中切换主题实时生效：页内令牌同步 + 宿主 CDP emulation', () => {
	for (const needle of ['syncHostTheme', 'vssaros-dsh-theme', 'matchMedia', "addEventListener('change'", 'storage', 'setProperty']) {
		assert.ok(PAGE_BOOT.includes(needle), 'page-boot.js 缺 ' + needle);
	}
	assert.match(HOST, /Emulation\.setEmulatedMedia/);
	assert.match(HOST, /prefers-color-scheme/);
	assert.match(HOST, /_emulateColorScheme\(slot, (?:scheme|source)\)/);
});

test('全部独立文档页与编辑器都接两档令牌，files 白名单已登记真源', () => {
	assert.match(INDEX, /const css = \[[\s\S]{0,400}kbThemeTokensCss\(\)/);
	assert.ok(INDEX.includes('${kbThemeTokensCss()}'));
	assert.match(GRAPH, /extraCss:\s*kbThemeTokensCss\(\) \+ GRAPH_CSS/);
	assert.ok(KB_EDITOR.includes('--dsw-alias-label-primary') && KB_EDITOR.includes('prefers-color-scheme: light'));
	assert.ok(PKG.files.includes('lib/themeTokens.js'));
});

test('React 源码与两份产物一致：--kb-fb-* 两档兜底；IDE webview 仍走 --vscode-*', () => {
	for (const src of [TSX, BUNDLE, CHUNK]) {
		assert.ok(src.includes('--kb-fb-'));
		assert.ok(src.includes('prefers-color-scheme: light'));
		assert.ok(src.includes('--kb-fb-bg: #252526') && src.includes('--kb-fb-bg: #f7f8fa'));
	}
	assert.ok(TSX.includes('var(--vscode-sideBar-background'));
});

test('独立检测行移除后设置页无死绑定，官方连接器状态提示仍在', () => {
	for (const src of [TSX, CLIENT, BUNDLE, CHUNK]) {
		assert.ok(!src.includes('data-kb-feishu-cli-status'));
		assert.ok(!src.includes('checkCli'));
		assert.ok(!src.includes("api('feishu-cli'"));
		assert.ok(!src.includes('重新检测'));
		assert.ok(!src.includes('只读检测'));
		assert.ok(!src.includes('飞书 CLI'));
	}
	assert.ok(TSX.includes('data-kb-feishu-official'));
	assert.ok(CLIENT.includes('data-kb-feishu-official'));
	assert.ok(BUNDLE.includes('data-kb-feishu-official'));
});

test('设置页打开/保存/同步等入口仍在（无死按钮）', () => {
	for (const src of [TSX, CLIENT]) {
		assert.ok(src.includes('loadSettings'));
		assert.ok(src.includes('kb-settings'));
		assert.ok(src.includes('feishu-sync'));
		assert.ok(src.includes('feishu-spaces'));
	}
	assert.ok(PAGE_BOOT.includes('/x/kb/api/view-data'));
});

test('后台仍统一使用官方连接器 lark-cli，官方已连接时忽略历史本地凭据', () => {
	assert.match(INDEX, /KB_DEFAULT_LARK_CLI/);
	assert.match(INDEX, /@deepseek-ai',\s*'dsh-feishu'/);
	assert.match(INDEX, /@larksuite',\s*'cli',\s*'bin'/);
	assert.match(INDEX, /cliPath:\s*String\(feishuCfg\.cliPath \?\? ''\)\.trim\(\) \|\| KB_DEFAULT_LARK_CLI/);
	assert.equal(effectiveKbProfile(true, 'cli_legacy'), '');
	assert.equal(effectiveKbProfile(false, 'cli_legacy'), 'cli_legacy');
});

test('/api/feishu-cli 后端路由保留（其它守卫与脚本仍依赖），但前端不再调用', () => {
	assert.match(INDEX, /\$\{ROUTE_PREFIX\}\/api\/feishu-cli/);
	assert.ok(!TSX.includes("api('feishu-cli'") && !CLIENT.includes("api('feishu-cli'"));
});

// ── R1 评审整改闭环（2026-12-25）──────────────────────────────────────────
test('R1 H-1：page-boot.js 主题监听成对解绑（pagehide / unload 幂等清理）', () => {
	assert.ok(PAGE_BOOT.includes('function cleanupThemeSync()') && PAGE_BOOT.includes('function onStorage('));
	assert.ok(PAGE_BOOT.includes('themeCleanedUp'), '清理函数不幂等');
	assert.ok(PAGE_BOOT.includes("removeEventListener('vssaros-dsh-theme', syncHostTheme)"));
	assert.ok(PAGE_BOOT.includes("removeEventListener('change', syncHostTheme)") || PAGE_BOOT.includes('removeListener(syncHostTheme)'));
	assert.ok(PAGE_BOOT.includes("window.removeEventListener('storage', onStorage)"));
	for (const ev of ['pagehide', 'unload']) {
		assert.ok(PAGE_BOOT.includes("window.addEventListener('" + ev + "', cleanupThemeSync)"));
		assert.ok(PAGE_BOOT.includes("window.removeEventListener('" + ev + "', cleanupThemeSync)"));
	}
	assert.ok(SYNC.includes('cleanupThemeSync') && SYNC.includes('onStorage'), '生成器（真源）缺清理闭环');
});

test('R1 H-2：kbEditor/index.ts 用 Compartment + reconfigure，destroy 成对解绑', () => {
	assert.ok(KB_EDITOR_TS.includes('import { Compartment, EditorState }'));
	assert.ok(KB_EDITOR_TS.includes('new Compartment()'));
	assert.ok(KB_EDITOR_TS.includes('function buildKbTheme(isDark: boolean)') && KB_EDITOR_TS.includes('{ dark: isDark }'));
	assert.ok(KB_EDITOR_TS.includes('themeCompartment.reconfigure(buildKbTheme('));
	assert.ok(KB_EDITOR_TS.includes("window.matchMedia?.('(prefers-color-scheme: light)')"));
	assert.ok(KB_EDITOR_TS.includes("addEventListener('change', onColorSchemeChange)"));
	const destroy = KB_EDITOR_TS.slice(KB_EDITOR_TS.indexOf('destroy: () => {'));
	assert.ok(destroy.includes("removeEventListener('change', onColorSchemeChange)") || destroy.includes('removeListener(onColorSchemeChange)'));
	assert.ok(KB_EDITOR.includes('reconfigure') && KB_EDITOR.includes('removeEventListener'), '产物没带上动态重配');
});

test('R1 M-1：IDE 侧设置页不含 #kbsCliStatus / 重新检测 / 独立「飞书 CLI」检测行', () => {
	assert.ok(!IDE_SETTINGS.includes('kbsCliStatus'));
	assert.ok(!IDE_SETTINGS.includes('🔄 重新检测'));
	assert.ok(!IDE_SETTINGS.includes('_refreshCliStatus'));
	assert.ok(!/_row\(fsSec,\s*'飞书 CLI'\)/.test(IDE_SETTINGS));
	assert.ok(!IDE_SETTINGS.includes('本页仅做只读检测'));
	assert.ok(IDE_SETTINGS.includes('kbsCliGuide') && IDE_SETTINGS.includes('DSH 插件页 → 连接器 → 飞书'),
		'官方连接器只读跳转提示被误删');
});

test('R1 M-2：graphPage.js 监听明暗重绘并成对解绑，且不再写死单档深色标签底', () => {
	assert.match(GRAPH, /window\.matchMedia\('\(prefers-color-scheme: light\)'\)/);
	assert.ok(GRAPH.includes("addEventListener('change', onColorSchemeChange)"), '切主题没触发重绘');
	assert.ok(GRAPH.includes("removeEventListener('change', onColorSchemeChange)") || GRAPH.includes('removeListener(onColorSchemeChange)'));
	for (const ev of ['pagehide', 'unload']) {
		assert.ok(GRAPH.includes("addEventListener('" + ev + "', cleanupGraphThemeSync)"));
		assert.ok(GRAPH.includes("removeEventListener('" + ev + "', cleanupGraphThemeSync)"));
	}
	assert.ok(!GRAPH.includes('rgba(20,20,22,.72)'), '标签底仍是单档深色写死');
	assert.ok(GRAPH.includes("'#b45309'") && GRAPH.includes('rgba(255,255,255,.88)'), '缺浅色档高对比配色');
});

test('R1 M-2：themeTokens.js 补齐 5 个令牌，DARK/LIGHT 键集完全一致', () => {
	for (const k of ['--vscode-icon-foreground', '--vscode-input-border', '--vscode-toolbar-hoverBackground', '--vscode-widget-border', '--dsw-alias-brand-text']) {
		assert.ok(Object.hasOwn(dark, k) && Object.hasOwn(light, k), '缺令牌 ' + k);
		assert.notEqual(dark[k], light[k], k + ' 两档相同');
	}
	assert.deepEqual(Object.keys(light).sort(), [...KEYS].sort());
	assert.ok(TOKENS.includes('KB_THEME_DARK') && SYNC.includes('KB_THEME_DARK'), 'HOST_TOKENS 没从唯一真源派生');
});

test('R1 L-1：page-boot.js 含 /\\.md$/i 与 /\\s+/g，openUrl 校验 ^https?:', () => {
	assert.ok(PAGE_BOOT.includes("replace(/\\.md$/i, '')"));
	assert.ok(PAGE_BOOT.includes("replace(/\\s+/g, ' ')"));
	assert.ok(!PAGE_BOOT.includes('replace(/s+/g') && !PAGE_BOOT.includes('replace(/.md$/i'));
	assert.ok(PAGE_BOOT.includes('/^https?:\\/\\//i') && PAGE_BOOT.includes('^https?:'));
});

test('反向突变自证：浅色档照抄深色值 / 首屏硬编码深色，都会被断言抓到', () => {
	const broken = { ...light, '--dsw-alias-label-primary': dark['--dsw-alias-label-primary'] };
	assert.throws(() => {
		for (const k of KEYS) {
			if (SAME_IN_BOTH.includes(k)) { continue; }
			assert.notEqual(broken[k], dark[k]);
		}
	});
	const brokenScreen = SIDEVIEW.replace('background: var(--dsw-alias-bg-base)', 'background: #252526');
	assert.match(brokenScreen.slice(brokenScreen.indexOf('html, body')), /#[0-9a-fA-F]{3,8}/);
});
