// 保鲜快路径（skipIfUnchanged）端到端测试：真 runShadowIndex + 临时工作区（regex 档，不需要 wasm 资产）。
//   跑法：node dsh-plugins/vssaros-codebase/test/index-fast-path.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib');
const { runShadowIndex, readIndexMeta, INDEX_FAST_PATH_MAX_AGE_MS } = await import(pathToFileURL(path.join(LIB, 'indexService.js')).href);
const { CACHE_FILE } = await import(pathToFileURL(path.join(LIB, 'shadow.js')).href);

let pass = 0; let fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail !== undefined ? '  — ' + String(detail).slice(0, 160) : '')); };

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-fast-ws-'));
const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-fast-idx-'));
const write = (rel, text) => { const f = path.join(ws, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
for (let i = 0; i < 40; i++) { write(`src/f${i}.ts`, `import { f${(i + 1) % 40} } from './f${(i + 1) % 40}';\nexport function f${i}() { return ${i}; }\n`); }
const config = { indexDir, parser: 'regex' };
const run = (extra = {}) => runShadowIndex(config, { root: ws, project: 'fast', parser: 'regex', maxFiles: 5000, ...extra });
const watch = () => run({ skipIfUnchanged: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const first = await run();
check('首轮完整建图', first.ok && !first.skipped, `nodes=${first.manifest?.node_count}`);
const meta1 = await readIndexMeta(first.dir);
check('index-meta 记下磁盘指纹', typeof meta1.diskStamp === 'string' && meta1.diskStamp.length === 64);

const same = await watch();
check('无变化 ⇒ watcher 走快路径', same.ok && same.skipped === true && same.kind === 'unchanged', same.why);
check('快路径不追加 history', (await readIndexMeta(first.dir)).history.length === meta1.history.length);

const explicit = await run();
check('显式运行（不带 skipIfUnchanged）永不跳过', explicit.ok && !explicit.skipped);

const cases = [
	['改内容', () => { write('src/f3.ts', `export function f3() { return 'changed'; }\n`); }, r => r.stats?.parsed >= 1],
	['新增文件', () => { write('src/extra.ts', 'export const extra = 1;\n'); }, r => r.manifest?.node_count > (explicit.manifest?.node_count ?? 0)],
	['删除文件', () => { fs.rmSync(path.join(ws, 'src/extra.ts')); }, r => r.stats?.files === 40],
	['改名', () => { fs.renameSync(path.join(ws, 'src/f7.ts'), path.join(ws, 'src/f7b.ts')); }, r => r.stats?.files === 40],
];
for (const [label, mutate, verify] of cases) {
	await sleep(20);
	mutate();
	const r = await watch();
	check(`${label} ⇒ 走完整路径且结果反映改动`, r.ok && !r.skipped && verify(r), `skipped=${r.skipped} parsed=${r.stats?.parsed} files=${r.stats?.files}`);
	const again = await watch();
	check(`${label}后再跑一次 ⇒ 回到快路径`, again.ok && again.skipped === true);
}

// 同尺寸改内容 + 把 mtime 拨回原值：快路径与构图都看不出（已知代价，由时间上限兜底）——这里只验"时间上限"生效
{
	const meta = await readIndexMeta(first.dir);
	const { present: _p, ...rest } = meta;
	fs.writeFileSync(path.join(first.dir, 'index-meta.json'), JSON.stringify({ ...rest, savedAt: Date.now() - INDEX_FAST_PATH_MAX_AGE_MS - 1000 }));
	const r = await watch();
	check('上次完整建图超过最大间隔 ⇒ 不走快路径', r.ok && !r.skipped);
}
// 缓存文件没了 ⇒ 不走快路径
{
	fs.rmSync(path.join(first.dir, CACHE_FILE), { force: true });
	const r = await watch();
	check('增量缓存缺失 ⇒ 不走快路径（并重建缓存）', r.ok && !r.skipped && fs.existsSync(path.join(first.dir, CACHE_FILE)));
}
// 扫描上限变了 ⇒ 不走快路径
{
	const r = await runShadowIndex(config, { root: ws, project: 'fast', parser: 'regex', maxFiles: 4000, skipIfUnchanged: true });
	check('扫描上限变化 ⇒ 不走快路径', r.ok && !r.skipped);
}
// 图文件被截断 ⇒ 不走快路径
{
	await watch();
	const graph = fs.readdirSync(first.dir).find(n => /graph\.db/.test(n));
	fs.appendFileSync(path.join(first.dir, graph), 'x');
	const r = await watch();
	check('盘上图文件大小被改动 ⇒ 不走快路径', r.ok && !r.skipped);
}

fs.rmSync(ws, { recursive: true, force: true });
fs.rmSync(indexDir, { recursive: true, force: true });
console.log(`\n[index-fast-path] ${pass} passing / ${fail} failing`);
process.exit(fail === 0 ? 0 : 1);
