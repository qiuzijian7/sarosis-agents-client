// @vssaros/dsh-agents — create（主机侧 I/O）：把新建向导的草稿写成 <agent 根>/<id>/.agent.md。
//
// 2026-10-16，方案 A / Q7 = ①：插件直接写（与建群 groups.js、授权模板 templates.js 同一种写口）。
// 不过审批的理由：这是用户在表单上亲手点的「创建」，不是模型发起的写入；且**只新建、不覆盖** ——
// 目录已存在（哪怕里面没有 .agent.md）一律 409，落盘用 mkdir（非 recursive）+ writeFile 'wx' 双保险，
// 并发两次同 id 也只有一次能成功 ✓。
// 写完由 index.js 立刻 syncPresets ⇒ 不用重启 Host 就进 dsh 花名册（p3-06 已有增量同步的真机断言）。

import { renameWithRetry } from './atomicWrite.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { AGENT_FILE, agentFromFile, isHiddenAgent, toPresetDefinition } from './core/agents.js';
import { presetIdFor } from './core/presetRouting.js';
import { AGENT_ID_RE, PLUGIN_OVERRIDE_FIELDS, draftFromAgentMd, draftFromAgentRow, normalizeDraft, pluginOverridesFromAgentMd, serializeAgentMd, setMemoryFrontmatter, setSubagentFlag, stripModelFromAgentMd, validateDraft } from './core/create.js';
import { MEMORY_CHARS_MAX, MEMORY_CHARS_MIN, normalizeMemoryMode } from './core/memoryLimits.js';
import { agentsBuiltinRootOf, agentsRootOf, scanAgents, scanAgentsFromConfig } from './store.js';
import { isSupervisorBotId } from './supervisor.js';

const httpError = (status, message, extra) => Object.assign(new Error(message), { httpStatus: status }, extra ?? {});

/** 数据根下已有的目录名（不存在 ⇒ 空）。 */
async function existingIdsOf(root) {
	try {
		const entries = await readdir(root, { withFileTypes: true });
		return entries.filter(e => e.isDirectory()).map(e => e.name);
	} catch (e) {
		if (e?.code === 'ENOENT') {
			return [];
		}
		throw e;
	}
}

/**
 * 只校验不写（向导实时预览用）：返回归一草稿、errors / warnings、序列化原文与落盘路径。
 * 读目录失败不抛 —— 按「不知道有哪些」继续校验，写入时还会再查一次 ✓。
 */
export async function previewAgentDraft(config, raw) {
	const root = agentsRootOf(config);
	const builtinRoot = agentsBuiltinRootOf(config);
	const draft = normalizeDraft(raw);
	const existingIds = await existingIdsOf(root).catch(() => []);
	// ★ 2026-11-09：内置根也占 id（见 validateDraft 的说明）。没注入内置根 ⇒ 空集，
	//   行为与之前一致 ✓；读目录失败仍按「不知道有哪些」降级，写入时再查一次。
	const builtinIds = builtinRoot ? await existingIdsOf(builtinRoot).catch(() => []) : [];
	const { sourceAgentIds = [] } = await scanAgentsFromConfig(config);
	const result = validateDraft(draft, { existingIds: [...existingIds, ...sourceAgentIds], builtinIds, provider: config?.defaultProvider, isAbsolute });
	return {
		draft,
		...result,
		agentMd: serializeAgentMd(draft),
		file: draft.id ? join(root, draft.id, AGENT_FILE) : '',
	};
}

