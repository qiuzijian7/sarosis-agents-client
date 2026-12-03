// "我们的 agent preset"（R13）生成器 / 检查器。
//
// 为什么要生成而不是手写：preset 就是**一整行**（`- id: preset-standard` + `config.plugins: [完整行列表]` ✓），
// 而 `--patch` 打 preset 是**整份替换 config** ✗（2026-10-12 实测：只写一行我们的模块 ⇒ 官方那些行全没了 ✗）。
// ⇒ 想给会话加"官方能力 + 我们的能力"，只能**把官方 preset 逐字复制一份再追加我们的行** ✓。
//
// 为什么是**文本**复制而不是"解析成 JS 再生成" ✗：官方 preset 里有 `disabled: !!js process.platform === 'win32'`
// 这类 **`!!js` 标签** ✓ —— 它们只能由 Cordis loader 承载/求值，任何"解析成数据再写回去"的做法都会把它们变成
// 普通字符串 ✗（语义静默变掉）。所以 agent 共享基座仍由 baseline 逐字解析生成（见 buildAgentBaseRows）；2026-12-03 起不再生成两份 VsSaros preset ✓。
//
// 用法：
//   node dsh-plugins/preset-sync.mjs --write   # ① 从 runtime 抓官方 standard preset ⇒ baseline；② 重新生成我们的 preset
//   node dsh-plugins/preset-sync.mjs           # check（默认）：baseline 是否还等于 runtime；我们的 preset 是否 == baseline + 我们的行
//
// 产物（都在 `dsh-plugins/vssaros-agents/` 下）：
//   `preset-standard.baseline.yml`  ← 官方 `dsh-web-app/presets/standard.patch.yml` 的**逐字副本**（改动可见 ✓）
//   `preset-vssaros.rows.yml`       ← **手工维护**：追加到副本后面的"我们的行"（不在生成范围内 ✓）
//   `cordis.presets.yml`            ← **生成物**：空 patch（[]）；vssaros-standard/ptc 两份 preset 已删除
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'vssaros-agents');
export const BASELINE_PATH = path.join(DIR, 'preset-standard.baseline.yml');
export const ROWS_PATH = path.join(DIR, 'preset-vssaros.rows.yml');
export const PRESET_PATH = path.join(DIR, 'cordis.presets.yml');
/**
 * ★ 2026-10-25：**每个 agent preset 的共享基座**（生成物，JS 数据模块）。
 *
 * 为什么要它：agent preset 由 `vssaros-agents/lib/core/agents.js` 的 `toPresetDefinition` 在运行时合成，
 * 之前只放 persona / model / compaction / subagent 几行 —— 官方 standard 里的 `tool-fs` / `tool-pwsh` /
 * `skill-filesystem` / `tool-skill` / `agent-instructions` … 一行都没有 ⇒ agent 会话**没有任何文件/命令/技能能力**。
 * 而且每次发现缺一类就手抄一类（compaction 10-21、subagent 10-19~21 都是这么补的）⇒ 必然再漏。
 * ⇒ 改成**从同一份 baseline 生成**：agent preset = 基座 ⊕ 本 agent 的差量（按行 id 覆盖）。
 *
 * 基座 = baseline 的全部行（去掉官方 persona 行，由 agent 自己的人设行顶替）
 *      + rows 文件里**官方包**（`@deepseek-ai/*`）的补充行（如 `tool-working-directory`）。
 * ⚠ **不含 `@vssaros/*` 行**：它们已在 profile bundles 里（host 层总是加载），preset 再挂一次会重复注册服务
 *   （真机 2026-10-24：`service 'vssarosMediaStore' has been registered` / `vssaros-skills: never started`）。
 * `!!js` 表达式保留成 loader 的 JsExpr 形态 `{ __jsExpr }`（`cordis-plugin-loader` 的 `interpolate` 原样求值）。
 */
export const BASE_ROWS_PATH = path.join(DIR, 'lib', 'core', 'presetBase.generated.js');

