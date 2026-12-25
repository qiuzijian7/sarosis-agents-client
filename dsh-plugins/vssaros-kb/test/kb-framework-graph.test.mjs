// @vssaros/dsh-kb — P1-3 有向知识框架图 / 增量双向反链 / 上下文预注入回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-framework-graph.test.mjs
//
// 覆盖评审 §5.4.2–§5.4.6 / §6.3 G1-4、G1-5：
//   ① frontmatter 有向关系 schema 解析与序列化（幂等）；
//   ② framework-graph.json 构建/校验/原子写、taxonomy 树、有向类型边层；
//   ③ 环检测 / 拓扑排序 / 前置学习路径 / 反向边一致性 / 审核队列 / MOC 生成与用户区块保留；
//   ④ buildChildPrompt 框架上下文预注入；
//   ⑤ 增量双向反链、旧笔记分页回填、文件锁 + 原子写幂等落盘。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	CONFIDENCE_THRESHOLD, FRAMEWORK_SCHEMA_VERSION, GRAPH_FILE, INVERSE_RELATION,
	RELATION_TYPES, REVIEW_QUEUE_FILE, buildFrameworkGraph, buildTaxonomyTree,
	collectReviewProposals, computePrerequisitePath, createReviewQueue, detectCycles,
	edgeKeyOf, frameworkPathOf, frameworkPromptContext, loadFrameworkGraph, neighborhoodOf,
	parseNoteFramework, persistFrameworkGraph, reconcileInverseEdges, renderMoc, reviewIdOf,
	serializeNoteFramework, stableConceptId, topologicalOrder, transitionReview,
	userSectionOf, validateGraph, writeFrameworkJson,
} from '../lib/core/kbFrameworkGraph.js';
import {
	BACKLINKS_BEGIN, applyBacklinkChanges, backlinkKeysOf, planBacklinkBackfill,
	planBidirectionalBacklinks,
} from '../lib/core/kbEnrich.js';
import { parseRelationFields, serializeRelationFields, upsertFrontmatterFields } from '../lib/core/kbFrontmatter.js';
import { buildDirectedEdgeLayer, buildGraphData } from '../lib/core/kbGraphData.js';
import { MOC_FILE } from '../lib/core/kb.js';
import { buildChildPrompt, KB_BUILD_CHILD_TOOLS, KB_BUILD_VISUAL_TOOLS, KB_BUILD_TOOL_FALLBACKS } from '../lib/index.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-kb-framework-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const note = (rel, fields = {}, body = '') => ({
	rel,
	content: [
		'---',
		...Object.entries(fields).flatMap(([k, v]) => Array.isArray(v) ? [`${k}:`, ...v.map(x => `  - ${x}`)] : [`${k}: ${v}`]),
		'---',
		'',
		body,
	].join('\n'),
});

// ── frontmatter 有向 schema ─────────────────────────────────────────────────
test('有向关系字段解析：平面字段（单/复数 prerequisite）、concept_id / taxonomy_path / aliases / status', () => {
	const fw = parseNoteFramework(note('知识库列表/概念/向量检索.md', {
		concept_id: 'concept-vector', taxonomy_path: 'AI > 检索 > 向量检索',
		aliases: ['向量召回', 'ANN'], status: 'active',
		prerequisites: ['concept-linear', 'concept-embedding'],
		extends: ['concept-search'], upstream: ['concept-nlp'], compares: ['concept-keyword'],
	}, '正文里提到 [[线性代数]]。').content, '知识库列表/概念/向量检索.md');
	assert.equal(fw.concept_id, 'concept-vector');
	assert.deepEqual(fw.taxonomy_path, ['AI', '检索', '向量检索']);
	assert.deepEqual(fw.aliases, ['向量召回', 'ANN']);
	assert.equal(fw.status, 'active');
	const byType = Object.fromEntries(RELATION_TYPES.map(t => [t, fw.relations.filter(r => r.type === t).map(r => r.target)]));
	assert.deepEqual(byType.prerequisite, ['concept-linear', 'concept-embedding']);
	assert.deepEqual(byType.extends, ['concept-search']);
	assert.deepEqual(byType.upstream, ['concept-nlp']);
	assert.deepEqual(byType.compares, ['concept-keyword']);
	assert.ok(fw.relations.every(r => r.evidence && Number.isFinite(r.confidence) && r.status));
});

