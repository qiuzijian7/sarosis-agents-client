import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { createShadowWatcher, watchSummaryOf } = await import(pathToFileURL('G:/SarosWorkspace/sarosis-agents-client/dsh-plugins/vssaros-codebase/lib/watcher.js').href);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0; let fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log((ok ? '  ok   ' : '  FAIL ') + name + (detail !== undefined ? '  — ' + detail : '')); };
const mkRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cb-hold-'));

// ① 保持期内的变更不跑；到期后补一轮
{
	const root = mkRoot(); let runs = 0;
	const w = createShadowWatcher({}, { root, run: async () => { runs++; return { ok: true }; }, debounceMs: 50, holdMs: 600 });
	w.start();
	await sleep(50);
	fs.writeFileSync(path.join(root, 'a.ts'), 'x');
	await sleep(300);
	check('保持期内有变更也不跑', runs === 0, `runs=${runs}`);
	check('摘要里能看到 heldUntil', typeof watchSummaryOf(w).heldUntil === 'number');
	await sleep(700);
	check('保持期到期后补跑一轮', runs === 1, `runs=${runs}`);
	check('到期后 heldUntil 清掉', watchSummaryOf(w).heldUntil === undefined);
	w.stop(); fs.rmSync(root, { recursive: true, force: true });
}
// ② release() 立即解除：有积压就按去抖跑
{
	const root = mkRoot(); let runs = 0;
	const w = createShadowWatcher({}, { root, run: async () => { runs++; return { ok: true }; }, debounceMs: 50, holdMs: 60_000 });
	w.start();
	await sleep(50);
	fs.writeFileSync(path.join(root, 'b.ts'), 'x');
	await sleep(200);
	check('长保持期内不跑', runs === 0, `runs=${runs}`);
	w.release();
	await sleep(300);
	check('release() 后积压的变更跑一轮', runs === 1, `runs=${runs}`);
	w.release();
	await sleep(150);
	check('release() 幂等，不重复跑', runs === 1, `runs=${runs}`);
	w.stop(); fs.rmSync(root, { recursive: true, force: true });
}
// ③ 保持期内没有变更 ⇒ 到期/解除都不跑（不制造白跑）
{
	const root = mkRoot(); let runs = 0;
	const w = createShadowWatcher({}, { root, run: async () => { runs++; return { ok: true }; }, debounceMs: 50, holdMs: 200 });
	w.start();
	await sleep(400);
	w.release();
	await sleep(150);
	check('无变更 ⇒ 到期与 release 都不跑', runs === 0, `runs=${runs}`);
	w.stop(); fs.rmSync(root, { recursive: true, force: true });
}
// ④ holdMs=0 ⇒ 与旧行为一致：变更后按去抖立即跑
{
	const root = mkRoot(); let runs = 0;
	const w = createShadowWatcher({}, { root, run: async () => { runs++; return { ok: true }; }, debounceMs: 50 });
	w.start();
	await sleep(50);
	fs.writeFileSync(path.join(root, 'c.ts'), 'x');
	await sleep(300);
	check('holdMs 缺省 ⇒ 旧行为（去抖后即跑）', runs === 1, `runs=${runs}`);
	check('缺省无 heldUntil', watchSummaryOf(w).heldUntil === undefined);
	w.stop(); fs.rmSync(root, { recursive: true, force: true });
}
// ⑤ stop() 后到期不再跑
{
	const root = mkRoot(); let runs = 0;
	const w = createShadowWatcher({}, { root, run: async () => { runs++; return { ok: true }; }, debounceMs: 50, holdMs: 200 });
	w.start();
	await sleep(50);
	fs.writeFileSync(path.join(root, 'd.ts'), 'x');
	await sleep(80);
	w.stop();
	await sleep(400);
	check('stop() 后保持到期不跑', runs === 0, `runs=${runs}`);
	fs.rmSync(root, { recursive: true, force: true });
}
console.log(`\n[watcher-hold] ${pass} passing / ${fail} failing`);
process.exit(fail === 0 ? 0 : 1);
