// @vssaros/dsh-kb — **确定性补链**的纯逻辑（真源 `knowledge/enrichWikilinks.ts` 逐字移植 ✓）。
//
// ## 它做什么（真源文件头原话）
// *"扫描笔记正文，若出现「已有笔记的文件名（去扩展名）」作为**整词**，且当前无对应 `[[wikilink]]`，
//  则自动包裹为 `[[文件名]]`，增强图谱连通性。仅修改正文（frontmatter 外），跳过代码块。"* ✓
// 接入策略同样照抄：**只补"本次新写的笔记"**（候选标题来自全部笔记 ✓），不动已有笔记 ✓
//（真源原话："避免大面积改动用户内容" ✓）。
//
// ## 为什么 dsh 侧也要做
// 笔记之间的 `[[链接]]` 就是知识图谱的**边** ⇒ 少了补链，dsh 构建出来的笔记是**孤岛** ✗：
//   · IDE 侧的图谱/洞察（`insights.md` 按 wikilink 建图 ✓）看不到连接；
//   · 门控的"来源确认"虽然用的是 `sources` 字段（不依赖链接 ✓），但**人看的知识体系**是靠链接串起来的 ✓。
//
// ## 六条判据（都能让结果分叉，逐条照抄 ✓）
//   ① 候选标题 = 其它笔记**文件名去扩展名**（大小写不敏感去重 ✓）；② 标题长度 < 2 字符 ⇒ 跳过（易误匹配 ✗）；
//   ③ 自身标题 ⇒ 跳过；④ 正文里**已有** `[[标题]]` / `[[标题|…]]` ⇒ 整条跳过（不重复包裹 ✓）；
//   ⑤ 只在**正文**里替换（frontmatter 外 ✓），且按 ``` 代码块分段 ⇒ **代码块不动** ✗；
//   ⑥ 整词匹配：前后不是字母/数字/汉字/下划线，且不在 `[[` 之后、不是 `]` 之前 ✓。
// ⇒ 交叉校验：`poc/dsh-p0/scripts/p3-62-kb-enrich.mjs` 拿 IDE 侧**真** `enrichWikilinks` 在同一份夹具上跑
//   ⇒ 每个文件的最终内容**逐字节**比 ✓（IDE 侧读数由 `kbEnrichParity.test.ts` 打印 ✓）。

// `locateFrontmatterBlock` 与 frontmatter 解析只有一处实现（见 core/kbFrontmatter.js ✓）
import { locateFrontmatterBlock } from './kbFrontmatter.js';