/** 校验 + 写入。错误带 httpStatus（400 = 字段不合法，409 = 已存在）。 */
export async function createAgentFromDraft(config, raw) {
	const root = agentsRootOf(config);
	const preview = await previewAgentDraft(config, raw);
	if (preview.errors.length) {
		throw httpError(preview.conflict ? 409 : 400, preview.errors.join('；'), { errors: preview.errors });
	}
	const dir = join(root, preview.draft.id);
	await mkdir(root, { recursive: true });
	try {
		await mkdir(dir);
	} catch (e) {
		if (e?.code === 'EEXIST') {
			throw httpError(409, '已有同名目录 ' + preview.draft.id + '：不会覆盖，换一个 id');
		}
		throw e;
	}
	try {
		await writeFile(preview.file, preview.agentMd, { encoding: 'utf8', flag: 'wx' });
	} catch (e) {
		// 写失败别留一个空目录（否则下次同 id 永远 409、用户看不出为什么）
		await rmdir(dir).catch(() => undefined);
		throw e;
	}
	return { id: preview.draft.id, name: preview.draft.name, presetId: preview.presetId, file: preview.file, warnings: preview.warnings };
}

/**
 * 按 id 解析 Agent 的**实际文件**：自定义根优先，其次内置根。
 *
 * ★★ 2026-10-26 真机报障（截图：「这个 Agent 不存在：code-architect」，但左栏明明有它）：
 *   `scanAgentsFromConfig` 是扫**两个根**并合并的（内置 `agentsBuiltinRoot` + 自定义 `agentsRoot`，
 *   同 id 时自定义优先），而 `readAgentDraft` / `updateAgentFromDraft` 只认 `agentsRootOf`
 *   ⇒ 只要 agent 来自**内置根**（Code Architect / Coder 那些 `source: builtin` 的），
 *   读就 404、改就写不进去。
 *
 * ⚠ 内置根是 Host 启动期由代码真源生成的**副本**，改它会被下次启动覆盖
 *   ⇒ 调用方（`updateAgentFromDraft`）遇到 `isBuiltin` 必须**写到自定义根**（用户覆写层）。
 *
 * @returns `{ file, root, isBuiltin }`；两处都没有 ⇒ `null`（调用方自己决定 404 文案）
 */
export async function resolveAgentFile(config, id) {
	const agentId = String(id || '').trim();
	if (!agentId) { return null; }
	if (!AGENT_ID_RE.test(agentId) || agentId.endsWith('.')) { throw httpError(400, 'id 不合法：' + agentId); }
	const scan = await scanAgentsFromConfig(config);
	const agent = scan.agents.find(row => row.id === agentId);
	const base = scan.sourceAgents?.find(row => row.id === agentId);
	const tryStat = async (p) => {
		try { return (await stat(p)).isFile(); } catch { return false; }
	};
	const customRoot = agentsRootOf(config);
	const customFile = join(customRoot, agentId, AGENT_FILE);
	if (await tryStat(customFile)) {
		const record = pluginOverridesFromAgentMd(await readFile(customFile, 'utf8'));
		if (record?.error) { throw httpError(400, record.error); }
		if (record && base && record.owner !== base.sourceOwner) { throw httpError(409, '插件覆写 owner 不匹配：' + agentId); }
		return { file: customFile, root: customRoot, isBuiltin: false, isPlugin: false, agent, base, record };
	}
	if (agent?.source === 'plugin') { return { file: agent.file, root: agent.file ? dirname(dirname(agent.file)) : undefined, isBuiltin: false, isPlugin: true, agent, base: base ?? agent }; }
	const builtinRoot = agentsBuiltinRootOf(config);
	if (builtinRoot) {
		const builtinFile = join(builtinRoot, agentId, AGENT_FILE);
		if (await tryStat(builtinFile)) { return { file: builtinFile, root: builtinRoot, isBuiltin: true, isPlugin: false, agent }; }
	}
	return null;
}

/**
 * **读**一个 Agent 的完整草稿（2026-10-25，给设置页的「System Prompt」页签回填用）。
 *
 * 为什么需要：`/api/home` 只给 `personaBytes`（**字数**），拿不到正文
 * ⇒ 设置页里那个编辑框没法回填，只能显示"当前人设 1234 字"这种没用的信息。
 * 而写回早就通了（`updateAgentFromDraft` 的 `draft.persona` 会写进正文），
 * 差的只是这一条读。
 *
 * 复用 `draftFromAgentMd`（与"导入"同一套反解）⇒ 读出来的 draft 能直接送回
 * `updateAgentFromDraft`，不会出现"读的格式和写的格式不一致"。
 */
