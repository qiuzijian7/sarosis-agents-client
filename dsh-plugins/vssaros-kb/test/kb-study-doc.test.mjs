// @vssaros/dsh-kb — P1-4 可视化学习文档 7 要素模板 + 工具白名单回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-study-doc.test.mjs
//
// 覆盖评审 §5.5.1 七要素 / §5.5.2 生成链路 / §6.3 G0-5、G1-6：
//   ① renderStudyDoc 7 要素齐全、Mermaid 定位图只画 approved 边、前置卡片来自 prerequisite 路径；
//   ② validateStudyDoc 机器校验（7 要素、≥2 类视觉/结构素材、来源追溯非空）与反向突变；
//   ③ KB_BUILD_CHILD_TOOLS 白名单 / 降级占位 / 审批门禁与 kbBatchGrant 兼容。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
	STUDY_DOC_DIR, STUDY_SECTIONS, VISUAL_MARKERS, countStudySources,
	renderMermaidMiniMap, renderStudyDoc, studyDocPathOf, validateStudyDoc,
} from '../lib/core/kbStudyDoc.js';
import { buildFrameworkGraph, computePrerequisitePath } from '../lib/core/kbFrameworkGraph.js';
import { renderMarkdownHtml } from '../lib/md/render.js';
import { KB_BUILD_CHILD_TOOLS, KB_BUILD_TOOL_FALLBACKS, KB_BUILD_VISUAL_TOOLS, buildChildPrompt } from '../lib/index.js';

const note = (rel, fields = {}) => ({
	rel,
	content: ['---', ...Object.entries(fields).flatMap(([k, v]) => Array.isArray(v) ? [`${k}:`, ...v.map(x => `  - ${x}`)] : [`${k}: ${v}`]), '---', '', '正文'].join('\n'),
});

const GRAPH = buildFrameworkGraph([
	note('知识库列表/概念/线性代数.md', { concept_id: 'concept-linear', taxonomy_path: '数学 > 基础', status: 'active' }),
	note('知识库列表/概念/向量检索.md', { concept_id: 'concept-vector', taxonomy_path: 'AI > 检索', status: 'active' }),
	note('知识库列表/概念/关键词检索.md', { concept_id: 'concept-keyword', taxonomy_path: 'AI > 检索', status: 'active' }),
]);
// 只有 approved 关系才进定位图 / 前置路径 / 对比索引。
GRAPH.edges = [
	{ type: 'prerequisite', source: 'concept-vector', target: 'concept-linear', evidence: 'raw:a', confidence: 0.9, status: 'approved' },
	{ type: 'compares', source: 'concept-vector', target: 'concept-keyword', evidence: 'raw:b', confidence: 0.85, status: 'approved' },
	{ type: 'downstream', source: 'concept-linear', target: 'concept-vector', evidence: 'raw:c', confidence: 0.4, status: 'proposed' },
];

test('常量：7 要素、学习文档落 L3 知识库列表/study-docs、视觉标记表', () => {
	assert.equal(STUDY_SECTIONS.length, 7);
	assert.deepEqual(STUDY_SECTIONS.map(s => s.id), [1, 2, 3, 4, 5, 6, 7]);
	assert.equal(STUDY_DOC_DIR, '知识库列表/study-docs');
	assert.ok(Object.keys(VISUAL_MARKERS).length >= 6);
	const p = studyDocPathOf('D:/vault', 'concept-vector');
	assert.equal(p.rel, '知识库列表/study-docs/concept-vector.md');
	assert.equal(p.layer, 'L3');
	assert.ok(p.abs.startsWith('D:/vault/知识库列表/study-docs/'));
	assert.ok(!studyDocPathOf('D:/v', '../escape').rel.includes('..'));
});

