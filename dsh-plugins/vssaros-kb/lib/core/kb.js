// @vssaros/dsh-kb — core（纯业务逻辑，零 I/O、零 dsh 依赖）。
//
// 契约真源 = **本机真实 vault 的形态**（不是文档推测）：
//   <数据根>/knowledge-base/<vaultId>/
//     ├── 笔记/                      笔记（markdown）
//     ├── 库/<分类>/<标题>.md        资料库正文（分类目录是中文，如 概念/对比）
//     └── .kb/kernel.json             索引：{ v, docs: [{ uri, title, type, created, tags, length, size, mtime }], avgLen, totalDocs }
//   另见 `src/vs/.../knowledge/knowledgeStorage.ts`（`<root>/<id>/…`）与 `kbSchema.ts`（每个 vault 的 `.kb/schema.json` 类型体系，默认目录名 `数据源/raw`、`知识库列表`）。
//
// 本模块 v0 **只读**：索引读 `.kb/kernel.json`，正文按 uri 读文件（带路径围栏）。
// 不猜字段：kernel 里没有的键一律不假设（缺 docs 就按空 vault 处理并记一条 note）。

import { fileNameOf } from './kbFulltext.js';

/** 每个 vault 的索引文件名。 */
export const KERNEL_FILE = '.kb/kernel.json';

/**
 * 同一份序列化的**另一处落盘**（市场包导入路径会复制一份：`knowledgeBaseView.ts:4867`）。
 * 本轮实测：dev 库里它与同库的 `.kb/kernel.json` **同样大小**（内容相同）⇒ 读不到 kernel 时它是
 * 合理的第二候选（不是"另一个格式"，就是同一份 ✓）。
 */
export const FTINDEX_FILE = '.kb/ftindex.json';

/** 单个正文文件的最大读取字节数（防止一刀切把巨型文档塞进上下文）。 */
export const MAX_DOC_BYTES = 200_000;

/** 搜索时最多扫描的 doc 条数（索引很大时的保护）。 */
export const MAX_SCAN = 20_000;

/** vault 目录名形态：`yyyyMMddHHmmss-<随机>`（`_archive` / `favorites` / `notes` 等非 vault 目录会被排除）。 */
const VAULT_ID_RE = /^\d{8,14}-[a-z0-9]+$/i;
/**
 * **外部载入**的库：`ext-<稳定短哈希>`（`/api/vault-add` 的 attach 分支生成，见 index.js）。
 *
 * ★ 2026-10-28（真机：下拉里点移除报「vaultId 形态不合法：ext-f0e1fcee」）：
 *   这个校验原先只认数据根那种时间戳形态 ⇒ 外部库的 id 一路被判非法，
 *   连"从列表移除"都做不了。
 *   放宽时**必须同时保住路径安全**：仍只允许字母数字与 `-`（不含 `/ \ . :`）。
 */
const EXT_VAULT_ID_RE = /^ext-[0-9a-f]{4,16}$/i;

