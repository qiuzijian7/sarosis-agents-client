// @vssaros/dsh-agents — core（纯业务逻辑，零 I/O、零 dsh 依赖）。
//
// 契约真源：`src/vs/sessions/contrib/agentStudio/common/agentMdFormat.ts`（`.agent.md` = YAML frontmatter +
// Markdown body；VS Code Chat 标准字段 name / description / model / tools / …；**id 回退**：先看 `id`
// 字段，否则用 `name` slug 化）与 `agentStudioService.ts` 的落盘布局
// `~/.vssaros/agents/<id>/.agent.md`（用户/覆写）与 `resources/.agents/agents/<id>/.agent.md`（内置）。
//
// 映射（v0 的能力边界，逐条写清）：
//   VsSaros agent           →  dsh agent preset
//   name / description      →  preset 的 name / description（花名册里显示）
//   body（Markdown 正文）    →  本包在**该 preset 作用域内再挂一次**（`config.persona`），
//                              注册成一条系统提示词 section（`ctx.systemPrompt.section`）
//   model / model-assignment →  **不进 preset**（2026-11-03）：会话级选择，见 `lib/modelSelection.js`
//                              （preset 里的 default-model 行在 dsh API 会话里没有消费方，从未生效）。
//                              ⚠️ 裸模型名需要 `config.defaultProvider`（见 `modelRouteOf`）；路由不出来
//                              就跟随默认模型，不写一个不存在的 route。
//   tools                   →  **未映射**（v0）。dsh 侧的工具裁剪需要工具策略行的知识，本模块不猜。
//   icon                    →  **页面头像**（2026-10-13 起）：emoji 原样保留，进 api/agents 与
//                              /x/agents 页（底色按 id 哈希派生）；**不进 preset 定义**（dsh 的
//                              PresetDefinition 没有 icon 字段，别乱塞 ✗）。
//   handoffs / hooks        →  **未映射**（v0；旧引擎语义）。

// 记忆口径的解析真源（零依赖叶子模块 ⇒ 不破坏本文件的"纯逻辑、零 I/O"约定）
import { parseMemoryLimits } from './memoryLimits.js';
// agent preset 的共享基座（生成物：`node dsh-plugins/preset-sync.mjs --write-agent-base`）
import { STANDARD_BASE_ROWS } from './presetBase.generated.js';
import { mergeCapabilities, toolBudgetProblems } from './packs.js';

/** dsh 侧读的 agent 文件名（VS Code Chat 标准）。 */
export const AGENT_FILE = '.agent.md';

/** HTML 转义（页面层 detail.js / sideview.js 共用一份，别各写各的）。 */
export function escapeHtml(value) {
	return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/** preset id 前缀：dsh 的 preset id 必须全局唯一（重名会让声明加载失败），加前缀避免撞上 standard/ptc/minimal/cordis。 */
export const PRESET_ID_PREFIX = 'vssaros-';

/** 我们的包名——preset 里"人设行"要用它（同一包、另一份 config）。 */
export const PERSONA_ROW_NAME = '@vssaros/dsh-agents';

// 子代理（control / list-agents / subagent / fork）与压缩三件套的行**不再在这里手写**：
// 它们随共享基座（presetBase.generated.js，= 官方 standard 的全部行）一起来，见 `toPresetDefinition`。

/** 与 agentMdFormat 的 YAML 解析口径一致的轻量 frontmatter 解析（只认顶层标量 / 逗号数组）。 */
export function parseFrontmatter(text) {
	const raw = typeof text === 'string' ? text : '';
	if (!raw.startsWith('---')) {
		return { meta: {}, body: raw };
	}
	const end = raw.indexOf('\n---', 3);
	if (end < 0) {
		return { meta: {}, body: raw };
	}
	const head = raw.slice(raw.indexOf('\n', 3) + 1, end);
	const after = raw.indexOf('\n', end + 1);
	const body = after < 0 ? '' : raw.slice(after + 1);
	const meta = {};
	// ★★ 2026-10-19 修：**支持 YAML 块列表**（`key:` 换行后跟若干 `  - item`）。
	//
	// 为什么必须修（真机实测）：`.agent.md` 是 `agentMdFormat.buildAgentMd` 生成的，
	// 它把数组字段写成 **YAML 列表**（`fm.skills = agent.skills` ⇒
	//   `tools:` / `skills:` 下面若干行 `  - xxx`）。
	// 而旧实现只有一条**行级标量**正则（`^[A-Za-z]...`）⇒ 列表项以空格开头、匹配不上 ⇒ **整段被丢弃**：
	//   `meta.tools = ''`、`meta.skills = ''` ⇒ `listValue('')` 得 `[]`
	//   ⇒ `toPresetDefinition` 里 `agent.tools.length ? { tools } : {}` 落空
	//   ⇒ **每个 agent preset 都没有工具 allowlist**（等于全开，安全边界形同虚设 ✗）。
	//   实测 knowledge-base-expert：tools 本应 19 项、skills 本应 10 项，两者都读成 0。
	//
	// 口径：把列表项**拼成逗号分隔串** ⇒ 下游 `listValue()`（逗号口径）无需改动 ✓，
	//   同时天然兼容旧的 `skills: a, b` 一行写法 ✓（两种写法都能读）。
	// ⚠ 只认「空值键 + 紧随其后的缩进 `- ` 行」；遇到非列表行就清掉 pending，避免把 body 里的
	//   破折号行误吸进来（虽然 head 已经切掉了 body，这一层是防御）。
	let pendingKey;
	for (const line of head.split(/\r?\n/)) {
		// ★ 2026-10-20 修：块列表**中间夹注释**时不能清 pendingKey。
		//   真机案例：早期 agent 草稿 frontmatter 里的
		//     tools:
		//       # ⚠ 这里只能写真实存在的工具名
		//       - pwsh
		//       - read
		//   注释行既不是列表项、也不是 `key:` ⇒ 旧逻辑 `pendingKey = undefined`
		//   ⇒ 后面 7 个 `- xxx` 全被丢掉 ⇒ `tools: []`（allowlist 静默失效，等于全开）。
		//   注释本来就不该影响"我在读哪个键的列表"。
		if (/^\s*#/.test(line)) {
			continue;
		}
		const item = /^\s+-\s+(.*)$/.exec(line);
		if (item && pendingKey) {
			let entry = item[1].trim();
			if (entry.length >= 2 && ((entry.startsWith('"') && entry.endsWith('"')) || (entry.startsWith('\'') && entry.endsWith('\'')))) {
				entry = entry.slice(1, -1);
			}
			meta[pendingKey] = meta[pendingKey] ? `${meta[pendingKey]}, ${entry}` : entry;
			continue;
		}
		const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
		if (!match) {
			pendingKey = undefined;
			continue;
		}
		let value = match[2].trim();
		if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\'')))) {
			value = value.slice(1, -1);
		}
		meta[match[1]] = value;
		// 空值 ⇒ 后面可能跟块列表（YAML 的 `key:` + 缩进 `- item`）
		pendingKey = value === '' ? match[1] : undefined;
	}
	return { meta, body };
}

