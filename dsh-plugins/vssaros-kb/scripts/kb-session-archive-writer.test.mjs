import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareArchiveItem, publishArchiveItem, repairArchiveHtmlNotes } from '../lib/core/kbSessionArchiveWriter.js';

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'kb-session-archive-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspace = join(root, 'work');
	const vaultRoot = join(root, 'vault');
	const category = '知识库列表/主题';
	const notes = join(vaultRoot, category);
	await Promise.all([mkdir(workspace), mkdir(notes, { recursive: true }), mkdir(join(vaultRoot, '数据源', 'raw'), { recursive: true })]);
	const record = { sessionId: 'session-test', turn: 2, workspace };
	return { root, workspace, vaultRoot, category, notes, record };
}

test('保留正式文件字节且同一归档重放不产生新文件', async t => {
	const f = await fixture(t);
	const path = join(f.workspace, '报告.md');
	const body = '# 仅用于夹具的报告\n\n检索词-归档';
	await writeFile(path, body);
	const prepared = await prepareArchiveItem(f.record, { kind: 'file', path });
	const first = await publishArchiveItem(f, prepared);
	assert.equal(first.status, 'archived');
	const note = await readFile(join(f.vaultRoot, first.note), 'utf8');
	assert.match(note, /sessionArchiveVisibility: local-only/);
	assert.ok(note.includes(body));
	assert.ok(!note.includes(f.root));
	assert.equal(await readFile(join(f.vaultRoot, first.original), 'utf8'), body);
	assert.equal((await publishArchiveItem(f, prepared)).note, first.note);
	assert.equal((await readdir(f.notes)).length, 1);
});

test('聊天定稿不伪造原件，并且已占用文件不会覆盖', async t => {
	const f = await fixture(t);
	const prepared = await prepareArchiveItem(f.record, { kind: 'text', text: '# 本地定稿\n\n完整内容' });
	const collision = join(f.notes, prepared.noteName);
	await writeFile(collision, '人工笔记');
	const first = await publishArchiveItem(f, prepared);
	assert.equal(first.status, 'archived');
	assert.equal(first.original, undefined);
	assert.equal(await readFile(collision, 'utf8'), '人工笔记');
	assert.equal((await publishArchiveItem(f, prepared)).note, first.note);
	assert.equal((await readdir(f.notes)).length, 2);
});

