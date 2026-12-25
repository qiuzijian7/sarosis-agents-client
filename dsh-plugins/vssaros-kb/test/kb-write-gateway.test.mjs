// @vssaros/dsh-kb — P0-3 POST /api/doc 写治理回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-write-gateway.test.mjs
//
// 覆盖评审 §5.2.2 / §6.2 / §6.3 G0-2、G0-3：
//   ① 规范化 + realpath（含父目录）+ Windows 大小写不敏感前缀判定的路径围栏；
//   ② 同文件并发写锁（串行化、超时、异常释放、不死锁）；
//   ③ 原子写（同目录临时文件 + EPERM/EBUSY/EACCES 重试 rename + 异常清理）；
//   ④ 写成功后触发 refreshDerived；persistence.json 登记写路径与锁策略。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	WRITE_RETRY_CODES, atomicReplace, createWriteLock, fenceWritePath, normalizeCandidate, writeDocGuarded,
} from '../lib/core/kbWriteGateway.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-kb-write-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const root = join(sandbox, 'vault');
const notes = join(root, '知识库列表');
mkdirSync(notes, { recursive: true });
const roots = [root];

test('重试码集合覆盖 Windows 三类瞬时错误', () => {
	assert.ok(WRITE_RETRY_CODES.has('EPERM'));
	assert.ok(WRITE_RETRY_CODES.has('EBUSY'));
	assert.ok(WRITE_RETRY_CODES.has('EACCES'));
});

test('★ normalizeCandidate：段边界 + 大小写不敏感 + 拒 .. 与坏编码', () => {
	assert.equal(normalizeCandidate('知识库列表/a.md', roots).abs, join(notes, 'a.md'));
	assert.equal(normalizeCandidate(join(notes, 'A.MD'), roots).root, root);
	const outside = normalizeCandidate(join(sandbox, 'vault-other', 'a.md'), roots);
	assert.ok(outside.why || outside.status, '兄弟目录前缀不能被放行');
	assert.equal(normalizeCandidate('../escape.md', roots).status, 403);
	assert.equal(normalizeCandidate('%ZZ', roots).status, 400);
	assert.equal(normalizeCandidate('', roots).status, 400);
});

test('★ fenceWritePath：越界 / 非 .md / 非笔记区 / symlink 逃逸全部拒绝', async () => {
	assert.equal((await fenceWritePath(join(notes, 'a.md'), roots)).ok, true);
	assert.equal((await fenceWritePath(join(sandbox, 'outside.md'), roots)).status, 403);
	assert.equal((await fenceWritePath(join(notes, 'a.txt'), roots)).status, 400);
	assert.equal((await fenceWritePath(join(root, '数据源', 'raw', 'a.md'), roots)).status, 403);
	// 大小写不敏感：仅大小写变形的合法路径要放行
	assert.equal((await fenceWritePath(join(notes.toUpperCase(), 'a.md'), roots)).ok, true);
});

test('★ H-1①：围栏按相对 root 前缀判定，L0 / legacy / 祖先目录同名都不得绕过', async () => {
	// 三类路径里都含「/知识库列表/」字样，但都不在 `<root>/知识库列表/` 下。
	const bypass = [
		join(root, '数据源', 'raw', '知识库列表', 'x.md'),
		join(root, '库', '知识库列表', 'x.md'),
		join(root, '笔记', '知识库列表', 'x.md'),
		join(root, '数据源', 'raw', 'x.md'),
	];
	for (const p of bypass) {
		const r = await fenceWritePath(p, roots);
		assert.equal(r.ok, false, '围栏被绕过：' + p);
		assert.equal(r.status, 403);
	}
	// 库根祖先目录含「知识库列表」时，写 L0 也不得因绝对路径里出现该字样而放行。
	const ancestor = join(sandbox, '知识库列表', 'vault');
	mkdirSync(join(ancestor, '数据源', 'raw'), { recursive: true });
	const r = await fenceWritePath(join(ancestor, '数据源', 'raw', 'x.md'), [ancestor]);
	assert.equal(r.ok, false);
	assert.equal(r.status, 403);
});