test('★ 框架定位小地图只画 approved 边，proposed 不入图', () => {
	const mm = renderMermaidMiniMap(GRAPH, 'concept-vector');
	assert.match(mm, /```mermaid/);
	assert.match(mm, /flowchart LR/);
	assert.ok(mm.includes('向量检索'));
	assert.ok(mm.includes('线性代数') || mm.includes('关键词检索'));
	assert.ok(!mm.includes('downstream'));
	assert.match(renderMermaidMiniMap({ nodes: [], edges: [] }, 'x'), /暂无 approved 关系/);
});

test('★ renderStudyDoc：7 要素齐全、结构由框架图算、来源面板完整', () => {
	const doc = renderStudyDoc({
		conceptId: 'concept-vector', graph: GRAPH,
		rawRefs: ['数据源/raw/note-a.md', '数据源/raw/.ingest/manual_raw/abc.json'],
		wikiRefs: ['向量检索', '线性代数'],
		images: [{ label: '示意图', ref: 'assets/diagram.png' }],
		keyframes: [{ label: '[帧 01:05]', tSec: 65, ref: '数据源/raw/assets/kf/frame-001.jpg' }],
		tools: ['render_diagram', 'image_generate'], generatedAt: '2026-12-25T00:00:00Z',
	});
	const v = validateStudyDoc(doc);
	assert.equal(v.ok, true, JSON.stringify(v.errors));
	assert.deepEqual(v.missing, []);
	assert.ok(v.visualKinds.length >= 2);
	assert.ok(v.sourceCount >= 4);
	for (const s of STUDY_SECTIONS) { assert.ok(doc.includes(s.marker), s.marker); assert.ok(doc.includes(s.title), s.title); }
	assert.match(doc, /## 2\. 框架定位小地图/);
	assert.match(doc, /## 3\. 前置知识卡片/);
	assert.match(doc, /## 6\. 自测问答与练习/);
	assert.ok(doc.includes('[[线性代数]]'));
	assert.equal(countStudySources(doc), v.sourceCount);
	// 确定性：同输入同输出。
	assert.equal(doc, renderStudyDoc({
		conceptId: 'concept-vector', graph: GRAPH,
		rawRefs: ['数据源/raw/note-a.md', '数据源/raw/.ingest/manual_raw/abc.json'],
		wikiRefs: ['向量检索', '线性代数'],
		images: [{ label: '示意图', ref: 'assets/diagram.png' }],
		keyframes: [{ label: '[帧 01:05]', tSec: 65, ref: '数据源/raw/assets/kf/frame-001.jpg' }],
		tools: ['render_diagram', 'image_generate'], generatedAt: '2026-12-25T00:00:00Z',
	}));
});

test('★ 前置卡片来自 prerequisite 学习路径；无 approved 前置时明确说明', () => {
	const doc = renderStudyDoc({ conceptId: 'concept-vector', graph: GRAPH, rawRefs: ['数据源/raw/a.md'] });
	const path = computePrerequisitePath(GRAPH, 'concept-vector');
	assert.equal(path.ok, true);
	assert.ok(path.prerequisites.includes('concept-linear'));
	assert.ok(doc.includes('前置学习路径：线性代数 → 向量检索'));
	const empty = renderStudyDoc({ conceptId: 'concept-keyword', graph: GRAPH, rawRefs: ['数据源/raw/a.md'] });
	assert.match(empty, /无前置概念/);
});

test('★ 自测问答 3–5 题折叠 Q&A（Markdown 原生），含迁移题', () => {
	const doc = renderStudyDoc({ conceptId: 'concept-vector', graph: GRAPH, rawRefs: ['数据源/raw/a.md'] });
	const qa = (doc.match(/^>\s*\[!question\]/gm) ?? []).length;
	assert.ok(qa >= 3 && qa <= 5);
	assert.match(doc, /迁移题/);
	// ★ H-4②：`md/render.js` 固定 html:false ⇒ Markdown 源里不许再有裸 <details>。
	assert.ok(!/<details[\s>]/i.test(doc));
	assert.ok(!renderMarkdownHtml(doc).html.includes('&lt;details&gt;'));
	assert.ok(validateStudyDoc(doc).visualKinds.includes('foldedQa'));
});

test('★ validateStudyDoc 反向突变：缺要素 / 视觉素材不足 / 来源为空都要报红', () => {
	const good = renderStudyDoc({ conceptId: 'concept-vector', graph: GRAPH, rawRefs: ['数据源/raw/a.md'], wikiRefs: ['向量检索'] });
	assert.equal(validateStudyDoc(good).ok, true);
	const noSection = good.replace(STUDY_SECTIONS[5].marker, '').replace('## 6. 自测问答与练习', '## 六、别的');
	const v1 = validateStudyDoc(noSection);
	assert.equal(v1.ok, false);
	assert.ok(v1.missing.includes(6));
	// 只留 mermaid 一类视觉素材
	const stripped = good.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[帧 \d{2}:\d{2}\]/g, '')
		.replace(/>\s*\[!(?:tip|note|warning|info|danger|question)\][^\n]*/gi, '')
		.replace(/^\|.*\|$/gm, '');
	const v2 = validateStudyDoc(stripped);
	assert.ok(v2.visualKinds.length < 2);
	assert.equal(v2.ok, false);
	const noSources = good.replace(/^- (?:`[^`]+`|\[\[[^\]]+\]\])/gm, '- （空）');
	const v3 = validateStudyDoc(noSources);
	assert.equal(v3.sourceCount, 0);
	assert.equal(v3.ok, false);
	assert.ok(v3.errors.some(e => /来源面板为空/.test(e)));
});

// ── R1 整改 H-4：approved 过滤 / 渲染策略一致 / 图片子目录 ────────────────────
const MIXED = buildFrameworkGraph([
	note('知识库列表/概念/线性代数.md', { concept_id: 'concept-linear', status: 'active' }),
	note('知识库列表/概念/向量检索.md', { concept_id: 'concept-vector', status: 'active' }),
	note('知识库列表/概念/关键词检索.md', { concept_id: 'concept-keyword', status: 'active' }),
]);
MIXED.edges = [
	{ type: 'prerequisite', source: 'concept-vector', target: 'concept-linear', evidence: 'raw:a', confidence: 0.9, status: 'approved' },
	{ type: 'prerequisite', source: 'concept-vector', target: 'concept-keyword', evidence: 'raw:b', confidence: 0.9, status: 'rejected' },
	{ type: 'compares', source: 'concept-vector', target: 'concept-keyword', evidence: 'raw:c', confidence: 0.9, status: 'proposed' },
	{ type: 'downstream', source: 'concept-linear', target: 'concept-vector', evidence: 'raw:d', confidence: 0.9, status: 'rejected' },
];

