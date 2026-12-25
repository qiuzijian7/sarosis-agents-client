/*
 * 2026-12-25（任务 20261225-vssaros-kb-theme-and-remove-feishu-cli-ui）：
 * 知识库 UI 必须**严格跟随 VsSaros 主题**（浅色/深色实时同步）。
 *
 * 事故：知识库插件页是 Host HTTP 服务的独立 iframe 文档，父文档的 --vscode-* /
 *   --dsw-alias-* 令牌不会跨 iframe 继承 ⇒ React 组件里 var() 的最后一层深色兜底
 *   （#1e1e1e / #252526 / #cccccc ...）成了唯一生效值 ⇒ 主界面浅色时面板仍深色。
 *
 * 修法契约（本守卫钉住）：
 *   · 唯一真源 lib/themeTokens.js 的 kbThemeTokensCss() 生成两档令牌；
 *   · 明暗唯一开关 = prefers-color-scheme（宿主 dshViewHost 用 CDP
 *     Emulation.setEmulatedMedia 把它模拟成当前 IDE 主题，切主题实时重算）；
 *   · sideview.html / doc 页 / graph 页 / PAGE_CSS 都注入这两档；
 *   · page-boot.js 从同源父文档同步真实 --dsw-alias-* 令牌并监听三种变化；
 *   · React bundle 自带 --kb-fb-* 两档最后兜底，IDE webview 侧仍走 --vscode-*；
 *   · sideview.html 首屏不许再硬编码深色。
 *
 * 跑法：node dsh-plugins/vssaros-kb/scripts/check-kb-theme-follow.mjs
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { kbThemeTokensCss } from '../lib/themeTokens.js';

const HERE = new URL('.', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, HERE), 'utf8');
const CSS = kbThemeTokensCss();
const AT_LIGHT = '@media (prefers-color-scheme: light)';
const SIDEVIEW = read('../lib/web/sideview.html');
const PAGE_BOOT = read('../lib/web/page-boot.js');
const INDEX = read('../lib/index.js');
const GRAPH = read('../lib/graphPage.js');
const TSX = read('../../../src/vs/sessions/contrib/agentStudio/webview/src/kbSideview/index.tsx');
const BUNDLE = read('../lib/web/kbSideview.js');
const CHUNK = read('../lib/client.kbview.js');
const KB_EDITOR = read('../lib/web/kbEditor.js');
const SYNC = read('./sync-kb-sideview.mjs');
const TOKENS = read('../lib/themeTokens.js');
// ★ 2026-12-25 R1 整改：CodeMirror 动态 dark、IDE 侧设置页口径也要进守卫
const KB_EDITOR_TS = read('../../../src/vs/sessions/contrib/agentStudio/webview/src/kbEditor/index.ts');
const IDE_SETTINGS = read('../../../src/vs/sessions/contrib/agentStudio/browser/kbSettingsEditorPane.ts');
const PKG = read('../package.json');
const HOST = read('../../../src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts');

let pass = 0, fail = 0;
const check = (name, fn) => {
	try { fn(); pass++; console.log('PASS  ' + name); }
	catch (e) { fail++; console.log('FAIL  ' + name + ' — ' + String(e?.message ?? e)); }
};

/** 解析 CSS 段里逐行定义的 `--x: value;`（含 rgba() 值）。 */
function tokensOf(segment) {
	const out = {};
	for (const line of segment.split('\n')) {
		// ⚠ --vscode-* 里有驼峰（sideBar / textLink / focusBorder ...）⇒ 字符集必须含大写
		const m = /^\s*(--[A-Za-z0-9-]+)\s*:\s*(.+?)\s*;/.exec(line);
		if (m) { out[m[1]] = m[2]; }
	}
	return out;
}
const dark = tokensOf(CSS.slice(0, CSS.indexOf(AT_LIGHT)));
const light = tokensOf(CSS.slice(CSS.indexOf(AT_LIGHT)));
const KEYS = Object.keys(dark);
/** 语义上两档本就相同的令牌（品牌实底上的反色文字）。 */
const SAME_IN_BOTH = ['--dsw-alias-label-primary-inverted', '--vscode-button-foreground', '--vscode-badge-foreground'];

check('① 深浅两档令牌集合完整且完全一致（含 --dsw-alias-* 与 --vscode-* 两层）', () => {
	assert.ok(KEYS.length >= 35, '令牌太少，覆盖不了组件/独立文档页');
	assert.deepEqual(Object.keys(light).sort(), [...KEYS].sort());
	const dsw = KEYS.filter(k => k.startsWith('--dsw-alias-'));
	const vscode = KEYS.filter(k => k.startsWith('--vscode-'));
	assert.ok(dsw.length >= 17, 'dsw 外观令牌没覆盖 React bundle 第一层');
	assert.ok(vscode.length >= 15, 'vscode 令牌没覆盖独立文档页 / CodeMirror 第一层');
});