test('★ H-1③：index.js 的 vroot 匹配改为大小写不敏感（大写盘符不再静默跳过刷新）', () => {
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.match(index, /longestRootCaseInsensitive/);
	assert.ok(index.includes('process.platform === \'win32\''), '需按 Windows 平台做大小写不敏感匹配');
	const post = index.slice(index.indexOf("api/doc` && req.method === 'POST'"), index.indexOf("api/asset/upload"));
	assert.match(post, /longestRootCaseInsensitive/);
	assert.ok(!/const inside = roots\.some\(/.test(post), '大小写敏感预检必须移除');
});

test('★ fenceWritePath：父目录是符号链接指向库外 ⇒ 拒绝', async () => {
	const outsideDir = join(sandbox, 'outside-notes');
	mkdirSync(outsideDir, { recursive: true });
	const link = join(root, '链接目录');
	try { symlinkSync(outsideDir, link, 'dir'); } catch { return; }
	const r = await fenceWritePath(join(link, 'a.md'), roots);
	assert.notEqual(r.ok, true);
});

test('★ fenceWritePath：目标文件本身是符号链接 ⇒ 拒绝', async () => {
	const outside = join(sandbox, 'outside.md');
	writeFileSync(outside, 'OUT', 'utf8');
	const link = join(notes, 'link.md');
	try { symlinkSync(outside, link); } catch { return; }
	const r = await fenceWritePath(link, roots);
	assert.notEqual(r.ok, true);
});

test('★ 写锁：同一规范化路径串行化（大小写变形也算同一把锁），不同路径并行', async () => {
	const lock = createWriteLock({ timeoutMs: 2000 });
	const order = [];
	const p = join(notes, 'lock.md');
	const one = lock.run(p, async () => { order.push('A-start'); await new Promise(r => setTimeout(r, 20)); order.push('A-end'); return 'A'; });
	const two = lock.run(p.toUpperCase(), async () => { order.push('B-start'); order.push('B-end'); return 'B'; });
	const other = lock.run(join(notes, 'lock2.md'), async () => { order.push('C'); return 'C'; });
	assert.deepEqual(await Promise.all([one, two, other]), ['A', 'B', 'C']);
	assert.ok(order.indexOf('A-end') < order.indexOf('B-start'), '同文件必须串行');
	assert.ok(order.indexOf('C') < order.indexOf('A-end'), '不同文件不应被阻塞');
	assert.equal(lock.pending(), 0);
});

test('★ 写锁：任务抛异常也要释放锁（不死锁），后续任务仍能拿到', async () => {
	const lock = createWriteLock({ timeoutMs: 2000 });
	const p = join(notes, 'throw.md');
	await assert.rejects(lock.run(p, async () => { throw new Error('boom'); }), /boom/);
	assert.equal(lock.pending(), 0);
	assert.equal(await lock.run(p, async () => 'ok'), 'ok');
});

test('★ 写锁：排队超时按 timeoutMs 拒绝，且不会污染下一位', async () => {
	const lock = createWriteLock({ timeoutMs: 30 });
	const p = join(notes, 'timeout.md');
	const hold = lock.run(p, () => new Promise(r => setTimeout(r, 120)));
	await assert.rejects(lock.run(p, async () => 'never'), /锁.*超时|timeout/i);
	await hold;
	assert.equal(await lock.run(p, async () => 'after'), 'after');
});

test('★ M-1：写锁排队超时不破坏互斥（第 4 个写入者不与前序并行）', async () => {
	const lock = createWriteLock({ timeoutMs: 20 });
	const p = join(notes, 'timeout-chain.md');
	let active = 0, maxActive = 0;
	const work = () => lock.run(p, async () => {
		active++;
		maxActive = Math.max(maxActive, active);
		await new Promise(r => setTimeout(r, 80));
		active--;
		return 'ok';
	}).catch(() => 'timeout');
	await Promise.all([
		work(), work(), work(),
		new Promise(r => setTimeout(r, 30)).then(() => work()),
	]);
	assert.equal(maxActive, 1, '排队超时后仍有写入者与前序并行写同一文件');
	assert.equal(await lock.run(p, async () => 'after'), 'after');
});

test('★ atomicReplace：写完整、临时文件清理、目录里不留 .tmp', async () => {
	const file = join(notes, 'atomic.md');
	const result = await atomicReplace(file, '# 原子写内容');
	assert.equal(result.ok, true);
	assert.equal(readFileSync(file, 'utf8'), '# 原子写内容');
	assert.ok(!readdirSync(notes).some(n => n.endsWith('.tmp')), '临时文件必须清理');
	// 二次替换（覆盖已存在文件）
	await atomicReplace(file, '# 第二次');
	assert.equal(readFileSync(file, 'utf8'), '# 第二次');
});

test('★ atomicReplace：EPERM/EBUSY/EACCES 重试后成功，且不留临时文件', async () => {
	const file = join(notes, 'retry.md');
	let calls = 0;
	const injected = async (tmp, target) => {
		calls++;
		if (calls <= 2) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
		const { rename } = await import('node:fs/promises');
		await rename(tmp, target);
	};
	const r = await atomicReplace(file, '重试成功', { rename: injected, delayMs: 1 });
	assert.equal(r.ok, true);
	assert.equal(calls, 3);
	assert.equal(readFileSync(file, 'utf8'), '重试成功');
	assert.ok(!readdirSync(notes).some(n => n.endsWith('.tmp')));
});

test('★ atomicReplace：非重试错误要清理临时文件并如实返回', async () => {
	const file = join(notes, 'fail.md');
	const injected = async () => { const e = new Error('disk'); e.code = 'ENOSPC'; throw e; };
	const r = await atomicReplace(file, 'x', { rename: injected, delayMs: 1 });
	assert.equal(r.ok, false);
	assert.ok(!readdirSync(notes).some(n => n.endsWith('.tmp')));
});

test('★ writeDocGuarded：成功后调用 onWritten（refreshDerived 钩子）并回执索引信息', async () => {
	const called = [];
	const r = await writeDocGuarded({
		uri: join(notes, 'guarded.md'), text: '# 通过网关', roots,
		onWritten: async ({ path }) => { called.push(path); return { docs: 1 }; },
	});
	assert.equal(r.ok, true);
	assert.equal(readFileSync(join(notes, 'guarded.md'), 'utf8'), '# 通过网关');
	assert.deepEqual(called, [r.path]);
	assert.deepEqual(r.derived, { docs: 1 });
});

test('★ writeDocGuarded：越界写直接拒绝，不落盘、不触发刷新', async () => {
	let refreshed = 0;
	const r = await writeDocGuarded({
		uri: join(sandbox, 'outside-guard.md'), text: 'x', roots,
		onWritten: async () => { refreshed++; },
	});
	assert.equal(r.ok, false);
	assert.equal(refreshed, 0);
});

test('★ 并发写同一文件不丢更新、不半写', async () => {
	const results = await Promise.all(Array.from({ length: 12 }, (_, i) => writeDocGuarded({
		uri: join(notes, 'concurrent.md'), text: `内容-${i}`, roots,
	})));
	assert.ok(results.every(r => r.ok));
	const final = readFileSync(join(notes, 'concurrent.md'), 'utf8');
	assert.match(final, /^内容-\d+$/);
	assert.ok(!readdirSync(notes).some(n => n.endsWith('.tmp')));
});

test('★ H-1②：expectedMtime / 备份在 writeDocGuarded 的同文件锁内、围栏之后', async () => {
	const file = join(notes, 'guarded-mtime.md');
	await atomicReplace(file, '# 原始');
	const { statSync } = await import('node:fs');
	const stale = statSync(file).mtimeMs - 10000;
	let backupCalled = 0, refreshed = 0;
	const r = await writeDocGuarded({
		uri: file, text: '# 冲突内容', roots, expectedMtime: stale,
		beforeWrite: async () => { backupCalled++; return ''; },
		onWritten: async () => { refreshed++; },
	});
	assert.equal(r.ok, false);
	assert.equal(r.status, 409);
	assert.equal(r.conflict, true);
	assert.equal(backupCalled, 0, '冲突时不应在锁外/锁内做备份');
	assert.equal(refreshed, 0);
	assert.equal(readFileSync(file, 'utf8'), '# 原始');
	// 正常写：备份与 onWritten 都在锁内按序发生，且仍触发 refreshDerived。
	const ok = await writeDocGuarded({
		uri: file, text: '# 新内容', roots, expectedMtime: stale + 10000,
		beforeWrite: async ({ path }) => { backupCalled++; assert.equal(path, file); return ''; },
		onWritten: async ({ path }) => { refreshed++; assert.equal(path, file); return { docs: 1 }; },
	});
	assert.equal(ok.ok, true);
	assert.equal(readFileSync(file, 'utf8'), '# 新内容');
	assert.equal(backupCalled, 1);
	assert.equal(refreshed, 1);
	assert.deepEqual(ok.derived, { docs: 1 });
});

test('★ H-1④：断链修复经 writeDocGuarded 并触发 refreshDerived（不再裸 writeFile）', () => {
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	const fix = index.slice(index.indexOf("api/health/fix-link"), index.indexOf("api/reindex"));
	assert.match(fix, /writeDocGuarded/);
	assert.match(fix, /refreshDerived/);
	assert.match(fix, /expectedMtime/);
	assert.ok(!/await writeFile\(p, next/.test(fix), '断链修复不得再裸 writeFile');
});

test('★ 静态门禁：POST /api/doc 已接入 writeDocGuarded + refreshDerived，persistence.json 已登记', () => {
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.ok(index.includes('writeDocGuarded'));
	const post = index.slice(index.indexOf("api/doc` && req.method === 'POST'"), index.indexOf("api/asset/upload"));
	assert.match(post, /writeDocGuarded/);
	assert.match(post, /refreshDerived/);
	const catalog = JSON.parse(readFileSync(new URL('../../persistence.json', import.meta.url), 'utf8'));
	const kb = catalog.entries.filter(e => e.writer === '@vssaros/dsh-kb');
	assert.ok(kb.length >= 1, 'persistence.json 必须登记 @vssaros/dsh-kb 写路径');
	assert.ok(kb.some(e => /数据源\/raw/.test(e.path)), '需登记 数据源/raw 写路径');
	assert.ok(kb.some(e => /锁|lock/i.test(e.concurrency)), '需登记锁策略');
});