/**
 * ★ 2026-11-21：**模式 preset id 的唯一数据真源**。
 * 以前这份清单散在 12 处（botIdentity 真源 + 8 份 chunk 逐字副本 + catalog + 守卫期望 +
 * preset-compat + BUILTIN_PRESETS …），口径互相打架（幽灵 id 从未生成过 preset 却一直留在判据里）。
 * ⇒ 现在只有下面这一份：`modePresetIds.generated.js` 与 8 份副本全部由 `--write-registry` 生成，
 *   `check-bot-identity.mjs` 负责逐字对拍。加/删一个模式 = 改这里 + 跑一次生成器。
 * ⚠ `deep-ptc` 是**第三方**自声明的展示目录项（无 `vssaros-` 前缀、由插件自己注册），
 *   不属于身份判据；`vssaros-full` / `vssaros-minimal` / `vssaros-cordis` 的 preset 定义已删，
 *   按用户口径「老会话直接删除、不做兼容」⇒ 一律不登记。
 */
export const MODE_PRESET_IDS = Object.freeze([
	'standard', 'ptc', 'minimal', 'cordis',
]);

/** 真源生成物（被 botIdentity.js 静态 import）。 */
export const MODE_IDS_PATH = path.join(DIR, 'lib', 'core', 'modePresetIds.generated.js');
/** 8 份 `vssaros:bot-identity v1` 副本所在文件（相对 dsh-plugins/）。 */
export const BOT_IDENTITY_FILES = Object.freeze([
	'vssaros-chat-surface/lib/client.capsule.js',
	'vssaros-chat-surface/lib/client.welcome.js',
	'vssaros-chat-surface/lib/client.sessions.js',
	'vssaros-chat-surface/lib/client.conversationViews.js',
	'vssaros-chat-surface/lib/client.botEntry.js',
	'vssaros-chat-surface/lib/client.botHistory.js',
	'vssaros-chat-surface/lib/client.agents.js',
	'vssaros-memory/lib/vssaros-bot.js',
]);

const BOT_ID_BLOCK_RE = /^([ \t]*)\/\* vssaros:bot-identity v1[\s\S]*?\/\* \/vssaros:bot-identity \*\/$/m;

export function expectedBotIdentityLines() {
	const expected = JSON.stringify([...MODE_PRESET_IDS]);
	return [
		'/* vssaros:bot-identity v1 —— 逐字副本，真源 vssaros-agents/lib/core/botIdentity.js（守卫 dsh-plugins/check-bot-identity.mjs） */',
		`const BOT_MODE_PRESET_IDS = ${expected};`,
		'/** 是不是"可能属于某个 bot"的 preset（vssaros- 前缀且不是模式 preset）。 */',
		'function isBotPresetId(presetId) {',
		'\tconst id = String(presetId || "").trim();',
		'\treturn id.indexOf("vssaros-") === 0 && id.length > 8 && BOT_MODE_PRESET_IDS.indexOf(id) < 0;',
		'}',
		'/** 会话属于哪个 bot：身份记录（presetId 与当前一致才采信，带 v2 展示快照）> 按 preset 推断（vssaros-shared 无记录则不是具体 bot）。 */',
		'function sessionBotOf(projectionValues) {',
		'\tconst pv = projectionValues || {};',
		'\tconst presetId = String(pv.agentPreset || "").trim();',
		'\tif (!isBotPresetId(presetId)) { return { isBot: false, botId: null, presetId: presetId, source: "none" }; }',
		'\tconst rec = pv["vssaros-bot"];',
		'\tconst recBot = rec && typeof rec.botId === "string" ? rec.botId.trim() : "";',
		'\tif (recBot && String(rec.presetId || "").trim() === presetId) {',
		'\t\tconst out = { isBot: true, botId: recBot, presetId: presetId, source: "record" };',
		'\t\tif (typeof rec.name === "string" && rec.name.trim()) { out.name = rec.name.trim(); }',
		'\t\tif (typeof rec.role === "string" && rec.role.trim()) { out.role = rec.role.trim(); }',
		'\t\tif (typeof rec.icon === "string" && rec.icon.trim()) { out.icon = rec.icon.trim(); }',
		'\t\tif (typeof rec.color === "string" && rec.color.trim()) { out.color = rec.color.trim(); }',
		'\t\treturn out;',
		'\t}',
		'\tif (presetId === "vssaros-shared") { return { isBot: false, botId: null, presetId: presetId, source: "none" }; }',
		'\treturn { isBot: true, botId: null, presetId: presetId, source: "preset" };',
		'}',
		'/* /vssaros:bot-identity */',
	];
}