export async function readAgentDraft(config, id) {
	const agentId = String(id || '').trim();
	if (!agentId) { throw httpError(400, '缺 id'); }
	// ⚠ 必须走 resolveAgentFile（自定义根 → 内置根），不能只用 agentsRootOf：
	//   内置 agent（source: builtin）的文件在 `agentsBuiltinRoot` 里，只认自定义根会 404。
	const hit = await resolveAgentFile(config, agentId);
	if (!hit) { throw httpError(404, '这个 Agent 不存在：' + agentId); }
	const file = hit.file;
	if (hit.isPlugin || hit.agent?.pluginOverrides) {
		const draft = draftFromAgentRow(hit.agent);
		return { id: agentId, file, draft, bytes: draft.persona.length, source: hit.agent.source, sourceOwner: hit.agent.sourceOwner, hasOverrides: !!hit.agent.pluginOverrides };
	}
	let text = '';
	try {
		text = await readFile(file, 'utf8');
	} catch {
		throw httpError(404, '这个 Agent 不存在：' + agentId);
	}
	const parsed = draftFromAgentMd(text);
	if (!parsed || parsed.error) {
		throw httpError(500, '这个 .agent.md 解析不了：' + String((parsed && parsed.error) || '未知原因'));
	}
	/* ⚠ `draftFromAgentMd` 返回的是**双层**结构：`{ draft: { name, persona, … } }`
	   （它外层那个 `draft` 是"给 create 用的入参包装"，不是草稿本身）。
	   少解一层就会读到 `persona: undefined` ⇒ 设置页的编辑框永远是空的（p3-183 抓到的）。 */
	const draft = parsed.draft;
	if (!draft) { throw httpError(500, '这个 .agent.md 解析不出草稿：' + agentId); }
	return { id: agentId, file, draft, bytes: text.length };
}

/**
 * **改**一个已有 Agent 的元数据（2026-10-25，为「dsh 侧设置页」补的写口）。
 *
 * 为什么需要它：IDE 侧的设置页能改 name / 头像 / System Prompt / 模型，而 dsh 侧
 * `/api/agents` 原来只有 `create`/`delete`/`resetModel`/`set-subagent`
 * ⇒ 设置页里除了"重置模型"什么都改不了。
 *
 * 复用 **同一套** 序列化器与校验器（`serializeAgentMd` / `validateDraft`），只放开一件事：
 * 把 `existingIds` 里的**自己**剔掉，这样"同名目录"不会被当成冲突
 * （`createAgentFromDraft` 那条 409 是给"新建重名"用的，改自己时不该触发）。
 *
 * ⚠ `id` **不允许改**：改 id 等于移动目录，会断掉会话归属与 preset 注册，
 *   要改就得走"新建 + 删旧"，那是另一件事（本函数显式忽略 raw.id）。
 * ⚠ 覆盖写用 `writeFile`（不是 `wx`）：这是"改"，不是"建"。
 */
