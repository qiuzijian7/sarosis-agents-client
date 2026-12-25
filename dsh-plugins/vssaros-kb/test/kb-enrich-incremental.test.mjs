// @vssaros/dsh-kb — R1 整改 H-3：增量双向反链的分页边界 / 逆关系映射 / 并集语义回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-enrich-incremental.test.mjs
//
// 背景（评审 H-3）：旧版 `planBidirectionalBacklinks` / `planBacklinkBackfill` 忽略 `targetRels`，
// worklist 从全库播种 + 全库双层 wikilink 扫描 + allowed 收全库命中 ⇒ 分页第一页即返回全库 O(N²) 改写；
// `BACKLINK_INVERSE_TYPE` 与唯一真源分叉且闭包二次回推，给原笔记凭空写出 `upstream`；
// `withBacklinks` 覆盖而非求并集，会丢掉已有引用。
import assert from 'node:assert/strict';
import test from 'node:test';

import {
	BACKLINK_INVERSE_TYPE, BACKLINKS_BEGIN, planBacklinkBackfill, planBidirectionalBacklinks,
} from '../lib/core/kbEnrich.js';
import { INVERSE_RELATION } from '../lib/core/kbFrameworkGraph.js';
import { parseRelationFields } from '../lib/core/kbFrontmatter.js';

const note = (rel, fields = {}, body = '') => ({
	rel,
	content: [
		'---',
		...Object.entries(fields).flatMap(([k, v]) => Array.isArray(v) ? [`${k}:`, ...v.map(x => `  - ${x}`)] : [`${k}: ${v}`]),
		'---', '', body,
	].join('\n'),
});
const contentOf = (plan, rel) => plan.changed.find(c => c.rel === rel)?.content;

const MANY = Array.from({ length: 12 }, (_, i) => note(
	`知识库列表/概念/N${i}.md`,
	{ concept_id: `concept-n${i}` },
	`正文提到 [[N${(i + 1) % 12}]]`,
));

test('★ H-3① targetRels 过滤：单目标只改本批目标与一跳匹配笔记，不再全库改写', () => {
	const target = MANY[0].rel;
	const plan = planBidirectionalBacklinks(MANY, [target]);
	assert.ok(plan.changed.length > 0, '至少要有一次增量维护');
	assert.ok(plan.changed.length < MANY.length, `不该全库改写（实际 ${plan.changed.length}/${MANY.length}）`);
	assert.ok(plan.changed.every(c => c.rel === target || c.rel === MANY[1].rel || c.rel === MANY[11].rel));
	assert.equal(plan.pairs.length > 0, true);
	// 空目标 ⇒ 零变更（旧版会照样全库改写）。
	assert.equal(planBidirectionalBacklinks(MANY, []).changed.length, 0);
	// 反向突变自证：把"全部笔记"都当目标 ⇒ 变更面明显大于单目标增量。
	const full = planBidirectionalBacklinks(MANY, MANY.map(n => n.rel));
	assert.ok(full.changed.length > plan.changed.length, '判据必须能区分增量与全库');
});

test('★ H-3① planBacklinkBackfill 按分页片段传增量目标，第一页不是全库变更', () => {
	const page1 = planBacklinkBackfill(MANY, { cursor: 0, pageSize: 2 });
	assert.equal(page1.scanned, 2);
	assert.equal(page1.nextCursor, 2);
	assert.equal(page1.done, false);
	assert.ok(page1.changed.length < MANY.length, `第一页不该返回全库变更（实际 ${page1.changed.length}/${MANY.length}）`);
	const page2 = planBacklinkBackfill(MANY, { cursor: page1.nextCursor, pageSize: 2 });
	assert.equal(page2.cursor, 2);
	assert.equal(page2.nextCursor, 4);
	const last = planBacklinkBackfill(MANY, { cursor: 10, pageSize: 5 });
	assert.equal(last.done, true);
	assert.equal(last.scanned, 2);
});

test('★ H-3② 逆关系映射以 INVERSE_RELATION 为真源，且不给原笔记凭空写 upstream', () => {
	assert.equal(BACKLINK_INVERSE_TYPE.upstream, INVERSE_RELATION.upstream);
	assert.equal(BACKLINK_INVERSE_TYPE.downstream, INVERSE_RELATION.downstream);
	assert.equal(BACKLINK_INVERSE_TYPE.prerequisite, 'downstream');
	const a = note('知识库列表/概念/A.md', { concept_id: 'concept-a' }, '正文 A');
	const b = note('知识库列表/概念/B.md', { concept_id: 'concept-b', prerequisites: ['concept-a'] }, '正文里提到 [[A]]');
	const plan = planBidirectionalBacklinks([a, b], [b.rel]);
	const afterB = contentOf(plan, b.rel) ?? b.content;
	const afterA = contentOf(plan, a.rel) ?? a.content;
	// 原笔记（目标）不该被闭包回推补出 upstream / 新的 prerequisite 字段。
	assert.deepEqual(parseRelationFields(afterB).upstream, []);
	assert.deepEqual(parseRelationFields(afterB).prerequisite, ['concept-a']);
	// 前置笔记拿到确定性反向边 downstream，不拿到 upstream。
	assert.deepEqual(parseRelationFields(afterA).downstream, ['concept-b']);
	assert.deepEqual(parseRelationFields(afterA).upstream, []);
	assert.ok(afterA.includes(BACKLINKS_BEGIN));
});

test('★ H-3③ withBacklinks 求并集：已有 backlinks 不被新引用覆盖', () => {
	const a = note('知识库列表/概念/A.md', { concept_id: 'concept-a', backlinks: ['concept-old'] }, '正文 A');
	const b = note('知识库列表/概念/B.md', { concept_id: 'concept-b' }, '正文里提到 [[A]]');
	const plan = planBidirectionalBacklinks([a, b], [b.rel]);
	const afterA = contentOf(plan, a.rel) ?? a.content;
	assert.match(afterA, /backlinks:/);
	assert.ok(afterA.includes('concept-old'), '已有引用被覆盖');
	assert.ok(afterA.includes('concept-b'), '新引用没并进来');
	const afterB = contentOf(plan, b.rel) ?? b.content;
	assert.ok(afterB.includes('concept-a'));
	// 幂等：并集结果再跑一次不得重复追加 / 不得重写。
	const next = [a, b].map(n => ({ rel: n.rel, content: contentOf(plan, n.rel) ?? n.content }));
	assert.equal(planBidirectionalBacklinks(next, [b.rel]).changed.length, 0);
});