/** 取"标题"＝文件名去 `.md`/`.markdown` 扩展名（真源 `displayName` 同口径 ✓）。 */
export function displayNameOf(rel) {
	const base = String(rel ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
	return base.replace(/\.(md|markdown)$/i, '');
}

/** 正则转义（真源 `escapeRe` 逐字 ✓）。 */
function escapeRe(s) {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 纯函数：在正文（frontmatter 外）把出现的候选标题整词包裹为 `[[标题]]`。
 * 跳过 ``` 代码块；不重复包裹已有 `[[标题]]`；不包裹自身标题；要求标题长度 ≥ 2 字符。
 * @param {string} content
 * @param {Map<string, string>} titles lower → 原始 display（**插入顺序**参与结果 ⇒ 调用方按真源同序构造 ✓）
 * @param {string} selfTitle
 * @returns {{ newContent: string, added: string[] }}
 */
export function enrichContent(content, titles, selfTitle) {
	const located = locateFrontmatterBlock(content);
	const rawBlock = located?.rawBlock ?? '';
	const body = located?.body ?? content;

	// 按代码块分段：奇数索引为代码块内容（不替换 ✓）
	const segments = body.split(/(```[\s\S]*?```)/g);
	const added = [];
	const selfLower = selfTitle.toLowerCase();

	for (const [lower, display] of titles) {
		if (lower === selfLower) {
			continue;
		}
		if (lower.length < 2) {
			continue;   // 过短标题易误匹配
		}
		// 已有 [[display]] 或 [[display|...]] 链接则跳过
		const hasLink = new RegExp(`\\[\\[${escapeRe(display)}(?:\\|[^\\]]+)?\\]\\]`, 'i').test(body);
		if (hasLink) {
			continue;
		}
		// 整词匹配：前后非字母/数字/汉字/下划线，且不在 [[ 之后（避免 [[X 内重复）
		const re = new RegExp(
			`(?<!\\[)(?<![\\w\\u4e00-\\u9fa5_])${escapeRe(display)}(?![\\w\\u4e00-\\u9fa5_])(?!\\])`,
			'g',
		);
		let changed = false;
		for (let i = 0; i < segments.length; i += 2) {   // 仅文本段（偶数索引 ✓）
			if (re.test(segments[i])) {
				segments[i] = segments[i].replace(re, `[[${display}]]`);
				changed = true;
			}
		}
		if (changed) {
			added.push(display);
		}
	}

	if (added.length === 0) {
		return { newContent: content, added };
	}
	const newBody = segments.join('');
	const newContent = rawBlock ? `${rawBlock}\n${newBody}` : newBody;
	return { newContent, added };
}

/**
 * 计划一次补链：候选标题取自 `allNotes`，只对 `targetRels` 里的笔记动手 ✓（真源同策略 ✓）。
 * @param {{ rel: string, content: string }[]} allNotes 笔记区里的**全部**笔记（已过 selectNoteFiles ✓）
 * @param {Set<string>|string[]} targetRels 本次要补的笔记（相对笔记区的路径 ✓）
 * @returns {{ changed: { rel: string, content: string }[], added: { rel: string, titles: string[] }[], candidates: number }}
 */
export function planEnrichment(allNotes, targetRels) {
	const targets = new Set([...(targetRels ?? [])].map(rel => String(rel).replace(/\\/g, '/')));
	// 候选标题（去重，lower ✓ —— Map 的插入顺序 = allNotes 的顺序 ⇒ 调用方要保持与真源一致 ✓）
	const titles = new Map();
	for (const note of allNotes) {
		const display = displayNameOf(note.rel);
		if (display) {
			titles.set(display.toLowerCase(), display);
		}
	}
	const changed = [];
	const added = [];
	for (const note of allNotes) {
		if (!targets.has(note.rel)) {
			continue;
		}
		const result = enrichContent(note.content, titles, displayNameOf(note.rel));
		if (result.added.length > 0) {
			changed.push({ rel: note.rel, content: result.newContent });
			added.push({ rel: note.rel, titles: result.added });
		}
	}
	return { changed, added, candidates: titles.size };
}

/* ──────────────────────────────────────────────────────────────────────────
 * ★ 2026-12-25（P1-3，评审 §5.4.5「双向反链与 MOC 的增量维护」/ §6.3 G1-5）：
 *   原 `planEnrichment` 只给**新笔记**的正文补 `[[标题]]`、不回补旧笔记（文件头 L6-7 的已知限制）。
 *   这里补上：按 concept_id / aliases / 精确标题匹配既有笔记，**双方**幂等维护
 *   frontmatter `backlinks` + `relations` 反向类型边 + 正文「反向链接」区块；
 *   旧笔记回填可分页 / 断点续跑；落盘走 `kbWriteGateway` 的文件锁 + 原子写。
 * ────────────────────────────────────────────────────────────────────────── */
import { parseNoteFramework, INVERSE_RELATION } from './kbFrameworkGraph.js';
import { CANONICAL_RELATION_FIELDS, parseFrontmatter, parseRelationFields, upsertFrontmatterFields } from './kbFrontmatter.js';
import { atomicReplace, createWriteLock } from './kbWriteGateway.js';

export const BACKLINKS_BEGIN = '<!-- kb:backlinks-begin -->';
export const BACKLINKS_END = '<!-- kb:backlinks-end -->';
/**
 * ★ R1 整改 H-3②：有向边在目标笔记上自动维护的反向关系类型（确定性，不交给 LLM）。
 * `upstream`/`downstream` 直接复用 `kbFrameworkGraph.INVERSE_RELATION`（唯一真源），
 * 不再另写一份会漂移的常量；其余类型只做一次语义派生，**不做闭包回推** ⇒
 * 自动补出的反向边不会再二次入队、给原笔记凭空写出 `upstream` 关系。
 */
export const BACKLINK_INVERSE_TYPE = Object.freeze({
	...INVERSE_RELATION,
	prerequisite: 'downstream', extends: 'upstream', compares: 'compares',
});

/** 一篇笔记的可匹配键（concept_id / 别名 / 精确标题，全部小写）。 */
export function backlinkKeysOf(fw) {
	return [...new Set([fw.concept_id, fw.title, ...(fw.aliases ?? [])]
		.map(k => String(k ?? '').trim().toLowerCase()).filter(Boolean))];
}

/** ★ R1 整改 H-3③：幂等维护 frontmatter `backlinks`（**并集**语义，不覆盖已有引用）。 */
function withBacklinks(content, ids) {
	const current = parseFrontmatter(content).frontmatter?.backlinks;
	const existing = Array.isArray(current) ? current : (current ? [current] : []);
	const merged = [...new Set([...existing, ...ids].map(v => String(v ?? '').trim()).filter(Boolean))].sort();
	return upsertFrontmatterFields(content, { backlinks: merged });
}

/** 幂等维护正文「反向链接」区块（标记包裹 ⇒ 重复跑不会重复追加）。 */
function withBacklinkSection(content, titles) {
	const links = [...new Set(titles)].sort().map(t => `- [[${t}]]`);
	const block = `${BACKLINKS_BEGIN}\n\n## 反向链接 / 被引用\n\n${links.length ? links.join('\n') : '- （暂无）'}\n\n${BACKLINKS_END}`;
	const text = String(content ?? '');
	const a = text.indexOf(BACKLINKS_BEGIN);
	const b = text.indexOf(BACKLINKS_END);
	if (a >= 0 && b > a) {
		const old = text.slice(a, b + BACKLINKS_END.length);
		return old === block ? text : text.slice(0, a) + block + text.slice(b + BACKLINKS_END.length);
	}
	return `${text.replace(/\n+$/, '')}\n\n${block}\n`;
}

