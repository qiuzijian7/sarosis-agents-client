// @vssaros/dsh-kb — P1-3 有向知识框架图（`.kb/framework/framework-graph.json`）
//
// 评审 §5.4.2（Ontology/Taxonomy）/ §5.4.3（frontmatter 有向 schema）/ §5.4.4（上下文预注入）
//      §5.4.5（增量反链与 MOC）/ §5.4.6（人工审核队列）/ §6.3 G1-4、G1-5：
//   · 解析笔记 frontmatter 的有向关系字段（prerequisites/prerequisite、extends、upstream、
//     downstream、compares）与 concept_id / taxonomy_path / aliases / status；
//   · 构建并**经写网关原子写**持久化 `.kb/framework/framework-graph.json`；
//   · 确定性图算法：prerequisite 环检测、拓扑前置学习路径、upstream/downstream 反向边一致性、审核队列；
//   · 由框架图确定性渲染 / 校对 `知识库列表/知识体系.md` MOC（保留用户自定义区块）。
//
// 纯逻辑为主（零 dsh 依赖）；I/O 只在 `loadFrameworkGraph` / `writeFrameworkJson` / `persistFrameworkGraph`，
// 且原子写复用 `kbWriteGateway.atomicReplace`（同一把锁 + 临时文件 + rename 重试）。

import { parseFrontmatter, locateFrontmatterBlock, upsertFrontmatterFields } from './kbFrontmatter.js';
import { atomicReplace, createWriteLock } from './kbWriteGateway.js';
import { FRAMEWORK_DIR, LAYER_DIRS, MOC_FILE, classifyVaultLayer, resolveLayerPath } from './kb.js';

/** 框架图 schema 版本（写入与读取都校验，升级时显式 bump）。 */
export const FRAMEWORK_SCHEMA_VERSION = 1;
export const GRAPH_FILE = `${FRAMEWORK_DIR}/framework-graph.json`;
export const REVIEW_QUEUE_FILE = `${FRAMEWORK_DIR}/review-queue.json`;
/** 受限的边类型词表（评审 §5.4.2 第 2 条；未登记的边一律拒绝）。 */
export const RELATION_TYPES = Object.freeze(['prerequisite', 'extends', 'upstream', 'downstream', 'compares']);
/** 互为逆向语义的边类型（一致性校验 / 自动补齐用）。 */
export const INVERSE_RELATION = Object.freeze({ upstream: 'downstream', downstream: 'upstream' });
/** frontmatter 里平面关系字段 → 边类型（`prerequisite` 单/复数都认）。 */
export const RELATION_FIELDS = Object.freeze({
	prerequisites: 'prerequisite', prerequisite: 'prerequisite',
	extends: 'extends', upstream: 'upstream', downstream: 'downstream', compares: 'compares',
});
export const NOTE_STATUSES = Object.freeze(['draft', 'active', 'deprecated']);
export const EDGE_STATUSES = Object.freeze(['proposed', 'approved', 'rejected']);
export const REVIEW_STATUSES = Object.freeze(['proposed', 'approved', 'rejected', 'merged']);
/** 低于此置信度的关系 / 新概念进入审核队列，不自动 active（评审 §5.4.4 第 5 条）。 */
export const CONFIDENCE_THRESHOLD = 0.7;

const str = (v) => typeof v === 'string' ? v : (v === undefined || v === null ? '' : String(v));
const uniq = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map(v => str(v).trim()).filter(Boolean))];
const asArray = (v) => Array.isArray(v) ? v : (v === undefined || v === null || v === '' ? [] : [v]);
const clampConfidence = (v) => {
	const n = Number(v);
	return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5;
};
/**
 * ★ R1 整改 M-2①：人工 `rejected` 的边**不参与任何图算法/学习路径/上下文注入**。
 * 已拒绝的关系永久留在 JSON 里会一直阻塞拓扑排序与学习路径（"拒绝"等于没生效）。
 */
const usableEdges = (graph) => (Array.isArray(graph?.edges) ? graph.edges : []).filter(e => e?.status !== 'rejected');

/** 稳定概念 id（没有 concept_id 的既有笔记按相对路径派生，绝不随机 ⇒ 同输入同输出）。 */
export function stableConceptId(rel) {
	let h = 0x811c9dc5;
	for (const ch of str(rel).replace(/\\/g, '/').toLowerCase()) { h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; }
	return 'concept-' + h.toString(16).padStart(8, '0');
}