/** HTML 转义（页面是服务端渲染；库里的标题/路径都可能带尖括号）。 */
export function escapeHtml(value) {
	return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

export function isVaultId(name) {
	const s = String(name ?? '');
	return VAULT_ID_RE.test(s) || EXT_VAULT_ID_RE.test(s);
}

/**
 * 解析一个 vault 的 kernel 索引。
 * 返回 `{ docs, totalDocs, notes[] }`；坏文件**不静默**（带 note），但不影响其它 vault。
 *
 * `withText: true` ⇒ 把 `text`（正文）一并带出（**只给正文检索用**；页面不读它：
 * 大库的 text 是几 MB，页面根本用不上，白占内存 ✗）。
 */
export function parseKernel(text, { withText = false } = {}) {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch (e) {
		return { docs: [], totalDocs: 0, notes: [`kernel 不是合法 JSON：${String(e?.message ?? e)}`] };
	}
	if (!raw || typeof raw !== 'object') {
		return { docs: [], totalDocs: 0, notes: [`kernel 顶层不是对象：${typeof raw}`] };
	}
	const notes = [];
	// ⚠ 2026-10-19 起接受 v1 与 v2（v2 = 标签口径修订后的形态：frontmatter tags 并入 ＋
	//   正文标签正则收窄 ✓；两侧读侧都要容忍两种版本 ✓ —— v1 是修订前的既有落盘 ✓）。
	if (raw.v !== undefined && raw.v !== 1 && raw.v !== 2) {
		notes.push(`kernel 版本 v=${String(raw.v)}（本模块按 v1/v2 解析）`);
	}
	const docsRaw = Array.isArray(raw.docs) ? raw.docs : [];
	if (raw.docs !== undefined && !Array.isArray(raw.docs)) {
		notes.push(`kernel.docs 不是数组（${typeof raw.docs}）→ 按空处理`);
	}
	const docs = docsRaw.slice(0, MAX_SCAN).map(doc => normalizeDoc(doc, { withText })).filter(Boolean);
	const totalDocs = typeof raw.totalDocs === 'number' && Number.isFinite(raw.totalDocs) ? raw.totalDocs : docs.length;
	return { docs, totalDocs, notes, avgLen: typeof raw.avgLen === 'number' ? raw.avgLen : undefined };
}

/** 去掉 `.md` / `.markdown` 扩展名（**只去这两个**：其它扩展名去掉会让人认不出文件类型）。 */
function stripMarkdownExt(name) {
	return String(name).replace(/\.(md|markdown)$/i, '');
}

/**
 * 索引里的一条文档（只取真实存在的键；`uri` 是主键）。
 *
 * ★ 2026-10-12（订正一处既有缺陷）：`.kb/kernel.json` 在真实机器上有**两种形态** ——
 *   元数据形态（`uri/title/type/created/tags/length/size/mtime/text`，生产库是这种 ✓）与
 *   FTS 形态（`uri/name/path/section/mtime/size/length/tags/text`，dev 库是这种 ✓，实测）。
 *   原先这里只认 `title` ⇒ 在 FTS 形态的库上**标题退回整条 uri 的末段（含 .md）**、`type` 全无 ✗。
 *   现在：`title` 缺失时用 `name`（去掉 md 扩展名）兜底 ✓ —— 兜底的是**同一件事的另一个字段名**，
 *   不是猜（`name` 就是文件名，IDE 的索引条目里它叫 `name` ✓）。
 *   `section` 如实带出（`library` / `notes`）；**不把它硬塞进 `type`** ✗（那是另一个概念，猜就是编）。
 */
export function normalizeDoc(raw, { withText = false } = {}) {
	if (!raw || typeof raw !== 'object' || typeof raw.uri !== 'string' || !raw.uri) {
		return undefined;
	}
	const fileName = typeof raw.name === 'string' && raw.name ? raw.name : fileNameOf(raw.uri);
	return {
		uri: raw.uri,
		name: fileName,
		title: typeof raw.title === 'string' && raw.title ? raw.title : stripMarkdownExt(fileName),
		type: typeof raw.type === 'string' ? raw.type : undefined,
		created: typeof raw.created === 'string' ? raw.created : undefined,
		section: typeof raw.section === 'string' ? raw.section : undefined,
		tags: Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === 'string') : [],
		length: typeof raw.length === 'number' ? raw.length : undefined,
		size: typeof raw.size === 'number' ? raw.size : undefined,
		mtime: typeof raw.mtime === 'number' ? raw.mtime : undefined,
		...(withText && typeof raw.text === 'string' ? { text: raw.text } : {}),
	};
}

/**
 * 索引内检索：匹配 title / tags / type / uri 路径。
 * 纯函数、结果稳定（先按命中字段权重、再按 mtime 倒序、最后按 title，保证同输入同输出——护 KV cache）。
 */
/**
 * 目录摘要的文件名（与 IDE 侧 `knowledge/topicOverviews.ts` 的常量同值；产物由「构建笔记」生成）。
 */
export const TOPIC_OVERVIEW_FILE = '.overview.md';
/** 单条目录摘要的**字符上限**（300 也是 IDE 那份实现定的）。 */
export const OVERVIEW_SUMMARY_LIMIT = 300;
/** library 区目录名（IDE `KB_SECTION_LABEL.library`）：目录摘要在它的**直接子目录**里。 */
export const LIBRARY_DIR = '数据源';
/**
 * ★ 2026-11-02：**旧目录名**（运行期不再使用，只给迁移脚本识别历史库 / 兼容判断用）。
 *
 * 为什么要留：老库磁盘上还是 `库` / `笔记`，迁移脚本要能认出它、并知道该往哪搬。
 * 运行期一律走 `LIBRARY_DIR` / `NOTES_DIR` —— 不要在业务代码里引用 *_LEGACY ✗
 */