/** `name` → id 回退（与 agentMdFormat 的 slug 化一致：小写、非字母数字折成单个连字符）。 */
export function slugify(name) {
	return String(name ?? '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

/** preset id：`vssaros-<agentId>`，字符集收敛到 dsh 安全的 `[a-z0-9-]`。 */
/**
 * **显式隐藏**的 agent（黑名单；唯一真源，页面/群聊/委派都用它）。
 *
 * 2026-10-19：原先这里是"内置白名单"（只放 knowledge-base-expert），把内置目录里另外 14 个
 * agent 全藏了 —— 用户只要求过「移除助理」⇒ 改成黑名单：默认全显示，只藏明确列出的。
 * ⚠ 隐藏只影响**展示与能否被选中**（名册/群成员/委派）。
 *   2026-11-09：用户明确不要存量会话兼容层 ⇒ 不再为已删除的 agent 注册别名 preset。
 *   这里只剩 saros-claw 一条（2026-10-19「移除助理」的展示层需求，与兼容层无关）。
 */
export const HIDDEN_AGENT_IDS = new Set(['saros-claw']);

/** 这个 agent 是否被显式隐藏。 */
export function isHiddenAgent(agentId) {
	return HIDDEN_AGENT_IDS.has(String(agentId ?? ''));
}

/**
 * 展示/可选中判定（页面名册、群成员、子代理候选统一用它）。
 *
 * ★ 2026-10-20：内置 agent 从"黑名单"改成**跟 IDE 同一份白名单** —— 真源是
 *   `.agent.md` 的 `userFacing: true`（IDE 侧 `USER_FACING_BUILTIN_AGENT_IDS` 由
 *   `builtinAgentSingleSource.test.ts` ⑤ 与该字段强绑定，两边不会各写一份）。
 *   之前只看黑名单 ⇒ 内置的 15 个（coder / tester / code-reviewer …）全在 dsh 页面上可见，
 *   而 IDE 侧只展示 3 个 ⇒ 同一个 agent 在两边"存在性"不一致 ✗。
 *   · 自定义 agent 永远可见（用户的 agent 不该被产品白名单管）；
 *   · 只有 **`source === 'builtin'`** 才受白名单约束 —— `source` 缺失（某些兜底扫描路径）按
 *     "可见"处理：宁可多显示一个，也不要把整页变得空荡荡让人以为坏了。
 */
/**
 * 这个 agent 能不能出现在**子代理的可选清单**里（`allowedAgentPresets`）。
 *
 * 与 `isShownAgent`（页面可见性）**刻意分开**：
 *   · 页面是管理面 ⇒ 全显示（看不到就改不了）；
 *   · 委派是"把活派给谁"⇒ 只给**用户可挑**的角色（内置内部子代理 coder/tester 等由
 *     `userFacing` 决定，默认不进清单，免得模型把活派给一个用户从没见过的角色）。
 * 自定义 agent 永远可委派；隐藏的（已删除主助理）永远不行。
 */
export function isDelegatableAgent(agent) {
	if (!agent) { return false; }
	if (isHiddenAgent(agent.id)) { return false; }
	// ★ 2026-10-20（用户选定的方案 ①）：**显式 opt-in** —— `.agent.md` 写 `subagent: true` 才进清单。
	//
	// 为什么不按"可见就进"：清单会嵌进**每个** preset 的 `tool-subagent` 配置里，而
	// `tool-subagent` 激活时会对清单里每个 id 调 `agentPresets.readDocument()`（内部把该 preset
	// 的 plugins dump 成 YAML）⇒ 整体 O(N²)。N=20 时一次全量重挂约 1s（删除 agent 曾要等 1.1s）。
	// opt-in 后清单通常只有 3~5 个 id，更关键的是：**新建/删除普通 agent 不再改变任何 preset 的
	// 配置** ⇒ 指纹一致 ⇒ 一次注册都不发生（churn 归零）。
	// `subagents: false` 只约束"自己能不能开子代理"，与"能不能被点名"正交，故不在这里排除。
	return agent.delegatable === true;
}

export function isShownAgent(agent) {
	if (!agent) { return false; }
	// ★ 2026-10-20（用户第三次问「看不到全部 agent，是否合理」）：**这里只做黑名单**。
	//
	// 历史教训（同一条来回改过两次，别再改回去）：
	//   · 2026-10-19 曾按"内置白名单"只放 knowledge-base-expert ⇒ 用户报「内置 agent 没显示」；
	//   · 随后改成黑名单 ✓；
	//   · 2026-10-20 又按 IDE 侧的 `USER_FACING_BUILTIN_AGENT_IDS`（`userFacing: true`）收敛
	//     ⇒ 21 个 agent 只剩 5 个可见（coder / tester / code-architect … 全被藏）。
	//
	// 为什么两个面**不该**共用一个白名单：
	//   · `/x/agents` 是**管理面**：看不到就改不了记忆、改不了模型、删不掉、导不出；
	//     而且页脚写着"已注册 N"，N 是 21 而列表只有 5 行 ⇒ 数字与内容自相矛盾 ✗。
	//   · IDE 侧的内置下拉是**挑 agent 开新会话**的面：那里藏掉内部子角色（coder / tester …）
	//     是合理的（它们是 delegate 用的角色，不是用户要挑的）。
	//   ⇒ 结论：`userFacing` 只服务 IDE 侧；dsh 页面默认全显示，只藏**显式**列进
	//     `HIDDEN_AGENT_IDS` 的（目前只有「助理」saros-claw，用户 2026-10-19 明确要求移除）。
	return !isHiddenAgent(agent.id);
}

export function presetIdOf(agentId) {
	const safe = slugify(agentId);
	return `${PRESET_ID_PREFIX}${safe || 'agent'}`;
}

/**
 * `.agent.md` 的模型文本 → dsh 路由 `{ provider, model }`（路由不出来返回 undefined）。
 *
 * `provider/model` 显式指定；裸模型名用 `config.defaultProvider`。
 * ★ 2026-11-03：原来的委派专用 preset（`<preset>-assign`，只差一行 default-model）已移除——
 *   那一行在 dsh API 会话里没有消费方，从未生效；模型改为会话级选择（`lib/modelSelection.js`）。
 */
export function modelRouteOf(modelText, provider) {
	const text = typeof modelText === 'string' ? modelText.trim() : '';
	if (!text) {
		return undefined;
	}
	const [maybeProvider, maybeModel] = text.includes('/') ? text.split('/', 2) : ['', text];
	const route = maybeProvider.trim() || (typeof provider === 'string' ? provider.trim() : '');
	const model = maybeModel.trim();
	return route && model ? { provider: route, model } : undefined;
}

function listValue(value) {
	if (typeof value !== 'string' || !value.trim()) {
		return [];
	}
	return value.split(',').map(s => s.trim()).filter(Boolean);
}

/**
 * 一个 `.agent.md` → agent（或一条**带原因的**跳过记录）。
 * 缺 `name` 直接跳过：preset 的展示名与 id 回退都依赖它。
 */
export function agentFromFile(text, { id, file }) {
	const { meta, body } = parseFrontmatter(text);
	const name = (meta.name || '').trim();
	if (!name) {
		return { error: `缺 name（preset 的 id 与展示名都靠它）：${file}` };
	}
	const agentId = (meta.id || id || slugify(name)).trim();
	if (!slugify(agentId)) {
		return { error: `id 无法归一化（需要至少一个字母或数字）：${agentId}` };
	}
	const model = listValue(meta.model)[0];
	// 委派执行模型（2026-10-19，对齐 DSB 的 orchestrator / assignment 双模型）：
	// `model-assignment: provider/model` = 委派开的新会话用的模型（会话级选择，见 lib/modelSelection.js）；
	// 主会话仍用 `model`。留空 = 委派跟随主模型。
	const modelAssignment = listValue(meta['model-assignment'])[0];
	// role / skills（款 A mockup：sideview 角色标签 + hero 技能 chip）。真源 = agentMdFormat 的扩展字段
	// `role` / `skills`。dsh 侧用逗号分隔口径（与 tools 一致）：`role: 检索`、`skills: anysearch, analysis`。
	// 没写就不带（role 不显示标签、skills 不显示 chip）——不伪造"assistant"这种无信息默认 ✗。
	// ★ 2026-11-08（P0）：skills[] 不再只是 chip —— 官方 PresetDefinition 没有 skills 键，
	//   所以由 vssaros-skills 的 provider.list() 按 options.scope（preset id → <dataRoot>/agents/<id>/.agent.md）
	//   反查这份声明并收窄可见技能子集；未声明 ⇒ 全量（缺省语义不变）。这里仍只负责解析与展示。
	//   owner: bot:<id> 是另一回事（沉淀技能的归属标记，由 stepMemory.js 处理），见
	//   doc/skill-authoring-standard.md §9。
	const role = (meta.role || '').trim() || undefined;
	const skills = listValue(meta.skills);
	// ★ 2026-11-08 P1：能力包（.agent.md 只写包名，工具由 packs.js 展开成加法）
	const capabilities = listValue(meta.capabilities);
	// 欢迎卡建议问题（★ 2026-10-26）：`.agent.md` 的 `suggestions:`（YAML 列表）⇒ 数组。
	const suggestions = listValue(meta.suggestions);
	// Workspace Grant（2026-10-16 二期；mockup doc/agents-grants-outbox-mockup.html 拍板点 ①）：
	// `workspaces-read: <路径,...>` / `workspaces-write: <路径,...>`（绝对路径，逗号分隔）。
	// **字段不写 = 收紧缺省：只允许引擎缺省 cwd（不显式给 cwd）**——显式跨工作区必须显式声明 ✓。
	// write ⊆ read 语义在 grants.js 的闸里算（写了 write 没写 read ⇒ read 自动含它）。
	const wsRead = listValue(meta['workspaces-read']);
	const wsWrite = listValue(meta['workspaces-write']);
	// 记忆注入（2026-10-19，对齐 DSB 的「SOUL + MEMORY 常驻」语义，但保留我们的轻口径）：
	//   `memory-chars` = 注入 MEMORY.md 的前 N 个**字符**（缺省 2048；0 = 关闭；夹到 512~20000）
	//   `memory-mode`  = `session`（默认，**会话内冻结**：前缀稳定 ⇒ prompt cache 可复用；
	//                             新会话才看得到改动 —— 与 DSB 的 SOUL/MEMORY 冻结同一取舍）
	//                    `live`（旧行为：每 60s 刷新，会话中途也可能变；会让缓存前缀每轮失效 ✗）
	// 非法值一律按默认处理（`session` / 2048），不让一个手写笔误把 agent 变成不注入。
	// 解析真源在 `core/memoryLimits.js`（与写入口/夹值同一条口径，2026-10-20）。
	const { chars: memoryChars, mode: memoryMode } = parseMemoryLimits(meta);
	return {
		agent: {
			id: slugify(agentId),
			name,
			description: (meta.description || '').trim() || undefined,
			icon: (meta.icon || '').trim() || undefined,
			model,
			tools: listValue(meta.tools),
			persona: body.trim(),
			file,
			// 展示白名单（`userFacing: true`）与子代理开关（`subagents: false`）：
			// 两者都由 `.agent.md` 自己声明，插件不另维护一份名单（见 isShownAgent / toPresetDefinition）。
			userFacing: String(meta.userFacing ?? '').trim().toLowerCase() === 'true',
			...(String(meta.subagents ?? '').trim().toLowerCase() === 'false' ? { subagents: false } : {}),
			// 委派目标开关（2026-10-20）：`subagent: true` 才进 `allowedAgentPresets`（见 isDelegatableAgent）。
			// ⚠ 与上面的 `subagents: false` 是**两件事**，别混：
			//   · `subagents: false` = "这个 agent 不许自己开子代理"（审查族只留一个席位）；
			//   · `subagent: true`   = "别的 agent 可以点名派活给它"（委派目标）。
			...(String(meta.subagent ?? '').trim().toLowerCase() === 'true' ? { delegatable: true } : {}),
			// ★ 2026-11-04 主管组团：created-by: supervisor 的 bot 留在名册里、标「主管创建」。
			...(String(meta['created-by'] ?? '').trim().toLowerCase() === 'supervisor' ? { createdBy: 'supervisor' } : {}),
			...(role ? { role } : {}),
			...(skills.length ? { skills } : {}),
		...(capabilities.length ? { capabilities } : {}),
			// 欢迎卡的「建议问题」（★ 2026-10-26）：`.agent.md` 写 YAML 列表，
			// `parseFrontmatter` 会拼成逗号串 ⇒ 这里 `listValue` 还原成数组。
			// ⚠ 文案里**不要用半角逗号**（那是分隔符）；用全角「，」或「·」。
			...(suggestions.length ? { suggestions } : {}),
			...(memoryChars !== undefined ? { memoryChars } : {}),
			memoryMode,
			...(modelAssignment ? { modelAssignment } : {}),
			...((wsRead.length || wsWrite.length) ? { workspaces: { read: wsRead, write: wsWrite } } : {}),
		},
	};
}

/**
 * 头像底色：按 agent id 哈希取一个**稳定**色相（ds-bot 的 color-per-bot 同构——它没有派生需求因为
 * 定义里有 color 字段；我们的 `.agent.md` 没有 ⇒ 派生，同一个 id 永远同色 ✓）。
 */
export function avatarColorOf(id) {
	let h = 0;
	for (const ch of String(id ?? '')) {
		h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	}
	return `hsl(${h % 360} 45% 42%)`;
}

/**
 * 身份记录 v2 的**展示快照**（Host 创建入口 / botDirectory / preset 作用域写入共用这一份口径）。
 * 只收非空字段：没写的就不带，不伪造 "assistant" 这类无信息默认。
 * `color` 由 id 派生（花名册删了也能画出头像底色）。
 */
export function agentDisplayOf(agent) {
	const id = String(agent?.id ?? '').trim();
	const out = {};
	if (id) { out.color = avatarColorOf(id); }
	const name = typeof agent?.name === 'string' ? agent.name.trim() : '';
	if (name) { out.name = name; }
	const role = typeof agent?.role === 'string' ? agent.role.trim() : '';
	if (role) { out.role = role; }
	const icon = typeof agent?.icon === 'string' ? agent.icon.trim() : '';
	if (icon) { out.icon = icon; }
	return out;
}

/**
 * agent → `PresetDefinition`（`ctx.agentPresets.register()` 的入参）。
 * @param agent core agent
 * @param options.provider dsh 的 provider route 名（`config.defaultProvider`）；缺省则不写模型行
 * @returns definition + notes（notes 是要在页面/日志里**可见**的映射缺口，不含敏感内容）
 */
/**
 * `.agent.md` 的 `tools` 是 **VS Code 口径**（`file_read` / `file_write` / `search_files` / `terminal` / `patch`），
 * 而 dsh 的工具名完全不同 ⇒ 直接传过去会被**整批判为"不认识"**（真机日志：
 * `agent knowledge-base-expert 的 tools 里有 dsh 不认识的名字，已忽略：file_write, file_read, search_files, terminal…`）
 * ⇒ allowlist 实际变成空 ⇒ agent 可能一个工具都用不了 ✗。
 *
 * ★★ 2026-10-19：这张表只覆盖**已知口径差异**；映射后的名字**与原名一起**传给 dsh
 *   （`[...映射名, ...原名]`）—— 这样：
 *     · 认识的映射名 ⇒ 精确生效 ✓
 *     · 原生同名的（`kb_*` / `codebase` / `feishu_*` / `browser` / `unreal_*`）⇒ 原样生效 ✓
 *     · 真的不存在的（`vision_analyze` 之类 IDE 侧工具）⇒ 被 dsh 忽略，但**不影响其它名字** ✓
 *   ⇒ 最坏情况等价于"多几个被忽略的名字"，**不会**把整张 allowlist 弄空 ✗。
 */
const TOOL_ALIAS = {
	// ── VS Code 口径（内置 agent 用的）──────────────────────────────────────
	file_read: ['read'],
	file_write: ['write'],
	patch: ['edit'],
	// IDE 侧 `search_files` 一个工具管"文件名 + 内容"；dsh 拆成两个 ⇒ 都加上
	search_files: ['glob', 'grep'],
	terminal: ['bash'],

	// ── Claude / Cursor 风格（用户自建的 workflow agent 用的）──────────────
	// 真机日志：`builtin-goal-workflow` / `wf-test1` / `wf-test2` 写的是
	// `read_file, list_dir, grep_search, write_to_file, replace_in_file, use_skill` ⇒ 整批被忽略。
	read_file: ['read'],
	write_to_file: ['write'],
	replace_in_file: ['edit'],
	list_dir: ['glob'],
	grep_search: ['grep'],
	use_skill: ['skill'],

	// ── codebase 系**旧工具名**（8 个 agent 的 .agent.md 里还在用）───────────
	// 插件已改名为 `codebase_*`（见各条的 description；`query_graph` 对应
	// `codebase_deps`＝"查一个符号的依赖：出边/入边" ✓，`search_graph` 与 `search_code` 同目标）。
	search_code: ['codebase_search'],
	search_graph: ['codebase_search'],
	query_graph: ['codebase_deps'],
	trace_path: ['codebase_trace'],
	get_architecture: ['codebase_architecture'],
	get_code_snippet: ['codebase_snippet'],
	get_graph_schema: ['codebase_schema'],
	index_repository: ['codebase_index'],
	index_status: ['codebase_index_status'],

	// ⚠ **刻意不映射**（dsh / 插件里没有对等物，映射到别的东西就是撒谎 ✗）：
	//   detect_changes（插件只有 hotspots = 入度/出度最高，语义不同 ✗）
	//   manage_adr / check_index_coverage / web_search / web_extract / clarify
	//   `vision_analyze` / `video_analyze` / `extract_video_frames` 是**真存在**的（插件已注册）⇒ 不需要映射 ✓
};

/** 把 agent 的 tools 列表映射成"dsh 能认的名字 + 原名兜底"。 */
export function toDshTools(names) {
	const out = [];
	const seen = new Set();
	const push = name => {
		const key = String(name ?? '').trim();
		if (!key || seen.has(key)) { return; }
		seen.add(key);
		out.push(key);
	};
	for (const raw of Array.isArray(names) ? names : []) {
		const name = String(raw ?? '').trim();
		if (!name) { continue; }
		for (const mapped of TOOL_ALIAS[name] ?? []) { push(mapped); }
		push(name);   // 原名始终保留（原生同名的就靠它 ✓）
	}
	return out;
}

/**
 * 不论 agent 的 `tools` 写没写，都**不许**拿去 deny 的名字。
 * `skill`：host 层与基座（`tool-skill` 行）**同名**各有一份；`restrict({ deny })` 按名字筛，会把基座那份一起藏掉，
 * 而 agent 的 `skills:` 只能靠这个工具加载 ⇒ 藏了就等于技能全废。
 * （同名遮蔽在运行时还会再判一次，见 `allowlistDenyOf` 的 `shadowed`；这里是拿不到作用域视图时的兜底。）
 */
export const ALWAYS_KEEP_TOOL_NAMES = Object.freeze(['skill',
	// 记忆写入口：@vssaros/dsh-memory 的 `memory` 工具（target=bot / key）。它是 host 层全局工具，快照每轮都写
	// 「用 memory 工具」⇒ 写了 `tools:` 的 agent 不能把它藏掉，否则提示与能力自相矛盾 ✗。
	'memory']);

/** MCP 客户端注册的工具名前缀（`mcp__<服务>__<工具>`）。 */
export const MCP_TOOL_PREFIX = 'mcp__';

/**
 * 官方 Agent Teams 共享任务工具前缀（`team_task_create/list/get/update`）。
 * ★ 2026-11-14：与 MCP 同口径**默认保留**，别去 `ALWAYS_KEEP_TOOL_NAMES` 里逐个加精确名。
 *   它们由 `dsh-base` 注册在 host 层、带 `when: agentTeams.isEnabled(agent)`（开关关闭时本就不可见），
 *   而写了 `tools:` 的 Bot 会被 `allowlistDenyOf` 把没声明的 host 层全局工具 deny 掉
 *   ⇒ 「启用智能体团队协作」打开后模型依然拿不到工具（表现为开关没反应）。
 *   逐个给 18 个内置 Bot 补前缀既易漏、也覆盖不到用户自建 Bot；Bot 真不要时写 `!team_task_*` 排除。
 */
export const TEAM_TASK_TOOL_PREFIX = 'team_task_';

/**
 * `tools` 里一项的写法（2026-11-06）：
 *   · `name`        精确名；
 *   · `prefix*`     通配（只支持末尾一个 `*`），如 `workflow_*`、`browser_*`、`mcp__gongfeng__*`；
 *   · `!name` / `!prefix*`  排除，优先于一切保留，如 `!mcp__*` = 这个 bot 不要任何 MCP 工具。
 * 不带 `!` 的通配与精确名一样是「要保留」。
 */
export function isToolPattern(entry) {
	const text = String(entry ?? '').trim();
	return text.startsWith('!') || text.endsWith('*');
}

/**
 * 把 `tools` 列表变成「保留谁」的判定。
 *
 * ★ 2026-11-06：**MCP 工具默认保留**。之前白名单只认精确名，`mcp__*` 又是用户接了哪个服务才有的名字，
 *   内置 bot 不可能事先写全 ⇒ 写了 `tools:` 的 20 个内置 bot 一个 MCP 工具都看不到（真机：三个群成员会话
 *   MCP 工具数都是 0）。用户自己接的 MCP 本意就是给 bot 用的 ⇒ 改成默认放行，bot 真不要时写 `!mcp__*`
 *   （或 `!mcp__某服务__*`）排除。白名单的其余口径不变：只收窄 host 层全局工具。
 * ★ 2026-11-14：官方 Team 工具同理默认放行，见 `TEAM_TASK_TOOL_PREFIX`（`!team_task_*` 可排除）。
 */
export function toolRulesOf(wanted) {
	const exact = new Set(ALWAYS_KEEP_TOOL_NAMES);
	const prefixes = [];
	const denyExact = new Set();
	const denyPrefixes = [];
	for (const raw of Array.isArray(wanted) ? wanted : []) {
		let text = String(raw ?? '').trim();
		if (!text) { continue; }
		const deny = text.startsWith('!');
		if (deny) { text = text.slice(1).trim(); }
		if (!text) { continue; }
		const prefix = text.endsWith('*') ? text.slice(0, -1) : undefined;
		if (deny) { prefix !== undefined ? denyPrefixes.push(prefix) : denyExact.add(text); }
		else if (prefix !== undefined) { prefixes.push(prefix); }
		else { exact.add(text); }
	}
	const denied = (name) => denyExact.has(name) || denyPrefixes.some((prefix) => name.startsWith(prefix));
	return {
		keeps(name) {
			if (denied(name)) { return false; }
			if (exact.has(name) || prefixes.some((prefix) => name.startsWith(prefix))) { return true; }
			return name.startsWith(MCP_TOOL_PREFIX) || name.startsWith(TEAM_TASK_TOOL_PREFIX);
		},
	};
}

/**
 * agent 的 `tools` allowlist → 要在 **agent 作用域** `restrict({ deny })` 的全局工具名。
 *
 * 口径（2026-10-25）：`tools` 只收窄 **host 层全局工具**（kb_* / memory_* / codebase_* / mcp__* / browser …）；
 * 基座（presetBase）在 preset 层挂的官方工具（fs / pwsh / web / skill / todo …）**始终可用**。
 * 为什么用 deny 而不是 allow：allow 一旦生效，agent 从 preset 层**继承**来的基座工具也会被筛掉
 * （dsh-tools `view()`：restriction filters what a scope inherits — global + every ancestor layer），
 * 而 preset 层的名字在 preset 作用域里又**不能**写进 allow（restrictableNames 不含本层，直接抛）。
 *
 * @param wanted       `toDshTools(agent.tools)`（声明要保留的名字）
 * @param globalNames  host 层全局工具名（`tools.schemas()` 不带 scope 的结果）
 * @param shadowed     `(name) => boolean`：该名在 agent 视图里被 preset 层 / agent 自身层的同名实现遮蔽
 * @returns 去重、排序后的 deny 名单（不含 `run_code`：PTC 保留名，restrict 点名它会抛）
 */
export function allowlistDenyOf(wanted, globalNames, shadowed = () => false) {
	const rules = toolRulesOf(wanted);
	const out = new Set();
	for (const raw of Array.isArray(globalNames) ? globalNames : []) {
		const name = String(raw ?? '').trim();
		if (!name || name === 'run_code' || rules.keeps(name)) { continue; }
		let isShadowed = false;
		try { isShadowed = shadowed(name) === true; } catch { isShadowed = false; }
		if (!isShadowed) { out.add(name); }
	}
	return [...out].sort();
}

/**
 * 每个 agent preset 都**必须**带的基座行（缺了 = agent 没有文件/命令/技能/压缩能力）。
 * 自检（`test/run-agents-check.mjs`）与诊断 notes 都按这张表判；只列"缺了就废"的那几行。
 */
export const REQUIRED_BASE_ROW_IDS = Object.freeze(['agent-instructions', 'tool-fs', 'tool-fs-search', 'skill-filesystem', 'tool-skill', 'compaction']);

/** 深拷贝基座（JsExpr 是纯对象 `{ __jsExpr }`，JSON 往返无损）——每个 preset 一份，互不共享引用。 */
function cloneBaseRows() {
	return JSON.parse(JSON.stringify(STANDARD_BASE_ROWS));
}

/** 在行树（含 `cordis:group` 的子行）里按 id 找行。 */
function findRow(rows, id) {
	for (const row of rows) {
		if (row?.id === id) { return row; }
		if (row?.group && Array.isArray(row.config)) {
			const hit = findRow(row.config, id);
			if (hit) { return hit; }
		}
	}
	return undefined;
}

/** 行树里的全部 id（含 group 子行，深度优先）——自检与诊断用。 */
export function rowIdsOf(rows) {
	const out = [];
	for (const row of Array.isArray(rows) ? rows : []) {
		if (row?.id) { out.push(row.id); }
		if (row?.group && Array.isArray(row.config)) { out.push(...rowIdsOf(row.config)); }
	}
	return out;
}

/**
 * preset 聚类键（★ 2026-10-29，首启提速）：**只看 tools 白名单**。
 *
 * · 工具白名单必须一致 —— 否则共用 preset 会让某个 agent 多看到别人的工具 ✗；
 * · **人设不进键**（人设由运行时投影切换，见 `personaProjection` / `personaSwitchMessage`）；
 * · **模型不进键**（2026-11-03 起模型已不在 preset 里，是会话级选择，见 `lib/modelSelection.js`）。
 *
 * ⚠ 空 tools（没声明白名单）⇒ key 为空串 ⇒ 这些 agent 天然同白名单 ⇒ 归到同一类 ✓（省得最多）。
 */
export function clusterKeyOf(agent) {
	const tools = toDshTools(agent?.tools ?? []).slice().sort();
	return tools.length ? tools.join('|') : '';
}

/**
 * 把多个 agent 按 tools 白名单聚成若干 **preset cluster**。
 *
 * 为什么值得做（实测）：每个 agent 一个 preset ⇒ 注册 N 个 preset ⇒ dsh 的 discovery
 * **每次注册都全量重扫 roots**（官方源码 `packages/preset/agent-presets/src/discovery.ts`：
 * "re-reads the roots on every call"）⇒ **O(N²)** ⇒ 实测 26 个 preset ≈ 13.4s
 * （对照实验：去掉 21 个内置 ⇒ `ready in` 22919 → 11784ms）⇒ 聚类是唯一的平方级杠杆 ✓。
 *
 * 本函数是**纯逻辑**（不碰 dsh、不改注册路径）⇒ 可表驱动单测 ✓。
 *
 * @returns `[{ key, agents: string[] }]`，`agents` 已排序 ⇒ 与输入顺序无关 ✓。
 */
export function presetClusterOf(agents) {
	const groups = new Map();
	for (const agent of Array.isArray(agents) ? agents : []) {
		const id = String(agent?.id ?? '');
		if (!id) { continue; }
		const key = clusterKeyOf(agent);
		const list = groups.get(key);
		if (list) { list.push(id); } else { groups.set(key, [id]); }
	}
	return [...groups.entries()]
		.map(([key, ids]) => ({ key, agents: ids.slice().sort() }))
		.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * cluster 的 preset id（**稳定**：只取决于 key ⇒ 与 agent 顺序、agent 数量无关 ✓）。
 *
 * 用 key 的长度 + FNV-1a 32 位哈希 ⇒ 读起来短、碰撞概率 ~1e-7（26 个 key 量级）✓。
 */
export function presetClusterIdOf(key) {
	const text = String(key ?? '');
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return `vssaros-cluster-${text.length.toString(36)}-${h.toString(16).padStart(8, '0')}`;
}

/**
 * lazy 注册时，**启动就要注册**的那批 key（★ 2026-10-29）。
 *
 * key = `<agentId>`（2026-11-03 起不再有 `::assign` 委派派生版）。三类必须先就位：
 *   ① 委派清单引用的 preset（`tool-subagent` 激活时会 readDocument 清单里每个 id，缺一个整个 preset 起不来）；
 *   ② 最近会话用过的 preset（桌面窗口启动即恢复上次会话 ⇒ 它的 preset 不在 ⇒ 恢复失败）；
 *   ③ 不够 `max` 个时按扫描顺序补本体（让列表里至少有几个可选）。
 * ①② 不受 `max` 限制（它们是正确性要求，不是体验优化）。
 *
 * @param wantedKeys 本轮想注册的全部 key（扫描顺序）
 * @param options.delegatable 委派清单里的 preset id 集合
 * @param options.recent 最近会话用过的 preset id（新→旧）
 * @param options.max ③ 的目标总数
 * @returns 启动就注册的 key 集合
 */
export function pickLazyEagerKeys(wantedKeys, { delegatable = new Set(), recent = [], max = 3 } = {}) {
	const keys = Array.isArray(wantedKeys) ? wantedKeys : [];
	const recentSet = new Set(recent);
	const out = new Set();
	for (const key of keys) {
		if (delegatable.has(presetIdOf(key))) {
			out.add(key);
		}
	}
	for (const key of keys) {
		if (recentSet.has(presetIdOf(key))) {
			out.add(key);
		}
	}
	for (const key of keys) {
		if (out.size >= max) {
			break;
		}
		out.add(key);
	}
	return out;
}

/**
 * `toPresetDefinition().notes` 的**机器可读分类**（P0 收敛指标，2026-11-28）。
 *
 * 为什么要有：notes 原来是给人看的自由文本，页面只展示、没人统计 ⇒
 * 「还有多少类差异没运行期化」只能靠翻日志。现在每条 note 必须归到下面某一类，
 * 未归类的（`unclassified`）由守卫判红 ⇒ 新增一类差异时**必须同时**决定它属于
 * 「声明期差异」（要继续收敛）还是「运行期差异」（已收敛）。
 *
 * `CONVERGENCE_NOTE_KINDS` = 仍属于**声明期**、P0 合组时要消掉的类别；
 * 这个数字下降即收敛进度（页面 `/x/agents` 的 `notesByKind` 直接显示）。
 */
export const NOTE_KINDS = Object.freeze([
	{ id: 'unknown-capability', prefix: '未知能力包：' },
	{ id: 'capability-budget', prefix: '能力预算：' },
	{ id: 'model-unmapped', prefix: '模型未映射（' },
	{ id: 'tools-allowlist', prefix: 'tools 进 allowlist（' },
	{ id: 'empty-persona', prefix: 'agent.md 正文为空' },
	{ id: 'no-delegation', prefix: 'subagents: false' },
	{ id: 'no-delegatable', prefix: '没有 agent 标' },
	{ id: 'base-missing-delegation-rows', prefix: '基座里没有 tool-subagent' },
	{ id: 'base-missing-rows', prefix: '基座缺行：' },
	// 共享档（P0 期 2/3；分类存在是为了统计不被它们打成 unclassified）
	{ id: 'shared-preset', prefix: '共享档：' },
	{ id: 'shared-delegation-conflict', prefix: '共享档不接受' },
	// 生命周期类（不是"差异"，但同样走分类：否则统计会被它们打成 unclassified）
	{ id: 'register-failed', prefix: '注册失败' },
	{ id: 'source-removed', prefix: '源文件已消失' },
]);

/** 仍属于声明期、P0 合组（运行期化）要消掉的类别。 */
export const CONVERGENCE_NOTE_KINDS = Object.freeze([
	'tools-allowlist', 'empty-persona', 'no-delegation', 'no-delegatable',
	'base-missing-delegation-rows', 'base-missing-rows',
]);

/** 一条 note 的类别；不认识 ⇒ `unclassified`（守卫判红）。 */
export function noteKindOf(note) {
	const text = String(note ?? '');
	const hit = NOTE_KINDS.find(kind => text.startsWith(kind.prefix));
	return hit ? hit.id : 'unclassified';
}

/**
 * 一批 note 的统计（页面诊断 / 守卫共用）。
 * @returns `{ total, unclassified, convergence, byKind }`
 */
export function noteCountsOf(notes) {
	const counts = { total: 0, unclassified: 0, convergence: 0, byKind: {} };
	for (const note of Array.isArray(notes) ? notes : []) {
		const kind = noteKindOf(note);
		counts.total += 1;
		counts.byKind[kind] = (counts.byKind[kind] ?? 0) + 1;
		if (kind === 'unclassified') { counts.unclassified += 1; }
		if (CONVERGENCE_NOTE_KINDS.includes(kind)) { counts.convergence += 1; }
	}
	return counts;
}

/**
 * 共享档 preset id（P0 合组目标，2026-11-28）。
 * 多个"不对外委派、自己可开子代理"的 bot 共用这一档：行集合 = 官方基座（含 delegation），
 * persona / tools / skills 留空，由 `core/presetRuntime.js` 按会话的 bot 记录取。
 * ⚠ 本期**不登记**这一档（`config.presetMode` 仍为 eager）⇒ `presetIdOf()` 行为不变。
 */
export const SHARED_PRESET_ID = 'vssaros-shared';
/** 共享档的显示名（官方 seat 菜单里与"模式"分层；order 仍由注册方给）。 */
export const SHARED_PRESET_NAME = '共享档（VsSaros）';
/** 共享档的一行说明（官方菜单会显示）。 */
export const SHARED_PRESET_DESCRIPTION = '多个 Bot 共用的一档：人设 / 工具 / 技能按会话取，只给不对外委派、自己可开子代理的 Bot。';

/**
 * 这个 agent 能不能进共享档（P0 期 4 的分组判据；本期只被守卫/测试使用）。
 *   · `subagent: true` ⇒ 必须独立：官方 subagent 只能按 **preset id** 点名；
 *   · `subagents: false`（审查族）⇒ 必须独立：delegation 组"行不存在"才是真闸
 *     （`restrict()` 拦不住 preset 作用域内的行）。
 *   · 其余 ⇒ 可共享。
 */
export function usesSharedPreset(agent) {
	return !isDelegatableAgent(agent) && agent?.subagents !== false;
}

export function toPresetDefinition(agent, options = {}) {
	const notes = [];
	// ★ 2026-11-28（P0 期 2/3）：共享档。行集合不含本 bot 的 persona / tools / skills，
	//   由 agent 作用域按会话的 bot 记录运行期取（见 core/presetRuntime.js）。
	const shared = options.shared === true;
	if (shared) { notes.push('共享档：persona / tools / skills 按会话运行期取（P0 合组目标，未登记）'); }
	// ★ 2026-11-08 P1：能力包**只加不减** —— 展开的 tools 与 agent 显式 tools[] 取并集。
	//   未声明 capabilities ⇒ merge 返回原 tools ⇒ 老 preset 逐字不变（零回归）。
	const merged = mergeCapabilities(agent.tools, agent.skills, agent.capabilities);
	if (merged.unknown.length) { notes.push(`未知能力包：${merged.unknown.join(', ')}（已忽略，检查 .agent.md 的 capabilities）`); }
	for (const problem of toolBudgetProblems(merged.tools)) { notes.push(`能力预算：${problem}`); }
	// 先算一次（下面 length 判断与传值都要用，别调两遍）
	const dshTools = toDshTools(merged.tools);
	// ★★ 2026-10-25：从**共享基座**起步（= 官方 standard 的全部行，见 presetBase.generated.js），再叠本 agent 的差量。
	//   之前这里只有 persona / model / compaction / subagent 几行 ⇒ agent 会话里 `tool-fs` / `tool-pwsh` /
	//   `skill-filesystem` / `tool-skill` / `agent-instructions` 一行都没有（host plane 不提供它们）⇒
	//   真机：「本会话没有命令执行工具，pwsh、bash、exec 一个都没有」，技能也加载不了。
	//   缺什么补什么（compaction 10-21、subagent 10-19~21）是同一个根因反复发作 ⇒ 改成生成 + 守卫。
	const plugins = cloneBaseRows();
	// 人设行：与官方 persona 行同 id（基座里官方那行已去掉），放第一位。
	// 共享档：`persona` 留**空字符串**（不是缺键）—— `apply()` 用 `typeof config.persona === 'string'` 判角色，
	//   缺键会把它落到 `applyTopLevel`（在 preset 作用域里重跑顶层逻辑，事故级）；
	//   另两个 flag 告诉 `applyPersona`：人设/工具要按会话的 bot 记录取，而不是用静态声明。
	plugins.unshift({
		id: 'persona',
		name: PERSONA_ROW_NAME,
		config: shared ? {
			persona: '',
			runtimePersona: true,
			runtimeTools: true,
		} : {
			agentId: agent.id,
			persona: agent.persona,
			// ★ 2026-10-19：`tools` 是 VS Code 口径 ⇒ 先映射成 dsh 认得的名字（见 TOOL_ALIAS 的注释）
			...(dshTools.length ? { tools: dshTools } : {}),
			// ★ 17.1 P1（2026-11-09）：`skills:` 正式进 preset 声明（此前 merge 出来就丢了）。
			//   applyPersona 会把它登记给 vssarosSkills 服务，目录发布器据此让这些技能绕过 tier 常驻可见；
			//   人设段不再拼「你的技能」清单（ownedSkillsText 退出主链路）。
			...(merged.skills.length ? { skills: merged.skills } : {}),
			// 记忆注入口径（见 `agentFromFile` 头注释）：`memory-chars` 缺省 = 2048（`readMemorySnapshot` 的默认）
			...(agent.memoryChars !== undefined ? { memoryChars: agent.memoryChars } : {}),
			memoryMode: agent.memoryMode ?? 'session',
		},
	});
	const provider = typeof options.provider === 'string' ? options.provider.trim() : '';
	// ★ 2026-11-03：模型**不再进 preset**（原来的 default-model 行在 dsh API 会话里没有消费方，从未生效）；
	//   运行时由 `lib/modelSelection.js` 在会话创建时按 `modelRouteOf` 做会话级选择。
	//   这里只保留"路由不出来"的诊断（页面琥珀标 / resetModel 判据 / 新建向导校验都按这条 note 判）。
	//   `options.modelOverride` = 只校验另一个模型文本（新建向导校验 `model-assignment` 用）。
	const modelText = typeof options.modelOverride === 'string' && options.modelOverride.trim()
		? options.modelOverride.trim()
		: agent.model;
	if (modelText && !modelRouteOf(modelText, provider)) {
		notes.push(`模型未映射（agent.md 写了 model=${modelText}，但没配 config.defaultProvider 且不是 provider/model 形式）→ 该 preset 跟随默认模型`);
	}
	if (!shared && merged.tools.length) {
		// tools 转 dsh 的工具 allowlist：运行时在 **agent 作用域** `restrict({ deny })`（见 lib/index.js 的
		// `installAllowlist` 与上面的 `allowlistDenyOf`）—— 只收窄 host 层全局工具，基座官方工具始终可用。
		// ★ 2026-11-08 P1：restrict 降为**兜底**（真实默认面由「最小基座 + pack 加法」给出），
		//   notes 里如实写出展开了多少、来自哪个包，别让加法变成看不见的隐式授权。
		notes.push(`tools 进 allowlist（${merged.tools.length} 个${merged.fromPacks.length ? `，其中能力包展开 ${merged.fromPacks.length} 个` : ''}：${merged.tools.slice(0, 4).join(', ')}${merged.tools.length > 4 ? '…' : ''}）；只收窄 host 层全局工具，基座里的官方工具不受约束`);
	}
	// 共享档的正文按会话运行期取 ⇒ 代表声明为空是**预期**，不能记成"该 preset 没有人设"。
	if (!agent.persona && !shared) {
		notes.push('agent.md 正文为空 → 该 preset 没有人设提示词');
	}
	// ── 上下文压缩：基座已带官方 `compaction` 组（compaction-basic + command-compact + tool-result-pruner，
	//    group + isolate 形状、阈值与官方同值）⇒ 不再手抄（2026-10-21 那次 P0 就是手抄补上的）。
	//
	// ── 子代理（2026-10-19 起）：基座的 `delegation` 组 = 官方 control → list-agents → subagent → fork
	//    + workflow-ptc / tool-workflow。这里只做差量：
	//    · 本体 preset：`tool-subagent` 补 `backgroundMode: 'continuable'` 与动态清单 `allowedAgentPresets`；
	//      `tool-subagent-fork` 补 `backgroundMode`（⚠ fork **不能**带清单：fork 继承父上下文，
	//      `assertProvider` 会拒绝"继承上下文 + 独立选 preset"，直接抛错）。
	//    · `subagents: false`（审查族"只有一个席位"）：**整组去掉**。为什么不能靠 tools 里不写 subagent 来关：`restrict()` 拦不住本 preset 作用域内
	//      挂的行（见上）⇒ 只能在装配层不给这一组 —— 提示词里的「One Seat」是意愿，这里才是真闸。
	//    清单为空时**不带** `allowedAgentPresets` = 官方语义"继承父会话的 preset"（工具仍在，只是看不到
	//    `agent_preset` 参数）；且清单一直为空时配置不变 ⇒ 新建/删除 agent 不触发重挂（churn=0）。
	const allowed = Array.isArray(options.allowedAgentPresets)
		? [...new Set(options.allowedAgentPresets.filter(id => typeof id === 'string' && id && id !== presetIdOf(agent.id)))].sort()
		: [];
	const delegationIndex = plugins.findIndex(row => row?.id === 'delegation');
	if (shared && agent.subagents === false) {
		// 共享档无法表达"这一档里某个 bot 不挂某组"（组是档级的）⇒ 这类 bot 必须独立。
		notes.push('共享档不接受 subagents: false（审查族必须独立 preset；用 usesSharedPreset 分组）');
	}
	if (agent.subagents === false && !shared) {
		notes.push('subagents: false → 该 agent 不挂 delegation 组（subagent / fork / workflow；审查族只有一个席位）');
		if (delegationIndex >= 0) {
			plugins.splice(delegationIndex, 1);
		}
	} else {
		if (!allowed.length) {
			notes.push('没有 agent 标 `subagent: true` ⇒ 子代理只能继承当前 preset（不显示可选清单）');
		}
		const sub = findRow(plugins, 'tool-subagent');
		const fork = findRow(plugins, 'tool-subagent-fork');
		if (!sub || !fork) {
			notes.push('基座里没有 tool-subagent / tool-subagent-fork 行（官方 standard 结构变了？）⇒ 本 agent 没有子代理工具');
		}
		if (sub) {
			sub.config = { ...(sub.config ?? {}), backgroundMode: 'continuable', ...(allowed.length ? { allowedAgentPresets: allowed } : {}) };
		}
		if (fork) {
			fork.config = { ...(fork.config ?? {}), backgroundMode: 'continuable' };
		}
	}
	// 基座完整性：缺任何一行"缺了就废"的行都写进 notes（页面/日志可见，不静默）
	const presentIds = new Set(rowIdsOf(plugins));
	const missing = REQUIRED_BASE_ROW_IDS.filter(id => !presentIds.has(id));
	if (missing.length) {
		notes.push(`基座缺行：${missing.join(', ')}（跑 node dsh-plugins/preset-sync.mjs --write-agent-base）`);
	}
	const definition = {
		id: shared ? SHARED_PRESET_ID : presetIdOf(agent.id),
		name: shared ? SHARED_PRESET_NAME : agent.name,
		plugins,
	};
	// 人设行带上本 preset 的 id：运行时 allowlist 只认"会话 agentPreset == 本 id"的 agent（防误伤别的 preset）
	if (plugins[0]?.id === 'persona' && plugins[0].config) {
		plugins[0].config.presetId = definition.id;
	}
	if (shared) {
		definition.description = SHARED_PRESET_DESCRIPTION;
	} else if (agent.description) {
		definition.description = agent.description;
	}
	return { definition, notes };
}

/** 花名册统计（页面自诊断用）。 */
export function summarizeAgents(agents) {
	return {
		count: agents.length,
		withModel: agents.filter(a => !!a.model).length,
		withPersona: agents.filter(a => !!a.persona).length,
		withTools: agents.filter(a => a.tools.length).length,
	};
}
