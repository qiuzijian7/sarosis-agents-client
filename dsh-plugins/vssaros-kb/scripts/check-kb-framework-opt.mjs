/*
 * ★ 2026-12-25（P1 验收）：知识库框架优化 **P0+P1 综合轻量守卫**。
 *
 * 为什么要有它：P0（统一 raw 落点 / 写网关 / 入库队列 / 同源资产）与 P1（四层目录 /
 * 四级合规 / 有向框架图 / 7 要素学习文档）跨两个插件、十几个模块 ⇒ 单测各管一段，
 * 需要一条**综合**守卫把「清单登记、目录红线、合规红线、能力接线、既有守卫不丢」一次钉住。
 *
 * 纪律：① 只读（不写任何源码/数据）；② 不启动 Host、不触网；
 *      ③ 反向突变自证（把坏样本喂给同一判据，必须被抓到）；④ 绝不破坏既有守卫。
 *
 * 跑法：node dsh-plugins/vssaros-kb/scripts/check-kb-framework-opt.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const KB = dirname(HERE);
const WCI = join(KB, '..', 'vssaros-web-content-import');
const REPO = join(KB, '..', '..');
const read = (p) => readFileSync(p, 'utf8');
const js = (rel, base = KB) => read(join(base, rel));

let pass = 0;
const failed = [];
const check = (name, ok, detail = '') => {
	if (ok) { pass++; console.log(`PASS  ${name}${detail ? `  — ${detail}` : ''}`); }
	else { failed.push(name); console.log(`FAIL  ${name}${detail ? `  — ${detail}` : ''}`); }
};

// ── ① files 白名单登记（漏一个 ⇒ 已装副本缺件 ⇒ 插件加载失败 / 白屏）──────────
const kbPkg = JSON.parse(read(join(KB, 'package.json')));
const wciPkg = JSON.parse(read(join(WCI, 'package.json')));
const KB_MODULES = [
	'lib/core/kb.js', 'lib/core/kbFrameworkGraph.js', 'lib/core/kbStudyDoc.js',
	'lib/core/kbEnrich.js', 'lib/core/kbGraphData.js', 'lib/core/kbFrontmatter.js',
	'lib/core/kbAssetGateway.js', 'lib/core/kbWriteGateway.js', 'lib/core/kbIngestQueue.js',
];
const WCI_MODULES = ['lib/core/compliance.js', 'lib/core/keyframes.js', 'lib/core/routes.js', 'lib/index.js'];
check('P0+P1 模块都在 vssaros-kb 的 files 白名单里', KB_MODULES.every(f => kbPkg.files.includes(f) && existsSync(join(KB, f))));
check('P1-2 模块都在 vssaros-web-content-import 的 files 白名单里', WCI_MODULES.every(f => wciPkg.files.includes(f) && existsSync(join(WCI, f))));

// ── ② 四层目录与 legacy 禁写（评审 §5.1 / §6.3 G1-4）────────────────────────
const { LAYER_DIRS, classifyVaultLayer, assertWritableLayer } = await import(new URL('../lib/core/kb.js', import.meta.url).href);
check('四层目录常量齐备且指向唯一真源', LAYER_DIRS.L0 === '数据源/raw' && LAYER_DIRS.L1 === '知识库列表'
	&& LAYER_DIRS.L2 === '.kb/framework' && LAYER_DIRS.L3 === '知识库列表/study-docs'
	&& LAYER_DIRS.L2_MOC === '知识库列表/知识体系.md' && LAYER_DIRS.L1_WIKI === '知识库列表/wiki');
check('classifyVaultLayer：wiki/<topic>/会话交付 兼容 L1，框架/MOC 归 L2，study-docs 归 L3',
	['知识库列表/wiki/a.md', '知识库列表/概念/a.md', '知识库列表/会话交付/a.md'].every(p => classifyVaultLayer(p).layer === 'L1')
	&& classifyVaultLayer('.kb/framework/framework-graph.json').layer === 'L2'
	&& classifyVaultLayer('知识库列表/知识体系.md').layer === 'L2'
	&& classifyVaultLayer('知识库列表/study-docs/a.md').layer === 'L3');
check('★ legacy 库/笔记 只读兼容且新写入一律被拒', ['库/raw/a.md', '笔记/a.md'].every(p => classifyVaultLayer(p).legacy
	&& !classifyVaultLayer(p).writable && !assertWritableLayer(p).ok));
check('★ 反向突变：把新写入落点换成 legacy 会被 assertWritableLayer 抓到',
	!assertWritableLayer('库/raw/new.md').ok && assertWritableLayer('数据源/raw/new.md').ok);

// ── ③ P1-2 合规红线（评审 §5.3 / §6.3 G1-3）─────────────────────────────────
const comp = await import(new URL('../../vssaros-web-content-import/lib/core/compliance.js', import.meta.url).href);
const kf = await import(new URL('../../vssaros-web-content-import/lib/core/keyframes.js', import.meta.url).href);
const compSrc = js('lib/core/compliance.js', WCI);
const kfSrc = js('lib/core/keyframes.js', WCI);
const wciIndex = js('lib/index.js', WCI);
// ⚠ 排除「禁止词表」自身的声明、注释里的说明文字、以及"声明没有做"的审计布尔位
//   （它们当然含有那些词，是判据/声明而不是实现）。
const compImpl = compSrc
	.replace(/export const COMPLIANCE_FORBIDDEN = Object\.freeze\(\[[\s\S]*?\]\);/, '')
	.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '')
	.split('\n').filter(line => !/_(?:spoofing|automation|exported)\s*:/.test(line)).join('\n');
check('★ 合规源码里没有绕过验证码 / 伪造指纹 / 规避风控的实现',
	comp.assertComplianceGuard(compImpl).length === 0 && comp.assertComplianceGuard(kfSrc).length === 0
	&& comp.assertComplianceGuard(wciIndex).length === 0);
check('★ 反向突变：同一判据能抓到 solve_captcha / spoof_fingerprint',
	comp.assertComplianceGuard('solve_captcha').length > 0 && comp.assertComplianceGuard('spoof_fingerprint').length > 0);
check('L1–L4 四级齐备：白名单预检 / 显式授权 / 结构化降级 / 半自动 raw 信封',
	comp.precheckL1('https://xhslink.com/a?utm_source=x').platform === 'xiaohongshu'
	&& !comp.precheckL1('https://xiaohongshu.com.evil.example/a').ok
	&& !comp.createSessionRelay({}).ok
	&& comp.createSessionRelay({ consent: true }).audit.auth_mode === 'user_session_relay'
	&& comp.degradeToL4({ reason: 'captcha' }).complianceLevel === 'L4'
	&& comp.planManualRaw({ text: '人工正文' }).envelope.source_type === 'manual_raw'
	&& comp.planManualRaw({ text: '人工正文' }).rel.startsWith('数据源/raw/'));
check('★ 抓取成功率与合规降级率分离（降级不混入成功）',
	(() => { const s = comp.complianceStats([{ status: 'ok' }, { status: 'blocked', complianceLevel: 'L4', degraded: {} }]); return s.fetchSuccessRate === 50 && s.complianceDegradationRate === 50; })());
check('L3 关键帧配额 + ASR 时间戳对齐 + raw manifest 接线',
	(() => {
		const args = kf.buildFfmpegKeyframeArgs('v.mp4', 'f.jpg', { maxFrames: 99999, width: 99999 });
		const frames = kf.buildKeyframeRefs(kf.parseSceneTimestamps('n: 0 pts_time:3.2'));
		const timeline = kf.alignTimeline({ keyframes: frames, asrSegments: kf.parseAsrSegments('[00:00:02.000 --> 00:00:07.000] 文本') });
		return args[args.indexOf('-frames:v') + 1] === '200' && frames.length === 1 && timeline[0].asrText === '文本'
			&& kf.buildRawManifest({ complianceLevel: 'L3', authMode: 'user_session_relay', timeline }).level === 'L3';
	})());
check('wci 入口接了 L1 预检 / L4 降级 / manualRaw 半自动落盘',
	['precheckL1', 'degradeToL4', 'planManualRaw', 'complianceStats', 'buildL3Artifacts'].every(k => wciIndex.includes(k)));

// ── ④ P1-3 有向框架图与增量双链（评审 §5.4 / §6.3 G1-4、G1-5）───────────────
const fg = await import(new URL('../lib/core/kbFrameworkGraph.js', import.meta.url).href);
const en = await import(new URL('../lib/core/kbEnrich.js', import.meta.url).href);
const gd = await import(new URL('../lib/core/kbGraphData.js', import.meta.url).href);
const notes = [
	{ rel: '知识库列表/a.md', content: '---\nconcept_id: concept-a\n---\n正文' },
	{ rel: '知识库列表/b.md', content: '---\nconcept_id: concept-b\nprerequisites:\n  - concept-a\nupstream:\n  - concept-a\n---\n正文 [[A]]' },
];
const graph = fg.buildFrameworkGraph(notes);
check('framework-graph.json：schema / nodes / typed edges / taxonomy / 校验通过',
	graph.schema === fg.FRAMEWORK_SCHEMA_VERSION && graph.nodes.length === 2
	&& graph.edges.every(e => e.type && e.source && e.target && e.evidence && Number.isFinite(e.confidence) && e.status)
	&& fg.validateGraph(graph).length === 0 && fg.GRAPH_FILE === '.kb/framework/framework-graph.json');
check('★ prerequisite 环检测 / 拓扑路径 / 反向边一致性 / 审核队列',
	fg.detectCycles(graph).length === 0 && fg.computePrerequisitePath(graph, 'concept-b').prerequisites.includes('concept-a')
	&& fg.reconcileInverseEdges(graph).added.every(e => e.status === 'proposed')
	&& fg.createReviewQueue(graph).items.every(i => i.status === 'proposed')
	&& fg.renderMoc(graph, { existing: '<!-- kb:user-begin -->\n手写\n<!-- kb:user-end -->' }).includes('手写'));
check('★ 反向突变：注入 prerequisite 环 ⇒ detectCycles 命中、学习路径拒绝',
	(() => { const g = { ...graph, edges: [...graph.edges, { type: 'prerequisite', source: 'concept-a', target: 'concept-b', evidence: 'x', confidence: 0.9, status: 'approved' }] }; return fg.detectCycles(g).length > 0 && !fg.computePrerequisitePath(g, 'concept-b').ok; })());
check('kbGraphData 有向类型边层 + kbEnrich 增量双向反链/分页回填',
	gd.buildDirectedEdgeLayer(notes).directedEdges.some(e => e.type === 'prerequisite')
	&& en.planBidirectionalBacklinks(notes, [notes[1].rel]).changed.length > 0
	&& en.planBacklinkBackfill(notes, { cursor: 0, pageSize: 1 }).nextCursor === 1);
check('buildChildPrompt 预注入框架上下文（taxonomy / 候选 / 邻接 / 门禁状态）',
	(() => {
		const idx = js('lib/index.js');
		const ctx = fg.frameworkPromptContext(graph, { titles: ['B'], gating: { status: 'unknown' } });
		return idx.includes('loadBuildFrameworkContext') && idx.includes('frameworkPromptContext')
			&& ctx.text.includes('来源门禁状态') && ctx.adjacency.length > 0;
	})());

// ── ⑤ P1-4 7 要素学习文档与工具白名单（评审 §5.5 / §6.3 G1-6）────────────────
const sd = await import(new URL('../lib/core/kbStudyDoc.js', import.meta.url).href);
const idx = js('lib/index.js');
const doc = sd.renderStudyDoc({ conceptId: 'concept-b', graph, rawRefs: ['数据源/raw/a.md'], wikiRefs: ['B'] });
check('7 要素模板渲染 + 机器校验通过（≥2 类视觉素材、来源追溯非空）',
	sd.STUDY_SECTIONS.length === 7 && sd.validateStudyDoc(doc).ok && sd.validateStudyDoc(doc).visualKinds.length >= 2
	&& sd.validateStudyDoc(doc).sourceCount > 0);
check('★ 反向突变：删掉任一要素标记 ⇒ validateStudyDoc 报红',
	sd.validateStudyDoc(doc.replace(sd.STUDY_SECTIONS[5].marker, '')).missing.includes(6));
check('KB_BUILD_CHILD_TOOLS 含 render_diagram / image_generate / vssaros_images_generate 且可降级',
	['render_diagram', 'image_generate', 'vssaros_images_generate'].every(t => idx.includes(`'${t}'`))
	&& idx.includes('KB_BUILD_TOOL_FALLBACKS') && idx.includes('优雅降级'));
check('★ 审批门禁与 kbBatchGrant 不变式未被新工具破坏',
	idx.includes("ctx.on('tools/pre-execute'") && idx.includes('grantAllows(state.grant')
	&& idx.includes("exec?.name === 'kb_write_note' || exec?.name === 'kb_mkdir'"));

// ── ⑥ 既有守卫不丢（VSA-12 / P0 守卫）───────────────────────────────────────
const all = js('scripts/check-all.mjs');
check('check-all.mjs 完整保留 check-kb-theme-follow.mjs 等既有守卫，并接入本守卫',
	all.includes('check-kb-theme-follow.mjs') && all.includes('check-kb-write-guards.mjs')
	&& all.includes('check-kb-framework-opt.mjs'));
check('P0 统一入库信封 / 写网关 / 资产网关仍登记且可达',
	['lib/core/kbIngestQueue.js', 'lib/core/kbWriteGateway.js', 'lib/core/kbAssetGateway.js'].every(f => existsSync(join(KB, f)))
	&& JSON.parse(read(join(REPO, 'dsh-plugins/persistence.json'))) !== null);

// ── ⑦ R1 整改闭环（B-1/B-2/H-1/H-2/H-3/H-4/M-2/M-3）────────────────────────
//   纪律：断言既看真实源码接线（静态），也用**纯函数/注入写函数**跑一遍（运行期）；
//   关键判据都喂坏样本做反向突变自证，防止把守卫写成永远通过的摆设。
const ag = await import(new URL('../lib/core/kbAssetGateway.js', import.meta.url).href);
const gw = await import(new URL('../lib/core/kbWriteGateway.js', import.meta.url).href);
const rc = await import(new URL('../lib/core/kbRootConfig.js', import.meta.url).href);
const md = await import(new URL('../lib/md/render.js', import.meta.url).href);
const queueSrc = js('lib/core/kbIngestQueue.js');
const archiveWriterSrc = js('lib/core/kbSessionArchiveWriter.js');
const writerGatewaySrc = js('lib/core/kbWriteGateway.js');
const frameworkSrc = js('lib/core/kbFrameworkGraph.js');

// B-1：L3 产物不再因漏 await 全丢，也不再把正常 L2 误标成 L3。
check('★ R1 B-1：index.js 调用 buildL3Artifacts 必须 await',
	/const l3 = await buildL3Artifacts\(/.test(wciIndex) && !/const l3 = buildL3Artifacts\(/.test(wciIndex));
check('★ R1 B-1 反向突变：去掉 await 会被同一判据抓到', (() => {
	const broken = wciIndex.replace('const l3 = await buildL3Artifacts(', 'const l3 = buildL3Artifacts(');
	return /const l3 = buildL3Artifacts\(/.test(broken) && !/const l3 = await buildL3Artifacts\(/.test(broken);
})());

// B-2：单根 / 外挂库 / roots[1+] 命中四类场景的 vault 解析与 extraRoots。
check('★ R1 B-2：/api/asset 使用 resolveAssetRoots，单根/外挂/roots[1+] 都命中且 extraRoots 收齐其余根', (() => {
	const roots = ['X:/kb/root-a', 'X:/kb/ext-f0e1fcee', 'X:/kb/root-c'];
	const ext = ag.resolveAssetRoots('ext-f0e1fcee', roots);
	const first = ag.resolveAssetRoots(rc.rootVaultIdOf(roots[0]), roots);
	const last = ag.resolveAssetRoots(rc.rootVaultIdOf(roots[2]), roots);
	return idx.includes('resolveAssetRoots(vaultId, roots)')
		&& ext.matched && ext.vaultDir === roots[1] && ext.extraRoots.length === 2
		&& first.matched && first.vaultDir === roots[0] && first.extraRoots.length === 2
		&& last.matched && last.vaultDir === roots[2] && last.extraRoots.includes(roots[0])
		&& ag.resolveAssetRoots('unknown', roots).matched === false;
})());

// H-1：四处修复 + 三类围栏绕过拒绝实测（纯字符串围栏，不落盘）。
check('★ R1 H-1：大小写不敏感最长根 / 相对 root 前缀围栏 / 锁内 expectedMtime / 断链修复走 writeDocGuarded',
	idx.includes('longestRootCaseInsensitive') && !/p\.startsWith\(r\.endsWith\(sep\)/.test(idx)
	&& writerGatewaySrc.includes('const READONLY_SECTIONS')
	&& writerGatewaySrc.includes('await fenceWritePath(uri, roots)')
	&& /lock\.run\(fenced\.abs, async \(\) => \{[\s\S]{0,400}?expectedMtime/.test(writerGatewaySrc)
	&& /断链修复[\s\S]{0,400}?writeDocGuarded/.test(idx));
check('★ R1 H-1 实测：L0/legacy/祖先目录里的「知识库列表」路径一律 403，笔记区放行', await (async () => {
	const root = 'X:/nonexistent-vssaros-guard-root';
	const verdicts = await Promise.all(['数据源/raw/知识库列表/x.md', '库/知识库列表/x.md', '笔记/知识库列表/x.md']
		.map(rel => gw.fenceWritePath(`${root}/${rel}`, [root])));
	return verdicts.every(v => !v.ok && v.status === 403)
		&& (await gw.fenceWritePath(`${root}/知识库列表/x.md`, [root])).ok === true;
})());

// H-2：同回合多交付物不再静默丢弃，状态机不把「已收到」误报为「已蒸馏」。
check('★ R1 H-2：source_id 拼入 item.key，processJob 只到 raw_stored',
	/itemKey/.test(archiveWriterSrc) && /sessionId[\s\S]{0,200}?turn[\s\S]{0,200}?itemKey/.test(archiveWriterSrc)
	&& queueSrc.includes("job.status = result.status && INGEST_STATUSES.includes(result.status) ? result.status : 'raw_stored';")
	&& !/job\.status = 'study_ready'/.test(queueSrc));
check('★ R1 H-2 反向突变：把状态改回 study_ready / 去掉 itemKey 都会被抓到', (() => {
	const badQueue = queueSrc.replace(
		/job\.status = result\.status && INGEST_STATUSES\.includes\(result\.status\) \? result\.status : 'raw_stored';/,
		"job.status = 'study_ready';",
	);
	const badWriter = archiveWriterSrc.replace(':${itemKey}', '');
	return /job\.status = 'study_ready'/.test(badQueue)
		&& !badWriter.includes(':${itemKey}')
		&& !/job\.status = 'study_ready'/.test(queueSrc) && archiveWriterSrc.includes(':${itemKey}');
})());

// H-3：targetRels 增量、逆关系真源、并集语义（运行期判据）。
check('★ R1 H-3：targetRels 有界增量 / 逆关系以 INVERSE_RELATION 为真源 / backlinks 求并集', (() => {
	const many = Array.from({ length: 10 }, (_, i) => ({
		rel: `知识库列表/N${i}.md`,
		content: `---\nconcept_id: concept-n${i}\nbacklinks:\n  - concept-old\n---\n\n正文 [[N${(i + 1) % 10}]]`,
	}));
	const one = en.planBidirectionalBacklinks(many, [many[0].rel]);
	const all = en.planBidirectionalBacklinks(many, many.map(n => n.rel));
	const backfilled = en.planBacklinkBackfill(many, { cursor: 0, pageSize: 2 });
	return one.changed.length > 0 && one.changed.length < many.length
		&& all.changed.length > one.changed.length
		&& backfilled.changed.length < many.length
		&& en.BACKLINK_INVERSE_TYPE.upstream === fg.INVERSE_RELATION.upstream
		&& en.BACKLINK_INVERSE_TYPE.downstream === fg.INVERSE_RELATION.downstream
		&& one.changed.some(c => c.content.includes('concept-old') && c.content.includes('backlinks:'));
})());
check('★ R1 H-3 反向突变：逆关系分叉 / 并集退化成覆盖都会被判据抓到', (() => {
	const criterion = (map, content) => map.upstream === fg.INVERSE_RELATION.upstream
		&& map.downstream === fg.INVERSE_RELATION.downstream
		&& content.includes('concept-old') && content.includes('concept-b');
	const existing = '---\nconcept_id: concept-a\nbacklinks:\n  - concept-old\n---\n\n正文';
	const other = '---\nconcept_id: concept-b\n---\n\n正文 [[A]]';
	const good = en.planBidirectionalBacklinks([
		{ rel: '知识库列表/A.md', content: existing }, { rel: '知识库列表/B.md', content: other },
	], ['知识库列表/B.md']).changed.find(c => c.rel === '知识库列表/A.md')?.content ?? '';
	const badMap = { ...en.BACKLINK_INVERSE_TYPE, upstream: 'upstream' };
	const overwritten = '---\nconcept_id: concept-a\nbacklinks:\n  - concept-b\n---\n\n正文';
	return criterion(en.BACKLINK_INVERSE_TYPE, good)
		&& !criterion(badMap, good) && !criterion(en.BACKLINK_INVERSE_TYPE, overwritten);
})());

// H-4：approved 过滤、§6 渲染策略一致、图片子目录保留（运行期判据）。
check('★ R1 H-4：§3/§5/§7 只认 approved、§6 不再产出 &lt;details&gt;、assets/<slug>/1-img.png 保留', (() => {
	const mixed = {
		...graph,
		edges: [
			{ type: 'prerequisite', source: 'concept-b', target: 'concept-a', evidence: 'x', confidence: 0.9, status: 'approved' },
			{ type: 'compares', source: 'concept-b', target: 'concept-z', evidence: 'x', confidence: 0.9, status: 'rejected' },
			{ type: 'downstream', source: 'concept-a', target: 'concept-b', evidence: 'x', confidence: 0.9, status: 'proposed' },
		],
	};
	const study = sd.renderStudyDoc({
		conceptId: 'concept-b', graph: mixed, rawRefs: ['数据源/raw/a.md'],
		images: [{ label: '帧图', ref: 'assets/my-slug/1-img.png' }],
	});
	const s3 = study.slice(study.indexOf(sd.STUDY_SECTIONS[2].marker), study.indexOf(sd.STUDY_SECTIONS[3].marker));
	const s5 = study.slice(study.indexOf(sd.STUDY_SECTIONS[4].marker), study.indexOf(sd.STUDY_SECTIONS[5].marker));
	const s7 = study.slice(study.indexOf(sd.STUDY_SECTIONS[6].marker));
	return !s3.includes('concept-z') && !s5.includes('concept-z')
		&& s7.includes('（暂无 approved downstream）')
		&& !study.includes('&lt;details&gt;') && !/<details[\s>]/i.test(study)
		&& !md.renderMarkdownHtml(study).html.includes('&lt;details&gt;')
		&& study.includes('(assets/my-slug/1-img.png)')
		&& sd.validateStudyDoc(study).ok;
})());
check('★ R1 H-4 反向突变：§6 塞回裸 <details> 会被 validateStudyDoc 判红',
	(() => {
		const broken = doc.replace(/^>\s*\[!question\][^\n]*/m, '<details><summary>题</summary>');
		return !sd.validateStudyDoc(broken).ok && md.renderMarkdownHtml(broken).html.includes('&lt;details&gt;');
	})());

