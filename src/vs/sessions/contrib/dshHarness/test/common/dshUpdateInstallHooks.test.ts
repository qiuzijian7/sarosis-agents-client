/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Guards the native update preparation and rollback boundaries. */

import assert from 'assert';
import fs from 'node:fs';
import path from 'node:path';

const WIN32_UPDATE = 'src/vs/platform/update/electron-main/updateService.win32.ts';
const HOOKS = 'src/vs/platform/update/electron-main/updateInstallHooks.ts';
const CHANNEL = 'src/vs/sessions/contrib/dshHarness/electron-main/dshHarnessChannel.ts';

function read(rel: string): string {
	const abs = path.join(process.cwd(), rel);
	assert.ok(fs.existsSync(abs), `source missing: ${abs}`);
	return fs.readFileSync(abs, 'utf8');
}

function stripComments(s: string): string {
	return s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
}

/** 切出 `doApplyUpdate()` 的方法体（到下一个方法声明为止）。 */
function methodBody(src: string, signature: string): string {
	const at = src.indexOf(signature);
	assert.ok(at > 0, `找不到 ${signature} ✗`);
	const next = src.indexOf('\n\tprotected ', at + signature.length);
	const next2 = src.indexOf('\n\tprivate ', at + signature.length);
	const ends = [next, next2].filter(n => n > 0);
	return src.slice(at, ends.length ? Math.min(...ends) : at + 3000);
}

suite('Windows update preparation hooks', () => {

	test('staged setup starts without releasing the Host; explicit restart prepares before quit', () => {
		const src = stripComments(read(WIN32_UPDATE));
		const apply = methodBody(src, 'protected override async doApplyUpdate()');
		assert.match(apply, /if \(!staged\) \{\s*await runBeforeUpdateInstallHooks/);
		assert.ok(apply.includes('/stageupdate='));
		const restart = methodBody(src, 'private async restartStagedUpdate');
		assert.ok(restart.indexOf('await runBeforeUpdateInstallHooks(') < restart.indexOf('await this.lifecycleMainService.quit(true)'));
		assert.ok(restart.indexOf('await this.lifecycleMainService.quit(true)') < restart.indexOf('writeFileSync(stage.commitPath'));
		assert.match(restart, /await runAfterUpdateInstallAbortHooks/);
	});

	test('② 钩子必须带超时（卡死的钩子不许把安装拖死）', () => {
		const src = stripComments(read(HOOKS));
		assert.match(src, /BEFORE_UPDATE_HOOK_TIMEOUT_MS\s*=/, '必须定义超时常量 ✗');
		assert.match(src, /Promise\.race\(/, '必须用 Promise.race 兜超时（直接 await 会被卡住的钩子挂死）✗');
		assert.match(src, /timeoutMs = BEFORE_UPDATE_HOOK_TIMEOUT_MS/);
		assert.match(src, /cancellation\.cancel\(\)/);
		assert.match(src, /reject\(new Error\(/);
	});

	test('③ 钩子失败和超时必须拒绝安装', () => {
		const src = stripComments(read(HOOKS));
		const at = src.indexOf('export async function runBeforeUpdateInstallHooks(');
		assert.ok(at > 0);
		const body = src.slice(at);
		assert.match(body, /logService\?\.warn\(/);
		assert.match(body, /throw e;/);
		assert.match(body, /clearTimeout\(timer\)/);
	});

	test('sessions registers both safe shutdown preparation and rollback', () => {
		const code = read(CHANNEL).split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
		assert.match(code, /registerBeforeUpdateInstallHook\(\s*token => this\._prepareForAppUpdate\(token\),\s*\(\) => this\._abortAppUpdate\(\)/);
		const prepare = methodBody(code, 'private _prepareForAppUpdate(');
		assert.match(prepare, /this\._views\.beginAppUpdate\(\)[\s\S]+await this\._supervisor\.prepareForAppUpdate\(token,/);
	});

	test('⑤ platform 层的钩子文件不许反向依赖 sessions（分层）', () => {
		const src = read(HOOKS);
		const imports = src.split('\n').filter(l => /^import/.test(l));
		assert.ok(imports.length > 0, '找不到 import（守卫不能空跑）✗');
		for (const line of imports) {
			assert.ok(!/sessions/.test(line),
				`platform 层不许 import sessions（分层红线）：${line} ✗`);
		}
	});
});