test('嵌套 framework: 块 + relations: 结构化块序列也能解析', () => {
	const content = [
		'---', 'type: concept', 'framework:', '  concept_id: concept-a', '  taxonomy_path: 领域A > 主题B',
		'  status: draft', '  confidence: 0.9', 'relations:',
		'  - {type: prerequisite, target: concept-b, evidence: raw:abc, confidence: 0.8, status: approved}',
		'  - type: upstream | target: concept-c', '---', '', '正文',
	].join('\n');
	const fw = parseNoteFramework(content, '知识库列表/a.md');
	assert.equal(fw.concept_id, 'concept-a');
	assert.deepEqual(fw.taxonomy_path, ['领域A', '主题B']);
	assert.equal(fw.status, 'draft');
	const approved = fw.relations.find(r => r.type === 'prerequisite');
	assert.equal(approved.target, 'concept-b');
	assert.equal(approved.status, 'approved');
	assert.equal(approved.confidence, 0.8);
	assert.ok(fw.relations.some(r => r.type === 'upstream' && r.target === 'concept-c'));
});

test('★ 序列化幂等：serializeNoteFramework 两次结果相同，保留其它 frontmatter 字段', () => {
	const original = note('知识库列表/a.md', { type: 'concept', sources: '[[库/x.md]]', concept_id: 'concept-a' }, '正文').content;
	const fw = parseNoteFramework(original, '知识库列表/a.md');
	const once = serializeNoteFramework(original, fw);
	// 首次会把缺省 status 补成 active（框架元数据归一），第二次起必须恒定不变。
	assert.equal(serializeNoteFramework(once.content, parseNoteFramework(once.content, '知识库列表/a.md')).changed, false);
	const changed = serializeNoteFramework(original, { ...fw, aliases: ['别名A'], status: 'draft', taxonomy_path: ['域', '子域'] });
	const twice = serializeNoteFramework(changed.content, parseNoteFramework(changed.content, '知识库列表/a.md'));
	assert.equal(twice.changed, false);
	assert.equal(twice.content, changed.content);
	assert.ok(changed.content.includes('type: concept'));
	assert.ok(changed.content.includes('sources: [[库/x.md]]'));
	assert.ok(changed.content.includes('status: draft'));
});

test('upsertFrontmatterFields / parseRelationFields / serializeRelationFields 幂等且不重复追加', () => {
	let content = note('知识库列表/b.md', { type: 'concept' }, '正文').content;
	content = upsertFrontmatterFields(content, { aliases: ['甲', '乙'], status: 'active' }).content;
	assert.deepEqual(parseRelationFields(content).prerequisite, []);
	const withRel = serializeRelationFields(content, { prerequisite: ['concept-a'], downstream: ['concept-c'] });
	const again = serializeRelationFields(withRel.content, { prerequisite: ['concept-a'], downstream: ['concept-c'] });
	assert.equal(again.changed, false);
	assert.deepEqual(parseRelationFields(withRel.content).prerequisite, ['concept-a']);
	assert.deepEqual(parseRelationFields(withRel.content).downstream, ['concept-c']);
});

// ── 图构建 ──────────────────────────────────────────────────────────────────
const NOTES = [
	note('知识库列表/概念/线性代数.md', { concept_id: 'concept-linear', taxonomy_path: '数学 > 基础', aliases: ['线性'], status: 'active' }),
	note('知识库列表/概念/向量检索.md', {
		concept_id: 'concept-vector', taxonomy_path: 'AI > 检索', aliases: ['向量召回'], status: 'active',
		prerequisites: ['concept-linear'], upstream: ['concept-nlp'], compares: ['concept-keyword'],
	}),
	note('知识库列表/概念/关键词检索.md', { concept_id: 'concept-keyword', taxonomy_path: 'AI > 检索', status: 'active', downstream: ['concept-vector'] }),
	note('知识库列表/概念/NLP.md', { concept_id: 'concept-nlp', taxonomy_path: 'AI > 基础', status: 'active' }),
];