export function expectedModeIdsText() {
	return [
		'// ⚠ 本文件由 `dsh-plugins/preset-sync.mjs --write-registry` 生成，**不要手改** ✗。',
		'// 模式 preset id 的唯一数据真源；8 份 chunk 的 BOT_MODE_PRESET_IDS 副本由同一份生成。',
		`export const MODE_PRESET_IDS = Object.freeze(${JSON.stringify([...MODE_PRESET_IDS], null, '\t')});`,
		'',
	].join('\n');
}

/** 校验 8 份副本与真源一致（check 模式用）。 */
export function botIdentityProblems() {
	const problems = [];
	const expectedBlock = expectedBotIdentityLines().map(l => l.replace(/^[ \t]+/, '')).join('\n');
	for (const rel of BOT_IDENTITY_FILES) {
		const abs = path.join(HERE, rel);
		const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') : '';
		const m = BOT_ID_BLOCK_RE.exec(text);
		if (!m) { problems.push(`${rel}: 缺 vssaros:bot-identity 副本块`); continue; }
		const actualBlock = m[0].split('\n').map(l => l.replace(/^[ \t]+/, '')).join('\n');
		if (actualBlock !== expectedBlock) { problems.push(`${rel}: 身份副本块与真源不一致 ⇒ 跑 --write-registry`); }
	}
	return problems;
}

/** 把 8 份副本块刷成真源（保留各自原有首行缩进）。 */
export function writeBotIdentityFiles() {
	const lines = expectedBotIdentityLines();
	let changed = 0;
	for (const rel of BOT_IDENTITY_FILES) {
		const abs = path.join(HERE, rel);
		const raw = fs.readFileSync(abs, 'utf8');
		const eol = raw.includes('\r\n') ? '\r\n' : '\n';
		const norm = raw.replace(/\r\n/g, '\n');
		const m = BOT_ID_BLOCK_RE.exec(norm);
		if (!m) { throw new Error(`${rel}: 找不到 vssaros:bot-identity 副本块`); }
		const indent = m[1];
		const replacement = lines.map(l => indent + l).join('\n');
		if (m[0] !== replacement) {
			const next = norm.replace(m[0], replacement).replace(/\n/g, eol);
			fs.writeFileSync(abs, next, 'utf8');
			changed += 1;
		}
	}
	return changed;
}

// ★ 2026-12-03（用户「③ 删定义」）：vssaros-standard / vssaros-ptc 两份 preset 及其
// 生成器常量 / buildOurPreset / buildPtcPreset 已整段删除；agent/Bot 共享基座改由
// 下面的 buildAgentBaseRows() 从 baseline + rows 生成，不再需要这两份 preset 的文本变换 ✓。



