import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareArchiveItem, publishArchiveItem } from '../lib/core/kbSessionArchiveWriter.js';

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
	for(const ext of ['.html','.docx']) {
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

test('目标分类不能被链接重定向，且不能在库外落盘', async t => {
	const f = await fixture(t);
	const other = join(f.root, 'other');
	await mkdir(other);
	await symlink(other, join(f.vaultRoot,'知识库列表','误选'), process.platform === 'win32' ? 'junction' : 'dir');
	const p = await prepareArchiveItem(f.record, {kind:'text',text:'只允许写已选目标'});
	await assert.rejects(publishArchiveItem({...f, category:'知识库列表/误选'},p),/unsafe-target/);
	assert.deepEqual(await readdir(other), []);
});