/** 笔记标题（文件名去 .md/.markdown；与 kbEnrich.displayNameOf 同口径）。 */
export function displayNameOfRel(rel) {
	const base = str(rel).replace(/\\/g, '/').split('/').pop() ?? '';
	return base.replace(/\.(md|markdown)$/i, '');
}

/** 从 `relations:` 块序列解析结构化关系（`- type: prerequisite | target: x | evidence: y | confidence: 0.8`）。 */
function parseRelationsBlock(content) {
	const located = locateFrontmatterBlock(content);
	if (!located) { return []; }
	const lines = located.rawBlock.split(/\r?\n/);
	const out = [];
	let inRelations = false;
	for (const line of lines) {
		if (/^relations\s*:/.test(line.trim())) { inRelations = true; continue; }
		if (!inRelations) { continue; }
		if (/^[A-Za-z_][\w-]*\s*:/.test(line.trim())) { inRelations = false; continue; }
		const m = /^\s*-\s+(.*)$/.exec(line);
		if (!m) { continue; }
		const item = {};
		for (const part of m[1].replace(/^\{|\}$/g, '').split(/[|,]/)) {
			const kv = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$/.exec(part);
			if (kv) { item[kv[1].toLowerCase()] = str(kv[2]).replace(/^["']|["']$/g, '').trim(); }
		}
		if (item.type && item.target) { out.push(item); }
	}
	return out;
}

/** 从 `framework:` 缩进块里补读 `concept_id` / `taxonomy_path` / `aliases` / `status`。 */
function parseFrameworkBlock(content) {
	const located = locateFrontmatterBlock(content);
	if (!located) { return {}; }
	const out = {};
	let inFramework = false;
	for (const line of located.rawBlock.split(/\r?\n/)) {
		if (/^framework\s*:/.test(line.trim())) { inFramework = true; continue; }
		if (!inFramework) { continue; }
		const nested = /^\s+([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
		if (!nested) {
			if (/^[A-Za-z_][\w-]*\s*:/.test(line.trim())) { inFramework = false; }
			continue;
		}
		out[nested[1].toLowerCase()] = str(nested[2]).trim().replace(/^["']|["']$/g, '');
	}
	return out;
}

/** 归一 taxonomy_path（接受 `A > B > C` / `A/B/C` / 流列表 `[A, B]` / 块序列由 parseFlatYaml 给数组）。 */
export function normalizeTaxonomyPath(value) {
	const arr = Array.isArray(value) ? value : [value];
	return uniq(arr.flatMap(v => str(v).replace(/^\[|\]$/g, '').split(/\s*(?:>|\/|,)\s*/))).map(s => s.trim()).filter(Boolean);
}

/**
 * 解析一篇笔记的框架元数据（纯函数）。
 * @returns {{ concept_id, rel, title, taxonomy_path, aliases, status, confidence, relations: Edge[] }}
 */
export function parseNoteFramework(content, rel = '') {
	const { frontmatter } = parseFrontmatter(content);
	const fm = frontmatter ?? {};
	const nested = parseFrameworkBlock(content);
	const pick = (key) => fm[key] ?? nested[key];
	const concept_id = str(pick('concept_id')).trim() || stableConceptId(rel);
	const taxonomy_path = normalizeTaxonomyPath(pick('taxonomy_path'));
	const aliases = uniq(asArray(pick('aliases')).flatMap(v => str(v).replace(/^\[|\]$/g, '').split(',')));
	const rawStatus = str(pick('status')).trim().toLowerCase();
	const status = NOTE_STATUSES.includes(rawStatus) ? rawStatus : 'active';
	const relations = [];
	const push = (type, target, extra = {}) => {
		const t = str(target).trim().replace(/^\[\[|\]\]$/g, '').replace(/\.(md|markdown)$/i, '');
		if (!t) { return; }
		if (type === 'extends' && t === concept_id) { return; }   // extends 不得自指（§5.4.2 约束 3）
		relations.push({
			type, source: concept_id, target: t,
			evidence: str(extra.evidence) || `frontmatter:${type}:${rel || t}`,
			confidence: clampConfidence(extra.confidence ?? 0.5),
			status: EDGE_STATUSES.includes(str(extra.status)) ? str(extra.status) : 'proposed',
		});
	};
	for (const [field, type] of Object.entries(RELATION_FIELDS)) {
		for (const target of asArray(pick(field))) { push(type, target); }
	}
	for (const item of parseRelationsBlock(content)) {
		if (RELATION_TYPES.includes(item.type)) { push(item.type, item.target, item); }
	}
	return {
		concept_id, rel: str(rel), title: str(pick('title')) || displayNameOfRel(rel),
		taxonomy_path, aliases, status,
		confidence: clampConfidence(pick('confidence')),
		relations,
	};
}

/** 只序列化**平面**字段（relations 仍由 flat 字段表达，便于行级幂等更新）。 */
export function frameworkFieldsOf(fw) {
	return {
		concept_id: fw.concept_id,
		...(fw.taxonomy_path.length ? { taxonomy_path: fw.taxonomy_path.join(' > ') } : {}),
		...(fw.aliases.length ? { aliases: fw.aliases } : {}),
		status: fw.status,
	};
}

/** 把框架元数据写回笔记 frontmatter（行级 upsert，保留其它字段原始格式；幂等）。 */
export function serializeNoteFramework(content, fw) {
	return upsertFrontmatterFields(content, frameworkFieldsOf(fw));
}

// ── 图构建 ────────────────────────────────────────────────────────────────────

/** 边签名（去重键；同类型同向只留一条）。 */
export const edgeKeyOf = (edge) => `${str(edge?.type)}|${str(edge?.source)}|${str(edge?.target)}`;

/**
 * 由笔记列表构建确定性有向框架图（无时间戳、无随机 ⇒ 同输入同输出，护 KV cache）。
 * @param {{ rel: string, content: string }[]} notes
 */
export function buildFrameworkGraph(notes = []) {
	const list = Array.isArray(notes) ? notes : [];
	const parsed = list.map(n => parseNoteFramework(n?.content ?? '', n?.rel ?? ''));
	const nodes = [];
	const byConcept = new Map();
	for (const fw of parsed) {
		const node = {
			id: fw.concept_id, rel: fw.rel, title: fw.title,
			aliases: fw.aliases.slice(), taxonomy_path: fw.taxonomy_path.slice(),
			status: fw.status, confidence: fw.confidence,
		};
		nodes.push(node);
		if (!byConcept.has(node.id)) { byConcept.set(node.id, node); }
		for (const key of [node.id, node.title, ...node.aliases]) {
			const k = str(key).toLowerCase();
			if (k && !byConcept.has(k)) { byConcept.set(k, node); }
		}
	}
	nodes.sort((a, b) => a.id.localeCompare(b.id));
	// 边：目标按 concept_id / 别名 / 精确标题归一到稳定概念 id。
	const edges = [];
	const seen = new Set();
	for (const fw of parsed) {
		for (const edge of fw.relations) {
			const target = byConcept.get(str(edge.target).toLowerCase());
			const normalized = {
				type: edge.type, source: edge.source,
				target: target?.id ?? edge.target,
				evidence: edge.evidence, confidence: edge.confidence, status: edge.status,
				...(target ? {} : { unresolved: true }),
			};
			const key = edgeKeyOf(normalized);
			if (seen.has(key)) { continue; }
			seen.add(key);
			edges.push(normalized);
		}
	}
	edges.sort((a, b) => edgeKeyOf(a).localeCompare(edgeKeyOf(b)));
	return {
		schema: FRAMEWORK_SCHEMA_VERSION,
		nodes,
		edges,
		taxonomy: buildTaxonomyTree(nodes),
		stats: {
			nodes: nodes.length, edges: edges.length,
			approved: edges.filter(e => e.status === 'approved').length,
			proposed: edges.filter(e => e.status === 'proposed').length,
			unresolved: edges.filter(e => e.unresolved).length,
		},
	};
}

/** 由节点的 taxonomy_path 构造确定性树（同级按名称排序）。 */
export function buildTaxonomyTree(nodes = []) {
	const root = { name: '', path: [], children: [], conceptIds: [] };
	for (const node of Array.isArray(nodes) ? nodes : []) {
		let cursor = root;
		for (const name of node.taxonomy_path ?? []) {
			let child = cursor.children.find(c => c.name === name);
			if (!child) {
				child = { name, path: [...cursor.path, name], children: [], conceptIds: [] };
				cursor.children.push(child);
			}
			cursor = child;
		}
		cursor.conceptIds.push(node.id);
	}
	const sortTree = (n) => {
		n.children.sort((a, b) => a.name.localeCompare(b.name));
		n.conceptIds.sort();
		for (const c of n.children) { sortTree(c); }
	};
	sortTree(root);
	return root;
}

/** schema 校验（缺字段 / 未登记边类型 / 自指 extends 都要能报出来）。 */
export function validateGraph(graph) {
	const errors = [];
	if (!graph || typeof graph !== 'object') { return ['framework-graph 不是对象']; }
	if (graph.schema !== FRAMEWORK_SCHEMA_VERSION) { errors.push(`schema 版本不符：${String(graph.schema)}`); }
	if (!Array.isArray(graph.nodes)) { errors.push('nodes 不是数组'); }
	if (!Array.isArray(graph.edges)) { errors.push('edges 不是数组'); }
	for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
		if (!RELATION_TYPES.includes(edge?.type)) { errors.push(`未登记边类型：${String(edge?.type)}`); }
		for (const key of ['source', 'target', 'evidence']) {
			if (!str(edge?.[key])) { errors.push(`边缺 ${key}：${edgeKeyOf(edge)}`); }
		}
		if (!Number.isFinite(edge?.confidence)) { errors.push(`边缺 confidence：${edgeKeyOf(edge)}`); }
		if (!EDGE_STATUSES.includes(edge?.status)) { errors.push(`边 status 非法：${edgeKeyOf(edge)}`); }
		if (edge?.type === 'extends' && edge.source === edge.target) { errors.push(`extends 自指：${edgeKeyOf(edge)}`); }
	}
	return errors;
}

// ── 确定性图算法 ──────────────────────────────────────────────────────────────

/**
 * prerequisite 环检测。存储方向是「当前 → 前置」，计算学习路径时反转为「前置 → 当前」。
 * @returns 环列表（每个环是节点 id 数组，首尾相接）；空数组 = DAG。
 */
export function detectCycles(graph, { types = ['prerequisite'] } = {}) {
	const wanted = Array.isArray(types) ? types : ['prerequisite'];
	const adj = new Map();
	for (const edge of usableEdges(graph)) {
		if (!wanted.includes(edge?.type)) { continue; }
		if (!adj.has(edge.target)) { adj.set(edge.target, []); }
		adj.get(edge.target).push(edge.source);   // 前置 → 当前
	}
	for (const list of adj.values()) { list.sort(); }
	const cycles = [];
	const seenCycles = new Set();
	const state = new Map();
	const stack = [];
	const visit = (id) => {
		state.set(id, 1);
		stack.push(id);
		for (const next of adj.get(id) ?? []) {
			if ((state.get(next) ?? 0) === 1) {
				const start = stack.indexOf(next);
				const cycle = stack.slice(start);
				const sig = [...cycle].sort().join('|');
				if (!seenCycles.has(sig)) { seenCycles.add(sig); cycles.push(cycle); }
			} else if ((state.get(next) ?? 0) === 0) { visit(next); }
		}
		stack.pop();
		state.set(id, 2);
	};
	for (const id of [...adj.keys()].sort()) { if ((state.get(id) ?? 0) === 0) { visit(id); } }
	return cycles;
}

/** 拓扑排序（Kahn，节点 id 升序保证确定性）；有环返回 `cycle`。 */
export function topologicalOrder(graph, { types = ['prerequisite'] } = {}) {
	const wanted = Array.isArray(types) ? types : ['prerequisite'];
	const ids = [...new Set((Array.isArray(graph?.nodes) ? graph.nodes : []).map(n => n.id))];
	const indegree = new Map(ids.map(id => [id, 0]));
	const adj = new Map(ids.map(id => [id, []]));
	for (const edge of usableEdges(graph)) {
		if (!wanted.includes(edge?.type)) { continue; }
		if (!indegree.has(edge.target) || !indegree.has(edge.source)) { continue; }
		adj.get(edge.target).push(edge.source);   // 前置 → 当前
		indegree.set(edge.source, (indegree.get(edge.source) ?? 0) + 1);
	}
	const queue = ids.filter(id => indegree.get(id) === 0).sort();
	const order = [];
	while (queue.length) {
		const id = queue.shift();
		order.push(id);
		for (const next of (adj.get(id) ?? []).sort()) {
			indegree.set(next, indegree.get(next) - 1);
			if (indegree.get(next) === 0) { queue.push(next); queue.sort(); }
		}
	}
	const cycle = detectCycles(graph, { types });
	return { ok: cycle.length === 0, order, cycle };
}

/**
 * 给定概念的前置学习路径：先学前置、再学当前（反转 prerequisite 边后取传递闭包 + 拓扑序）。
 * 有环 ⇒ `{ ok:false, cycle }`，绝不输出误导性的学习顺序。
 */
export function computePrerequisitePath(graph, conceptId) {
	const target = str(conceptId);
	const topo = topologicalOrder(graph);
	if (!topo.ok) { return { ok: false, path: [], cycle: topo.cycle[0] ?? [] }; }
	// 存储方向是「当前 → 前置」⇒ 找前置时按 source（当前概念）分组，取 target（前置）。
	const adj = new Map();
	for (const edge of usableEdges(graph)) {
		if (edge?.type !== 'prerequisite') { continue; }
		if (!adj.has(edge.source)) { adj.set(edge.source, []); }
		adj.get(edge.source).push(edge.target);
	}
	const prerequisites = new Set();
	const stack = [target];
	while (stack.length) {
		const id = stack.pop();
		for (const pre of adj.get(id) ?? []) {
			if (!prerequisites.has(pre)) { prerequisites.add(pre); stack.push(pre); }
		}
	}
	const order = topo.order.filter(id => prerequisites.has(id));
	return { ok: true, path: [...order, target], cycle: [], prerequisites: order };
}

/** 邻接节点上下文（前置 / 延伸 / 上下游 / 对比 + 图邻居），供 buildChildPrompt 预注入。 */
export function neighborhoodOf(graph, conceptId) {
	const id = str(conceptId);
	const out = { prerequisites: [], extends: [], upstream: [], downstream: [], compares: [], neighbors: [] };
	const neighborIds = new Set();
	for (const edge of usableEdges(graph)) {
		if (edge?.source !== id && edge?.target !== id) { continue; }
		const other = edge.source === id ? edge.target : edge.source;
		neighborIds.add(other);
		// 存储是 `prerequisite`（单数），上下文桶叫 `prerequisites`（复数）⇒ 显式映射。
		const bucket = edge.type === 'prerequisite' ? 'prerequisites' : edge.type;
		if (edge.source === id && out[bucket]) { out[bucket].push({ id: other, edge }); }
	}
	out.neighbors = [...neighborIds].sort().map(other => ({
		id: other,
		node: (Array.isArray(graph?.nodes) ? graph.nodes : []).find(n => n.id === other) ?? null,
	}));
	return out;
}

/**
 * upstream/downstream 反向边一致性校验与自动补齐（评审 §5.4.2 约束 3）。
 * 补齐的边一律 `status:'proposed'` + `evidence:'auto-inverse:<edgeKey>'` ⇒ 进审核队列，不自动 active。
 */
export function reconcileInverseEdges(graph) {
	const edges = (Array.isArray(graph?.edges) ? graph.edges : []).slice();
	const seen = new Set(edges.map(edgeKeyOf));
	const added = [];
	for (const edge of edges.slice()) {
		const inverse = INVERSE_RELATION[edge?.type];
		if (!inverse) { continue; }
		const wanted = {
			type: inverse, source: edge.target, target: edge.source,
			evidence: `auto-inverse:${edgeKeyOf(edge)}`,
			confidence: edge.confidence, status: 'proposed',
		};
		const key = edgeKeyOf(wanted);
		if (seen.has(key)) { continue; }
		seen.add(key);
		added.push(wanted);
		edges.push(wanted);
	}
	edges.sort((a, b) => edgeKeyOf(a).localeCompare(edgeKeyOf(b)));
	return { graph: { ...graph, edges }, added, consistent: added.length === 0 };
}

// ── 轻量审核队列（proposed → approved / rejected / merged）─────────────────────

/** 审核项稳定 id（同内容同 id ⇒ 幂等，重复扫描不重复入队）。 */
export function reviewIdOf(kind, key) { return `review:${kind}:${stableConceptId(str(key))}`; }

/** 从框架图收集待审项：低置信度 / 环冲突 / 未解析目标 / 新概念提案 / 自动反向边。 */
export function collectReviewProposals(graph) {
	const items = [];
	const push = (kind, key, reason, payload = {}) => items.push({
		id: reviewIdOf(kind, key), kind, key: str(key), reason, status: 'proposed', ...payload,
	});
	for (const edge of usableEdges(graph)) {
		const key = edgeKeyOf(edge);
		if (edge.confidence < CONFIDENCE_THRESHOLD || edge.status === 'proposed') {
			push('low-confidence-edge', key, `关系置信度 ${edge.confidence} 低于 ${CONFIDENCE_THRESHOLD} 或仍是 proposed`, { edge });
		}
		if (edge.unresolved) { push('new-concept', key, `目标概念尚未归位：${edge.target}`, { edge }); }
	}
	for (const cycle of detectCycles(graph)) { push('cycle-conflict', cycle.join('>'), `prerequisite 环：${cycle.join(' → ')}`, { cycle }); }
	return items;
}

export function createReviewQueue(graph = null) {
	const items = new Map();
	for (const item of collectReviewProposals(graph)) { items.set(item.id, item); }
	return {
		schema: FRAMEWORK_SCHEMA_VERSION,
		statuses: [...REVIEW_STATUSES],
		items: [...items.values()].sort((a, b) => a.id.localeCompare(b.id)),
	};
}

/** 状态机：proposed → approved / rejected / merged（非法迁移抛错，不静默）。 */
export function transitionReview(queue, id, next, { actor = '', note = '' } = {}) {
	if (!REVIEW_STATUSES.includes(next)) { throw new Error(`未知审核状态：${String(next)}`); }
	const item = (queue?.items ?? []).find(x => x.id === id);
	if (!item) { return { ok: false, reason: 'not-found' }; }
	if (item.status !== 'proposed' && item.status !== next) {
		return { ok: false, reason: `只能从 proposed 迁移，当前是 ${item.status}` };
	}
	item.status = next;
	item.audit = { actor: str(actor), note: str(note), at: 'deterministic', from: 'proposed', to: next };
	return { ok: true, item };
}

// ── MOC 生成 / 校对（确定性，保留用户自定义区块）──────────────────────────────

export const MOC_BEGIN = '<!-- kb:moc-generated-begin -->';
export const MOC_END = '<!-- kb:moc-generated-end -->';
export const USER_BEGIN = '<!-- kb:user-begin -->';
export const USER_END = '<!-- kb:user-end -->';

/** 抽出既有 MOC 的用户自定义区块（没有就返回空串）。 */
export function userSectionOf(existing) {
	const s = str(existing);
	const a = s.indexOf(USER_BEGIN);
	const b = s.indexOf(USER_END);
	return a >= 0 && b > a ? s.slice(a, b + USER_END.length) : '';
}

/** 由框架图确定性渲染 MOC（taxonomy 层级 + 前置/后续导航 + 对比索引；LLM 不得覆盖结构）。 */
export function renderMoc(graph, { existing = '' } = {}) {
	const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
	const edges = usableEdges(graph);
	const nodeOf = (id) => nodes.find(n => n.id === id);
	const label = (id) => nodeOf(id)?.title ?? id;
	const lines = ['# 知识体系', '', MOC_BEGIN, '', '## 目录结构总览（由 .kb/framework 生成）', ''];
	const walk = (tree, depth) => {
		for (const child of tree.children ?? []) {
			lines.push(`${'  '.repeat(depth)}- **${child.name}**`);
			for (const id of child.conceptIds) {
				const node = nodeOf(id);
				lines.push(`${'  '.repeat(depth + 1)}- [[${node?.title ?? id}]]（\`${id}\`，${node?.status ?? 'active'}）`);
			}
			walk(child, depth + 1);
		}
	};
	walk(graph?.taxonomy ?? {}, 0);
	const roots = nodes.filter(n => !n.taxonomy_path?.length);
	if (roots.length) {
		lines.push('', '- **（未归位）**');
		for (const node of roots) { lines.push(`  - [[${node.title}]]（\`${node.id}\`）`); }
	}
	lines.push('', '## 阅读 / 学习路径（prerequisite 拓扑）', '');
	const topo = topologicalOrder(graph);
	if (!topo.ok) {
		lines.push(`> ⚠ 检测到 prerequisite 环（${topo.cycle.map(c => c.join(' → ')).join('；')}）⇒ 学习路径暂停生成，待审核队列处理。`);
	} else {
		for (const id of topo.order) { lines.push(`- [[${label(id)}]]（\`${id}\`）`); }
		if (!topo.order.length) { lines.push('- （暂无已审核的前置关系）'); }
	}
	const approved = edges.filter(e => e.status === 'approved');
	lines.push('', '## 有向关系索引（approved）', '');
	if (!approved.length) { lines.push('- （暂无 approved 关系；低置信度关系在审核队列中）'); }
	for (const edge of approved) {
		lines.push(`- \`${edge.type}\`：[[${label(edge.source)}]] → [[${label(edge.target)}]]（证据：${edge.evidence}；置信度 ${edge.confidence}）`);
	}
	const compares = edges.filter(e => e.type === 'compares');
	lines.push('', '## 对比 / 易混索引', '');
	if (!compares.length) { lines.push('- （暂无）'); }
	for (const edge of compares) { lines.push(`- [[${label(edge.source)}]] ↔ [[${label(edge.target)}]]`); }
	lines.push('', MOC_END);
	const user = userSectionOf(existing);
	if (user) { lines.push('', user); }
	return lines.join('\n') + '\n';
}

// ── 写网关持久化（框架图 / 审核队列 / MOC）────────────────────────────────────

const frameworkLock = createWriteLock();

/** 框架层写路径围栏：只允许 `<vault>/.kb/framework/*.json`，拒 `..` / 绝对路径 / 越层。 */
export function frameworkPathOf(vaultDir, rel) {
	const info = classifyVaultLayer(rel);
	if (info.layer !== 'L2' || !str(rel).endsWith('.json')) { return { ok: false, why: info.reason || '只允许 .kb/framework/*.json' }; }
	return { ok: true, abs: `${str(vaultDir).replace(/\\/g, '/').replace(/\/+$/, '')}/${str(rel).replace(/\\/g, '/')}` };
}

/**
 * 经 `kbWriteGateway.atomicReplace` 原子写框架 JSON（临时文件 + rename 重试 + 异常清理），
 * 并按规范化路径串行（同一把锁族）。`writeAtomic` 可注入（单测不必真写盘）。
 */
export async function writeFrameworkJson({ vaultDir, rel, value, writeAtomic, lock = frameworkLock } = {}) {
	const path = frameworkPathOf(vaultDir, rel);
	if (!path.ok) { return { ok: false, status: 403, error: path.why }; }
	const body = JSON.stringify(value, null, 2) + '\n';
	const write = typeof writeAtomic === 'function' ? writeAtomic : (file, text) => atomicReplace(file, text);
	return lock.run(path.abs, () => write(path.abs, body));
}

/**
 * ★ R1 整改 M-2②：把确定性生成的 MOC 真正落盘（`知识库列表/知识体系.md`，L2）。
 * 走 `resolveLayerPath` 层围栏 + 同一把框架写锁 + `atomicReplace` 原子替换；`writeAtomic` 可注入。
 */
export async function writeMocFile({ vaultDir, text, writeAtomic, lock = frameworkLock } = {}) {
	const path = resolveLayerPath(vaultDir, MOC_FILE, 'L2');
	if (!path.abs) { return { ok: false, status: 403, error: path.why || 'MOC 路径越层' }; }
	const write = typeof writeAtomic === 'function' ? writeAtomic : (file, content) => atomicReplace(file, content);
	return lock.run(path.abs, () => write(path.abs, String(text ?? '')));
}

/** 读取并校验框架图（坏 JSON / 坏 schema 一律返回 `{ ok:false }`，不猜）。 */
export async function loadFrameworkGraph(vaultDir, { readFile } = {}) {
	const read = typeof readFile === 'function' ? readFile : (await import('node:fs/promises')).readFile;
	try {
		const graph = JSON.parse(String(await read(`${str(vaultDir).replace(/\\/g, '/').replace(/\/+$/, '')}/${GRAPH_FILE}`, 'utf8')));
		const errors = validateGraph(graph);
		return errors.length ? { ok: false, errors } : { ok: true, graph };
	} catch (e) { return { ok: false, errors: [String(e?.message ?? e)] }; }
}

/**
 * 一次性持久化框架图 + 审核队列 + MOC（都由框架图确定性派生）。
 * ★ R1 整改 M-2②：MOC 必须落盘；`writes.graph.ok` / `writes.reviewQueue.ok` / `writes.moc.ok`
 *   任一为 false 一律返回 `ok:false` 并带 `error` / `errors`，不许静默吞掉写失败。
 */
export async function persistFrameworkGraph({ vaultDir, graph, existingMoc = '', writeAtomic } = {}) {
	const errors = validateGraph(graph);
	if (errors.length) { return { ok: false, errors }; }
	const reconn = reconcileInverseEdges(graph);
	const final = reconn.graph;
	const queue = createReviewQueue(final);
	const moc = renderMoc(final, { existing: existingMoc });
	const writes = {};
	for (const [key, rel, value] of [
		['graph', GRAPH_FILE, final],
		['reviewQueue', REVIEW_QUEUE_FILE, queue],
	]) {
		writes[key] = await writeFrameworkJson({ vaultDir, rel, value, writeAtomic });
	}
	writes.moc = await writeMocFile({ vaultDir, text: moc, writeAtomic });
	const failed = Object.entries(writes).filter(([, r]) => r?.ok !== true)
		.map(([key, r]) => `${key}: ${r?.error ?? r?.why ?? '写入失败'}`);
	const result = { graph: final, queue, addedInverseEdges: reconn.added, moc, writes };
	if (failed.length) { return { ok: false, errors: failed, error: failed.join('；'), ...result }; }
	return { ok: true, ...result };
}

// ── buildChildPrompt 上下文预注入装配器（§5.4.4）────────────────────────────────

/**
 * 由框架图装配**紧凑**上下文：taxonomy 相关子树（只给命中路径及兄弟，不整棵树）、
 * 候选 concept_id / 别名、邻接节点（前置/延伸/上下游/对比）、来源门禁状态。
 * 纯函数、确定性；`graph` 为空时如实给出「无框架」而不是编造结构。
 */
export function frameworkPromptContext(graph, { conceptIds = [], titles = [], gating } = {}) {
	if (!graph || !Array.isArray(graph.nodes) || !graph.nodes.length) {
		return { available: false, taxonomySubtree: [], candidates: [], adjacency: [], gating: gating ?? { status: 'unknown' }, text: '（暂无框架图：.kb/framework/framework-graph.json 尚未生成 ⇒ 本次只做素材归纳，不臆造概念关系）' };
	}
	const nodes = graph.nodes;
	const wantedIds = new Set(uniq(conceptIds).map(s => s.toLowerCase()));
	const wantedTitles = new Set(uniq(titles).map(s => s.toLowerCase()));
	for (const node of nodes) {
		if (wantedTitles.has(str(node.title).toLowerCase()) || (node.aliases ?? []).some(a => wantedTitles.has(str(a).toLowerCase()))) {
			wantedIds.add(str(node.id).toLowerCase());
		}
	}
	const matched = nodes.filter(n => wantedIds.has(str(n.id).toLowerCase()));
	// taxonomy 子树：命中节点的路径 + 同层兄弟（避免整棵树撑爆上下文）。
	const pathSet = new Set();
	for (const node of matched) {
		const parts = node.taxonomy_path ?? [];
		for (let i = 1; i <= parts.length; i++) { pathSet.add(parts.slice(0, i).join('/')); }
	}
	const subtree = [];
	const walk = (tree, depth) => {
		for (const child of tree.children ?? []) {
			const p = (child.path ?? []).join('/');
			if (pathSet.has(p) || (matched.length && depth === 0)) {
				subtree.push({ path: p, name: child.name, conceptIds: (child.conceptIds ?? []).slice() });
				walk(child, depth + 1);
			}
		}
	};
	walk(graph.taxonomy ?? {}, 0);
	const candidates = matched.map(n => ({ concept_id: n.id, title: n.title, aliases: (n.aliases ?? []).slice(), status: n.status }));
	const adjacency = matched.map(n => ({ concept_id: n.id, ...neighborhoodOf(graph, n.id) }));
	const lines = [
		`框架图：schema=${graph.schema}，节点 ${nodes.length} 个，有向边 ${(graph.edges ?? []).length} 条（只有 approved 关系可用于学习路径）`,
		`taxonomy 相关子树：${subtree.length ? subtree.map(s => s.path).join(' / ') : '（本次素材未命中已归位概念）'}`,
		`候选 concept_id / 别名：${candidates.length ? candidates.map(c => `${c.concept_id}(${c.title}${c.aliases.length ? ' / ' + c.aliases.join('/') : ''})`).join('、') : '（无）'}`,
	];
	for (const a of adjacency) {
		const parts = ['prerequisites', 'extends', 'upstream', 'downstream', 'compares']
			.map(type => `${type}=${(a[type] ?? []).map(x => x.id).join(',') || '-'}`);
		lines.push(`邻接 ${a.concept_id}：${parts.join('；')}`);
	}
	lines.push(`来源门禁状态：${str(gating?.status ?? 'unknown')}（独立来源数 ${Number(gating?.distinctSources ?? 0)}，达到 2 才算 active）`);
	return { available: true, taxonomySubtree: subtree, candidates, adjacency, gating: gating ?? { status: 'unknown' }, text: lines.join('\n') };
}