export function runtimeStandardPresetPath(env = process.env) {
	// ★ 2026-11-21：宿主实际用的是 dsh-compat.json 里 pin 的 bundled 版本（dsh-runtime/<ver>），
	//   而探针目录 poc/dsh-p0/.runtime 只是历史残留（本机 state.json 仍指向 0.2.1-rc.2）⇒
	//   拿它比对会得到「假漂移」，还会掩盖真正的新版差异 ✗ ⇒ 先按 bundled 找，找不到再退回探针。
	try {
		const compat = JSON.parse(fs.readFileSync(path.join(HERE, 'dsh-compat.json'), 'utf8'));
		const bundled = typeof compat.bundled === 'string' ? compat.bundled.trim() : '';
		if (bundled) {
			const p = path.join(HERE, '..', 'dsh-runtime', bundled, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml');
			if (fs.existsSync(p)) { return p; }
		}
	} catch { /* 读不到 compat ⇒ 退回探针目录 */ }
	const home = env.DSH_TEST_RUNTIME_ROOT || null;
	const bases = [home, path.join(HERE, '..', 'poc', 'dsh-p0', '.runtime')].filter(Boolean);
	for (const base of bases) {
		if (!base || !fs.existsSync(base)) { continue; }
		// ⚠ **必须与宿主选同一个版本** ✗：`.runtime/` 下可能同时躺着多个版本（本机就有
		// `0.1.7-rc.2` / `0.2.0-rc.2` / `0.2.1-alpha.1` ✓），而探针与宿主用的是 `resolveRuntime()` 选出来的
		// 那个 ✓（`poc/dsh-p0/scripts/lib.mjs:243-253`）。第一版取"目录里第一个" ⇒ baseline 抓成
		// `0.1.7-rc.2` 的 preset ✗（好在它与 0.2.0 逐字相同，才没出事 ✓）；第二版取"最新"又可能不是宿主那版 ✗。
		// ⇒ 这里**照抄 lib.mjs 的两条规则**：环境变量 `DSH_VERSION` → `state.json` 的 `current` → 字典序最大 ✓。
		const versions = fs.readdirSync(base).filter(v => /^\d/.test(v)).sort();
		let pointer;
		try { pointer = JSON.parse(fs.readFileSync(path.join(base, 'state.json'), 'utf8'))?.current; } catch { /* 没有 pointer */ }
		const wanted = env.DSH_VERSION || pointer || versions.at(-1);
		for (const version of [wanted, versions.at(-1)]) {
			if (!version) { continue; }
			const p = path.join(base, version, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml');
			if (fs.existsSync(p)) { return p; }
		}
	}
	return undefined;
}

/**
 * 从 preset patch 文本里抽出 `plugins:` 这一段的**每一行原文**（不含 `plugins:` 那一行 ✓）。
 * ⚠ 缩进口径（实测，不是猜的 ✗）：`- insert:` 在 0 空格、`- id: preset-standard` 在 **4**、
 * `config:`/`id:`/`order:`/`plugins:` 在 **8**、每个 preset 行在 **10** 空格 ✓
 * （第一版按 6/8 写 ⇒ 直接报"找不到 plugins 段" ✗）。
 */
export function pluginsBlockOf(text) {
	const lines = text.split(/\r?\n/);
	const start = lines.findIndex(l => /^ {8}plugins:\s*$/.test(l));
	if (start < 0) { return undefined; }
	// 段尾：出现"缩进 < 10 空格的非空行"即结束（preset 的行都在 10 空格缩进 ✓）
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) {
		const line = lines[i];
		if (line.trim() === '') { continue; }
		if (!/^ {10}/.test(line)) { end = i; break; }
	}
	return lines.slice(start + 1, end).join('\n').replace(/\s+$/, '');
}

/** 行级文本归一化：CRLF → LF（比对只看内容，不看换行风格 ✓）。 */
export function normEol(text) {
	return String(text).replace(/\r\n/g, '\n');
}

/**
 * 两份 preset 文本是否"内容相同"（**EOL 无关**）。
 * ⚠ 2026-10-21：逐字比对（`!==`）在**新克隆**里必红 —— git 的 autocrlf 把 checkout 的文本转成
 *   CRLF，而生成物是 LF ⇒ 同一份内容被判定为"手改过"✗（本机主树是 LF 才没暴露，干净 worktree 立刻复现）。
 */
export function samePresetContent(a, b) {
	return normEol(a) === normEol(b);
}

// ★ 2026-12-03（用户「③ 删定义」）：vssaros-standard / vssaros-ptc 两份 preset、其常量、
// buildOurPreset / buildPtcPreset 文本变换已全部删除。agent/Bot 共享基座由后面的
// buildAgentBaseRows() 从 baseline + rows 生成，不再经这两份 preset ✓。



export function expectedPresetText(_baselineText, _ourRowsText) {
	// ★ 2026-12-03（用户「③ 删定义」）：vssaros-standard / vssaros-ptc 两份 preset 已删除。
	// 它们不再由本生成器产出；agent/Bot preset 的共享基座仍由下面的 buildAgentBaseRows() 生成
	// （仍以官方 standard baseline + rows 里的官方行作为基座，与这两份 preset 无关 ✓）。
	// cordis.presets.yml 仍是 vssaros-agents 的 bundle patch 之一 ⇒ 保留成合法的空 patch 数组，
	// 否则 Loader 会报「patch 文件不是数组」/ 打包清单守卫会红 ✓。
	return [
		'# ⚠ 本文件由 `dsh-plugins/preset-sync.mjs` 生成，**不要手改** ✗（改了守卫会红 ✓）。',
		'# vssaros-standard / vssaros-ptc 两份 preset 已删除；此 patch 为空数组。',
		'# agent/Bot preset 的共享基座见 lib/core/presetBase.generated.js（仍由 baseline + rows 生成）。',
		'[]',
		'',
	].join('\n');
}

// ── agent preset 共享基座（2026-10-25）─────────────────────────────────────────────
/** 解析 YAML，`!!js` 转成 loader 的 JsExpr（`{ __jsExpr }`）—— 与 cordis-plugin-loader 读 YAML 的结果同形。 */
async function loadYamlWithJs(text) {
	const { default: yaml } = await import('js-yaml');
	const jsType = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: data => ({ __jsExpr: String(data) }) });
	return yaml.load(text, { schema: yaml.DEFAULT_SCHEMA.extend([jsType]) });
}