export const LIBRARY_DIR_LEGACY = '库';
/** 「笔记」区目录名（2026-10-13 补：构建缓存登记要扫它 ⇒ 与 LIBRARY_DIR 一样收进 core 常量 ✓）。 */
export const NOTES_DIR = '知识库列表';
/** 旧名（见 LIBRARY_DIR_LEGACY 说明） */
export const NOTES_DIR_LEGACY = '笔记';

/**
 * 「库」区里**唯一可写**的落点：原始素材区（聊天消息「导入到知识库」等"先存起来"的内容）。
 *
 * ★ 2026-10-29（用户要求：导入要落盘在 `数据源/raw` 下）：
 *   「库」区整体是**只读**的（资料库正文不许动 ✓ —— 见 `kbOrganize.resolveOrganizePath` 的围栏），
 *   但聊天导入的原文属于"素材"而非"成稿" ⇒ 落在 `数据源/raw` 这一个**受控可写**的子区里。
 *   围栏仍然很窄：只有 `<vault>/库/raw/**` 可写，`数据源/其它分类` 一律只读 ✓。
 */
export const RAW_SUBDIR = 'raw';
/** 原始素材区相对 vault 根的路径（`数据源/raw`）。 */
export const RAW_DIR = `${LIBRARY_DIR}/${RAW_SUBDIR}`;

/* ──────────────────────────────────────────────────────────────────────────
 * ★ 2026-12-25（P1-1，评审 §5.1 / §5.1.2 / §6.1）：四层数据架构目录规范。
 *
 *   L0 数据源/raw                 原始证据层：只追加、不可变、内容寻址
 *   L1 知识库列表（wiki 语义层）  规范知识层：人工可编辑，自动写必须经写网关
 *   L2 .kb/framework             框架本体层：机器可读图/本体/审核队列（事实源）
 *      + 知识库列表/知识体系.md   由框架生成/校对的人类可读 MOC
 *   L3 知识库列表/study-docs     学习文档交付层：可由 L0/L1/L2 重建
 *
 * 兼容口径（§5.1.3）：`wiki` 是**逻辑**层，不强制物理化 ——
 *   `知识库列表/wiki/`（新规范）、`知识库列表/<topic>/`、`知识库列表/会话交付/`
 *   全部按 L1 处理，既有 wikilink 与路由一行不改。legacy `库` / `笔记` 只读兼容一个阶段，
 *   **禁止任何新写入落 legacy 目录**（`isLegacyLayerPath` / `assertWritableLayer`）。
 * ────────────────────────────────────────────────────────────────────────── */

/** 框架本体层（机器可读事实源）相对 vault 根的路径。 */
export const FRAMEWORK_DIR = '.kb/framework';
/** L2 的人类可读 MOC（由框架图生成/校对，不让 LLM 自由重写结构）。 */
export const MOC_FILE = `${NOTES_DIR}/知识体系.md`;
/** L3 学习文档交付层。 */
export const STUDY_DOCS_DIR = `${NOTES_DIR}/study-docs`;
/** L1 的新规范 wiki 物理路径（逻辑层兼容，见上）。 */
export const WIKI_DIR = `${NOTES_DIR}/wiki`;

/** 四层目录常量（唯一真源；所有插件请复用常量，不要再拼字面量）。 */
export const LAYER_DIRS = Object.freeze({
	L0: RAW_DIR,
	L1: NOTES_DIR,
	L1_WIKI: WIKI_DIR,
	L2: FRAMEWORK_DIR,
	L2_MOC: MOC_FILE,
	L3: STUDY_DOCS_DIR,
	LEGACY_LIBRARY: LIBRARY_DIR_LEGACY,
	LEGACY_NOTES: NOTES_DIR_LEGACY,
});

/** 层间依赖：单向 L0 → L1 → L2 → L3（§5.1.2 不变量 2）。 */
export const LAYER_ORDER = Object.freeze(['L0', 'L1', 'L2', 'L3']);

/** 归一化成 `/`、去 `./` 与结尾 `/`（纯字符串运算，不碰 fs）。 */
const layerRel = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