export async function updateAgentFromDraft(config, editingId, raw) {
	const id = String(editingId || '').trim();
	if (!id) { throw httpError(400, '缺 id'); }
	const hit = await resolveAgentFile(config, id);
	if (!hit) { throw httpError(404, '这个 Agent 不存在：' + id); }
	if (hit.isPlugin || hit.record) { return updatePluginAgentDraft(config, id, raw, hit); }

	/* ⚠⚠ 目标是**内置 agent** 时，不能改内置那份 —— 它是 Host 启动期由代码真源生成的副本，
	   改了会被下次启动覆盖（用户改了看不到效果，还以为没保存）。
	   ⇒ 写到**自定义根**（用户覆写层）。`scanAgentsFromConfig` 的合并顺序是"自定义优先"，
	     所以写进去后立刻生效，且不会被内置覆盖。 */
	const customRoot = agentsRootOf(config);
	const file = hit.isBuiltin ? join(customRoot, id, AGENT_FILE) : hit.file;

	const draft = normalizeDraft({ ...(raw || {}), id });   // id 固定为编辑目标
	const existingIds = (await existingIdsOf(customRoot).catch(() => [])).filter((x) => x !== id);
	const result = validateDraft(draft, { existingIds, provider: config?.defaultProvider, isAbsolute });
	if (result.errors.length) {
		throw httpError(400, result.errors.join('；'), { errors: result.errors });
	}
	if (hit.isBuiltin) { await mkdir(dirname(file), { recursive: true }); }
	await writeFile(file, serializeAgentMd(draft), 'utf8');
	return {
		id,
		name: draft.name,
		presetId: result.presetId,
		file,
		// 让调用方/探针能看出这次是"改内置 ⇒ 落用户覆写层"，便于真机排查
		overrodeBuiltin: hit.isBuiltin,
		warnings: result.warnings || [],
	};
}

async function updatePluginAgentDraft(config, id, raw, hit) {
	const current = draftFromAgentRow(hit.agent);
	const draft = normalizeDraft({ ...current, ...(raw || {}), id });
	// M-4（产品口径）：允许用户自定义主管 Bot 的显示名与人设；后端严格锁定 id（上一行固定为编辑目标）、
	//   isSupervisor / pinned / protected（不在 PLUGIN_OVERRIDE_FIELDS，覆写层写不进去）与 delegatable: false。
	if (isSupervisorBotId(id)) {
		draft.delegatable = false;
		if (!String(draft.persona || '').trim()) { draft.persona = current.persona; }
	}
	const root = agentsRootOf(config);
	const file = join(root, id, AGENT_FILE);
	const existingIds = (await existingIdsOf(root)).filter(existing => existing !== id);
	const result = validateDraft(draft, { existingIds, provider: config?.defaultProvider, isAbsolute });
	if (result.errors.length) { throw httpError(400, result.errors.join('；'), { errors: result.errors }); }
	const previous = hit.record ?? hit.agent.pluginOverrides;
	const owner = previous?.owner ?? hit.base?.sourceOwner ?? hit.agent.sourceOwner;
	if (!owner || (hit.base && owner !== hit.base.sourceOwner)) { throw httpError(409, '插件覆写 owner 不匹配：' + id); }
	const base = hit.base ? draftFromAgentRow(hit.base) : undefined;
	const delta = { ...(previous?.delta ?? {}) };
	for (const field of PLUGIN_OVERRIDE_FIELDS) {
		const value = draft[field] ?? null;
		if (JSON.stringify(value) === JSON.stringify(current[field] ?? null)) { continue; }
		if (base && JSON.stringify(value) === JSON.stringify(base[field] ?? null)) {
			delete delta[field];
		} else {
			delta[field] = value;
		}
	}
	const record = { version: 1, owner, delta };
	const extras = [];
	for (const field of ['capabilities', 'suggestions']) {
		if (hit.agent[field]?.length) { extras.push(field + ': ' + hit.agent[field].join(', ')); }
	}
	if (hit.agent.subagents === false) { extras.push('subagents: false'); }
	if (hit.agent.userFacing === true) { extras.push('userFacing: true'); }
	const text = serializeAgentMd(draft).replace(/^---\n/, '---\n' + extras.map(line => line + '\n').join('') + 'plugin-overrides: ' + JSON.stringify(record) + '\n');
	await mkdir(dirname(file), { recursive: true });
	if (hit.isPlugin) {
		try { await writeFile(file, text, { encoding: 'utf8', flag: 'wx' }); }
		catch (error) {
			if (error?.code === 'EEXIST') { throw httpError(409, '用户覆写已存在，不会覆盖：' + id); }
			throw error;
		}
	} else {
		const tmp = file + '.tmp-' + randomUUID();
		try {
			await writeFile(tmp, text, { encoding: 'utf8', flag: 'wx' });
			await renameWithRetry(tmp, file);
		} finally { await unlink(tmp).catch(() => undefined); }
	}
	return { id, name: draft.name, presetId: result.presetId, file, overrodeBuiltin: false, overrodePlugin: true, warnings: result.warnings };
}