test('★ buildFrameworkGraph 确定性：nodes / typed directed edges / taxonomy / schema', () => {
	const g = buildFrameworkGraph(NOTES);
	const g2 = buildFrameworkGraph(NOTES);
	assert.deepEqual(g, g2);
	assert.equal(g.schema, FRAMEWORK_SCHEMA_VERSION);
	assert.equal(g.nodes.length, NOTES.length);
	assert.ok(g.edges.every(e => RELATION_TYPES.includes(e.type) && e.source && e.target && e.evidence && Number.isFinite(e.confidence) && e.status));
	assert.ok(g.edges.some(e => e.type === 'prerequisite' && e.source === 'concept-vector' && e.target === 'concept-linear'));
	assert.deepEqual(validateGraph(g), []);
	assert.deepEqual(g.taxonomy.children.map(c => c.name).sort(), ['AI', '数学'].sort());
	assert.equal(buildTaxonomyTree(g.nodes).children.length, 2);
	assert.equal(edgeKeyOf({ type: 'prerequisite', source: 'a', target: 'b' }), 'prerequisite|a|b');
});

test('schema 校验能抓出坏边（反向突变）', () => {
	const g = buildFrameworkGraph(NOTES);
	const broken = { ...g, edges: [...g.edges, { type: 'unknown-type', source: 'a', target: 'b', evidence: '', confidence: 'x', status: 'nope' }] };
	const errors = validateGraph(broken);
	assert.ok(errors.some(e => /未登记边类型/.test(e)));
	assert.ok(errors.some(e => /缺 evidence/.test(e)));
	assert.ok(errors.some(e => /status 非法/.test(e)));
});

test('★ 有向边层：kbGraphData 保留原无向视图的同时暴露 typed directed edges', () => {
	const undirected = buildGraphData(NOTES.map(n => ({ rel: n.rel, content: n.content })));
	assert.ok(Array.isArray(undirected.nodes) && Array.isArray(undirected.edges));
	const layer = buildDirectedEdgeLayer(NOTES);
	assert.equal(layer.nodes.length, NOTES.length);
	assert.ok(layer.directedEdges.some(e => e.type === 'prerequisite'));
	assert.ok(layer.byType.prerequisite);
	assert.ok(layer.stats.types.includes('upstream'));
	assert.ok(layer.directedEdges.every(e => e.originRel));
});

// ── 确定性图算法 ────────────────────────────────────────────────────────────
test('★ prerequisite 环检测与拓扑排序（DAG 无环）', () => {
	const g = buildFrameworkGraph(NOTES);
	assert.deepEqual(detectCycles(g), []);
	const topo = topologicalOrder(g);
	assert.equal(topo.ok, true);
	assert.ok(topo.order.indexOf('concept-linear') < topo.order.indexOf('concept-vector'));
	const path = computePrerequisitePath(g, 'concept-vector');
	assert.equal(path.ok, true);
	assert.ok(path.prerequisites.includes('concept-linear'));
	assert.equal(path.path.at(-1), 'concept-vector');
});

test('★ 反向突变：注入 prerequisite 环 ⇒ detectCycles 命中、学习路径拒绝输出', () => {
	const g = buildFrameworkGraph(NOTES);
	const cyc = { ...g, edges: [...g.edges,
		{ type: 'prerequisite', source: 'concept-linear', target: 'concept-vector', evidence: 'test', confidence: 0.9, status: 'approved' },
	] };
	const cycles = detectCycles(cyc);
	assert.equal(cycles.length, 1);
	assert.ok(cycles[0].includes('concept-linear') && cycles[0].includes('concept-vector'));
	assert.equal(topologicalOrder(cyc).ok, false);
	assert.equal(computePrerequisitePath(cyc, 'concept-vector').ok, false);
	assert.ok(collectReviewProposals(cyc).some(i => i.kind === 'cycle-conflict'));
});

test('★ upstream/downstream 反向边一致性校验与自动补齐（补齐边是 proposed）', () => {
	const g = buildFrameworkGraph(NOTES);
	const r = reconcileInverseEdges(g);
	assert.equal(r.consistent, false);
	assert.ok(r.added.length >= 1);
	assert.ok(r.added.every(e => e.status === 'proposed' && e.evidence.startsWith('auto-inverse:')));
	assert.ok(r.added.some(e => e.type === INVERSE_RELATION.upstream));
	const again = reconcileInverseEdges(r.graph);
	assert.equal(again.consistent, true);
	assert.equal(again.added.length, 0);
});