/**
 * 把一个 **vault 相对路径**归类到四层（或 legacy / unknown）。
 * 纯函数、确定性；`writable=false` 表示该层只读或不在治理范围。
 * @returns {{ layer: string, dir: string, writable: boolean, legacy: boolean, reason: string }}
 */
export function classifyVaultLayer(rel) {
	const p = layerRel(rel);
	if (!p || p.split('/').some(seg => seg === '..')) {
		return { layer: 'unknown', dir: '', writable: false, legacy: false, reason: '路径无效' };
	}
	// legacy 必须在前：`库/raw` 命中 L0 会误判为新写入 ⇒ 只读兼容的底线。
	if (p === LIBRARY_DIR_LEGACY || p.startsWith(LIBRARY_DIR_LEGACY + '/')) {
		return { layer: 'legacy', dir: LIBRARY_DIR_LEGACY, writable: false, legacy: true, reason: '存量「库」只读兼容（legacy）' };
	}
	if (p === NOTES_DIR_LEGACY || p.startsWith(NOTES_DIR_LEGACY + '/')) {
		return { layer: 'legacy', dir: NOTES_DIR_LEGACY, writable: false, legacy: true, reason: '存量「笔记」只读兼容（legacy）' };
	}
	if (p === FRAMEWORK_DIR || p.startsWith(FRAMEWORK_DIR + '/')) {
		return { layer: 'L2', dir: FRAMEWORK_DIR, writable: true, legacy: false, reason: '框架本体层（机器事实源）' };
	}
	if (p === MOC_FILE) {
		return { layer: 'L2', dir: MOC_FILE, writable: true, legacy: false, reason: '框架生成/校对的 MOC' };
	}
	if (p === STUDY_DOCS_DIR || p.startsWith(STUDY_DOCS_DIR + '/')) {
		return { layer: 'L3', dir: STUDY_DOCS_DIR, writable: true, legacy: false, reason: '学习文档交付层（可重建）' };
	}
	if (p === RAW_DIR || p.startsWith(RAW_DIR + '/')) {
		return { layer: 'L0', dir: RAW_DIR, writable: true, legacy: false, reason: '原始证据层（只追加）' };
	}
	if (p === NOTES_DIR || p.startsWith(NOTES_DIR + '/')) {
		return { layer: 'L1', dir: NOTES_DIR, writable: true, legacy: false, reason: '规范知识层（wiki 语义）' };
	}
	return { layer: 'unknown', dir: '', writable: false, legacy: false, reason: '不在四层治理范围内' };
}

/** legacy 目录判据（§5.1.3「legacy 名称退场」：新增测试禁止新写入出现 legacy 目录）。 */
export function isLegacyLayerPath(rel) { return classifyVaultLayer(rel).legacy; }

/** 写前哨兵：legacy / 未知层一律拒（返回可读原因，不抛）。 */
export function assertWritableLayer(rel) {
	const info = classifyVaultLayer(rel);
	if (info.writable && !info.legacy) { return { ok: true, layer: info.layer, why: '' }; }
	return { ok: false, layer: info.layer, why: info.legacy ? `禁止新写入 legacy 目录：${rel}` : info.reason };
}

/** 把 (vaultRoot, rel) 解析成层内绝对路径（纯字符串；拒 `..` / 绝对路径 / 越层）。 */
export function resolveLayerPath(vaultRoot, rel, expectedLayer = '') {
	const root = rawTrimTrailing(rawSlashes(vaultRoot));
	const p = layerRel(rel);
	if (!p || p.split('/').some(seg => seg === '..') || /^[a-zA-Z]:\//.test(p) || p.startsWith('/')) {
		return { why: '路径无效' };
	}
	const info = classifyVaultLayer(p);
	if (info.layer === 'unknown' || info.legacy) { return { why: info.reason, layer: info.layer }; }
	if (expectedLayer && info.layer !== expectedLayer) { return { why: `不属于 ${expectedLayer} 层`, layer: info.layer }; }
	return { abs: `${root}/${p}`, rel: p, layer: info.layer, why: '' };
}

/**
 * 确保四层物理目录就位（L0/L1/L1_WIKI/L2/L3；**不创建任何 legacy 目录**）。
 * `mkdir` 可注入（默认懒加载 `node:fs/promises` ⇒ 本模块 import 期仍零 I/O）。
 * @returns `{ created: string[], skipped: string[] }`（相对 vault 根，顺序稳定）
 */
