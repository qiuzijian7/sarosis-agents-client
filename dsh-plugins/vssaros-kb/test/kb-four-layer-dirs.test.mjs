// @vssaros/dsh-kb — P1-1 四层数据架构目录规范与 legacy 禁写回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-four-layer-dirs.test.mjs
//
// 覆盖评审 §5.1.1 目标分层 / §5.1.2 不变量 / §5.1.3 冲突与迁移策略：
//   ① L0–L3 常量与 classifyVaultLayer 分层（含 知识库列表/wiki 新规范、<topic>、会话交付 兼容）；
//   ② legacy 库/笔记 只读兼容，禁止新写入；
//   ③ ensureFourLayerDirs 只建新目录、resolveLayerPath 围栏、既有 resolveRawPath 不回退。
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	FRAMEWORK_DIR, LAYER_DIRS, LAYER_ORDER, MOC_FILE, RAW_DIR, STUDY_DOCS_DIR, WIKI_DIR,
	assertWritableLayer, classifyVaultLayer, ensureFourLayerDirs, isLegacyLayerPath,
	resolveLayerPath, resolveRawPath, LIBRARY_DIR_LEGACY, NOTES_DIR, NOTES_DIR_LEGACY,
} from '../lib/core/kb.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-kb-layers-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

test('四层常量：L0 数据源/raw、L1 知识库列表、L2 .kb/framework + 知识体系.md、L3 study-docs', () => {
	assert.equal(LAYER_DIRS.L0, '数据源/raw');
	assert.equal(LAYER_DIRS.L1, '知识库列表');
	assert.equal(LAYER_DIRS.L1_WIKI, '知识库列表/wiki');
	assert.equal(LAYER_DIRS.L2, '.kb/framework');
	assert.equal(LAYER_DIRS.L2_MOC, '知识库列表/知识体系.md');
	assert.equal(LAYER_DIRS.L3, '知识库列表/study-docs');
	assert.deepEqual([...LAYER_ORDER], ['L0', 'L1', 'L2', 'L3']);
	assert.equal(RAW_DIR, LAYER_DIRS.L0);
	assert.equal(NOTES_DIR, LAYER_DIRS.L1);
	assert.equal(FRAMEWORK_DIR, LAYER_DIRS.L2);
	assert.equal(MOC_FILE, LAYER_DIRS.L2_MOC);
	assert.equal(STUDY_DOCS_DIR, LAYER_DIRS.L3);
	assert.equal(WIKI_DIR, LAYER_DIRS.L1_WIKI);
});

test('classifyVaultLayer：四层与 legacy / unknown 归类', () => {
	const cases = [
		['数据源/raw/a.md', 'L0'], ['数据源/raw/.ingest/x.json', 'L0'],
		['知识库列表/概念/A.md', 'L1'], ['知识库列表/wiki/概念/A.md', 'L1'],
		['知识库列表/会话交付/交付.md', 'L1'], ['知识库列表/index.md', 'L1'],
		['.kb/framework/framework-graph.json', 'L2'], ['.kb/framework/review-queue.json', 'L2'],
		['知识库列表/知识体系.md', 'L2'],
		['知识库列表/study-docs/学习A.md', 'L3'],
		['库/raw/a.md', 'legacy'], ['笔记/旧笔记.md', 'legacy'],
		['.kb/kernel.json', 'unknown'], ['../outside.md', 'unknown'],
	];
	for (const [rel, layer] of cases) {
		assert.equal(classifyVaultLayer(rel).layer, layer, rel);
	}
	assert.equal(classifyVaultLayer('知识库列表/知识体系.md').dir, MOC_FILE);
	assert.equal(classifyVaultLayer('知识库列表/study-docs/x.md').dir, STUDY_DOCS_DIR);
});

test('★ 既有 知识库列表/<topic> 与 会话交付 完整兼容 L1（不破坏 wikilink 与路由）', () => {
	for (const rel of ['知识库列表/UE5/09_UI与Slate/优化.md', '知识库列表/会话交付/交付.md', '知识库列表/wiki/新规范.md']) {
		const info = classifyVaultLayer(rel);
		assert.equal(info.layer, 'L1');
		assert.equal(info.writable, true);
		assert.equal(info.legacy, false);
	}
});

