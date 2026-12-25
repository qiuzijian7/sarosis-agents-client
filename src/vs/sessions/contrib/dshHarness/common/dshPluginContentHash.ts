/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 插件完整负载内容哈希（P0-2 口径，主进程侧实现）。
 *
 * 与 `build/saros/seed-package.mjs` 的 `computePluginContentHash` 保持同一算法：
 * 按 POSIX 相对路径排序，覆盖随包可执行负载（package.json / cordis.*.yml / skills / locale /
 * assets / main 下 JS 与非入口资源）；排除 node_modules、.git、test(s)/__tests__、e2e、
 * dist.e2e 与 .test.* / .DS_Store。
 *
 * 文本文件做 BOM 剥离与 CRLF->LF 归一；二进制文件（已知二进制扩展名或含 NUL 字节）直接按
 * 原始 Buffer 哈希，避免把二进制里的 0D 0A 误归一化。symlink 不静默跳过：显式抛错，由调用方
 * 决定降级或报漂移；但排除目录本身是 symlink/junction 时按目录跳过，不抛错（N-4）。
 */

import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/** 与脚本侧 PLUGIN_CONTENT_EXCLUDED_DIRS 对齐（含 e2e / dist.e2e）。 */
export const PLUGIN_CONTENT_EXCLUDED_DIRS: ReadonlySet<string> = new Set(['node_modules', '.git', 'test', 'tests', '__tests__', 'e2e', 'dist.e2e']);
export const PLUGIN_CONTENT_EXCLUDED_FILE = /\.test\.[^/]+$|^\.DS_Store$/;

const BINARY_EXTENSION = /\.(?:wasm|png|jpe?g|gif|webp|ico|bmp|node|woff2?|ttf|otf|eot|zip|gz|tgz|tar|pdf|mp3|mp4|mov|webm|wav|ogg|dll|exe|so|dylib|bin|dat|sqlite|db|arrow|parquet|onnx|pt|safetensors)$/i;

function isBinaryPluginContent(file: string, bytes: Buffer): boolean {
	if (file && BINARY_EXTENSION.test(file)) {
		return true;
	}
	const limit = Math.min(bytes.length, 8192);
	for (let i = 0; i < limit; i++) {
		if (bytes[i] === 0) {
			return true;
		}
	}
	return false;
}

/** 文本文件去 UTF-8 BOM 并把 CRLF 归一为 LF；二进制文件原样返回。 */
export function normalizePluginContent(bytes: Buffer, file = ''): Buffer {
	if (isBinaryPluginContent(file, bytes)) {
		return bytes;
	}
	const start = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
	const text = bytes.subarray(start).toString('latin1').replace(/\r\n/g, '\n');
	return Buffer.from(text, 'latin1');
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 一个插件目录的完整内容哈希（sha256 hex）。读不到目录 / 遇到 symlink 会抛错。 */
export function computePluginContentHash(pluginDir: string): string {
	const root = pluginDir;
	const devWorkspace = existsSync(join(root, 'dev', 'package.json'));
	const files: string[] = [];
	const walk = (relative: string): void => {
		const directory = relative ? join(root, ...relative.split('/')) : root;
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			// N-4：排除目录先于 symlink 判断 —— 排除目录本身是 symlink/junction 时跳过而不抛错；
			// 非排除路径的 symlink 仍显式抛错（与 seed-package.mjs 同口径）。
			if (entry.isSymbolicLink() && PLUGIN_CONTENT_EXCLUDED_DIRS.has(entry.name)) {
				continue;
			}
			if (entry.isSymbolicLink()) {
				throw new Error(`Unsupported plugin payload symlink: ${rel}`);
			}
			if (entry.isDirectory()) {
				if (PLUGIN_CONTENT_EXCLUDED_DIRS.has(entry.name)) {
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
		const fileDigest = createHash('sha256').update(content).digest('hex');
		digest.update(`${file}\0${fileDigest}\n`);
	}
	return digest.digest('hex');
}