test('★ 邻接上下文：前置 / 延伸 / 上下游 / 对比 / 图邻居', () => {
	const g = buildFrameworkGraph(NOTES);
	const hood = neighborhoodOf(g, 'concept-vector');
	assert.ok(hood.prerequisites.some(x => x.id === 'concept-linear'));
	assert.ok(hood.upstream.some(x => x.id === 'concept-nlp'));
	assert.ok(hood.compares.some(x => x.id === 'concept-keyword'));
	assert.ok(hood.neighbors.some(x => x.id === 'concept-linear'));
});

// ── 审核队列 / MOC ──────────────────────────────────────────────────────────
test('★ 审核队列状态机 proposed → approved/rejected/merged，稳定 id 幂等', () => {
	const g = buildFrameworkGraph(NOTES);
	const q = createReviewQueue(g);
	assert.ok(q.items.length > 0);
	assert.ok(q.items.every(i => i.status === 'proposed' && i.id.startsWith('review:')));
	assert.equal(new Set(q.items.map(i => i.id)).size, q.items.length);
	assert.equal(createReviewQueue(g).items.length, q.items.length);
	const id = q.items[0].id;
	assert.equal(transitionReview(q, id, 'approved', { actor: 'u' }).ok, true);
	assert.equal(q.items.find(i => i.id === id).status, 'approved');
	assert.equal(transitionReview(q, id, 'rejected').ok, false);
	assert.equal(transitionReview(q, id, 'merged').ok, false);
	assert.equal(transitionReview(q, 'review:none:x', 'approved').ok, false);
	assert.throws(() => transitionReview(q, id, 'bogus'));
	assert.equal(reviewIdOf('cycle-conflict', 'a>b'), reviewIdOf('cycle-conflict', 'a>b'));
	assert.ok(q.items.some(i => i.reason.includes(String(CONFIDENCE_THRESHOLD))) || q.items.some(i => i.kind === 'cycle-conflict'));
});

test('★ MOC 由框架图确定性生成，并保留用户自定义区块', () => {
	const g = buildFrameworkGraph(NOTES);
	const custom = '<!-- kb:user-begin -->\n## 我的手写导读\n自定义内容不许被覆盖\n<!-- kb:user-end -->';
	const existing = `# 知识体系\n\n旧结构\n\n${custom}`;
	const moc = renderMoc(g, { existing });
	assert.equal(moc, renderMoc(g, { existing }));
	assert.ok(moc.includes('<!-- kb:moc-generated-begin -->') && moc.includes('<!-- kb:moc-generated-end -->'));
	assert.ok(moc.includes(custom));
	assert.ok(moc.includes(userSectionOf(existing)));
	assert.ok(moc.includes('## 阅读 / 学习路径（prerequisite 拓扑）'));
	assert.ok(moc.includes('## 有向关系索引（approved）'));
	assert.ok(moc.includes('## 对比 / 易混索引'));
	assert.ok(moc.includes('[[向量检索]]'));
});

// ── 持久化（经写网关原子写）─────────────────────────────────────────────────
test('★ frameworkPathOf 围栏：只许 .kb/framework/*.json，拒越层 / legacy / 非 json', () => {
	assert.equal(frameworkPathOf('D:/vault', GRAPH_FILE).ok, true);
	assert.equal(frameworkPathOf('D:/vault', REVIEW_QUEUE_FILE).ok, true);
	assert.equal(frameworkPathOf('D:/vault', '知识库列表/x.json').ok, false);
	assert.equal(frameworkPathOf('D:/vault', '.kb/framework/x.md').ok, false);
	assert.equal(frameworkPathOf('D:/vault', '库/raw/x.json').ok, false);
});

test('★ persistFrameworkGraph：原子写 framework-graph.json + review-queue.json + MOC，可读回校验', async () => {
	const vault = join(sandbox, 'vault');
	mkdirSync(vault, { recursive: true });
	const g = buildFrameworkGraph(NOTES);
	const r = await persistFrameworkGraph({ vaultDir: vault, graph: g, existingMoc: '<!-- kb:user-begin -->\n手写\n<!-- kb:user-end -->' });
	assert.equal(r.ok, true);
	assert.equal(r.writes.graph.ok, true);
	assert.equal(r.writes.reviewQueue.ok, true);
	assert.ok(r.addedInverseEdges.length >= 1);
	assert.match(r.moc, /kb:user-begin/);
	const text = readFileSync(join(vault, ...GRAPH_FILE.split('/')), 'utf8');
	assert.equal(JSON.parse(text).schema, FRAMEWORK_SCHEMA_VERSION);
	assert.equal(JSON.parse(readFileSync(join(vault, ...REVIEW_QUEUE_FILE.split('/')), 'utf8')).statuses.length, 4);
	const loaded = await loadFrameworkGraph(vault);
	assert.equal(loaded.ok, true);
	assert.deepEqual(loaded.graph.nodes, r.graph.nodes);
	// 坏 JSON ⇒ 如实报错，不猜。
	const broken = join(sandbox, 'broken');
	mkdirSync(join(broken, '.kb', 'framework'), { recursive: true });
	writeFileSync(join(broken, ...GRAPH_FILE.split('/')), '{ not json', 'utf8');
	assert.equal((await loadFrameworkGraph(broken)).ok, false);
});

