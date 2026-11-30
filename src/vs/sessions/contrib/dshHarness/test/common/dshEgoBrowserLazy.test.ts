/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { deferEgoBrowserStartupProbes, EGO_BROWSER_LAZY_VERSION, renderEgoBrowserLazyPreload } from '../../common/dshEgoBrowserLazy.js';

const EGO = 'dsh-plugins/dsh-ego-browser';

function nodeCheck(text: string): void {
	const tmp = path.join(os.tmpdir(), `vssaros-ego-lazy-${process.pid}-${Date.now()}.mjs`);
	fs.writeFileSync(tmp, text);
	try {
		const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
		assert.strictEqual(r.status, 0, r.stderr);
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}

suite('dsh-ego-browser 启动期探测延后到首次使用', () => {

	test('① 补丁核对的版本 = 随包 vendored 版本（升级 vendored 包时必须同步核对）', () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), EGO, 'package.json'), 'utf8'));
		assert.strictEqual(pkg.version, EGO_BROWSER_LAZY_VERSION);
	});

	test('② 真实源码三处恰好改写，结果仍是合法 ESM，且语义点都在', () => {
		const source = fs.readFileSync(path.join(process.cwd(), EGO, 'lib/index.js'), 'utf8');
		const patched = deferEgoBrowserStartupProbes(source);
		nodeCheck(patched);
		assert.ok(!/ffmpegManager\.check\(\{\n\t\tconfiguredPath: initialFfmpegConfig/.test(patched), 'apply 里不得再有启动期 FFmpeg 预热');
		assert.match(patched, /async function ensureWorker\(onlyRunning\) \{\n\t\tconst running = await launchedWorkerPort\(\);\n\t\tif \(onlyRunning === true\) return running;/);
		assert.match(patched, /async function pushConfig\(cfg\) \{\n\t\tconst port = await ensureWorker\(true\);\n\t\tif \(port === null\) return;/,
			'pushConfig 只推给已在运行的 worker，不得拉起');
		assert.ok((patched.match(/await ffmpegManager\?\.check\(\{/g) ?? []).length >= 2, '首次使用路径上的 check 必须保留');
	});

	test('③ 形态不符或重复应用 ⇒ 抛错（预加载据此整体跳过，绝不半改）', () => {
		assert.throws(() => deferEgoBrowserStartupProbes('export function apply() {}'), /expected exactly one match, found 0/);
		const source = fs.readFileSync(path.join(process.cwd(), EGO, 'lib/index.js'), 'utf8');
		assert.throws(() => deferEgoBrowserStartupProbes(deferEgoBrowserStartupProbes(source)), /already patched/);
	});

	test('④ 预加载片段语法合法、带版本门控，且与 TS 侧用同一份替换表', () => {
		const text = renderEgoBrowserLazyPreload();
		nodeCheck(text);
		assert.match(text, new RegExp(`manifest\\.version !== "${EGO_BROWSER_LAZY_VERSION.replace(/\./g, '\\.')}"`));
		assert.match(text, /skip patch/);
		assert.ok(text.includes('vssaros: FFmpeg probe deferred'));
		assert.ok(text.includes('ensureWorker(onlyRunning)'));
	});
});