/** 重置插件字段覆写，只删定义文件；保留 Bot 目录中的记忆与插件安装包。 */
export async function resetAgentOverrides(config, agentId) {
	const id = String(agentId ?? '').trim();
	if (!id) { throw httpError(400, '缺 id'); }
	const hit = await resolveAgentFile(config, id);
	if (!hit) { throw httpError(404, '这个 Agent 不存在：' + id); }
	if (!hit.record) { throw httpError(409, '没有可重置的插件字段覆写：' + id); }
	const file = join(agentsRootOf(config), id, AGENT_FILE);
	await unlink(file);
	return { id, file, removed: true, presetId: presetIdFor(id) };
}

/**
 * 改一个已有 Agent 的记忆注入口径（`memory-chars` / `memory-mode`，2026-10-19，「记忆」页签用）。
 *
 * 口子收得跟 `resetAgentModel` 一样窄：id 必须是当下扫描到的 Agent（封闭集）、只动 frontmatter
 * 那两行（`setMemoryFrontmatter`）、写完重新解析校验一遍（防止写出一个自己都认不出的文件）。
 */
/**
 * 开关一个 agent 的「允许被 subagent 选用」（`.agent.md` 的 `subagent: true`，2026-10-20）。
 *
 * 为什么需要它：委派清单（`allowedAgentPresets`）改成 opt-in 后，得有个不改文件的入口。
 * 口径：
 *   · **内置 agent 拒绝**（403）：它们的 `.agent.md` 每次 Host 启动都由 `buildAgentMd` 重新生成，
 *     在页面上改会被覆盖 ⇒ 真源是 `common/builtinAgents.ts`；
 *   · 隐藏的（助理）拒绝（400）：它连名册都不显示，不该成为委派目标；
 *   · 只动 `subagent` 那**一行**（`setSubagentFlag`），正文/其它字段逐字不动；
 *   · 写完重新解析一遍，解析不了就放弃写入（与 resetAgentModel / setAgentMemoryLimits 同纪律）。
 */
export async function setAgentSubagent(config, agentId, enabled) {
	const id = String(agentId ?? '').trim();
	if (!id) {
		throw httpError(400, 'set-subagent 需要 id');
	}
	const hit = await resolveAgentFile(config, id);
	const agent = hit?.agent;
	if (!agent || (!agent.file && !hit.isPlugin)) {
		throw httpError(404, `没有这个 agent：${id}`);
	}
	if (agent.source === 'builtin') {
		throw httpError(403, `${id} 是内置 agent：它的 .agent.md 每次启动都会重新生成，委派开关要改 common/builtinAgents.ts（页面上改会被覆盖）`);
	}
	if (isHiddenAgent(id)) {
		throw httpError(400, `${id} 是隐藏的 agent（助理），不能作为委派目标`);
	}
	if (hit.isPlugin || hit.record) {
		const updated = await updatePluginAgentDraft(config, id, { delegatable: enabled === true }, hit);
		// N-2：主管 Bot 的 delegatable 被强制为 false ⇒ 返回实际落盘值而非 enabled
		return { id, delegatable: isSupervisorBotId(id) ? false : enabled === true, presetId: updated.presetId };
	}
	const text = await readFile(agent.file, 'utf8');
	const edited = setSubagentFlag(text, enabled === true);
	if (edited.error) {
		throw httpError(400, edited.error);
	}
	const check = agentFromFile(edited.text, { id: agent.id, file: agent.file });
	if (check.error) {
		throw httpError(400, `改完反而解析不了（已放弃写入）：${check.error}`);
	}
	const tmpFile = agent.file + '.tmp-' + randomUUID();
	await writeFile(tmpFile, edited.text, 'utf8');
	await renameWithRetry(tmpFile, agent.file);
	return { id: agent.id, delegatable: check.agent.delegatable === true, presetId: presetIdFor(agent.id) };
}