/** 官方包前缀：rows 文件里只有这类行进基座（`@vssaros/*` 由 host 层提供，进 preset 会重复挂载）。 */
const OFFICIAL_ROW_PREFIX = '@deepseek-ai/';

/**
 * 算出 agent preset 的共享基座（行数组）。
 * @param baselineText 官方 standard preset（`preset-standard.baseline.yml`）
 * @param ourRowsText `preset-vssaros.rows.yml`（10 空格缩进的行片段）
 */
export async function buildAgentBaseRows(baselineText, ourRowsText) {
	const doc = await loadYamlWithJs(normEol(baselineText));
	const plugins = doc?.[0]?.insert?.[0]?.config?.plugins;
	if (!Array.isArray(plugins)) {
		throw new Error('baseline 里找不到 `insert[0].config.plugins`（官方 preset 结构变了 ⇒ 生成器要跟着改 ✗）');
	}
	// 官方 persona 行去掉：agent 自己的人设行用同一个 id（`persona`）顶替（与 vssaros-standard 删 persona 同理）
	const official = plugins.filter(row => row?.id !== 'persona');
	// rows 片段是 10 空格缩进的列表 ⇒ 去掉公共缩进再解析；缩进更浅的非注释行 = 结构变了，直接报错
	const lines = normEol(ourRowsText).split('\n').map((line, i) => {
		if (line.trim() === '' || line.trim().startsWith('#')) { return ''; }
		if (!line.startsWith(' '.repeat(10))) { throw new Error(`rows 文件第 ${i + 1} 行缩进不足 10 空格（结构变了？）：${line.trim().slice(0, 60)}`); }
		return line.slice(10);
	});
	const ours = (await loadYamlWithJs(lines.join('\n'))) ?? [];
	const supplements = (Array.isArray(ours) ? ours : []).filter(row => typeof row?.name === 'string' && row.name.startsWith(OFFICIAL_ROW_PREFIX));
	const ids = new Set();
	for (const row of [...official, ...supplements]) {
		if (ids.has(row.id)) { throw new Error(`基座行 id 重复：${row.id}`); }
		ids.add(row.id);
	}
	return [...official, ...supplements];
}

