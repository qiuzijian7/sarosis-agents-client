// @vssaros/dsh-kb — P1-4 L3 学习文档交付层：7 要素可视化学习文档模板（评审 §5.5.1 / §5.5.2 / §6.3 G1-6）
//
// 落点 `知识库列表/study-docs/`（L3，可重建、不反向修改 L1/L2）。
// 七要素（**可按难度折叠，不可缺项**）：
//   1 学习目标与直觉导入 / 2 框架定位小地图（由 .kb/framework 有向边生成 Mermaid）
//   3 前置知识卡片（prerequisite 边 + 前置学习路径）/ 4 核心概念与原理拆解（本地同源资产/关键帧时间戳）
//   5 对比、优缺点与易错点（compares 边 + Callout）/ 6 自测问答与练习（3–5 题折叠 Q&A，含迁移题）
//   7 延伸阅读与来源面板（完整 L0 raw / L1 wiki 溯源 + 后续路径 + 生成工具记录）
//
// 纯逻辑、确定性（同输入同输出）：结构由框架图算，LLM 只能填导读文字，不得覆盖结构 ⇒
// `renderStudyDoc` 是唯一渲染函数，`validateStudyDoc` 做机器校验（7 要素齐全、
// ≥2 类视觉/结构素材标记、来源追溯非空）。

import { LAYER_DIRS, classifyVaultLayer } from './kb.js';
import { GRAPH_FILE, computePrerequisitePath, neighborhoodOf, RELATION_TYPES } from './kbFrameworkGraph.js';

export const STUDY_DOC_DIR = LAYER_DIRS.L3;
/** 七要素（id / 标题 / 锚点标记；marker 是机器校验的判据，不许 LLM 改写）。 */
export const STUDY_SECTIONS = Object.freeze([
	{ id: 1, marker: '<!-- kb:study:1 -->', title: '学习目标与直觉导入', anchor: '学习目标与直觉导入' },
	{ id: 2, marker: '<!-- kb:study:2 -->', title: '框架定位小地图', anchor: '框架定位小地图' },
	{ id: 3, marker: '<!-- kb:study:3 -->', title: '前置知识卡片', anchor: '前置知识卡片' },
	{ id: 4, marker: '<!-- kb:study:4 -->', title: '核心概念与原理拆解', anchor: '核心概念与原理拆解' },
	{ id: 5, marker: '<!-- kb:study:5 -->', title: '对比、优缺点与易错点', anchor: '对比、优缺点与易错点' },
	{ id: 6, marker: '<!-- kb:study:6 -->', title: '自测问答与练习', anchor: '自测问答与练习' },
	{ id: 7, marker: '<!-- kb:study:7 -->', title: '延伸阅读与来源面板', anchor: '延伸阅读与来源面板' },
]);

const str = (v) => typeof v === 'string' ? v : (v === undefined || v === null ? '' : String(v));
const uniq = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map(str).filter(Boolean))];