// M-2：rejected 边不阻塞 / persist 落盘 MOC 且检查全部写结果（注入写函数，零 I/O）。
check('★ R1 M-2：rejected 边不进环检测/拓扑/学习路径，persistFrameworkGraph 落 MOC 且失败一律 ok:false', await (async () => {
	const g = fg.buildFrameworkGraph(notes);
	const rejected = { ...g, edges: [...g.edges, { type: 'prerequisite', source: 'concept-a', target: 'concept-b', evidence: 'x', confidence: 0.9, status: 'rejected' }] };
	const seen = [];
	const ok = await fg.persistFrameworkGraph({ vaultDir: 'X:/v', graph: g, writeAtomic: async (file, text) => { seen.push([file, text]); return { ok: true }; } });
	const bad = await fg.persistFrameworkGraph({ vaultDir: 'X:/v', graph: g, writeAtomic: async () => ({ ok: false, error: '模拟失败' }) });
	return fg.detectCycles(rejected).length === 0 && fg.topologicalOrder(rejected).ok
		&& fg.computePrerequisitePath(rejected, 'concept-b').ok
		&& frameworkSrc.includes('writes.moc = await writeMocFile(')
		&& ok.ok === true && ok.writes.graph.ok && ok.writes.reviewQueue.ok && ok.writes.moc.ok
		&& seen.some(([f]) => f.endsWith('/知识库列表/知识体系.md'))
		&& bad.ok === false && bad.writes.moc.ok === false && bad.errors.length === 3 && !!bad.error;
})());