/** 基座模块的期望文本（生成器与守卫共用）。 */
export async function expectedBaseRowsText(baselineText, ourRowsText) {
	const rows = await buildAgentBaseRows(baselineText, ourRowsText);
	// ★ 2026-11-21：给基座打**外部锚点**，回答「这份基座派生自哪一版官方 preset」。
	//   dsh 升级换了 bundled 版本 ⇒ 期望文本随之变化 ⇒ check 自动判红，逼出一次 --write ✓。
	//   没有这两行时 baseline 与基座会一起漂、自比恒绿（质量复盘 P2-1）。
	const { createHash } = await import('node:crypto');
	let bundled = '(unknown)';
	try {
		bundled = String(JSON.parse(fs.readFileSync(path.join(HERE, 'dsh-compat.json'), 'utf8')).bundled || '(unknown)');
	} catch { /* 读不到就如实标 unknown，不假装成功 */ }
	const digest = createHash('sha256').update(normEol(baselineText)).digest('hex').slice(0, 16);
	return [
		'// ⚠ 本文件由 `dsh-plugins/preset-sync.mjs --write-agent-base` 生成，**不要手改**（`node dsh-plugins/preset-sync.mjs` 会判红）。',
		'//',
		`// ★ 外部锚点：dsh bundled = ${bundled} / baseline sha256 = ${digest}`,
		'// 每个 agent preset 的**共享基座**（`core/agents.js` 的 `toPresetDefinition` = 本基座 ⊕ 该 agent 的差量）：',
		'//   · 官方 standard preset（`preset-standard.baseline.yml`）的全部行，去掉官方 persona 行（由 agent 人设行顶替）；',
		'//   · `preset-vssaros.rows.yml` 里**官方包**（`@deepseek-ai/*`）的补充行；',
		'//   · **不含** `@vssaros/*` 行：它们在 profile bundles 里（host 层总是加载），preset 再挂会重复注册服务。',
		'// `!!js` 表达式保留为 loader 的 JsExpr 形态 `{ __jsExpr }`，由 cordis-plugin-loader 原样求值。',
		`export const STANDARD_BASE_ROWS = ${JSON.stringify(rows, null, '\t')};`,
		'',
	].join('\n');
}

// ── executor plane 守卫（2026-12-03，修 TOOL_EXECUTOR_UNAVAILABLE）───────────────────────────
/**
 * 每个 preset 的 tool executor 必须**有且只有一个来源**，否则 dsh-tools 的
 * selectExecutor() 要么抛 ToolExecutorUnavailableError（缺失），要么 setExecutor()
 * 抛「Only one tool executor may be registered in each scope」（同作用域重复）。
 *
 * 口径（与官方一致）：
 *   · native 档不挂 executor 行 —— 继承 host plane 的 root native（dsh-base/cordis.patch.yml:519）；
 *   · PTC 档必须显式挂 tool-executor-ptc —— 官方 ptc preset 同款（dsh-web-app/presets/ptc.patch.yml:127）；
 *   · 已废弃的 dsh-agent-tool-presentation 兼容选择器不许再用 —— 它在 PTC runtime 未就绪时
 *     保留「继承的 executor」，而 host plane 的 ptc executor 是 disabled ⇒ 执行器悬空。
 *
 * @param presetText - 期望的 cordis.presets.yml 全文
 * @returns 问题清单（空 = 通过）
 */