check('② 两档色值确实不同（浅色档不是深色档的复制）', () => {
	let changed = 0;
	for (const k of KEYS) {
		if (SAME_IN_BOTH.includes(k)) { continue; }
		assert.notEqual(light[k], dark[k], k + ' 深浅两档相同 ⇒ 切主题没变化');
		changed++;
	}
	assert.ok(changed >= 30, '变化项太少');
	assert.equal(light['--dsw-alias-label-primary'], '#0f1115', '浅色前景不是近黑');
	assert.equal(light['--dsw-alias-bg-base'], '#ffffff', '浅色页面底不是纯白');
	assert.equal(light['--dsw-alias-bg-layer-1'], '#f7f8fa', '浅色卡片没与页面拉开层次');
	assert.equal(dark['--dsw-alias-label-primary'], '#cccccc', '深色前景被改掉');
	assert.equal(dark['--dsw-alias-bg-base'], '#1e1e1e', '深色页面底被改掉');
});

check('③ color-scheme 两档都声明，且 light 档确实在媒体查询内', () => {
	assert.ok(/color-scheme:\s*dark/.test(CSS.slice(0, CSS.indexOf(AT_LIGHT))));
	assert.ok(/color-scheme:\s*light/.test(CSS.slice(CSS.indexOf(AT_LIGHT))));
	assert.ok(CSS.includes(AT_LIGHT));
	assert.ok(CSS.indexOf(AT_LIGHT) > CSS.indexOf(':root'));
});