// ── R1 整改 M-2：rejected 边不阻塞学习路径 / MOC 落盘与写结果检查 ─────────────
test('★ M-2① rejected 边不进环检测 / 拓扑 / 前置路径 / 邻接 / MOC / 审核队列', () => {
	const g = buildFrameworkGraph(NOTES);
	const rejected = [
		{ type: 'prerequisite', source: 'concept-linear', target: 'concept-vector', evidence: 'test', confidence: 0.9, status: 'rejected' },
		{ type: 'compares', source: 'concept-nlp', target: 'concept-vector', evidence: 'test', confidence: 0.9, status: 'rejected' },
	];
	const mixed = { ...g, edges: [...g.edges, ...rejected] };
	assert.equal(detectCycles(mixed).length, 0, '人工拒绝的环边仍在阻塞');
	assert.equal(topologicalOrder(mixed).ok, true);
	assert.equal(computePrerequisitePath(mixed, 'concept-vector').ok, true);
	assert.ok(!neighborhoodOf(mixed, 'concept-vector').compares.some(x => x.id === 'concept-nlp'));
	assert.ok(!renderMoc(mixed).includes('concept-nlp ↔'));
	assert.ok(!createReviewQueue(mixed).items.some(i => i.key === 'compares|concept-nlp|concept-vector'));
	// 反向突变自证：同一条边改回 approved ⇒ 立刻被判据抓到。
	const approved = { ...g, edges: [...g.edges, ...rejected.map(e => ({ ...e, status: 'approved' }))] };
	assert.ok(detectCycles(approved).length > 0);
	assert.equal(topologicalOrder(approved).ok, false);
});

test('★ M-2② persistFrameworkGraph 真的落盘 MOC，且任一写失败一律 ok:false 带 error', async () => {
	const vault = join(sandbox, 'vault-moc');
	mkdirSync(vault, { recursive: true });
	const g = buildFrameworkGraph(NOTES);
	const r = await persistFrameworkGraph({ vaultDir: vault, graph: g, existingMoc: '<!-- kb:user-begin -->\n手写\n<!-- kb:user-end -->' });
	assert.equal(r.ok, true, JSON.stringify(r.errors ?? r.error));
	assert.equal(r.writes.graph.ok, true);
	assert.equal(r.writes.reviewQueue.ok, true);
	assert.equal(r.writes.moc.ok, true);
	const onDisk = readFileSync(join(vault, ...MOC_FILE.split('/')), 'utf8');
	assert.equal(onDisk, r.moc);
	assert.match(onDisk, /kb:user-begin/);
	// 注入失败写：graph / reviewQueue / MOC 三路都必须被检查，不能静默吞。
	const failing = await persistFrameworkGraph({
		vaultDir: vault, graph: g,
		writeAtomic: async (file) => ({ ok: false, error: file.includes(MOC_FILE) ? '模拟 MOC 写失败' : '模拟写失败' }),
	});
	assert.equal(failing.ok, false);
	assert.equal(failing.writes.graph.ok, false);
	assert.equal(failing.writes.reviewQueue.ok, false);
	assert.equal(failing.writes.moc.ok, false);
	assert.ok(failing.error.includes('模拟 MOC 写失败'));
	assert.equal(failing.errors.length, 3);
	// 反向突变自证：假设把三路检查退化成只看 graph ⇒ 上面这个失败样本会被误判为成功。
	assert.ok(Object.values(failing.writes).some(w => w.ok === false));
});

