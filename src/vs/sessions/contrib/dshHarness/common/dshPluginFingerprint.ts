/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 随包插件指纹（P0-1 缓存失效身份）。
 *
 * 只看 package.json + mtimeMs 会漏掉同版本改 `lib/*.js` / `assets/*` 的场景；这里对每个插件
 * 的实际负载内容做哈希（排除开发/测试/重型 vendor 与构建产物目录），并在传入 profileDir 时
 * 额外纳入已装副本的内容哈希（覆盖运行时热补丁 / 商城安装 / 本地覆盖）。
 */

import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'fs';
import { join } from 'path';
import { normalizePluginContent, PLUGIN_CONTENT_EXCLUDED_DIRS, PLUGIN_CONTENT_EXCLUDED_FILE } from './dshPluginContentHash.js';

const FINGERPRINT_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
	...PLUGIN_CONTENT_EXCLUDED_DIRS,
	'vendor',
	'.dist',
	'.build',
	'mockup',
	'docs',
]);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 插件实际负载指纹（不含 mtime/ctime/顺序）。 */
function computePluginFingerprintDigest(root: string): string | undefined {
	if (!existsSync(join(root, 'package.json'))) {
		return undefined;
	}
	const devWorkspace = existsSync(join(root, 'dev', 'package.json'));
	const files: string[] = [];
	const links = new Map<string, string>();
	const walk = (relative: string): void => {
		const directory = relative ? join(root, ...relative.split('/')) : root;
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isSymbolicLink()) {
				try { links.set(rel, readlinkSync(join(directory, entry.name))); } catch { links.set(rel, 'unreadable'); }
				continue;
			}
			if (entry.isDirectory()) {
				if (FINGERPRINT_EXCLUDED_DIRS.has(entry.name)) {
					continue;
				}
				if (!relative && devWorkspace && entry.name === 'dev') {
					continue;
				}
				walk(rel);
			} else if (entry.isFile()) {
				if (PLUGIN_CONTENT_EXCLUDED_FILE.test(entry.name)) {
					continue;
				}
				files.push(rel);
			}
		}
	};
	walk('');
	files.sort(compareText);
	const digest = createHash('sha256');
	for (const file of files) {
		const content = normalizePluginContent(readFileSync(join(root, ...file.split('/'))), file);
		digest.update(`${file}\0${createHash('sha256').update(content).digest('hex')}\n`);
	}
	for (const rel of [...links.keys()].sort(compareText)) {
		digest.update(`@link:${rel}\0${links.get(rel)}\n`);
	}
	return digest.digest('hex');
}

/**
 * 聚合随包插件（及可选 profile 已装副本）的内容指纹。
 * `pluginsRoot` 不存在或没有任何有效插件时返回 undefined。
 */
export function computePluginsFingerprint(pluginsRoot: string, profileDir?: string): string | undefined {
	try {
		if (!existsSync(pluginsRoot)) {
			return undefined;
		}
		const dirNames = readdirSync(pluginsRoot, { withFileTypes: true })
			.filter(entry => entry.isDirectory())
			.map(entry => entry.name)
			.sort(compareText);
		const rows: string[] = [];
		for (const dirName of dirNames) {
			const dir = join(pluginsRoot, dirName);
			const pkgPath = join(dir, 'package.json');
			if (!existsSync(pkgPath)) {
				continue;
			}
			let name = dirName;
			let version = '';
			try {
				const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: unknown; version?: unknown };
				if (typeof parsed?.name === 'string' && parsed.name) {
					name = parsed.name;
				}
				if (typeof parsed?.version === 'string') {
					version = parsed.version;
				}
			} catch { /* 坏 json 仍按内容计入 */ }
			const bundledHash = computePluginFingerprintDigest(dir);
			if (!bundledHash) {
				continue;
			}
			let installedHash = '';
			if (profileDir) {
				const installedDir = join(profileDir, 'node_modules', ...name.split('/'));
				if (existsSync(join(installedDir, 'package.json'))) {
					try {
						installedHash = computePluginFingerprintDigest(installedDir) ?? 'unreadable';
					} catch {
						installedHash = 'unreadable';
					}
				}
			}
			rows.push(`${dirName}\0${name}\0${version}\0${bundledHash}\0${installedHash}`);
		}
		if (!rows.length) {
			return undefined;
		}
		return createHash('sha256').update(rows.join('\n')).digest('hex');
	} catch {
		return undefined;
	}
}