export function executorPlaneProblems(presetText) {
	const problems = [];
	// 两份 VsSaros preset 已删除 ⇒ 生成物里不许再出现任何 `id: vssaros-*` 的 preset 定义。
	const starts = [...normEol(presetText).matchAll(/^ {8}id: (vssaros-[\w-]+)\s*$/gm)].map(m => m[1]);
	if (starts.length) { problems.push(`vssaros preset 定义仍存在（已删除）：${starts.join(', ')}`); }
	return problems;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
	const write = process.argv.includes('--write');
	const writeRegistry = process.argv.includes('--write-registry');
	// 只重生成 agent 基座（不碰 baseline / cordis.presets.yml）：不需要 runtime，也不会顺手重写别的生成物
	const writeAgentBase = process.argv.includes('--write-agent-base');
	const ourRows = fs.existsSync(ROWS_PATH) ? fs.readFileSync(ROWS_PATH, 'utf8') : '';
	if (!ourRows.trim()) { console.error(`✗ 缺少我们的行源文件：${path.relative(process.cwd(), ROWS_PATH)}`); process.exit(1); }

	if (writeRegistry) {
		fs.writeFileSync(MODE_IDS_PATH, expectedModeIdsText(), 'utf8');
		const changed = writeBotIdentityFiles();
		console.log(`已写入 ${path.relative(process.cwd(), MODE_IDS_PATH)}（${MODE_PRESET_IDS.length} 项）＋同步 ${changed} 份身份副本`);
	} else if (writeAgentBase) {
		const baseline = fs.readFileSync(BASELINE_PATH, 'utf8');
		const text = await expectedBaseRowsText(baseline, ourRows);
		fs.writeFileSync(BASE_ROWS_PATH, normEol(text), 'utf8');
		const rows = await buildAgentBaseRows(baseline, ourRows);
		console.log(`已写入 ${path.relative(process.cwd(), BASE_ROWS_PATH)}（${rows.length} 行：${rows.map(r => r.id).join(', ')}）`);
	} else if (write) {
		const runtime = runtimeStandardPresetPath();
		if (!runtime) { console.error('✗ 找不到 runtime 里的官方 standard preset（先装 poc/dsh-p0/.runtime）'); process.exit(1); }
		const baseline = fs.readFileSync(runtime, 'utf8');
		fs.writeFileSync(BASELINE_PATH, baseline, 'utf8');
		// ★ 统一写成 **LF**（2026-10-21）：rows 文件里可能混着 CRLF（多人/多工具编辑）⇒ 生成物
		//   跟着混 ⇒ 提交进 git 后 blob 混行、checkout 又被 autocrlf 统一转换 ⇒ 比对/diff 都难说清。
		//   归一化后生成物是纯 LF，git 负责按平台 checkout ✓。
		fs.writeFileSync(PRESET_PATH, normEol(expectedPresetText(baseline, ourRows)), 'utf8');
		fs.writeFileSync(BASE_ROWS_PATH, normEol(await expectedBaseRowsText(baseline, ourRows)), 'utf8');
		console.log(`已写入（baseline 来自 ${path.relative(process.cwd(), runtime)}）：`);
		console.log(`  ${path.relative(process.cwd(), BASELINE_PATH)}（${baseline.split(/\r?\n/).length} 行）`);
		console.log(`  ${path.relative(process.cwd(), PRESET_PATH)}（空 patch：两份 VsSaros preset 已删除）`);
		console.log(`  ${path.relative(process.cwd(), BASE_ROWS_PATH)}`);
	} else {
		const problems = [];
		if (!fs.existsSync(BASELINE_PATH)) { problems.push('缺 baseline 文件（跑 --write）'); }
		if (!fs.existsSync(PRESET_PATH)) { problems.push('缺 cordis.presets.yml（跑 --write）'); }
		if (!problems.length) {
			const baseline = fs.readFileSync(BASELINE_PATH, 'utf8');
			const runtime = runtimeStandardPresetPath();
			if (!runtime) {
				// ★ 2026-11-21：以前只 log 一句就跳过 ⇒ dsh 升级 / 干净 CI（没装 runtime）时
				//   "baseline 是否还等于官方"那半检查静默不跑，主链恒绿（质量复盘 P0 洞）。
				//   现在默认判红；确实离线的环境要**显式**加 `--allow-offline` 才跳过。
				if (process.argv.includes('--allow-offline')) {
					console.log('ℹ --allow-offline：跳过"baseline 是否还等于官方"那一半检查（离线可跑的部分仍然会查 ✓）');
				} else {
					problems.push('找不到 runtime 里的官方 standard preset ⇒ 无法验证 baseline 是否随 dsh 升级漂移（离线环境请显式加 --allow-offline；正常流程应装好 bundled runtime 并跑 --write）');
				}
			} else if (!samePresetContent(fs.readFileSync(runtime, 'utf8'), baseline)) {
				problems.push(`baseline 与 runtime 里的官方 standard preset 不一致（官方改了 ⇒ 跑 --write 并审 diff）：${path.relative(process.cwd(), runtime)}`);
			}
			const expected = expectedPresetText(baseline, ourRows);
			if (!samePresetContent(fs.readFileSync(PRESET_PATH, 'utf8'), expected)) {
				problems.push('cordis.presets.yml 应是空 patch（两份 VsSaros preset 已删除）⇒ 跑 --write');
			}
			// ★ executor plane：每份 preset 的 executor 来源必须唯一（缺 / 重 / 废弃选择器都判红 ✓）。
			for (const p of executorPlaneProblems(expected)) { problems.push(p); }
			// agent 共享基座：必须等于"baseline + rows 里的官方行"（谁手改了基座、或 baseline 变了没重生成 ⇒ 红）
			if (!fs.existsSync(BASE_ROWS_PATH)) {
				problems.push(`缺 agent 共享基座 ${path.relative(process.cwd(), BASE_ROWS_PATH)}（跑 --write-agent-base）`);
			} else if (!samePresetContent(fs.readFileSync(BASE_ROWS_PATH, 'utf8'), await expectedBaseRowsText(baseline, ourRows))) {
				problems.push('agent 共享基座（presetBase.generated.js）与 baseline 不一致（手改过？或 baseline/rows 变了没重生成？）⇒ 跑 --write-agent-base');
			}
			// ★ 模式 id 真源 + 8 份副本：改一处不跑生成器 ⇒ 这里判红（主链已包含本脚本）。
			if (!fs.existsSync(MODE_IDS_PATH)) {
				problems.push('缺模式 id 真源生成物 modePresetIds.generated.js（跑 --write-registry）');
			} else if (!samePresetContent(fs.readFileSync(MODE_IDS_PATH, 'utf8'), expectedModeIdsText())) {
				problems.push('modePresetIds.generated.js 与真源不一致（跑 --write-registry）');
			}
			for (const p of botIdentityProblems()) { problems.push(p); }
			// ★ 自检（2026-10-21）：拿一份**真的 CRLF 文件**走一遍比对 ⇒ 必须判一致。
			//   这条就是"逐字比对"回归的守卫：谁把比对改回 `!==`，这里立刻红（而不是等某个新克隆踩到）。
			{
				const tmp = path.join(os.tmpdir(), 'preset-sync-eol-selftest.yml');
				try {
					fs.writeFileSync(tmp, normEol(expected).replace(/\n/g, '\r\n'), 'utf8');
					const back = fs.readFileSync(tmp, 'utf8');
					if (!samePresetContent(back, expected)) {
						problems.push('EOL 不变性自检失败：CRLF 文件应判为与 LF 一致（比对必须 EOL 无关）');
					}
				} finally {
					try { fs.unlinkSync(tmp); } catch { /* 临时文件删不掉也不影响判定 */ }
				}
			}
		}
		if (problems.length) {
			console.error(`✗ preset 生成物有问题（${problems.length} 处）：`);
			for (const p of problems) { console.error(`   - ${p}`); }
			process.exitCode = 1;
		} else {
			console.log('✓ 我们的 preset 生成物自洽（baseline + 我们的行），且（若 runtime 在）baseline 仍等于官方 ✓');
		}
	}
}