test('writeFrameworkJson 支持注入 writeAtomic（守卫零 I/O）', async () => {
	const seen = [];
	const r = await writeFrameworkJson({ vaultDir: 'X:/v', rel: GRAPH_FILE, value: { a: 1 }, writeAtomic: async (f, t) => { seen.push([f, t]); return { ok: true }; } });
	assert.equal(r.ok, true);
	assert.equal(seen[0][0], 'X:/v/.kb/framework/framework-graph.json');
	assert.equal(JSON.parse(seen[0][1]).a, 1);
	assert.equal((await writeFrameworkJson({ vaultDir: 'X:/v', rel: '库/raw/x.json', value: {} })).ok, false);
});

// ── buildChildPrompt 上下文预注入 ────────────────────────────────────────────
test('★ frameworkPromptContext：taxonomy 子树 / 候选概念 / 邻接 / 门禁状态', () => {
	const g = buildFrameworkGraph(NOTES);
	const ctx = frameworkPromptContext(g, { titles: ['向量检索'], gating: { status: 'unknown', distinctSources: 0 } });
	assert.equal(ctx.available, true);
	assert.ok(ctx.candidates.some(c => c.concept_id === 'concept-vector'));
	assert.ok(ctx.adjacency.some(a => a.concept_id === 'concept-vector' && a.prerequisites.length));
	assert.ok(ctx.taxonomySubtree.some(t => t.path.includes('AI')));
	assert.match(ctx.text, /来源门禁状态/);
	assert.match(ctx.text, /taxonomy 相关子树/);
	assert.match(frameworkPromptContext(null, {}).text, /暂无框架图/);
});

test('★ buildChildPrompt 预注入框架上下文与 7 要素规范；工具白名单含图表/生图', () => {
	const g = buildFrameworkGraph(NOTES);
	const framework = frameworkPromptContext(g, { titles: ['向量检索'] });
	const prompt = buildChildPrompt({ vaultId: 'ext-1', files: [{ path: '数据源/raw/a.md' }], batch: 4, remaining: 0, framework });
	assert.match(prompt, /taxonomy 相关子树/);
	assert.match(prompt, /候选 concept_id/);
	assert.match(prompt, /来源门禁状态/);
	assert.match(prompt, /prerequisites.*extends.*upstream.*downstream.*compares/s);
	assert.match(prompt, /status: proposed/);
	assert.match(prompt, /7 要素可视化学习文档规范/);
	assert.match(prompt, /知识库列表\/study-docs/);
	assert.match(prompt, /禁止写入 legacy 目录/);
	const plain = buildChildPrompt({ vaultId: 'ext-1', files: [], batch: 1, remaining: 0 });
	assert.match(plain, /暂无框架图/);
	for (const tool of ['render_diagram', 'image_generate', 'vssaros_images_generate']) {
		assert.ok(KB_BUILD_CHILD_TOOLS.includes(tool));
		assert.ok(KB_BUILD_VISUAL_TOOLS.includes(tool));
		assert.ok(KB_BUILD_TOOL_FALLBACKS[tool]);
	}
});

// ── R1 整改 L-3：buildChildPrompt 去重与入库总线解耦 ──────────────────────────
test('★ L-3① buildChildPrompt 的 type 说明段只一份、示例不再写 legacy 库/、MOC 不交给子代理', () => {
	const prompt = buildChildPrompt({ vaultId: 'v', files: [{ path: '数据源/raw/a.md' }], batch: 1, remaining: 0 });
	assert.equal((prompt.match(/frontmatter 也要写 `type`/g) ?? []).length, 1, 'type 说明段重复');
	assert.ok(!prompt.includes('[[库/概念/素材甲.md]]'));
	assert.match(prompt, /\[\[数据源\/raw\/素材甲\.md\]\]/);
	assert.ok(!prompt.includes('收尾时创建/完善'));
	assert.match(prompt, /MOC 由宿主/);
});

test('★ L-3② installIngestBus 在 sessionArchive 守卫之外（appender 不可用也不阻断总线）', () => {
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	const at = index.indexOf('if (endRoute) {');
	const seg = index.slice(at, at + 2600);
	const criterion = (s) => {
		const b = s.indexOf('uninstallIngestBus = installIngestBus(ingestQueue);');
		const a = s.indexOf('void sessionArchiveAppender()');
		return b >= 0 && a >= 0 && b < a;
	};
	assert.equal(criterion(seg), true, '总线仍挂在 appender.then 里');
	// 反向突变自证：把总线挪回守卫之后，同一判据必须报红。
	const moved = 'void sessionArchiveAppender().then(async append => { /* 守卫内部 */ });\n'
		+ 'uninstallIngestBus = installIngestBus(ingestQueue);';
	assert.equal(criterion(moved), false);
});