export async function ensureFourLayerDirs(vaultRoot, { mkdir } = {}) {
	const mk = typeof mkdir === 'function' ? mkdir : (await import('node:fs/promises')).mkdir;
	const root = rawTrimTrailing(rawSlashes(vaultRoot));
	const dirs = [LAYER_DIRS.L0, LAYER_DIRS.L1, LAYER_DIRS.L1_WIKI, LAYER_DIRS.L2, LAYER_DIRS.L3];
	const created = [];
	const skipped = [];
	for (const dir of dirs) {
		const check = assertWritableLayer(dir);
		if (!check.ok) { skipped.push(dir); continue; }
		try {
			await mk(`${root}/${dir}`, { recursive: true });
			created.push(dir);
		} catch { skipped.push(dir); }
	}
	return { created, skipped };
}

/** 归一化成分隔符 `/`（Windows 上是反斜杠 ⇒ 比对前必须归一 ✓）。 */
const rawSlashes = (p) => String(p ?? '').replace(/\\/g, '/');
/** 去掉结尾多余的 `/`（`C:/a/` ⇒ `C:/a` ✓），但保留根 `/` ✓。 */
const rawTrimTrailing = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

/**
 * 把调用方给的路径解析成 **`<vault>/库/raw/**`** 内的绝对路径（**纯字符串运算** ✓，不碰 fs ✓）。
 *
 * 与 `resolveOrganizePath` 同口径（相对/绝对都收、`..` 段拒、`\\`→`/`），
 * 但围栏换成了 raw 区 ⇒ 「库」的其它分类仍不可写 ✓。
 *
 * @returns `{ abs, rel, inside, why }`；非法路径 ⇒ `{ why: '路径无效' }`
 */
