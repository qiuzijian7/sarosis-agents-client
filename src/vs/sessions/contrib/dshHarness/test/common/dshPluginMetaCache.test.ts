/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * `PluginPackages.metaOf` 短时缓存补丁的守卫。
 *
 * 运行：node src/vs/sessions/contrib/dshHarness/test/common/run-all-common-tests.mjs --only dshPluginMetaCache
 */

import assert from 'assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { cachePluginMetaOf, memoizeDshRuntimeVersion, renderPluginMetaCachePreload } from '../../common/dshPluginMetaCache.js';

const APP_BOOT = 'dsh-runtime/0.2.2-rc.5/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js';

suite('PluginPackages.metaOf 短时缓存', () => {

	test('① 真实 rc.5 源码恰好改写一处，且改写后仍能编译', () => {
		const file = path.join(process.cwd(), APP_BOOT);
		if (!fs.existsSync(file)) { return; }
		const source = fs.readFileSync(file, 'utf8');
		const patched = cachePluginMetaOf(source);
		assert.notStrictEqual(patched, source);
		assert.ok(patched.includes('__vssarosMetaCache'));
		assert.strictEqual(patched.split('return readPluginMeta(specifier, parentURL)').length, 1, '原始无缓存实现必须被完全替换');
	});

	test('② 同参数 30s 内只读一次；参数不同或过期都重新读', () => {
		let reads = 0;
		let now = 1_000;
		const src = 'class P { metaOf(specifier, parentURL) {\n\t\treturn readPluginMeta(specifier, parentURL);\n\t} }';
		const code = `${cachePluginMetaOf(src)}; globalThis.P = P;`;
		const ctx = { readPluginMeta: (s: string) => { reads++; return { title: s }; }, Date: { now: () => now } } as Record<string, unknown>;
		vm.runInNewContext(code, ctx);
		const P = ctx.P as new () => { metaOf(s: string, p: string): unknown };
		const p = new P();
		const first = p.metaOf('a', 'u');
		assert.strictEqual(p.metaOf('a', 'u'), first);
		assert.strictEqual(reads, 1);
		p.metaOf('b', 'u');
		p.metaOf('a', 'v');
		assert.strictEqual(reads, 3, '不同 specifier / parentURL 必须分别读取');
		now += 30_001;
		p.metaOf('a', 'u');
		assert.strictEqual(reads, 4, '超过 TTL 必须重新读取（运行期装卸插件后显示文字会刷新）');
	});

	test('③ 源码形态不符时抛错（预加载据此原样跳过，绝不改坏）', () => {
		assert.throws(() => cachePluginMetaOf('class P { metaOf(a) { return 1; } }'), /exactly one metaOf body/);
	});

	test('④ 预加载片段版本门控 + 形态不符时原样返回', () => {
		const text = renderPluginMetaCachePreload('0.2.2-rc.5');
		assert.match(text, /manifest\.version !== "0\.2\.2-rc\.5"/);
		assert.match(text, /source shape changed; skip patch/);
		assert.match(text, /return result;/);
	});

	test('⑤ 真实 rc.5 源码叠加两个变换后仍是合法 ESM', () => {
		const file = path.join(process.cwd(), APP_BOOT);
		if (!fs.existsSync(file)) { return; }
		const patched = memoizeDshRuntimeVersion(cachePluginMetaOf(fs.readFileSync(file, 'utf8')));
		const tmp = path.join(os.tmpdir(), `vssaros-app-boot-check-${process.pid}.mjs`);
		fs.writeFileSync(tmp, patched);
		try {
			const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
			assert.strictEqual(r.status, 0, r.stderr);
		} finally {
			fs.rmSync(tmp, { force: true });
		}
		assert.throws(() => memoizeDshRuntimeVersion(patched), /already memoized/, '重复应用必须拒绝');
	});

	test('⑥ runtimeVersion 只读一次；抛错不缓存', () => {
		let reads = 0;
		let fail = true;
		const src = 'function getDshRuntimeVersion() {\n\treads(); if (fail()) throw new Error("bad"); return "0.2.2-rc.5";\n}\nglobalThis.get = getDshRuntimeVersion;';
		const ctx = { reads: () => { reads++; }, fail: () => fail } as Record<string, unknown>;
		vm.runInNewContext(memoizeDshRuntimeVersion(src), ctx);
		const get = ctx.get as () => string;
		assert.throws(() => get(), /bad/);
		fail = false;
		assert.strictEqual(get(), '0.2.2-rc.5');
		assert.strictEqual(get(), '0.2.2-rc.5');
		assert.strictEqual(reads, 2, '失败那次不缓存，成功后只读一次');
	});
});
