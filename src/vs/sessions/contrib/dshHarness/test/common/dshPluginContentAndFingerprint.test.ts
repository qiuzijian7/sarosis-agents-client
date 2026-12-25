/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computePluginContentHash, normalizePluginContent } from '../../common/dshPluginContentHash.js';
import { computePluginsFingerprint } from '../../common/dshPluginFingerprint.js';
import { DshHostSupervisor } from '../../electron-main/dshHostSupervisor.js';
import { readPluginSourcesLedger } from '../../electron-main/dshPluginSourcesStore.js';

const write = (dir: string, file: string, content: string | Buffer): void => {
	const target = path.join(dir, file);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content);
};

function makePlugin(root: string, name = '@vssaros/dsh-demo', version = '1.0.0'): string {
	const dir = path.join(root, 'plugins', name.replace(/^@/, '').replace('/', '-'));
	write(dir, 'package.json', JSON.stringify({ name, version, main: 'lib/index.js' }));
	write(dir, 'lib/index.js', 'export const value = 1;\n');
	write(dir, 'assets/style.css', '.demo { color: red; }\n');
	write(dir, 'cordis.patch.yml', 'plugins: {}\n');
	return dir;
}

suite('插件内容哈希与随包指纹（H-1 / H-3 / M-2）', () => {
	let root: string;
	setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-plugin-hash-')); });
	teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

	test('全目录哈希覆盖非入口文件（cordis / assets）且文本 BOM/CRLF 归一', () => {
		const dir = makePlugin(root);
		const baseline = computePluginContentHash(dir);
		write(dir, 'cordis.patch.yml', 'plugins: { changed: true }\n');
		const cordisChanged = computePluginContentHash(dir);
		assert.notStrictEqual(cordisChanged, baseline);
		write(dir, 'cordis.patch.yml', 'plugins: {}\n');
		write(dir, 'assets/style.css', '.demo { color: blue; }\r\n');
		const cssChanged = computePluginContentHash(dir);
		assert.notStrictEqual(cssChanged, baseline);
		// 文本 CSS 仅 CRLF 差异应归一为同哈希
		write(dir, 'assets/style.css', '.demo { color: blue; }\n');
		assert.strictEqual(computePluginContentHash(dir), cssChanged);
	});

	test('二进制文件直接哈希原始 Buffer：CRLF/换行字节差异必须可检出（M-2）', () => {
		const dir = makePlugin(root);
		const wasmFile = path.join(dir, 'assets', 'demo.wasm');
		fs.writeFileSync(wasmFile, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x0d, 0x0a, 0x01]));
		const first = computePluginContentHash(dir);
		fs.writeFileSync(wasmFile, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x0a, 0x01]));
		assert.notStrictEqual(computePluginContentHash(dir), first, '二进制里的 0D 0A 不得被归一化');
		assert.deepStrictEqual(
			normalizePluginContent(Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0x0d, 0x0a]), 'x.bin'),
			Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0x0d, 0x0a]),
			'含 NUL 的未知扩展名二进制也必须原样哈希',
		);
	});

	test('symlink 不静默跳过：显式报错（平台不支持创建链接时跳过）', () => {
		const dir = makePlugin(root);
		try {
			fs.symlinkSync(path.join(dir, 'lib', 'index.js'), path.join(dir, 'lib', 'linked.js'), 'file');
		} catch {
			return;
		}
		assert.throws(() => computePluginContentHash(dir), /symlink/i);
	});

	test('排除目录本身是 symlink/junction 时跳过而不抛错，哈希不变（N-4）', () => {
		const dir = makePlugin(root);
		const baseline = computePluginContentHash(dir);
		const target = path.join(root, 'outside-excluded');
		fs.mkdirSync(target, { recursive: true });
		fs.writeFileSync(path.join(target, 'ignored.js'), 'ignored');
		try {
			fs.symlinkSync(target, path.join(dir, 'e2e'), 'junction');
		} catch {
			return; // Windows 无权限创建链接：跳过
		}
		assert.strictEqual(computePluginContentHash(dir), baseline, '排除目录为链接时不得抛错也不得改变哈希');
		// 非排除路径的 symlink 口径不变：仍显式抛错
		try {
			fs.symlinkSync(path.join(dir, 'lib', 'index.js'), path.join(dir, 'lib', 'linked.js'), 'file');
		} catch {
			return;
		}
		assert.throws(() => computePluginContentHash(dir), /symlink/i);
	});

	test('computePluginsFingerprint：同版本改 JS/CSS 必须变指纹，仅改 mtime 不变（H-1）', () => {
		const pluginsRoot = path.join(root, 'plugins');
		const dir = makePlugin(root);
		const profile = path.join(root, 'profile');
		const installed = path.join(profile, 'node_modules', '@vssaros', 'dsh-demo');
		fs.cpSync(dir, installed, { recursive: true });
		const first = computePluginsFingerprint(pluginsRoot, profile);
		assert.ok(first);

		// 仅修改 mtime 不应改变指纹
		const now = new Date(Date.now() + 60_000);
		fs.utimesSync(path.join(dir, 'package.json'), now, now);
		assert.strictEqual(computePluginsFingerprint(pluginsRoot, profile), first, '指纹不得依赖 mtime');

		write(dir, 'lib/index.js', 'export const value = 2;\n');
		const jsChanged = computePluginsFingerprint(pluginsRoot, profile);
		assert.notStrictEqual(jsChanged, first, '同版本修改 JS 必须改变指纹');
		write(dir, 'assets/style.css', '.demo { color: blue; }\n');
		const cssChanged = computePluginsFingerprint(pluginsRoot, profile);
		assert.notStrictEqual(cssChanged, jsChanged, '同版本修改 CSS 必须改变指纹');

		// 运行时热补丁/商城更新改的是 profile 已装副本 ⇒ 也必须改变指纹
		write(installed, 'lib/index.js', 'export const value = 3;\n');
		const installedChanged = computePluginsFingerprint(pluginsRoot, profile);
		assert.notStrictEqual(installedChanged, cssChanged, 'profile 已装副本内容变化必须改变指纹');
	});

	test('_auditBundledVersions 使用全目录内容哈希并检出非入口文件漂移（H-3）', () => {
		const bundledDir = makePlugin(path.join(root, 'bundled'));
		const profileDir = path.join(root, 'profile');
		const installedDir = path.join(profileDir, 'node_modules', '@vssaros', 'dsh-demo');
		fs.cpSync(bundledDir, installedDir, { recursive: true });
		// 同版本，仅非入口 cordis.patch.yml 不同
		write(installedDir, 'cordis.patch.yml', 'plugins: { drifted: true }\n');
		const proto = DshHostSupervisor.prototype as unknown as {
			_appendLog(line: string): void;
			_auditBundledVersions(plugins: readonly (readonly [string, string | undefined, string])[], profileDir: string): void;
		};
		const logs: string[] = [];
		const fake = Object.create(DshHostSupervisor.prototype) as typeof proto;
		fake._appendLog = line => logs.push(line);
		fake._auditBundledVersions([['@vssaros/dsh-demo', bundledDir, '演示插件']], profileDir);
		const text = logs.join('\n');
		assert.match(text, /hash 不一致/, '非入口文件漂移必须触发启动审计告警');
		assert.match(text, /version|版本 1\.0\.0/);
	});

	test('_recordBundledPluginSources 记录全目录 contentHash 而非入口 JS 哈希（H-3）', () => {
		const profileDir = path.join(root, 'ledger-profile');
		const installedDir = path.join(profileDir, 'node_modules', '@vssaros', 'dsh-memory');
		write(installedDir, 'package.json', JSON.stringify({ name: '@vssaros/dsh-memory', version: '0.3.83', main: 'lib/index.js' }));
		write(installedDir, 'lib/index.js', 'export const memory = 1;\n');
		write(installedDir, 'skills/memory.md', '# memory skill\n');
		const proto = DshHostSupervisor.prototype as unknown as {
			_appendLog(line: string): void;
			_recordBundledPluginSources(profileDir: string, names: readonly string[], source: 'bundled-seed', fallbackVersion?: (name: string) => string | undefined): void;
		};
		const fake = Object.create(DshHostSupervisor.prototype) as typeof proto;
		fake._appendLog = () => undefined;
		fake._recordBundledPluginSources(profileDir, ['@vssaros/dsh-memory'], 'bundled-seed');
		const ledger = readPluginSourcesLedger(profileDir);
		assert.strictEqual(ledger.ledger.plugins['@vssaros/dsh-memory'].contentHash, computePluginContentHash(installedDir));
	});
});
