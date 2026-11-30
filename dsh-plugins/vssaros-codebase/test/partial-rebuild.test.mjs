// 方案 1 + 2a 端到端对拍测试：
//   · 局部构图（partialRebuild）在改函数体 / 改调用 / 改行号 / 改 import / 多文件并发改时，
//     产出的 `graph`（含所有 node.id、edge.id、inDegree/outDegree、fileHashes）与从零全量构图**逐字节相等**；
//   · 增删顶层符号或增删文件时，自动回退全量构图，同样与从零全量**逐字节相等**；
//   · 长驻 Worker 跨轮次命中 `hotIndexMemory`、暂缓写 `index-cache.json`，且 `disposeShadowIndexWorker` 会把暂缓缓存刷盘。
// 跑法：node dsh-plugins/vssaros-codebase/test/partial-rebuild.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib');
const { buildImportGraph, encodeGraph, decodeGraph, selfCheck } = await import(pathToFileURL(path.join(LIB, 'indexer.js')).href);
const {
	runShadowIndexInWorker,
	disposeShadowIndexWorker,
	INDEX_CACHE_DEFER_MAX_RUNS,
} = await import(pathToFileURL(path.join(LIB, 'indexService.js')).href);
const { CACHE_FILE } = await import(pathToFileURL(path.join(LIB, 'shadow.js')).href);

let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
	ok ? pass++ : fail++;
	console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail !== undefined ? '  — ' + String(detail).slice(0, 160) : ''));
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 轻量确定性抽取器（覆盖 symbols / calls / usages / inherits / unsupported / error）
function fakeExtract({ relPath, text }) {
	if (relPath.endsWith('.unsupported')) { return { unsupported: true }; }
	if (text.includes('// PARSE_ERROR')) { return { error: 'syntax-error' }; }
	const symbols = [];
	const calls = [];
	const usages = [];
	const inherits = [];
	const lines = text.split('\n');
	let currentOwner = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fnMatch = /^export\s+function\s+([A-Za-z_]\w*)/.exec(line);
		if (fnMatch) {
			currentOwner = fnMatch[1];
			symbols.push({ name: fnMatch[1], label: 'function', line: i + 1, endLine: i + 3 });
			continue;
		}
		const clsMatch = /^export\s+class\s+([A-Za-z_]\w*)(?:\s+extends\s+([A-Za-z_]\w*))?(?:\s+implements\s+([A-Za-z_]\w*))?/.exec(line);
		if (clsMatch) {
			currentOwner = clsMatch[1];
			symbols.push({ name: clsMatch[1], label: 'class', line: i + 1, endLine: i + 4 });
			if (clsMatch[2]) { inherits.push({ owner: currentOwner, name: clsMatch[2], type: 'INHERITS' }); }
			if (clsMatch[3]) { inherits.push({ owner: currentOwner, name: clsMatch[3], type: 'IMPLEMENTS' }); }
			continue;
		}
		const varMatch = /^export\s+const\s+([A-Za-z_]\w*)/.exec(line);
		if (varMatch) {
			currentOwner = varMatch[1];
			symbols.push({ name: varMatch[1], label: 'variable', line: i + 1, endLine: i + 1 });
			continue;
		}
		for (const m of line.matchAll(/CALL\(([A-Za-z_]\w*),\s*(\d+)\)/g)) {
			calls.push({ owner: currentOwner ?? '__missing__', name: m[1], loopDepth: Number(m[2]) });
		}
		for (const m of line.matchAll(/USE\(([A-Za-z_]\w*),\s*(read|write)\)/g)) {
			usages.push({ owner: currentOwner ?? '__missing__', name: m[1], access: m[2] });
		}
	}
	return { symbols, calls, usages, inherits };
}

