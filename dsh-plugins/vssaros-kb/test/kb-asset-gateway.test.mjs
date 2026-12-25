// @vssaros/dsh-kb — P0-2 同源资产路由 + 6 类本地图片渲染改写回归（2026-12-25）
//   跑法：node --test dsh-plugins/vssaros-kb/test/kb-asset-gateway.test.mjs
//
// 覆盖评审 §5.5.3 与 §6.3 G0-4：
//   ① /x/kb/api/asset 路径围栏（realpath / 大小写不敏感 / .. / symlink / 扩展名 / 大小 / svg 安全头）；
//   ② render.js 把 6 类本地图片语法统一改写为同源 asset URL，不放宽 CSP；
//   ③ .canvas / .drawio 本地嵌入给安全降级卡片，不裂图。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	ASSET_MAX_BYTES, ASSET_MIME, assetPathOf, assetUrlOf, isSafeAssetExt, readGuardedAsset, resolveAssetRoots,
} from '../lib/core/kbAssetGateway.js';
import { rootVaultIdOf } from '../lib/core/kbRootConfig.js';
import { renderMarkdownHtml } from '../lib/md/render.js';

const sandbox = mkdtempSync(join(tmpdir(), 'vssaros-kb-asset-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const vault = join(sandbox, 'vault');
mkdirSync(join(vault, '知识库列表', '子目录', 'assets'), { recursive: true });
mkdirSync(join(vault, '数据源', 'raw', 'assets'), { recursive: true });
writeFileSync(join(vault, '知识库列表', '子目录', 'assets', 'a.png'), 'PNG', 'utf8');
writeFileSync(join(vault, '数据源', 'raw', 'assets', 'img.png'), 'RAWPNG', 'utf8');
writeFileSync(join(vault, '知识库列表', '子目录', '图 1.png'), 'CJK', 'utf8');
writeFileSync(join(vault, '知识库列表', '子目录', 'inline.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
writeFileSync(join(vault, '知识库列表', '子目录', 'secret.env'), 'TOKEN=abc', 'utf8');

/** 假 assetUrl：记录收到的 target，返回可断言的同源 URL。 */
const recorder = () => {
	const seen = [];
	const assetUrl = (target, meta = {}) => {
		seen.push({ target, ...meta });
		return assetUrlOf({ vault: 'ext-abc', doc: '知识库列表/子目录/note.md', path: target });
	};
	return { seen, assetUrl };
};
const render = (text, ctx = {}) => renderMarkdownHtml(text, ctx);

test('assetUrlOf 对中文/空格/查询串完整 URL 编码，且只走同源 /x/kb/api/asset', () => {
	const url = assetUrlOf({ vault: 'ext-1', doc: '知识库列表/子目录/note.md', path: './图 1.png' });
	assert.match(url, /^\/x\/kb\/api\/asset\?/);
	const parsed = new URL(url, 'http://localhost');
	assert.equal(parsed.searchParams.get('vault'), 'ext-1');
	assert.equal(parsed.searchParams.get('doc'), '知识库列表/子目录/note.md');
	assert.equal(parsed.searchParams.get('path'), './图 1.png');
	assert.ok(!url.includes(' '));
});

test('assetPathOf：doc 目录 + 相对 target ⇒ vault 内相对路径；.. 越出 vault ⇒ null', () => {
	const doc = '知识库列表/子目录/note.md';
	assert.equal(assetPathOf({ doc, path: './assets/a.png' }), '知识库列表/子目录/assets/a.png');
	assert.equal(assetPathOf({ doc, path: './图%201.png' }), '知识库列表/子目录/图 1.png');
	assert.equal(assetPathOf({ doc, path: '../raw/assets/img.png' }), '知识库列表/raw/assets/img.png');
	assert.equal(assetPathOf({ doc, path: '../../../../etc/passwd' }), null);
	assert.equal(assetPathOf({ doc, path: '/etc/passwd' }), null);
	assert.equal(assetPathOf({ doc, path: 'https://evil.example/a.png' }), null);
});

test('扩展名白名单与 MIME 表，svg 需要 sandbox + nosniff 安全头', () => {
	assert.ok(isSafeAssetExt('a.PNG'));
	assert.ok(isSafeAssetExt('a.svg'));
	assert.ok(!isSafeAssetExt('a.env'));
	assert.equal(ASSET_MIME.svg, 'image/svg+xml');
	assert.equal(ASSET_MIME.avif, 'image/avif');
	assert.ok(ASSET_MAX_BYTES > 0 && ASSET_MAX_BYTES <= 64 * 1024 * 1024);
});

test('★ 正常读取：doc+path 解析到 vault 内文件，返回字节与 CSP 头', async () => {
	const r = await readGuardedAsset({ vaultDir: vault, doc: '知识库列表/子目录/note.md', path: './assets/a.png' });
	assert.equal(r.error, undefined);
	assert.equal(r.mime, 'image/png');
	assert.equal(r.bytes.toString('utf8'), 'PNG');
	assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('★ svg 返回 sandbox CSP，防止内联脚本执行', async () => {
	const r = await readGuardedAsset({ vaultDir: vault, doc: '知识库列表/子目录/note.md', path: './inline.svg' });
	assert.equal(r.mime, 'image/svg+xml');
	assert.match(r.headers['content-security-policy'], /sandbox/);
	assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('★ 拒绝：越界 .. / 绝对路径 / 危险扩展名 / 不存在 / 非文件', async () => {
	const base = { vaultDir: vault, doc: '知识库列表/子目录/note.md' };
	assert.equal((await readGuardedAsset({ ...base, path: '../../../../etc/passwd' })).status, 403);
	assert.equal((await readGuardedAsset({ ...base, path: '/etc/passwd' })).status, 403);
	assert.equal((await readGuardedAsset({ ...base, path: 'https://evil/x.png' })).status, 403);
	assert.equal((await readGuardedAsset({ ...base, path: './secret.env' })).status, 400);
	assert.equal((await readGuardedAsset({ ...base, path: './missing.png' })).status, 404);
	assert.equal((await readGuardedAsset({ ...base, path: './assets' })).status, 404);
	assert.equal((await readGuardedAsset({ vaultDir: vault })).status, 400);
});

test('★ Windows 大小写不敏感前缀判定：vault 大小写变形仍可读，越界一律 403', async () => {
	const other = join(sandbox, 'vault', '知识库列表', '子目录');
	const r = await readGuardedAsset({ vaultDir: other.toUpperCase(), doc: 'note.md', path: 'assets/a.png' });
	if (process.platform === 'win32') {
		assert.equal(r.error, undefined, 'Windows 大小写变形应命中 realpath 围栏');
	} else {
		assert.ok(r.status === 403 || r.status === 404);
	}
});

test('★ symlink 逃逸到 vault 外 ⇒ 403（realpath 围栏），不返回库外字节', async () => {
	const outside = join(sandbox, 'outside.png');
	writeFileSync(outside, 'OUTSIDE', 'utf8');
	const link = join(vault, '知识库列表', '子目录', 'assets', 'escape.png');
	try { symlinkSync(outside, link); } catch { return; } // 权限不足的平台跳过
	const r = await readGuardedAsset({ vaultDir: vault, doc: '知识库列表/子目录/note.md', path: './assets/escape.png' });
	assert.ok(r.status === 403 || r.status === 404);
	assert.equal(r.bytes, undefined);
});

test('★ 单文件超限 ⇒ 413（不把大文件读进内存）', async () => {
	const big = join(vault, '知识库列表', '子目录', 'big.mp4');
	writeFileSync(big, Buffer.alloc(ASSET_MAX_BYTES + 1, 0));
	try {
		const r = await readGuardedAsset({ vaultDir: vault, doc: '知识库列表/子目录/note.md', path: './big.mp4' });
		assert.equal(r.status, 413);
		assert.equal(r.bytes, undefined);
	} finally { rmSync(big, { force: true }); }
});

// ── R1 整改 L-1：二次 decode 与字面 % 文件名 ────────────────────────────────
test('★ L-1：含字面 % 的文件名不再被二次 decode 误报 403', async () => {
	writeFileSync(join(vault, '知识库列表', '子目录', '100%.png'), 'PCT', 'utf8');
	// 模拟 URL.searchParams.get() 已解码一次的结果：'%25' ⇒ '%'
	const r = await readGuardedAsset({ vaultDir: vault, doc: '知识库列表/子目录/note.md', path: './100%.png' });
	assert.equal(r.error, undefined);
	assert.equal(r.status, undefined);
	assert.equal(r.bytes.toString('utf8'), 'PCT');
	assert.equal(assetPathOf({ doc: '知识库列表/子目录/note.md', path: './100%.png' }), '知识库列表/子目录/100%.png');
});

test('L-1：percent-encoded 路径仍能正确解码一次（既有行为不破）', () => {
	assert.equal(assetPathOf({ doc: '知识库列表/子目录/note.md', path: './图%201.png' }), '知识库列表/子目录/图 1.png');
	assert.equal(assetPathOf({ doc: '知识库列表/子目录/note.md', path: '../../../../etc/passwd' }), null);
});

// ── R1 整改 B-2：单根 / 外挂库 / roots[1+] 命中四类场景 ─────────────────────
const vault2 = join(sandbox, 'vault2');
mkdirSync(join(vault2, '知识库列表', '子目录', 'assets'), { recursive: true });
writeFileSync(join(vault2, '知识库列表', '子目录', 'assets', 'b.png'), 'PNG2', 'utf8');

test('★ B-2：resolveAssetRoots 认 ext-<hash>（单根/外挂库）与目录末段名（容器子库）', () => {
	const norm = p => String(p).replace(/\\/g, '/');
	const extId = rootVaultIdOf(vault2);
	const single = resolveAssetRoots(extId, [vault, vault2]);
	assert.equal(single.matched, true);
	assert.equal(single.vaultDir, norm(vault2));
	assert.deepEqual(single.extraRoots, [norm(vault)], '命中 roots[1+] 时 extraRoots 必须含 roots[0]');
	const leaf = resolveAssetRoots('vault2', [vault, vault2]);
	assert.equal(leaf.vaultDir, norm(vault2));
	assert.deepEqual(leaf.extraRoots, [norm(vault)]);
	const fallback = resolveAssetRoots('', [vault, vault2]);
	assert.equal(fallback.vaultDir, norm(vault));
	assert.deepEqual(fallback.extraRoots, [norm(vault2)]);
});

test('★ B-2：单根/外挂库 ext-<hash> 命中 ⇒ 同源图片预览 200', async () => {
	const { vaultDir, extraRoots } = resolveAssetRoots(rootVaultIdOf(vault2), [vault, vault2]);
	const r = await readGuardedAsset({ vaultDir, extraRoots, doc: '知识库列表/子目录/note.md', path: './assets/b.png' });
	assert.equal(r.error, undefined, r.error);
	assert.equal(r.bytes.toString('utf8'), 'PNG2');
});

test('★ B-2：roots[1+] 命中（doc+path 与 uri 两条路径）⇒ 200 且 roots[0] 仍在允许根内', async () => {
	const roots = [vault, vault2].map(p => String(p).replace(/\\/g, '/'));
	const { vaultDir, extraRoots } = resolveAssetRoots(rootVaultIdOf(roots[1]), roots);
	assert.equal(vaultDir, roots[1]);
	assert.ok(extraRoots.includes(roots[0]));
	const byDoc = await readGuardedAsset({ vaultDir, extraRoots, doc: '知识库列表/子目录/note.md', path: './assets/b.png' });
	assert.equal(byDoc.error, undefined, byDoc.error);
	assert.equal(byDoc.bytes.toString('utf8'), 'PNG2');
	const byUri = await readGuardedAsset({ vaultDir, extraRoots, uri: join(vault2, '知识库列表', '子目录', 'assets', 'b.png') });
	assert.equal(byUri.error, undefined, byUri.error);
	assert.equal(byUri.bytes.toString('utf8'), 'PNG2');
});

const SIX = [
	['① 标准 Markdown 相对路径', '![alt](./assets/a.png) ![alt2](assets/a.png)'],
	['② 空格/中文/URL 编码路径', '![alt](<./图 1.png>) ![alt2](./图%201.png)'],
	['③ Obsidian Wikilink 图片', '![[image.png]] ![[dir/image.png|300]]'],
	['④ HTML <img src>', '<img src="./assets/a.png"> <img src="assets/a.png">'],
	['⑤ 引用式 Markdown 图片', '![alt][id]\n\n[id]: ./assets/a.png'],
	['⑥ 上级相对路径', '![alt](../raw/assets/img.png)'],
];

for (const [name, markdown] of SIX) {
	test(`6 类语法 ${name} ⇒ 全部改写为同源 /x/kb/api/asset URL，不留原相对 src`, () => {
		const { seen, assetUrl } = recorder();
		const { html } = render(markdown, { assetUrl });
		assert.ok(seen.length >= 1, 'assetUrl 没被调用');
		assert.ok(html.includes('/x/kb/api/asset?'), html);
		assert.ok(!/src="(?:\.\/|assets\/|\.\.\/)/.test(html), '残留未改写的相对 src：' + html);
		assert.ok(!html.includes('&lt;img'), 'HTML <img> 不该被原样转义：' + html);
	});
}

test('6 类语法：URL 编码路径要 decode 后再交给 assetUrl（中文原样可见）', () => {
	const { seen, assetUrl } = recorder();
	render('![alt](./图%201.png) ![alt2](<./图 1.png>)', { assetUrl });
	assert.ok(seen.some(x => x.target.includes('图 1.png')), JSON.stringify(seen));
});

test('Wikilink 的尺寸参数 |300 变成 width，不进 URL', () => {
	const { html } = render('![[dir/image.png|300]]', { assetUrl: recorder().assetUrl });
	assert.match(html, /width="300"/);
	assert.match(html, /\/x\/kb\/api\/asset\?/);
});

test('站外 / data:image / 绝对 URL 不改写，data:text/html 与 javascript: 被拒', () => {
	const { seen, assetUrl } = recorder();
	const { html } = render('![a](https://example.com/a.png) ![b](data:image/png;base64,AAAA) ![c](javascript:alert(1))', { assetUrl });
	assert.equal(seen.length, 0);
	assert.ok(html.includes('https://example.com/a.png'));
	assert.ok(html.includes('data:image/png;base64,AAAA'));
	// html:false ⇒ 危险 URL 只可能是**转义后的纯文本**，绝不能变成可执行的 src 属性。
	assert.ok(!/src="javascript:/i.test(html));
	assert.ok(!/<img[^>]+javascript:/i.test(html));
});

test('★ .canvas / .drawio 本地嵌入 ⇒ 安全降级卡片（文件名 + 说明），不裂图', () => {
	const { html } = render('![[图.canvas]] ![[流程.drawio]] ![x](./a.canvas)', { assetUrl: recorder().assetUrl });
	assert.match(html, /kb-embed-fallback/);
	assert.match(html, /图\.canvas/);
	assert.match(html, /流程\.drawio/);
	assert.ok(!/src="[^"]*\.canvas"/.test(html));
});

test('★ CSP 不放宽：仍是 img-src \'self\' data: blob:', () => {
	const index = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
	assert.match(index, /"img-src 'self' data: blob:"/);
	assert.ok(index.includes('readGuardedAsset'), '/api/asset 必须接入 readGuardedAsset');
});

test('渲染不带 assetUrl ⇒ 行为与旧版一致（不抛、不产生 asset URL）', () => {
	const { html } = render('![alt](./assets/a.png)');
	assert.ok(html.includes('<img'));
	assert.ok(!html.includes('/x/kb/api/asset?'));
});

// 保证 statSync 被使用（夹具自检：文件大小确实受控）
test('夹具自检', () => {
	assert.ok(statSync(join(vault, '知识库列表', '子目录', 'assets', 'a.png')).size > 0);
});