export async function setAgentMemoryLimits(config, agentId, input = {}) {
	const id = String(agentId ?? '').trim();
	const hit = await resolveAgentFile(config, id);
	const agent = hit?.isBuiltin ? undefined : hit?.agent;
	if (!agent || (!agent.file && !hit.isPlugin)) {
		// 目录在、但没进扫描结果 ⇒ 定义本身坏了（frontmatter 解析失败）。别报成"没有这个 agent"
		// ——那会让人以为文件不存在，实际是文件存在但解析不了（两种修法完全不同）。
		const broken = await stat(join(agentsRootOf(config), id, AGENT_FILE)).then(() => true, () => false);
		if (broken) {
			throw httpError(400, `agent ${id} 的 .agent.md 解析不了（frontmatter 坏了），先修好再改记忆口径`);
		}
		throw httpError(404, `没有这个 agent：${id}`);
	}
	const charsRaw = input?.chars;
	let chars;
	if (charsRaw === undefined || charsRaw === null || String(charsRaw).trim() === '') {
		chars = undefined;
	} else {
		chars = Number(charsRaw);
		if (!Number.isFinite(chars)) {
			throw httpError(400, `memory-chars 要是数字：${String(charsRaw)}`);
		}
		if (chars !== 0 && (chars < MEMORY_CHARS_MIN || chars > MEMORY_CHARS_MAX)) {
			throw httpError(400, `memory-chars 要在 ${MEMORY_CHARS_MIN}~${MEMORY_CHARS_MAX} 之间（0 = 关闭注入）`);
		}
	}
	const modeRaw = input?.mode;
	const mode = modeRaw === undefined || modeRaw === null || String(modeRaw).trim() === ''
		? undefined
		: normalizeMemoryMode(modeRaw);
	if (hit.isPlugin || hit.record) {
		const patch = { ...(chars !== undefined ? { memoryChars: chars } : {}), ...(mode !== undefined ? { memoryMode: mode } : {}) };
		const updated = await updatePluginAgentDraft(config, id, patch, hit);
		const next = (await scanAgentsFromConfig(config)).agents.find(row => row.id === id);
		return { id, chars: next.memoryChars, mode: next.memoryMode, file: updated.file };
	}

	const text = await readFile(agent.file, 'utf8');
	const edited = setMemoryFrontmatter(text, { chars, mode });
	if (edited.error) {
		throw httpError(400, edited.error);
	}
	const check = agentFromFile(edited.text, { id: agent.id, file: agent.file });
	if (check.error) {
		throw httpError(400, `改完反而解析不了（已放弃写入）：${check.error}`);
	}
	// 先写临时文件再 rename：写一半崩了也不会留下半截 .agent.md（与 resetAgentModel 同口径）
	const tmpFile = agent.file + '.tmp-' + randomUUID();
	await writeFile(tmpFile, edited.text, 'utf8');
	await renameWithRetry(tmpFile, agent.file);
	return {
		id: agent.id,
		chars: check.agent.memoryChars,
		mode: check.agent.memoryMode,
		file: agent.file,
	};
}

/**
 * 删除一个 Agent（2026-10-20，侧栏右键「删除 Agent」）。
 *
 * 口径（都是"出事过"的地方）：
 *   ① **只删自定义目录里的 agent**：id 必须过 `AGENT_ID_RE`（挡 `../x`、`/abs`、`a/b`）；
 *   ② **内置 agent 一律拒绝**（403）：它们的 md 由 Host 启动期重新生成，删了会"删了又回来"，
 *      而且内置是代码资产不是用户数据；
 *   ③ 目录里必须真的有 `.agent.md` 才动手（避免把一个"恰好同名的普通目录"删掉）；
 *   ④ 整个目录删（含 `memory/` 与 `.git`）——回执把 name / dir 带回去，页面在确认框里先讲清楚；
 *   ⑤ 不负责撤销：删掉就是删掉（确认框是唯一防线）。
 *      preset 的注销由调用方 `syncPresets` 完成（源文件消失 ⇒ 撤注册，已有逻辑）。
 */