/** 学习文档落盘路径（L3 层内；非法 conceptId 一律折叠成安全文件名）。 */
export function studyDocPathOf(vaultDir, conceptId) {
	const safe = str(conceptId).replace(/[^\w\u4e00-\u9fa5-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'concept';
	return {
		rel: `${STUDY_DOC_DIR}/${safe}.md`,
		abs: `${str(vaultDir).replace(/\\/g, '/').replace(/\/+$/, '')}/${STUDY_DOC_DIR}/${safe}.md`,
		layer: classifyVaultLayer(`${STUDY_DOC_DIR}/${safe}.md`).layer,
	};
}

/**
 * 框架定位小地图（评审 §5.5.1 第 2 要素）：**只画 approved 边**，
 * 低置信度/未审核关系不画（§5.5.2 输入约束）；无可用边 ⇒ 明确的降级说明，不留空白。
 */
export function renderMermaidMiniMap(graph, conceptId, { maxNodes = 12 } = {}) {
	const id = str(conceptId);
	const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
	const edges = (Array.isArray(graph?.edges) ? graph.edges : [])
		.filter(e => e?.status === 'approved' && RELATION_TYPES.includes(e.type));
	const nodeOf = (nid) => nodes.find(n => n.id === nid);
	const label = (nid) => (nodeOf(nid)?.title ?? nid).replace(/["[\](){}|]/g, '');
	const related = edges.filter(e => e.source === id || e.target === id).slice(0, Math.max(1, maxNodes));
	if (!related.length) {
		return ['```mermaid', 'flowchart LR', `  C["${label(id) || '当前概念'}"]`, '  P["（暂无 approved 关系：定位图待审核后生成）"]', '```'].join('\n');
	}
	const lines = ['```mermaid', 'flowchart LR'];
	const seen = new Set();
	const nodeLine = (nid) => {
		if (seen.has(nid)) { return; }
		seen.add(nid);
		lines.push(`  N${seen.size}["${label(nid)}"]${nid === id ? ':::current' : ''}`);
	};
	const refOf = (nid) => `N${[...seen].indexOf(nid) + 1}`;
	for (const edge of related) {
		nodeLine(edge.source); nodeLine(edge.target);
		const arrow = edge.type === 'compares' ? '-.->' : '-->';
		const link = edge.type === 'prerequisite' ? `-- ${edge.type} -->` : arrow;
		lines.push(`  ${refOf(edge.source)} ${link} ${refOf(edge.target)}`);
	}
	lines.push('  classDef current fill:#0d6efd,color:#fff;');
	lines.push('```');
	return lines.join('\n');
}

/**
 * ★ R1 整改 H-4②：折叠 Q&A（3–5 题，含至少 1 个迁移题；answer 引用文档内锚点/来源）。
 * `md/render.js` 的安全基线是 `html: false` ⇒ 旧版输出的裸 `<details><summary>` 会被转义成
 * 字面 `&lt;details&gt;` 文本。这里改用 **Markdown 原生**的 `[!question]` Callout，
 * 由服务端渲染器生成受控标签（内容仍全部转义），不再在 Markdown 里塞任何原始 HTML。
 */
function renderFoldedQa(questions = []) {
	const custom = (Array.isArray(questions) ? questions : []).filter(q => q && str(q.q)).slice(0, 4)
		.map(q => ({ q: str(q.q), a: str(q.a) || '见 §4 与 §7 来源面板。' }));
	const hasTransfer = custom.some(q => /迁移题|迁移/.test(q.q));
	const padded = [
		...custom,
		{ q: '用自己的话复述本概念的核心机制', a: '见 §4「核心概念与原理拆解」与 §7 来源面板。' },
		{ q: '它与对比对象在边界条件上有什么不同', a: '见 §5「对比、优缺点与易错点」。' },
	];
	if (!hasTransfer) { padded.push({ q: '迁移题：把本概念用到一个未出现过的场景，指出需要先补哪个前置知识', a: '见 §3「前置知识卡片」与 §2 框架定位图。' }); }
	return padded.slice(0, 5).map((item, i) => [
		`> [!question] ${i + 1}. ${str(item?.q ?? '自测题')}`,
		`> 答案：${str(item?.a ?? '见 §4 与 §7 来源面板。')}`,
	].join('\n')).join('\n\n');
}

/**
 * ★ R1 整改 H-4③：本地同源资产引用归一（**保留子目录**）。
 * 去掉 `./` 与已有 `assets/` 前缀后原样保留 `<slug>/1-img.png`，
 * 不再用 `replace(/^.*\//, '')` 把 `<slug>/` 截掉。
 */
function imageAssetRef(ref) {
	let v = str(ref).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
	if (v.startsWith('assets/')) { return v; }
	return `assets/${v}`;
}

/**
 * 7 要素模板渲染（确定性）。
 * @param {object} input
 * @param {string} input.conceptId 目标概念稳定 id
 * @param {object} input.graph 框架图（`.kb/framework/framework-graph.json`）
 * @param {string} [input.intro] 直觉导入文字（LLM 可填，只进第 1 节，不改结构）
 * @param {string[]} [input.rawRefs] L0 原始证据引用（数据源/raw/…）
 * @param {string[]} [input.wikiRefs] L1 笔记引用
 * @param {{label:string,ref:string}[]} [input.images] 本地同源资产图片（相对 assets/）
 * @param {{label:string,tSec:number}[]} [input.keyframes] 关键帧时间戳
 * @param {{q:string,a:string}[]} [input.questions] 自测题（缺省给 3–5 题含迁移题）
 * @param {string[]} [input.tools] 生成工具记录（render_diagram / image_generate / …）
 * @param {string} [input.generatedAt] 注入时间（缺省留空 ⇒ 同输入同输出）
 */
export function renderStudyDoc(input = {}) {
	const graph = input.graph ?? null;
	const conceptId = str(input.conceptId);
	const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
	const edges = Array.isArray(graph?.edges) ? graph.edges : [];
	const nodeOf = (nid) => nodes.find(n => n.id === nid);
	const title = nodeOf(conceptId)?.title ?? str(input.title) ?? conceptId;
	/* ★ R1 整改 H-4①：§3/§5/§7 的结构一律由 **approved** 边派生。
	   `computePrerequisitePath` / `neighborhoodOf` 本身不判审核状态 ⇒ 传一份只含
	   approved 边的图视图，proposed / rejected 边不得泄漏进前置卡片、对比索引与后续路径。 */
	const approved = edges.filter(e => e.status === 'approved');
	const approvedGraph = { ...(graph ?? {}), nodes, edges: approved };
	const path = computePrerequisitePath(approvedGraph, conceptId);
	const hood = neighborhoodOf(approvedGraph, conceptId);
	const rawRefs = uniq(input.rawRefs);
	const wikiRefs = uniq(input.wikiRefs);
	const images = Array.isArray(input.images) ? input.images : [];
	const keyframes = Array.isArray(input.keyframes) ? input.keyframes : [];
	const tools = uniq(input.tools);
	const lines = [];
	const section = (i) => { lines.push(STUDY_SECTIONS[i - 1].marker, '', `## ${i}. ${STUDY_SECTIONS[i - 1].title}`, ''); };

	// frontmatter（结构与生成记录，机器可校验）
	lines.push('---', `type: study-doc`, `concept_id: ${conceptId}`, 'status: draft', `framework_ref: ${GRAPH_FILE}`,
		`generated_by: kbStudyDoc.renderStudyDoc`, ...(str(input.generatedAt) ? [`generated_at: ${str(input.generatedAt)}`] : []), '---', '');
	lines.push(`# ${title}`, '', `> 框架概念：\`${conceptId}\` ｜ 状态：${nodeOf(conceptId)?.status ?? 'active'} ｜ 文档层：L3（可重建）`, '');

	section(1);
	lines.push(str(input.intro) || `从一个真实问题出发：为什么需要「${title}」，学会之后能解决什么。`, '',
		'> [!tip] 直觉模型', '> 先用一句话建立直觉，再进入 §2 的框架定位与 §3 的前置检查点。', '');

	section(2);
	lines.push(renderMermaidMiniMap(graph, conceptId), '',
		`> 定位图由 \`${GRAPH_FILE}\` 的 **approved** 有向边自动生成；低置信度关系在审核队列中，不画入图。`, '');

	section(3);
	if (!path.ok) {
		lines.push('> [!warning] 检测到 prerequisite 环 ⇒ 前置学习路径暂停生成，待审核队列处理后重建。', '');
	} else if (path.prerequisites.length) {
		for (const id of path.prerequisites) { lines.push(`- [[${nodeOf(id)?.title ?? id}]]（\`${id}\`）：掌握检查点见对应笔记 §4`); }
		lines.push('', `前置学习路径：${[...path.prerequisites, conceptId].map(id => nodeOf(id)?.title ?? id).join(' → ')}`, '');
	} else {
		lines.push('- 无前置概念：本概念可作为入口开始学习。', '');
	}

	section(4);
	lines.push('1. **定义与边界**：先说清它是什么、不是什么。', '2. **工作原理**：分步拆解（步骤图见下）。', '3. **工作案例**：结合 L0 raw 证据与关键帧时间戳。', '',
		'```mermaid', 'flowchart TD', '  A[输入] --> B[核心机制] --> C[输出]', '```', '');
	for (const img of images) {
		lines.push(`![${str(img?.label) || '本地同源资产'}](${imageAssetRef(img?.ref)})`, '');
	}
	if (!images.length) { lines.push('> [!note] 待补图：生图工具不可用时保留 Mermaid 源码块与占位说明，不静默丢失。', ''); }
	for (const frame of keyframes) {
		const sec = Math.max(0, Math.floor(Number(frame?.tSec) || 0));
		lines.push(`- ${str(frame?.label) || `[帧 ${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}]`} ${str(frame?.ref)}：对应 ASR 片段见 §7 来源面板`, '');
	}

	section(5);
	const compares = [...(hood.compares ?? []), ...approved.filter(e => e.type === 'compares' && e.source === conceptId).map(e => ({ id: e.target }))];
	lines.push('| 维度 | 当前概念 | 对比对象 |', '| --- | --- | --- |');
	if (compares.length) {
		for (const c of uniq(compares.map(x => x.id)).slice(0, 6)) { lines.push(`| 适用边界 | ${title} | [[${nodeOf(c)?.title ?? c}]] |`); }
	} else { lines.push('| 适用边界 | 待补充 | （暂无 approved compares 关系） |'); }
	lines.push('', '> [!warning] 易错点', '> 常见错误：把对比对象的前置条件套用到当前概念；答案见 §6 自测与 §7 来源。', '');

	section(6);
	lines.push(renderFoldedQa(input.questions), '');

	section(7);
	lines.push('### L0 原始证据（数据源/raw）', '');
	if (rawRefs.length) { for (const ref of rawRefs) { lines.push(`- \`${ref}\``); } } else { lines.push('- （待补：本学习文档尚未绑定 L0 raw 引用）'); }
	lines.push('', '### L1 规范笔记', '');
	if (wikiRefs.length) { for (const ref of wikiRefs) { lines.push(`- [[${ref}]]`); } } else { lines.push(`- [[${title}]]`); }
	lines.push('', '### 后续路径与生成记录', '',
		`- 后续：${(hood.downstream ?? []).map(x => x.id).join('、') || '（暂无 approved downstream）'}`,
		`- 前置：${path.prerequisites?.join('、') || '（无）'}`,
		`- 生成工具：${tools.length ? tools.join('、') : 'kbStudyDoc.renderStudyDoc（Mermaid 定位图）'}`,
		`- 框架版本：schema=${graph?.schema ?? 0}；状态：draft（发布前人工审核）`, '');
	return lines.join('\n');
}

/** 视觉/结构素材标记（机器校验要求 ≥2 类）。 */
export const VISUAL_MARKERS = Object.freeze({
	mermaid: /```mermaid/,
	image: /!\[[^\]]*\]\(/,
	keyframe: /\[帧 \d{2}:\d{2}\]|\`\[帧/,
	callout: />\s*\[!(?:tip|note|warning|info|danger)\]/i,
	table: /^\|.*\|$/m,
	foldedQa: /^>\s*\[!question\]/m,
});

/** 从 §7 来源面板抽 L0/L1 引用条数（判据：非空 ⇒ 来源追溯有效）。 */
export function countStudySources(markdown) {
	const s = str(markdown);
	const at = s.indexOf(STUDY_SECTIONS[6].marker);
	if (at < 0) { return 0; }
	const panel = s.slice(at);
	return (panel.match(/^- (?:`[^`]+`|\[\[[^\]]+\]\])/gm) ?? []).length;
}

/**
 * 机器校验器：7 要素齐全、≥2 类视觉/结构素材标记、来源追溯非空。
 * @returns `{ ok, missing, visualKinds, sourceCount, errors }`
 */
export function validateStudyDoc(markdown) {
	const s = str(markdown);
	const missing = STUDY_SECTIONS.filter(x => !s.includes(x.marker) || !s.includes(x.title)).map(x => x.id);
	const visualKinds = Object.entries(VISUAL_MARKERS).filter(([, rx]) => rx.test(s)).map(([kind]) => kind);
	const sourceCount = countStudySources(s);
	const errors = [];
	if (missing.length) { errors.push(`缺要素：${missing.join('、')}`); }
	if (visualKinds.length < 2) { errors.push(`视觉/结构素材不足 2 类（只有 ${visualKinds.join('、') || '无'}）`); }
	if (sourceCount === 0) { errors.push('来源面板为空（L0 raw / L1 wiki 溯源缺失）'); }
	// ★ R1 整改 H-4②：`html:false` 下裸 `<details>` 只会被渲染成字面文本 ⇒ 直接判红，防回退。
	if (/<details[\s>]/i.test(s)) { errors.push('§6 含裸 HTML <details>（渲染侧 html:false 会把它转义成字面文本）'); }
	return { ok: errors.length === 0, missing, visualKinds, sourceCount, errors };
}