function compareStats(a, b) {
	const keys = [
		'files', 'imports', 'external', 'unresolved', 'symbolNodes', 'containsEdges',
		'importSymbolEdges', 'importSymbolsMissing', 'callEdges', 'usageEdges', 'inheritEdges',
		'unmatchedCalls', 'unmatchedUsages', 'unmatchedInherits', 'extractErrors', 'skippedUnsupported',
	];
	for (const k of keys) {
		if (a[k] !== b[k]) { return `stats.${k}: inc=${a[k]} vs full=${b[k]}`; }
	}
	return null;
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-partial-ws-'));
const write = (rel, text) => {
	const f = path.join(ws, rel);
	fs.mkdirSync(path.dirname(f), { recursive: true });
	fs.writeFileSync(f, text);
};

const N = 80;
for (let i = 0; i < N; i++) {
	const next = (i + 1) % N;
	const next2 = (i + 7) % N;
	write(`src/m${i % 5}/f${i}.ts`, [
		`import { fn${next}, val${next} } from '../m${next % 5}/f${next}';`,
		`import { missingSym } from '../m${next2 % 5}/f${next2}';`,
		`import 'node:fs';`,
		`export class Base${i} {}`,
		`export const val${i} = ${i};`,
		`export function fn${i}() {`,
		`  CALL(fn${next}, 0); CALL(fn${next}, 1); CALL(nonExistentFn, 0);`,
		`  USE(val${next}, read); USE(Base${next2}, read); USE(nonExistentVar, write);`,
		`  return ${i};`,
		`}`,
	].join('\n'));
}

const buildOpts = extra => ({ root: ws, maxFiles: 5000, project: 'p', extract: fakeExtract, parser: 'treesitter', ...extra });

// ① 基线全量构图
let prev = await buildImportGraph(buildOpts());
check('首轮全量构图完成', prev.graph.nodes.length === N * 4 && prev.stats.partialRebuild !== true, `nodes=${prev.graph.nodes.length} edges=${prev.graph.edges.length}`);

// ② 改单个文件的函数体（增删 CALL/USE、改 import、整体下移 5 行改行号，但顶层符号签名不变）
await sleep(25);
write('src/m3/f3.ts', [
	`// 顶部加 3 行注释，让所有符号行号偏移`,
	`// line 2`,
	`// line 3`,
	`import { fn12, val12 } from '../m2/f12';`,
	`import './not-found-relative';`,
	`export class Base3 extends Base12 {}`,
	`export const val3 = 333;`,
	`export function fn3() {`,
	`  CALL(fn12, 2); CALL(fn0, 0); CALL(fn19, 1);`,
	`  USE(val12, write);`,
	`  return 333;`,
	`}`,
].join('\n'));
const inc1 = await buildImportGraph(buildOpts({ previous: prev }));
const full1 = await buildImportGraph(buildOpts());
const diff1 = compareStats(inc1.stats, full1.stats);
check('单文件改函数体+行号+import ⇒ 走 partialRebuild', inc1.stats.partialRebuild === true && inc1.stats.dirtyFiles === 1, `ms=${inc1.stats.ms}`);
check('单文件 partialRebuild 的 graph 与从零全量逐字节相等', JSON.stringify(inc1.graph) === JSON.stringify(full1.graph), diff1 ?? `edges=${inc1.graph.edges.length}`);
check('单文件 partialRebuild 的 stats 计数与全量完全相等', diff1 === null, diff1 ?? 'ok');
prev = inc1;

// ③ 多文件同时改函数体
await sleep(25);
for (const idx of [0, 15, 42, 79]) {
	const target = (idx + 3) % N;
	write(`src/m${idx % 5}/f${idx}.ts`, [
		`import { fn${target} } from '../m${target % 5}/f${target}';`,
		`export class Base${idx} {}`,
		`export const val${idx} = ${idx * 10};`,
		`export function fn${idx}() {`,
		`  CALL(fn${target}, 1); CALL(ghost_${idx}, 0);`,
		`  USE(val${target}, read);`,
		`}`,
	].join('\n'));
}
const inc2 = await buildImportGraph(buildOpts({ previous: prev }));
const full2 = await buildImportGraph(buildOpts());
const diff2 = compareStats(inc2.stats, full2.stats);
check('4 文件同时改函数体 ⇒ 走 partialRebuild', inc2.stats.partialRebuild === true && inc2.stats.dirtyFiles === 4);
check('4 文件 partialRebuild 的 graph 与从零全量逐字节相等', JSON.stringify(inc2.graph) === JSON.stringify(full2.graph), diff2 ?? 'identical');
check('4 文件 partialRebuild 的 stats 与全量完全相等', diff2 === null, diff2 ?? 'ok');
prev = inc2;

// ④ 改顶层符号签名（新增一个导出函数）⇒ 自动回退全量构图，且结果仍与从零全量逐字节相等
await sleep(25);
write('src/m1/f1.ts', [
	`export class Base1 {}`,
	`export const val1 = 1;`,
	`export function fn1() { CALL(brandNewFn, 0); }`,
	`export function brandNewFn() { return 42; }`,
].join('\n'));
const inc3 = await buildImportGraph(buildOpts({ previous: prev }));
const full3 = await buildImportGraph(buildOpts());
check('顶层符号签名变化 ⇒ 自动回退全量构图', inc3.stats.partialRebuild !== true && inc3.stats.parsed === 1);
check('回退全量构图后与从零全量逐字节相等', JSON.stringify(inc3.graph) === JSON.stringify(full3.graph) && compareStats(inc3.stats, full3.stats) === null);
prev = inc3;

// ⑤ 回退后再改函数体 ⇒ 又能重新走 partialRebuild
await sleep(25);
write('src/m1/f1.ts', [
	`export class Base1 {}`,
	`export const val1 = 100;`,
	`export function fn1() { CALL(fn0, 0); }`,
	`export function brandNewFn() { CALL(fn2, 0); return 99; }`,
].join('\n'));
const inc4 = await buildImportGraph(buildOpts({ previous: prev }));
const full4 = await buildImportGraph(buildOpts());
check('回退后的下一轮改函数体 ⇒ 恢复走 partialRebuild 且逐字节相等', inc4.stats.partialRebuild === true && JSON.stringify(inc4.graph) === JSON.stringify(full4.graph));

// ⑥ 方案 2a：encodeGraph (gzip level 1) 往返解压等价 + 确定性 + selfCheck 通过
const encodedA = encodeGraph(inc4.graph);
const encodedB = encodeGraph(full4.graph);
check('encodeGraph(level 1) 确定性且往返解压等价', encodedA.equals(encodedB) && JSON.stringify(decodeGraph(encodedA)) === JSON.stringify(full4.graph));
const sc = await selfCheck({ root: ws, maxFiles: 500 });
check('内置 selfCheck 全套夹具通过', sc.ok === true, sc.error ?? `ms=${sc.ms}`);

// ⑦ 长驻 Worker：跨轮次复用热缓存 + 暂缓写盘 + disposeShadowIndexWorker 刷盘
const idxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-partial-idx-'));
const cfg = { indexDir: idxDir, parser: 'regex' };
const w1 = await runShadowIndexInWorker(cfg, { root: ws, parser: 'regex', maxFiles: 5000 });
check('长驻 Worker 首轮建图成功', w1.ok && w1.inWorker === true && w1.stats?.partialRebuild !== true);
const cachePath = path.join(w1.dir, CACHE_FILE);
const mtime1 = fs.statSync(cachePath).mtimeMs;

await sleep(30);
write('src/m2/f2.ts', [
	`export class Base2 {}`,
	`export const val2 = 2222;`,
	`export function fn2() { return 2222; }`,
].join('\n'));
const w2 = await runShadowIndexInWorker(cfg, { root: ws, parser: 'regex', maxFiles: 5000, skipIfUnchanged: true });
const mtime2 = fs.statSync(cachePath).mtimeMs;
check('长驻 Worker 第 2 轮改函数体 ⇒ 命中内存热缓存并走 partialRebuild', w2.ok && w2.stats?.partialRebuild === true && w2.stats?.dirtyFiles === 1);
check('保鲜 partialRebuild 暂缓重写 index-cache.json（省 I/O）', w2.cacheDeferred === true && mtime2 === mtime1, `deferMax=${INDEX_CACHE_DEFER_MAX_RUNS}`);

await sleep(30);
write('src/m2/f2.ts', [
	`export class Base2 {}`,
	`export const val2 = 3333;`,
	`export function fn2() { return 3333; }`,
].join('\n'));
const w3 = await runShadowIndexInWorker(cfg, {
	root: ws,
	parser: 'regex',
	maxFiles: 5000,
	skipIfUnchanged: true,
	changedFiles: ['src/m2/f2.ts'],
});
check('changedFiles 命中已知源文件 ⇒ O(k) 增量扫描 + partialRebuild', w3.ok && w3.stats?.partialRebuild === true && w3.stats?.dirtyFiles === 1);

const wUnrelated = await runShadowIndexInWorker(cfg, {
	root: ws,
	parser: 'regex',
	maxFiles: 5000,
	skipIfUnchanged: true,
	changedFiles: ['README.md'],
});
check('changedFiles 仅含非源码后缀 ⇒ 直接走快路径 unchanged', wUnrelated.ok && wUnrelated.skipped === true && wUnrelated.kind === 'unchanged');

await sleep(25);
write('src/m2/brandNewFile.ts', 'export const brandNew = 1;\n');
const wNewFile = await runShadowIndexInWorker(cfg, {
	root: ws,
	parser: 'regex',
	maxFiles: 5000,
	skipIfUnchanged: true,
	changedFiles: ['src/m2/brandNewFile.ts'],
});
check('changedFiles 含新源码文件 ⇒ 自动回退全盘扫描并纳入新文件', wNewFile.ok && !wNewFile.skipped && wNewFile.stats?.files === N + 1);

await sleep(25);
fs.rmSync(path.join(ws, 'src/m2/brandNewFile.ts'));
const wDeleted = await runShadowIndexInWorker(cfg, {
	root: ws,
	parser: 'regex',
	maxFiles: 5000,
	skipIfUnchanged: true,
	changedFiles: ['src/m2/brandNewFile.ts'],
});
check('changedFiles 含已删除源码文件 ⇒ 自动回退全盘扫描并移除节点', wDeleted.ok && !wDeleted.skipped && wDeleted.stats?.files === N);

await sleep(30);
await disposeShadowIndexWorker();
const mtimeAfterDispose = fs.statSync(cachePath).mtimeMs;
check('disposeShadowIndexWorker 退出前将暂缓缓存刷回磁盘', mtimeAfterDispose > mtime1);

// ⑧ 读侧：parseGraphBufferAsync 分片让出解析 + 只读查询索引等价性
{
	const cb = await import(pathToFileURL(path.join(LIB, 'core', 'codebase.js')).href);
	const rawBuf = Buffer.from(JSON.stringify(full4.graph), 'utf8');
	// 故意将阈值与分片调小，强制触发分片切分与 setImmediate 让出路径
	const bigBuf = Buffer.concat([Buffer.from('   '), rawBuf, Buffer.from('  \n')]);
	const parsedAsync = await cb.parseGraphBufferAsync(
		Buffer.concat([bigBuf, Buffer.alloc(0)]),
		{ batchBytes: 1024, yieldEveryMs: 0 },
	);
	check('parseGraphBufferAsync 分片解析与原图深度一致', JSON.stringify(cb.validateGraph(parsedAsync).graph) === JSON.stringify( cb.validateGraph(full4.graph).graph));

	const g = full4.graph;
	const sum1 = cb.summarizeGraph(g);
	const sum2 = cb.summarizeGraph(g);
	check('summarizeGraph 索引缓存命中且一致', sum1 === sum2 && sum1.nodes === g.nodes.length);

	const symExact = cb.resolveSymbol(g, { qualifiedName: 'src/m1/f1.ts::brandNewFn' });
	const symShort = cb.resolveSymbol(g, { qualifiedName: 'brandNewFn' });
	check('resolveSymbol 索引查找（全限定名 & 短名）准确命中', symExact.node?.name === 'brandNewFn' && symShort.node?.id === symExact.node?.id);

	const fn10 = cb.resolveSymbol(g, { qualifiedName: 'fn10' }).node;
	const depNode1 = cb.dependenciesOf(g, { nodeId: fn10.id });
	const depNode2 = cb.dependenciesOf(g, { nodeId: fn10.id });
	const depFile1 = cb.dependenciesOf(g, { filePath: 'src/m0/f10.ts' });
	const depFile2 = cb.dependenciesOf(g, { filePath: 'src/m0/f10.ts' });
	check('dependenciesOf 索引查找（按 nodeId & 按 filePath）返回完整出入边且幂等',
		depNode1.usesTotal >= 2 && depFile1.targets.length === 4
		&& JSON.stringify(depNode1) === JSON.stringify(depNode2)
		&& JSON.stringify(depFile1) === JSON.stringify(depFile2));

	const fn11 = cb.resolveSymbol(g, { qualifiedName: 'fn11' }).node;
	const imp = cb.impactOf(g, [fn11.id], { edgeTypes: ['CALLS'], depth: 3 });
	const tr = cb.traceFrom(g, { sourceQuery: 'fn10', targetQuery: 'fn11', edgeTypes: ['CALLS'], maxDepth: 3 });
	check('impactOf 与 traceFrom 邻接索引正常返回链路', imp.total >= 1 && Array.isArray(tr.path) && tr.path.length >= 2);
}

fs.rmSync(ws, { recursive: true, force: true });
fs.rmSync(idxDir, { recursive: true, force: true });
console.log(`\n[partial-rebuild] ${pass} passing / ${fail} failing`);
process.exit(fail === 0 ? 0 : 1);