export async function deleteAgent(config, agentId) {
	if (isSupervisorBotId(agentId)) {
		throw httpError(403, '主管 Bot 受保护，不可删除');
	}
	const id = String(agentId ?? '').trim();
	if (!id) {
		throw httpError(400, 'delete 需要 id');
	}
	if (!AGENT_ID_RE.test(id) || id.endsWith('.')) {
		throw httpError(400, `id 不合法：${JSON.stringify(id)}（只允许字母/数字/.-_，不能带路径）`);
	}
	const builtinRoot = agentsBuiltinRootOf(config);
	if (builtinRoot && await stat(join(builtinRoot, id)).then(() => true, () => false)) {
		throw httpError(403, `${id} 是内置 agent，不能删除（内置定义在代码里，下次启动还会生成）`);
	}
	const root = agentsRootOf(config);
	const dir = join(root, id);
	const md = join(dir, AGENT_FILE);
	if (!await stat(md).then(() => true, () => false)) {
		throw httpError(404, `没有这个 agent：${id}（找不到 ${AGENT_FILE}）`);
	}
	const scan = await scanAgents(root, undefined).catch(() => ({ agents: [] }));
	const name = (scan.agents ?? []).find(a => a.id === id)?.name ?? id;
	await rm(dir, { recursive: true, force: false });
	return { id, name, dir, removed: true, presetId: presetIdFor(id) };
}

/**
 * 「改为跟随默认」（2026-10-17，方案 A 第 4 步遗留 ①）：删掉某个 Agent 的 `model:` 行。
 *
 * 这是**改已有文件**，所以口子收得比新建更窄：
 *   · id 必须是当下扫描到的 Agent（封闭集，不接受路径）；
 *   · **只在它的模型确实「未映射」时才动**（判据 = toPresetDefinition 的 notes，与页面琥珀标同一口径）——
 *     能路由的模型一律 409，不会被误删；
 *   · 只删那一行（core/create.js 的 stripModelFromAgentMd），其余字节原样；
 *   · 先写同目录临时文件再 rename 替换（写到一半崩了也不会留下半截 .agent.md）。
 */
export async function resetAgentModel(config, rawId) {
	const id = String(rawId ?? '').trim();
	const hit = await resolveAgentFile(config, id);
	const agent = hit?.isBuiltin ? undefined : hit?.agent;
	if (!agent) {
		throw httpError(404, '没有这个 Agent：' + (id || '(空)'));
	}
	const provider = typeof config?.defaultProvider === 'string' ? config.defaultProvider.trim() : '';
	const { notes } = toPresetDefinition(agent, { provider });
	if (!agent.model) {
		throw httpError(409, agent.name + ' 已经是跟随默认模型，不用改');
	}
	if (!notes.some(n => n.startsWith('模型未映射'))) {
		throw httpError(409, agent.name + ' 的模型 ' + agent.model + ' 可以路由，不需要改');
	}
	if (hit.isPlugin || hit.record) {
		const updated = await updatePluginAgentDraft(config, id, { model: '' }, hit);
		return { ...updated, oldModel: agent.model, removed: ['model: ' + agent.model] };
	}
	const before = await readFile(agent.file, 'utf8');
	const stripped = stripModelFromAgentMd(before);
	if (stripped.error) {
		throw httpError(409, stripped.error);
	}
	const tmp = agent.file + '.tmp-' + randomUUID().slice(0, 8);
	try {
		await writeFile(tmp, stripped.text, { encoding: 'utf8', flag: 'wx' });
		await renameWithRetry(tmp, agent.file);
	} catch (e) {
		await unlink(tmp).catch(() => undefined);
		throw e;
	}
	return { id: agent.id, name: agent.name, presetId: presetIdFor(agent.id), file: agent.file, oldModel: agent.model, removed: stripped.removed };
}