/** 在目标笔记上补一条反向类型边（**只 upsert 这一个字段**，不改写其它关系字段、不写空数组）。 */
function withInverseRelation(content, type, target) {
	const current = parseRelationFields(content);
	if ((current[type] ?? []).includes(target)) { return content; }
	const field = CANONICAL_RELATION_FIELDS[type];
	if (!field) { return content; }
	return upsertFrontmatterFields(content, { [field]: [...(current[type] ?? []), target] }).content;
}

/**
 * 计划一次**增量双向反链**：`targetRels` 为本批新写/变更的笔记；匹配口径是
 * concept_id / aliases / 精确标题（小写），双方各维护一次，纯函数、确定性、幂等。
 * @returns `{ changed: {rel,content}[], added: {rel,targets}[], pairs, candidates }`
 */
export function planBidirectionalBacklinks(allNotes, targetRels = [], { graph = null } = {}) {
	const list = Array.isArray(allNotes) ? allNotes : [];
	const targets = new Set([...(targetRels ?? [])].map(r => String(r).replace(/\\/g, '/')));
	const parsed = list.map(n => ({ rel: String(n?.rel ?? '').replace(/\\/g, '/'), content: String(n?.content ?? ''), fw: parseNoteFramework(String(n?.content ?? ''), n?.rel ?? '') }));
	const byKey = new Map();
	for (const item of parsed) {
		for (const key of backlinkKeysOf(item.fw)) { if (!byKey.has(key)) { byKey.set(key, item); } }
	}
	const additions = new Map();   // rel → { ids:Set, titles:Set, inverse:[{type,target}] }
	const note = (rel) => { if (!additions.has(rel)) { additions.set(rel, { ids: new Set(), titles: new Set(), inverse: [] }); } return additions.get(rel); };
	const pairs = [];
	/* ★ R1 整改 H-3①：只从 `targetRels` 出发做增量维护。
	   旧版 worklist 从 `parsed`（全库）播种、② 又是全库双层循环、allowed 再把所有命中笔记
	   全放进来 ⇒ 分页第一页就返回全库 O(N²) 改写。现在外层一律受 targets 约束，
	   `allowed` 只包含本批目标与它们一跳匹配到的笔记。 */
	// ① 有向关系 ⇒ 给目标补反向引用（单趟、不回推）。
	const inverseSeen = new Set();
	for (const item of parsed) {
		if (!targets.has(item.rel)) { continue; }
		for (const edge of item.fw.relations) {
			const other = byKey.get(String(edge.target).toLowerCase());
			if (!other || other.rel === item.rel) { continue; }
			const inv = BACKLINK_INVERSE_TYPE[edge.type];
			if (!inv) { continue; }
			const sig = `${other.rel}|${inv}|${item.fw.concept_id}`;
			if (inverseSeen.has(sig)) { continue; }
			inverseSeen.add(sig);
			note(other.rel).ids.add(item.fw.concept_id);
			note(other.rel).titles.add(item.fw.title);
			note(other.rel).inverse.push({ type: inv, target: item.fw.concept_id });
			pairs.push({ from: item.rel, to: other.rel, type: edge.type, inverse: inv });
		}
	}
	// ② wikilink：别人链到本目标、或本目标链到别人 ⇒ 双方幂等维护双向引用。
	for (const item of parsed) {
		if (!targets.has(item.rel)) { continue; }
		const incoming = new RegExp(`\\[\\[${escapeRe(item.fw.title)}(?:\\|[^\\]]+)?\\]\\]`, 'i');
		for (const other of parsed) {
			if (other.rel === item.rel) { continue; }
			const toTarget = incoming.test(other.content);
			const fromTarget = new RegExp(`\\[\\[${escapeRe(other.fw.title)}(?:\\|[^\\]]+)?\\]\\]`, 'i').test(item.content);
			if (!toTarget && !fromTarget) { continue; }
			note(item.rel).ids.add(other.fw.concept_id);
			note(item.rel).titles.add(other.fw.title);
			note(other.rel).ids.add(item.fw.concept_id);
			note(other.rel).titles.add(item.fw.title);
			pairs.push({ from: toTarget ? other.rel : item.rel, to: toTarget ? item.rel : other.rel, type: 'wikilink', inverse: 'backlink' });
		}
	}
	// 只对 targetRels 与"被匹配到的一跳既有笔记"动手（双方都要维护，但不动无关笔记）。
	const allowed = new Set(targets);
	for (const [rel] of additions) { allowed.add(rel); }
	const changed = [];
	const added = [];
	for (const item of parsed) {
		if (!allowed.has(item.rel)) { continue; }
		const add = additions.get(item.rel);
		if (!add) { continue; }
		let content = item.content;
		if (add.ids.size) { content = withBacklinks(content, [...add.ids]).content; }
		for (const inv of add.inverse) { content = withInverseRelation(content, inv.type, inv.target); }
		if (add.titles.size) { content = withBacklinkSection(content, [...add.titles]); }
		if (content !== item.content) {
			changed.push({ rel: item.rel, content });
			added.push({ rel: item.rel, targets: [...add.ids] });
		}
	}
	return { changed, added, pairs, candidates: byKey.size };
}

