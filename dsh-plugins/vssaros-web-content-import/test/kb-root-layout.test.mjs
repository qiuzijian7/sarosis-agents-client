// @vssaros/dsh-web-content-import — P0-1 统一根解析与 raw 落盘回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-web-content-import/test/kb-root-layout.test.mjs
//
// 覆盖评审 §5.1.2 不变量 4「路径唯一解析」与 §6.3 G0-1：
//   ① .kb-root.json 单根 / ext-<hash> / 传统 ^\d{8,14}-[a-z0-9]+$ 三种 vault 标识都能解析；
//   ② 新写入一律落 数据源/raw/，绝不再写 <vault>/库/raw/；
//   ③ 存量 <vault>/库/raw/ 只读扫描（不删、不写）；
//   ④ 与 @vssaros/dsh-kb 的 kbRootConfig.js 口径一致。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { blockedReasonOf, canonicalizeUrl } from '../lib/core/routes.js';
import {
	KB_ROOT_CONFIG_FILE, LEGACY_RAW_DIR, RAW_DIR, isLegacyRawPath,
	legacyRawDirOf, listLegacyRawFiles, parseKbRootConfig, pickVaultDir,
	rawDirOf, resolveKbLayout, rootVaultIdOf, writeRawMarkdown,
} from '../lib/store.js';
import {
	LIBRARY_SUBDIR, NOTES_SUBDIR, defaultRootOf, parseRootConfig, rootVaultIdOf as kbRootVaultIdOf,
} from '../../vssaros-kb/lib/core/kbRootConfig.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-wci-layout-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const vaultOf = (name) => {
	const dir = join(sandbox, name);
	mkdirSync(join(dir, RAW_DIR), { recursive: true });
	return dir;
};

test('根配置解析与 @vssaros/dsh-kb 的 kbRootConfig.js 逐案一致', () => {
	const cases = [
		'', '   ', '{}', 'not json', '{"path":42}',
		JSON.stringify({ version: 1, path: join(sandbox, '相对不行') }),
		JSON.stringify({ version: 1, path: 'relative/root' }),
		JSON.stringify({ version: 1, path: join(sandbox, 'a*b') }),
	];
	for (const text of cases) {
		assert.equal(parseKbRootConfig(text)?.path ?? null, parseRootConfig(text)?.path ?? null, text);
	}
	const good = JSON.stringify({ version: 1, path: join(sandbox, '我的知识库') });
	assert.equal(parseKbRootConfig(good).path, parseRootConfig(good).path);
	assert.equal(rootVaultIdOf(join(sandbox, '我的知识库')), kbRootVaultIdOf(join(sandbox, '我的知识库')));
	assert.equal(KB_ROOT_CONFIG_FILE, '.kb-root.json');
});

test('目录常量与 kb 侧真源一致：数据源/raw 是新落点，库/raw 只是存量只读', () => {
	assert.equal(RAW_DIR, `${LIBRARY_SUBDIR}/raw`);
	assert.equal(NOTES_SUBDIR, '知识库列表');
	assert.equal(LEGACY_RAW_DIR, '库/raw');
	assert.ok(isLegacyRawPath('库/raw/a.md'));
	assert.ok(!isLegacyRawPath('数据源/raw/a.md'));
});

test('.kb-root.json 单根 ⇒ 根直接当唯一 vault，raw 落 <root>/数据源/raw', async () => {
	const root = vaultOf('single-root');
	const dataRoot = join(sandbox, 'dr-single');
	mkdirSync(dataRoot, { recursive: true });
	writeFileSync(join(dataRoot, KB_ROOT_CONFIG_FILE), JSON.stringify({ version: 1, path: root }), 'utf8');
	const layout = resolveKbLayout({}, { dataRoot, readConfig: p => readFileSync(p, 'utf8') });
	assert.equal(layout.mode, 'single-root');
	assert.equal(layout.root, root);
	assert.equal(layout.vaultDir, root);
	assert.equal(layout.vaultId, rootVaultIdOf(root));
	assert.equal(layout.rawDir, rawDirOf(root));
	assert.equal(layout.legacyRawDir, legacyRawDirOf(root));
	assert.ok(layout.vaultId.startsWith('ext-'));
	assert.equal(layout.rawDir, join(root, '数据源', 'raw'));
});