// ── 增量双向反链 ────────────────────────────────────────────────────────────
const LINK_NOTES = [
	note('知识库列表/概念/A.md', { concept_id: 'concept-a', aliases: ['甲'] }, '正文 A'),
	note('知识库列表/概念/B.md', { concept_id: 'concept-b', prerequisites: ['concept-a'] }, '正文里提到 [[A]]'),
];

test('★ 增量双向反链：按 concept_id / 别名 / 精确标题匹配，双方幂等维护', () => {
	assert.ok(backlinkKeysOf(parseNoteFramework(LINK_NOTES[0].content, LINK_NOTES[0].rel)).includes('甲'));
	const plan = planBidirectionalBacklinks(LINK_NOTES, [LINK_NOTES[1].rel]);
	assert.ok(plan.pairs.length >= 1);
	assert.equal(plan.changed.length, 2);           // 双方都维护
	assert.ok(plan.changed.every(c => c.content.includes(BACKLINKS_BEGIN)));
	assert.ok(plan.changed.every(c => c.content.includes('backlinks:')));
	assert.ok(plan.changed.some(c => /downstream:/.test(c.content)));
	const next = LINK_NOTES.map(n => ({ ...n, content: plan.changed.find(c => c.rel === n.rel)?.content ?? n.content }));
	const again = planBidirectionalBacklinks(next, [LINK_NOTES[1].rel]);
	assert.equal(again.changed.length, 0, '重复执行不得重复追加');
});

test('★ 旧笔记回填可分页 / 断点续跑，且各批次合并结果幂等', () => {
	const many = Array.from({ length: 7 }, (_, i) => note(`知识库列表/概念/N${i}.md`, { concept_id: `concept-n${i}` }, `正文提到 [[N${(i + 1) % 7}]]`));
	const page1 = planBacklinkBackfill(many, { cursor: 0, pageSize: 3 });
	assert.equal(page1.scanned, 3);
	assert.equal(page1.nextCursor, 3);
	assert.equal(page1.done, false);
	const page2 = planBacklinkBackfill(many, { cursor: page1.nextCursor, pageSize: 3 });
	assert.equal(page2.nextCursor, 6);
	const page3 = planBacklinkBackfill(many, { cursor: page2.nextCursor, pageSize: 3 });
	assert.equal(page3.done, true);
	assert.equal(page3.scanned, 1);
	assert.ok(page1.changed.length + page2.changed.length + page3.changed.length > 0);
});

test('★ applyBacklinkChanges 走文件锁 + 原子写，落盘后二次执行不重复追加', async () => {
	const vault = join(sandbox, 'backlinks');
	mkdirSync(join(vault, '知识库列表', '概念'), { recursive: true });
	for (const n of LINK_NOTES) { writeFileSync(join(vault, ...n.rel.split('/')), n.content, 'utf8'); }
	const plan = planBidirectionalBacklinks(LINK_NOTES, [LINK_NOTES[1].rel]);
	const r = await applyBacklinkChanges(join(vault, '知识库列表'), plan.changed.map(c => ({ rel: c.rel.replace(/^知识库列表\//, ''), content: c.content })));
	assert.equal(r.written, 2);
	assert.equal(r.failed, 0);
	const a = readFileSync(join(vault, '知识库列表', '概念', 'A.md'), 'utf8');
	assert.equal((a.match(/kb:backlinks-begin/g) ?? []).length, 1);
	// 再跑一次：内容相同 ⇒ 不产生新变更，也不重复追加区块。
	const after = LINK_NOTES.map(n => ({ rel: n.rel, content: readFileSync(join(vault, ...n.rel.split('/')), 'utf8') }));
	assert.equal(planBidirectionalBacklinks(after, [LINK_NOTES[1].rel]).changed.length, 0);
	assert.equal(readdirSync(join(vault, '知识库列表', '概念')).length, 2);
});

test('夹具自检：stableConceptId 稳定且不同路径不同 id', () => {
	assert.equal(stableConceptId('知识库列表/a.md'), stableConceptId('知识库列表/a.md'));
	assert.notEqual(stableConceptId('知识库列表/a.md'), stableConceptId('知识库列表/b.md'));
});