test('★ H-4① proposed / rejected 边不泄漏进 §3 / §5 / §7', () => {
	const doc = renderStudyDoc({ conceptId: 'concept-vector', graph: MIXED, rawRefs: ['数据源/raw/a.md'] });
	const cut = (from, to) => doc.slice(doc.indexOf(from), to ? doc.indexOf(to) : undefined);
	assert.ok(cut('<!-- kb:study:3 -->', '<!-- kb:study:4 -->').includes('[[线性代数]]'));
	assert.ok(!cut('<!-- kb:study:3 -->', '<!-- kb:study:4 -->').includes('关键词检索'), 'rejected 前置边泄漏进 §3');
	assert.ok(!cut('<!-- kb:study:5 -->', '<!-- kb:study:6 -->').includes('关键词检索'), 'proposed compares 边泄漏进 §5');
	assert.ok(!cut('<!-- kb:study:7 -->').match(/^- 后续：concept-vector/m), 'rejected downstream 边泄漏进 §7');
	assert.ok(cut('<!-- kb:study:7 -->').includes('（暂无 approved downstream）'));
	assert.ok(!renderMermaidMiniMap(MIXED, 'concept-vector').includes('关键词检索'));
});

test('★ H-4② §6 与 html:false 渲染策略一致，validateStudyDoc 拒绝裸 <details> 回退', () => {
	const doc = renderStudyDoc({ conceptId: 'concept-vector', graph: MIXED, rawRefs: ['数据源/raw/a.md'] });
	const html = renderMarkdownHtml(doc).html;
	assert.ok(!html.includes('&lt;details&gt;'), '折叠 Q&A 被转义成字面文本');
	assert.match(html, /data-callout="question"/);
	assert.ok(!/<details[\s>]/i.test(doc));
	const reverted = doc.replace(/^>\s*\[!question\][^\n]*/gm, '<details><summary>题</summary>');
	assert.equal(validateStudyDoc(reverted).ok, false);
	assert.ok(validateStudyDoc(reverted).errors.some(e => /裸 HTML/.test(e)));
});

test('★ H-4③ 图片引用保留 assets/<slug>/1-img.png 子目录', () => {
	const doc = renderStudyDoc({
		conceptId: 'concept-vector', graph: MIXED, rawRefs: ['数据源/raw/a.md'],
		images: [{ label: '帧图', ref: 'assets/my-slug/1-img.png' }, { label: '相对', ref: './assets/my-slug/2-img.png' }],
	});
	assert.match(doc, /!\[帧图\]\(assets\/my-slug\/1-img\.png\)/);
	assert.match(doc, /!\[相对\]\(assets\/my-slug\/2-img\.png\)/);
	assert.ok(!doc.includes('(assets/1-img.png)'), '子目录又被截掉了');
	assert.equal(validateStudyDoc(doc).ok, true);
});

test('★ KB_BUILD_CHILD_TOOLS 白名单含三类图表/生图工具且都有降级占位', () => {
	for (const tool of ['render_diagram', 'image_generate', 'vssaros_images_generate']) {
		assert.ok(KB_BUILD_CHILD_TOOLS.includes(tool), tool);
		assert.ok(KB_BUILD_VISUAL_TOOLS.includes(tool), tool);
		assert.ok(KB_BUILD_TOOL_FALLBACKS[tool], tool);
	}
	// 原有 6 个 kb_* 工具一个不少（白名单只做增量）。
	for (const tool of ['kb_read', 'kb_list', 'kb_search', 'kb_topic_overviews', 'kb_write_note', 'kb_mkdir']) {
		assert.ok(KB_BUILD_CHILD_TOOLS.includes(tool), tool);
	}
	assert.equal(new Set(KB_BUILD_CHILD_TOOLS).size, KB_BUILD_CHILD_TOOLS.length);
});

test('★ 审批门禁与批授权不变式未被新工具破坏', () => {
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.match(index, /ctx\.on\('tools\/pre-execute'/);
	assert.match(index, /grantAllows\(state\.grant/);
	// 新工具不进批授权条件（只有 kb_write_note / kb_mkdir 生效）。
	assert.match(index, /exec\?\.name === 'kb_write_note' \|\| exec\?\.name === 'kb_mkdir'/);
	assert.ok(!/grantAllows\(state\.grant,[\s\S]{0,80}render_diagram/.test(index));
	const prompt = buildChildPrompt({ vaultId: 'v', files: [], batch: 1, remaining: 0 });
	assert.match(prompt, /优雅降级/);
	assert.match(prompt, /7 要素可视化学习文档规范/);
	assert.match(prompt, /render_diagram \/ image_generate \/ vssaros_images_generate/);
});