test('拒绝外部文件、越界链接、非法工作区路径和超限读取', async t => {
	const f = await fixture(t);
	const outside = join(f.root, 'outside');
	await mkdir(outside);
	const secret = join(outside, 'secret.md');
	await writeFile(secret, '合成目录');
	await symlink(outside, join(f.workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
	await assert.rejects(prepareArchiveItem(f.record, { kind: 'file', path: secret }), /outside-workspace/);
	await assert.rejects(prepareArchiveItem(f.record, { kind: 'file', path: join(f.workspace, 'linked', 'secret.md') }), /outside-workspace/);
	await assert.rejects(prepareArchiveItem(f.record, { kind: 'file', path: '../outside/secret.md' }), /invalid-path/);
	const path = join(f.workspace, 'large.txt');
	await writeFile(path, '12345');
	await assert.rejects(prepareArchiveItem(f.record, { kind: 'file', path }, { remainingBytes: 4 }), /file-limit/);
	assert.deepEqual(await readdir(f.notes), []);
});

test('只归档原件的文档和提取失败均产生可读状态', async t => {
	const f = await fixture(t);
	for(const ext of ['.pptx','.docx']) {
		const path = join(f.workspace, '原稿'+ext);
		await writeFile(path, '<不执行的正文>');
		const p = await prepareArchiveItem(f.record, {kind:'file',path}, {extract: async () => { throw new Error('模拟失败'); }});
		const r = await publishArchiveItem(f, p);
		assert.equal(r.status, 'archived');
		const text = await readFile(join(f.vaultRoot,r.note), 'utf8');
		assert.match(text, /仅原件，未提取正文/);
		assert.ok(!text.includes('<不执行的正文>'));
	}
});

test('HTML 交付件写入可读正文，原件字节与归档身份不变', async t => {
	const f = await fixture(t);
	const path = join(f.workspace, '交付报告.html');
	const html = '<!doctype html><html><head><style>body{color:red}</style><script>alert(1)</script></head><body>'
		+ '<h1>交付结论</h1><p>这是<strong>详细正文</strong>，含 <code>inline_code</code> 与 <em>强调</em>。</p>'
		+ '<h2>清单</h2><ul><li>第一项</li><li>第二项</li></ul>'
		+ '<table><tr><th>项</th><th>值</th></tr><tr><td>A</td><td>1</td></tr></table>'
		+ '<pre>const x = 1;</pre><div class="callout bad">别用这个</div></body></html>';
	await writeFile(path, html);
	const p = await prepareArchiveItem(f.record, { kind: 'file', path, description: '交付描述' });
	assert.ok(p.body.includes('详细正文'));
	assert.ok(p.body.includes('第一项'));
	assert.ok(!p.body.includes('color:red'));
	assert.ok(!p.body.includes('alert(1)'));
	const r = await publishArchiveItem(f, p);
	assert.equal(r.status, 'archived');
	const note = await readFile(join(f.vaultRoot, r.note), 'utf8');
	assert.match(note, /sessionArchiveVisibility: local-only/);
	assert.ok(note.includes(p.body));
	assert.ok(!note.includes('仅原件，未提取正文'));
	assert.ok(note.includes('交付描述'));
	assert.ok(note.includes('## 交付来源'));
	assert.equal(await readFile(join(f.vaultRoot, r.original), 'utf8'), html);
	assert.equal((await publishArchiveItem(f, p)).note, r.note);
	assert.equal((await readdir(f.notes)).length, 1);
 });

test('HTML 提取失败仍保留原件并明确标注，且可注入提取器', async t => {
	const f = await fixture(t);
	const path = join(f.workspace, '失败报告.html');
	await writeFile(path, '<h1>只有标题</h1>');
	const options = { htmlExtract: async () => { throw new Error('模拟失败'); } };
	const p = await prepareArchiveItem(f.record, { kind: 'file', path }, options);
	assert.equal(p.body, '');
	const r = await publishArchiveItem({ ...f, ...options }, p);
	const text = await readFile(join(f.vaultRoot, r.note), 'utf8');
	assert.match(text, /仅原件，未提取正文/);
	assert.ok(text.includes('查看保留的原件'));
 });

test('首版只存原件的 HTML 笔记在重放同一归档键时补写正文', async t => {
	const f = await fixture(t);
	const path = join(f.workspace, '旧报告.html');
	const html = '<h1>旧结论</h1><p>历史正文-可检索</p>';
	await writeFile(path, html);
	// 模拟首版：正文提取不可用，只落原件与占位笔记。
	const legacy = await prepareArchiveItem(f.record, { kind: 'file', path }, { htmlExtract: async () => ({ ok: false, text: '' }) });
	const first = await publishArchiveItem({ ...f, htmlExtract: async () => ({ ok: false, text: '' }) }, legacy);
	const before = await readFile(join(f.vaultRoot, first.note), 'utf8');
	assert.match(before, /仅原件，未提取正文/);
	const current = await prepareArchiveItem(f.record, { kind: 'file', path });
	assert.equal(current.key, legacy.key);
	const second = await publishArchiveItem(f, current);
	assert.equal(second.note, first.note);
	const after = await readFile(join(f.vaultRoot, first.note), 'utf8');
	assert.ok(after.includes('历史正文-可检索'));
	assert.ok(!after.includes('仅原件，未提取正文'));
	assert.equal((await readdir(f.notes)).length, 1);
 });

test('启动修复只给托管的 HTML 占位笔记补正文', async t => {
	const f = await fixture(t);
	const path = join(f.workspace, '历史报告.html');
	const html = '<h1>历史结论</h1><p>历史正文-启动修复</p><script>bad()</script><style>p{color:red}</style>';
	await writeFile(path, html);
	const bad = async () => ({ ok: false, text: '' });
	const legacy = await prepareArchiveItem(f.record, { kind: 'file', path }, { htmlExtract: bad });
	const first = await publishArchiveItem({ ...f, htmlExtract: bad }, legacy);
	const note = join(f.vaultRoot, first.note);
	assert.match(await readFile(note, 'utf8'), /仅原件，未提取正文/);
	const manual = join(f.notes, '人工笔记.md');
	await writeFile(manual, '仅原件，未提取正文。\n不要改我');
	const result = await repairArchiveHtmlNotes(f.vaultRoot);
	assert.equal(result.repaired, 1);
	const after = await readFile(note, 'utf8');
	assert.ok(after.includes('历史正文-启动修复'));
	assert.ok(!after.includes('仅原件，未提取正文'));
	assert.ok(!after.includes('bad()'));
	assert.ok(!after.includes('color:red'));
	assert.match(after, /查看保留的原件/);
	assert.match(after, /## 交付来源/);
	assert.equal(await readFile(manual, 'utf8'), '仅原件，未提取正文。\n不要改我');
	assert.equal((await repairArchiveHtmlNotes(f.vaultRoot)).repaired, 0);
	assert.equal((await readdir(f.notes)).length, 2);
 });

test('目标分类不能被链接重定向，且不能在库外落盘', async t => {
	const f = await fixture(t);
	const other = join(f.root, 'other');
	await mkdir(other);
	await symlink(other, join(f.vaultRoot,'知识库列表','误选'), process.platform === 'win32' ? 'junction' : 'dir');
	const p = await prepareArchiveItem(f.record, {kind:'text',text:'只允许写已选目标'});
	await assert.rejects(publishArchiveItem({...f, category:'知识库列表/误选'},p),/unsafe-target/);
	assert.deepEqual(await readdir(other), []);
});