/**
 * 旧笔记反链**回填**（可分页 / 断点续跑）：每次只扫 `[cursor, cursor+pageSize)`，
 * 返回 `nextCursor` 与 `done`；中断后从 nextCursor 继续，不会重做已完成批次。
 */
export function planBacklinkBackfill(allNotes, { cursor = 0, pageSize = 50 } = {}) {
	const list = Array.isArray(allNotes) ? allNotes : [];
	const start = Math.max(0, Math.floor(Number(cursor) || 0));
	const size = Math.min(200, Math.max(1, Math.floor(Number(pageSize) || 50)));
	const slice = list.slice(start, start + size);
	const plan = planBidirectionalBacklinks(list, slice.map(n => n.rel));
	const nextCursor = start + slice.length;
	return { ...plan, cursor: start, nextCursor, done: nextCursor >= list.length, scanned: slice.length, total: list.length };
}

const backlinkLock = createWriteLock();

/**
 * 落盘一次反链变更：同规范化路径**文件锁** + `atomicReplace` 原子写，重复执行不重复追加。
 * `writeAtomic` 可注入（单测可用真实临时目录或假函数）。
 */
export async function applyBacklinkChanges(notesDir, changes = [], { writeAtomic, lock = backlinkLock } = {}) {
	const write = typeof writeAtomic === 'function' ? writeAtomic : (file, text) => atomicReplace(file, text);
	const results = [];
	for (const change of Array.isArray(changes) ? changes : []) {
		const root = String(notesDir ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
		const file = `${root}/${String(change.rel).replace(/\\/g, '/')}`;
		const r = await lock.run(file, () => write(file, String(change.content ?? '')));
		results.push({ rel: change.rel, ok: r?.ok === true, error: r?.error ?? '' });
	}
	return { written: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
}