check('④ sideview.html 注入的是同一份两档 CSS，首屏不再硬编码深色', () => {
	assert.ok(SIDEVIEW.includes(CSS.trim()), '首屏 CSS 与唯一真源不一致');
	assert.ok(SIDEVIEW.includes(AT_LIGHT));
	const firstScreen = SIDEVIEW.slice(SIDEVIEW.indexOf('html, body'), SIDEVIEW.indexOf('</style>'));
	assert.ok(/background:\s*var\(--dsw-alias-bg-base\)/.test(firstScreen), '首屏底色没走注入令牌');
	assert.ok(/color:\s*var\(--dsw-alias-label-primary\)/.test(firstScreen), '首屏前景没走注入令牌');
	assert.ok(!/#[0-9a-fA-F]{3,8}/.test(firstScreen), '首屏仍硬编码深色字面量');
	assert.ok(SYNC.includes('kbThemeTokensCss'), '生成器没引用唯一真源（改了产物不重生成会漂移）');
});

check('⑤ 运行中切主题实时生效：页内父文档令牌同步 + 宿主 CDP emulation', () => {
	for (const needle of ['syncHostTheme', 'vssaros-dsh-theme', 'matchMedia', "addEventListener('change'", 'storage', 'getComputedStyle', 'setProperty']) {
		assert.ok(PAGE_BOOT.includes(needle) && SYNC.includes(needle), 'page-boot.js/生成器缺 ' + needle);
	}
	assert.ok(HOST.includes("Emulation.setEmulatedMedia") && HOST.includes('prefers-color-scheme'),
		'宿主没用 CDP 把 prefers-color-scheme 模拟成当前 IDE 主题');
	assert.ok(HOST.includes('_emulateColorScheme(slot, scheme)') || HOST.includes('_emulateColorScheme(slot, source)'),
		'宿主切主题时没有重算 emulation 的入口');
});

check('⑥ 全部独立文档页都注入两档令牌（doc 页 / 图谱页 / 旧壳页 / CodeMirror）', () => {
	assert.ok(/const css = \[[\s\S]{0,400}kbThemeTokensCss\(\)/.test(INDEX), 'doc 页 css 没注入');
	assert.ok(INDEX.includes('${kbThemeTokensCss()}'), 'PAGE_CSS 没注入（renderShell 旧壳页）');
	assert.match(GRAPH, /extraCss:\s*kbThemeTokensCss\(\) \+ GRAPH_CSS/, '图谱页没把两档令牌拼进 extraCss');
	assert.ok(INDEX.includes("from './themeTokens.js'") && GRAPH.includes("from './themeTokens.js'"), '没引用唯一真源');
	assert.ok(KB_EDITOR.includes('--dsw-alias-label-primary') && KB_EDITOR.includes('prefers-color-scheme: light'),
		'CodeMirror 编辑器没接两档令牌 / 没按明暗设 dark 标志');
});

check('⑦ React 源码与两份产物一致：两档 --kb-fb-* 兜底 + prefers-color-scheme 浅色档', () => {
	for (const [name, src] of [['TSX', TSX], ['kbSideview.js', BUNDLE], ['client.kbview.js', CHUNK]]) {
		assert.ok(src.includes('--kb-fb-'), name + ' 缺 --kb-fb-* 兜底令牌');
		assert.ok(src.includes('prefers-color-scheme: light'), name + ' 缺浅色媒体查询');
		assert.ok(src.includes('--kb-fb-bg: #252526') && src.includes('--kb-fb-bg: #f7f8fa'), name + ' 深浅兜底值不齐');
	}
	// IDE webview 侧栏仍走 --vscode-*（不能被注入令牌抢走）
	assert.ok(TSX.includes('var(--vscode-sideBar-background'), 'IDE webview 主题变量链被破坏');
});

check('⑧ 唯一真源已登记 files 白名单（否则已装副本缺文件、插件加载失败）', () => {
	assert.ok(JSON.parse(PKG).files.includes('lib/themeTokens.js'));
});

check('⑨ 反向突变自证：浅色档照抄深色值 / 首屏硬编码深色，都会被 ②④ 抓到', () => {
	const broken = { ...light, '--dsw-alias-label-primary': dark['--dsw-alias-label-primary'] };
	assert.throws(() => {
		for (const k of KEYS) {
			if (SAME_IN_BOTH.includes(k)) { continue; }
			assert.notEqual(broken[k], dark[k]);
		}
	}, undefined, '浅色档污染成深色却没报错 ⇒ ② 无鉴别力');
	const brokenScreen = SIDEVIEW.replace('background: var(--dsw-alias-bg-base)', 'background: #252526');
	assert.notEqual(brokenScreen, SIDEVIEW);
	assert.ok(/#[0-9a-fA-F]{3,8}/.test(brokenScreen.slice(brokenScreen.indexOf('html, body'))), '突变没生效');
});

check('⑩ 报告弹层与首屏同口径：用 --dsw-alias-* 令牌而非裸深色兜底', () => {
	assert.ok(PAGE_BOOT.includes('background:var(--dsw-alias-bg-layer-1'), '报告弹层没用注入令牌');
	assert.ok(PAGE_BOOT.includes('color:var(--dsw-alias-label-primary'), '报告弹层前景没用注入令牌');
});

// ── R1 评审整改闭环（2026-12-25）──────────────────────────────────────────
check('⑪ R1 H-1：page-boot.js 的父文档/matchMedia/storage 监听成对解绑（pagehide/unload）', () => {
	assert.ok(PAGE_BOOT.includes('function cleanupThemeSync()') && PAGE_BOOT.includes('function onStorage('), '缺具名清理/回调');
	assert.ok(PAGE_BOOT.includes('themeCleanedUp'), '清理函数不幂等');
	assert.ok(PAGE_BOOT.includes("removeEventListener('vssaros-dsh-theme', syncHostTheme)"), '父文档监听没解绑');
	assert.ok(PAGE_BOOT.includes("removeEventListener('change', syncHostTheme)") || PAGE_BOOT.includes('removeListener(syncHostTheme)'), 'mq 监听没解绑');
	assert.ok(PAGE_BOOT.includes("window.removeEventListener('storage', onStorage)"), 'storage 监听没解绑');
	for (const ev of ['pagehide', 'unload']) {
		assert.ok(PAGE_BOOT.includes("window.addEventListener('" + ev + "', cleanupThemeSync)"), '缺 ' + ev + ' 注册');
		assert.ok(PAGE_BOOT.includes("window.removeEventListener('" + ev + "', cleanupThemeSync)"), '缺 ' + ev + ' 解绑');
	}
	// 生成器是真源（改产物不重生成会漂移）
	assert.ok(SYNC.includes('cleanupThemeSync') && SYNC.includes('onStorage') && SYNC.includes('unload'), '生成器缺清理闭环');
});

check('⑫ R1 H-2：kbEditor 用 Compartment 动态重配 dark，destroy 成对解绑', () => {
	assert.ok(KB_EDITOR_TS.includes('import { Compartment, EditorState }'), '没引入 Compartment');
	assert.ok(KB_EDITOR_TS.includes('new Compartment()'), '没创建 themeCompartment');
	assert.ok(KB_EDITOR_TS.includes('function buildKbTheme(isDark: boolean)') && KB_EDITOR_TS.includes('{ dark: isDark }'), 'dark 标志仍静态求值');
	assert.ok(KB_EDITOR_TS.includes('themeCompartment.reconfigure(buildKbTheme('), '变化时没 reconfigure');
	assert.ok(KB_EDITOR_TS.includes("window.matchMedia?.('(prefers-color-scheme: light)')"), '没监听明暗媒体查询');
	assert.ok(KB_EDITOR_TS.includes("addEventListener('change', onColorSchemeChange)"), '没注册 change');
	const destroy = KB_EDITOR_TS.slice(KB_EDITOR_TS.indexOf('destroy: () => {'));
	assert.ok(destroy.includes("removeEventListener('change', onColorSchemeChange)") || destroy.includes('removeListener(onColorSchemeChange)'), 'destroy 没成对解绑');
	assert.ok(KB_EDITOR.includes('reconfigure') && KB_EDITOR.includes('removeEventListener'), '产物没带上动态重配');
});

check('⑬ R1 M-1：IDE 侧设置页与 dsh 侧同口径（无独立检测行/状态锚点/重新检测按钮）', () => {
	assert.ok(!IDE_SETTINGS.includes('kbsCliStatus'), '仍残留 #kbsCliStatus');
	assert.ok(!IDE_SETTINGS.includes('🔄 重新检测'), '仍残留重新检测按钮');
	assert.ok(!IDE_SETTINGS.includes('_refreshCliStatus'), '仍残留 CLI 检测刷新函数');
	assert.ok(!/_row\(fsSec,\s*'飞书 CLI'\)/.test(IDE_SETTINGS), '仍渲染独立「飞书 CLI」检测行');
	assert.ok(IDE_SETTINGS.includes('kbsCliGuide') && IDE_SETTINGS.includes('DSH 插件页 → 连接器 → 飞书'), '官方连接器只读跳转提示被误删');
});

check('⑭ R1 M-2：图谱 Canvas 跟随明暗重绘并成对解绑，标签底不再写死单档深色', () => {
	assert.ok(/window\.matchMedia\('\(prefers-color-scheme: light\)'\)/.test(GRAPH), '没监听明暗媒体查询');
	assert.ok(GRAPH.includes("addEventListener('change', onColorSchemeChange)"), '切主题没触发重绘');
	assert.ok(GRAPH.includes("removeEventListener('change', onColorSchemeChange)") || GRAPH.includes('removeListener(onColorSchemeChange)'), 'mq 监听没解绑');
	for (const ev of ['pagehide', 'unload']) {
		assert.ok(GRAPH.includes("addEventListener('" + ev + "', cleanupGraphThemeSync)"), '缺 ' + ev + ' 注册');
		assert.ok(GRAPH.includes("removeEventListener('" + ev + "', cleanupGraphThemeSync)"), '缺 ' + ev + ' 解绑');
	}
	assert.ok(!GRAPH.includes('rgba(20,20,22,.72)'), '标签底仍是单档深色写死');
	assert.ok(GRAPH.includes("'#b45309'") && GRAPH.includes('rgba(255,255,255,.88)'), '缺浅色档高对比配色');
});

check('⑮ R1 M-2：themeTokens.js 补齐 5 个令牌且两档键集完全一致', () => {
	for (const k of ['--vscode-icon-foreground', '--vscode-input-border', '--vscode-toolbar-hoverBackground', '--vscode-widget-border', '--dsw-alias-brand-text']) {
		assert.ok(Object.hasOwn(dark, k) && Object.hasOwn(light, k), '缺令牌 ' + k);
		assert.notEqual(dark[k], light[k], k + ' 两档相同');
	}
	assert.deepEqual(Object.keys(light).sort(), [...KEYS].sort(), '两档键集不一致');
	assert.ok(TOKENS.includes('KB_THEME_DARK') && SYNC.includes('KB_THEME_DARK'), 'HOST_TOKENS 没从唯一真源派生');
});

check('⑯ R1 L-1：page-boot.js 正则转义正确且 openUrl 有 ^https?: 协议白名单', () => {
	assert.ok(PAGE_BOOT.includes("replace(/\\.md$/i, '')"), '缺 /\\.md$/i（反斜杠被模板串吞了）');
	assert.ok(PAGE_BOOT.includes("replace(/\\s+/g, ' ')"), '缺 /\\s+/g（字母 s 会被替换成空格）');
	assert.ok(!PAGE_BOOT.includes('replace(/s+/g') && !PAGE_BOOT.includes('replace(/.md$/i'), '仍残留被吞的正则');
	assert.ok(PAGE_BOOT.includes('/^https?:\\/\\//i') && PAGE_BOOT.includes('^https?:'), 'openUrl 缺 http/https 协议白名单');
});

console.log(`\n${pass}/${pass + fail} passed`);
if (fail) { process.exit(1); }