export function resolveRawPath(vaultRoot, p) {
	const rel = rawSlashes(p).trim().replace(/^\.\//, '');
	if (!rel) { return { why: '路径无效' }; }
	if (rel.split('/').some((seg) => seg === '..')) { return { why: '路径无效' }; }
	const root = rawTrimTrailing(rawSlashes(vaultRoot));
	const isAbs = /^[a-zA-Z]:\//.test(rel) || rel.startsWith('/');
	const abs = rawTrimTrailing(isAbs ? rel : `${root}/${rel}`);
	const base = `${root}/${RAW_DIR}`.toLowerCase();
	const lower = abs.toLowerCase();
	const inside = lower === base || lower.startsWith(base + '/');
	return { abs, rel, inside, why: inside ? '' : `越出「${RAW_DIR}」区` };
}

/** 随包内置的同步脚本在包内的相对路径（真源是 `resources/.agents/kb/feishu-sync.mjs`；有守卫钉住字节一致）。 */
export const FEISHU_SYNC_SCRIPT = 'scripts/feishu-sync.mjs';

/**
 * 组装 `feishu-sync.mjs` 的命令行参数——**纯函数**（这是本工具唯一"被设计成什么样"的地方，值得单测）。
 *
 * 两条硬口径：
 *  1. **默认 dry-run**：与脚本自身"不显式 `--apply` 一律 dry-run"的安全默认**同向**，但这里**显式写**
 *     `--dry-run`——将来脚本默认值若改了，我们不会跟着悄悄变成"真写远端"；
 *  2. `--plan-file` **必带**：脚本会写一份**本次**报告（dry-run 也写），工具读它回报。不带就只能读日志尾部，
 *     而 dry-run **从不写日志**（脚本注释里记着这个坑：预览时只能拿到旧日志）。
 */
export function buildFeishuSyncArgs({ vault, src = [], apply = false, limit = 0, onConflict = '', planFile = '', cliPath = '', parent = '', identity = '' } = {}) {
	const args = ['--vault', String(vault ?? '')];
	/*
	 * ★ 2026-11-12（真机：profile strict-mode=bot，脚本却固定用 user 身份 ⇒ 20 篇全被拒）：
	 *   身份由设置透传，只认 bot / user；空值不下发（脚本默认 user，保持旧行为）。
	 *   ⚠ 不在这里改 lark-cli 的 strict-mode —— 那是用户的安全策略。
	 */
	const who = String(identity ?? '').trim().toLowerCase();
	if (who === 'bot' || who === 'user') {
		args.push('--identity', who);
	}
	// ★ 2026-10-20：**落点可配**。此前 dsh 从不传 `--parent` ⇒ 脚本用写死的默认值
	//   （`my_library` = 飞书「个人知识库」）⇒ 用户想把库同步到**某个文件夹/wiki 节点**
	//   必须改脚本 ✗。现在透传：`my_library` 走 `--parent-position`，
	//   其它值（folder / wiki node token）走 `--parent-token`（由脚本按同一判据分流 ✓）。
	if (parent) {
		args.push('--parent', String(parent));
	}
	if (cliPath) {
		// 与 IDE 的 `sessions.agentStudio.kb.feishu.cliPath` 同一个语义（装在非标准位置时用）
		args.push('--cli', String(cliPath));
	}
	/*
	 * ★ 2026-10-28：`src` 允许传**字符串**（单个目录）或数组。
	 *   为什么要在这里兜：`for (const dir of '知识库列表')` 会按**字符**迭代 ⇒ 下发
	 *   `--src 笔 --src 记`，脚本扫不到任何文档却"正常退出"（真机踩过，日志只有
	 *   `create=0 update=0 skip=0`，看不出根因）。纯函数这层兜住，调用方写错也炸不出来。
	 */
	const srcList = Array.isArray(src) ? src : (typeof src === 'string' && src.trim() ? [src] : []);
	for (const dir of srcList) {
		const trimmed = String(dir ?? '').trim();
		if (trimmed) {
			args.push('--src', trimmed);
		}
	}
	args.push(apply === true ? '--apply' : '--dry-run');
	if (Number.isFinite(limit) && limit > 0) {
		args.push('--limit', String(Math.floor(limit)));
	}
	if (onConflict) {
		args.push('--on-conflict', String(onConflict));
	}
	if (planFile) {
		args.push('--plan-file', String(planFile));
	}
	return args;
}

/**
 * 目录摘要正文的规范化——**与 IDE 的 `_readOverviewBody` 逐字符一致**：
 * 逐行 trim → 丢掉空行 / `#` 标题行 / `>` 引用说明行 → **用空格连成一行** → 去首尾 → 截到 300 字。
 *
 * 为什么照抄而不是"写得好看一点"：同一个 `.overview.md` 在 IDE 与 dsh 两侧都会被展示，
 * 口径不同就会变成"同一个库两套摘要"；连 300 这个数字与"用空格而不是换行"都是那份实现定的。
 * 返回空串表示"这个目录没有有效摘要"（调用方按"没有摘要"处理，不要当成错误）。
 */
export function normalizeOverview(raw) {
	return String(raw ?? '')
		.split('\n')
		.map(line => line.trim())
		.filter(line => line && !line.startsWith('#') && !line.startsWith('>'))
		.join(' ')
		.trim()
		.slice(0, OVERVIEW_SUMMARY_LIMIT);
}

export function searchDocs(docs, { query = '', type = '', tag = '', limit = 20 } = {}) {
	const q = String(query ?? '').trim().toLowerCase();
	const wantedType = String(type ?? '').trim().toLowerCase();
	const wantedTag = String(tag ?? '').trim().toLowerCase();
	const scored = [];
	for (const doc of docs) {
		if (wantedType && (doc.type ?? '').toLowerCase() !== wantedType) {
			continue;
		}
		if (wantedTag && !doc.tags.some(t => t.toLowerCase() === wantedTag)) {
			continue;
		}
		let score = 0;
		const title = doc.title.toLowerCase();
		const uri = doc.uri.toLowerCase();
		if (q) {
			if (title === q) {
				score += 100;
			} else if (title.includes(q)) {
				score += 50;
			}
			if (doc.tags.some(t => t.toLowerCase().includes(q))) {
				score += 30;
			}
			if (uri.includes(q)) {
				score += 10;
			}
			if (score === 0) {
				continue;
			}
		}
		scored.push({ doc, score });
	}
	scored.sort((a, b) => (b.score - a.score) || ((b.doc.mtime ?? 0) - (a.doc.mtime ?? 0)) || a.doc.title.localeCompare(b.doc.title));
	const capped = Math.min(MAX_SCAN, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 20));
	return scored.slice(0, capped).map(entry => entry.doc);
}