test('ext-<hash> 显式 vault 与 ext-<hash> 子目录都能被 pickVaultDir 选中', async () => {
	const root = join(sandbox, 'container-ext');
	const ext = rootVaultIdOf(join(sandbox, '另处'));
	mkdirSync(join(root, ext, RAW_DIR), { recursive: true });
	const picked = await pickVaultDir(root, ext);
	assert.equal(picked.id, ext);
	assert.equal(picked.dir, join(root, ext));
	assert.equal(picked.rawDir, join(root, ext, '数据源', 'raw'));
	assert.equal(picked.legacyRawDir, join(root, ext, '库', 'raw'));
	const auto = await pickVaultDir(root);
	assert.equal(auto.id, ext);
});

test('传统 ^\\d{8,14}-[a-z0-9]+$ vault 标识仍可读（存量容器库）', async () => {
	const root = join(sandbox, 'container-legacy');
	const id = '20261102123456-abc123';
	mkdirSync(join(root, id), { recursive: true });
	const picked = await pickVaultDir(root, id);
	assert.equal(picked.id, id);
	assert.equal(picked.rawDir, join(root, id, '数据源', 'raw'));
	assert.ok(!picked.error);
});

test('显式 vault 非法形态 / 不存在 ⇒ 如实报 error，不猜目录', async () => {
	const root = join(sandbox, 'container-bad');
	mkdirSync(root, { recursive: true });
	assert.match((await pickVaultDir(root, '../escape')).error, /不合法/);
	assert.match((await pickVaultDir(root, 'ext-deadbeef')).error, /没有这个库/);
});

test('缺省根 = <数据根>/knowledge-base（无 .kb-root.json、无 config.kbRoot）', () => {
	const dataRoot = join(sandbox, 'dr-default');
	const layout = resolveKbLayout({}, { dataRoot, readConfig: () => { throw new Error('ENOENT'); } });
	assert.equal(layout.root, defaultRootOf(dataRoot));
	assert.equal(layout.mode, 'container');
	assert.equal(layout.configFile, join(dataRoot, KB_ROOT_CONFIG_FILE));
});

test('★ writeRawMarkdown 只写 数据源/raw/，绝不向 库/raw/ 写入新文件', async () => {
	const dir = vaultOf('write-target');
	mkdirSync(join(dir, '库', 'raw'), { recursive: true });
	writeFileSync(join(dir, '库', 'raw', 'old.md'), '存量', 'utf8');
	const file = await writeRawMarkdown(dir, '单元测试slug', '# 你好', { writeAtomic: async (f, t) => writeFileSync(f, t) });
	assert.equal(file, join(dir, '数据源', 'raw', '单元测试slug.md'));
	assert.equal(readFileSync(file, 'utf8'), '# 你好');
	assert.equal(readFileSync(join(dir, '库', 'raw', 'old.md'), 'utf8'), '存量');
	assert.equal((await listLegacyRawFiles(dir)).length, 1);
});

test('canonicalizeUrl：去跟踪参数、保留 xsec_token、平台判定与 blocked 原因结构', () => {
	const u = 'https://www.xiaohongshu.com/explore/abc?xsec_token=ABC&utm_source=share&from=qr#frag';
	const r = canonicalizeUrl(u);
	assert.equal(r.ok, true);
	assert.match(r.canonical, /xsec_token=ABC/);
	assert.ok(!r.canonical.includes('utm_source'));
	assert.equal(r.platform, 'xiaohongshu');
	assert.equal(canonicalizeUrl('not-a-url').ok, false);
	assert.deepEqual(blockedReasonOf({ kind: 'login-required', reason: '登录墙' }, { id: 'xiaohongshu', needsLogin: true }),
		{ kind: 'login-required', reason: '登录墙', platform: 'xiaohongshu', needsLogin: true });
});

test('listLegacyRawFiles 只读扫描存量 库/raw，返回哈希与映射，不删除旧目录', async () => {
	const dir = vaultOf('legacy-scan');
	mkdirSync(join(dir, '库', 'raw', 'assets'), { recursive: true });
	writeFileSync(join(dir, '库', 'raw', 'a.md'), 'A', 'utf8');
	writeFileSync(join(dir, '库', 'raw', 'assets', 'b.png'), 'B', 'utf8');
	const list = await listLegacyRawFiles(dir);
	assert.equal(list.length, 2);
	assert.ok(list.every(item => item.rel.startsWith('库/raw/')));
	assert.ok(list.every(item => /^[a-f0-9]{64}$/.test(item.sha256)));
	assert.ok(list.every(item => item.suggested.startsWith('数据源/raw/')));
	assert.ok(readFileSync(join(dir, '库', 'raw', 'a.md'), 'utf8') === 'A');
});