test('★ legacy 库/笔记 只读兼容：isLegacyLayerPath 命中，assertWritableLayer 一律拒绝', () => {
	assert.ok(isLegacyLayerPath('库/raw/a.md'));
	assert.ok(isLegacyLayerPath('笔记/旧.md'));
	assert.ok(!isLegacyLayerPath('数据源/raw/a.md'));
	assert.equal(classifyVaultLayer('库/raw/a.md').writable, false);
	for (const rel of ['库/raw/a.md', '笔记/旧.md', '库/概念/A.md']) {
		const check = assertWritableLayer(rel);
		assert.equal(check.ok, false, rel);
		assert.match(check.why, /禁止新写入 legacy 目录/);
	}
	assert.equal(assertWritableLayer('数据源/raw/a.md').ok, true);
	assert.equal(assertWritableLayer('.kb/framework/framework-graph.json').layer, 'L2');
});

test('resolveLayerPath：拒 .. / 绝对路径 / 越层 / legacy，正确解析层内绝对路径', () => {
	const root = 'D:/vault';
	assert.match(resolveLayerPath(root, '../x').why, /路径无效/);
	assert.match(resolveLayerPath(root, 'D:/outside/x.md').why, /路径无效/);
	assert.match(resolveLayerPath(root, '库/raw/a.md').why, /legacy/);
	assert.equal(resolveLayerPath(root, '数据源/raw/a.md', 'L3').layer, 'L0');
	assert.match(resolveLayerPath(root, '数据源/raw/a.md', 'L3').why, /不属于 L3/);
	const r = resolveLayerPath(root, '知识库列表/study-docs/学习.md', 'L3');
	assert.equal(r.abs, 'D:/vault/知识库列表/study-docs/学习.md');
	assert.equal(r.layer, 'L3');
	assert.equal(r.why, '');
});

test('ensureFourLayerDirs 只建五类新目录，绝不创建 legacy 目录', async () => {
	const vault = join(sandbox, 'vault');
	mkdirSync(vault, { recursive: true });
	const { created, skipped } = await ensureFourLayerDirs(vault);
	assert.deepEqual(created, [LAYER_DIRS.L0, LAYER_DIRS.L1, LAYER_DIRS.L1_WIKI, LAYER_DIRS.L2, LAYER_DIRS.L3]);
	assert.deepEqual(skipped, []);
	for (const dir of created) { assert.ok(existsSync(join(vault, ...dir.split('/'))), dir); }
	assert.ok(!existsSync(join(vault, LIBRARY_DIR_LEGACY)));
	assert.ok(!existsSync(join(vault, NOTES_DIR_LEGACY)));
	// 幂等：再跑一次不报错、创建的仍是同一批目录。
	assert.deepEqual((await ensureFourLayerDirs(vault)).created, created);
});

test('ensureFourLayerDirs 支持注入 mkdir（守卫/单测零真实 I/O）', async () => {
	const made = [];
	const { created } = await ensureFourLayerDirs('X:/vault', { mkdir: async (p) => { made.push(p); } });
	assert.equal(created.length, 5);
	assert.equal(made.length, 5);
	assert.ok(made.every(p => p.startsWith('X:/vault/')));
	assert.ok(made.every(p => !p.includes('/库/') && !p.includes('/笔记/')));
});

test('既有 resolveRawPath 未被四层改造破坏（库区其它分类仍不可写）', () => {
	assert.equal(resolveRawPath('D:/vault', '数据源/raw/a.md').inside, true);
	assert.equal(resolveRawPath('D:/vault', '数据源/概念/a.md').inside, false);
	assert.match(resolveRawPath('D:/vault', '../x.md').why, /路径无效/);
});

test('存量 legacy 目录里的内容仍可只读（分层判定不删不改）', () => {
	const vault = join(sandbox, 'legacy-vault');
	mkdirSync(join(vault, '库', 'raw'), { recursive: true });
	writeFileSync(join(vault, '库', 'raw', 'old.md'), '存量', 'utf8');
	assert.equal(readFileSync(join(vault, '库', 'raw', 'old.md'), 'utf8'), '存量');
	assert.equal(isLegacyLayerPath('库/raw/old.md'), true);
	assert.equal(assertWritableLayer('库/raw/new.md').ok, false);
});