// M-3：两插件运行期接线（静态判据 + 反向突变自证）。
check('★ R1 M-3：kb/lib/index.js 接了 6 个 P1 核心模块，refreshDerived 末尾刷新框架派生视图',
	['buildFrameworkGraph(', 'persistFrameworkGraph(', 'planBidirectionalBacklinks(', 'buildDirectedEdgeLayer(', 'renderStudyDoc(', 'applyBacklinkChanges(']
		.every(k => idx.includes(k))
	&& idx.includes('refreshFrameworkDerived') && /framework = await refreshFrameworkDerived\(/.test(idx)
	&& idx.includes('directedEdges') && idx.includes('/api/framework') && idx.includes('/api/study-doc'));
check('★ R1 M-3：wci/lib/index.js 的 L3 关键帧链路接了 buildFfmpegKeyframeArgs',
	wciIndex.includes('buildFfmpegKeyframeArgs(') && wciIndex.includes('parseSceneTimestamps(')
	&& /const ffmpegArgs = buildFfmpegKeyframeArgs\(/.test(wciIndex));
check('★ R1 M-3 反向突变：抽掉任一运行期接线点会被同一判据抓到', (() => {
	const broken = idx.replace('framework = await refreshFrameworkDerived(', 'framework = undefined; // ');
	const brokenWci = wciIndex.replace('const ffmpegArgs = buildFfmpegKeyframeArgs(', 'const ffmpegArgs = null; // ');
	return !/framework = await refreshFrameworkDerived\(/.test(broken)
		&& !/const ffmpegArgs = buildFfmpegKeyframeArgs\(/.test(brokenWci)
		&& /framework = await refreshFrameworkDerived\(/.test(idx)
		&& /const ffmpegArgs = buildFfmpegKeyframeArgs\(/.test(wciIndex);
})());

console.log(`\n${pass}/${pass + failed.length} passed` + (failed.length ? `  ✗ ${failed.length} 条红` : '  ✓'));
if (failed.length) { console.error('失败：' + failed.join(' / ')); process.exit(1); }
