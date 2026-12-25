/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 插件安装来源账本的**磁盘存储**（electron-main 侧，`<profile>/.vssaros/plugin-sources.json`）。
 *
 * 解析/序列化与判定口径都在 `common/dshPluginSources.ts`（纯逻辑、可单测）；这里只做
 * 路径定位、读文件与原子写（临时文件 + rename，LF、无 BOM）。
 */

import { randomUUID } from 'crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import {
	IDshPluginSourceEntry,
	IDshPluginSourcesLedger,
	parsePluginSourcesLedger,
	serializePluginSourcesLedger,
	withPluginSource,
} from '../common/dshPluginSources.js';
import { computePluginContentHash } from '../common/dshPluginContentHash.js';

let tempSequence = 0;

/** Windows 安全软件/索引器可能短暂占锁 rename；短退避重试。 */
function renameWithRetry(from: string, to: string, attempts = 5): void {
	for (let attempt = 0; ; attempt++) {
		try {
			renameSync(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException)?.code;
			if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || attempt >= attempts - 1) {
				throw error;
			}
			const wait = new Int32Array(new SharedArrayBuffer(4));
			Atomics.wait(wait, 0, 0, 15 * (attempt + 1));
		}
	}
}

/** 账本文件路径：`<profileDir>/.vssaros/plugin-sources.json`。 */
export function pluginSourcesLedgerPath(profileDir: string): string {
	return join(profileDir, '.vssaros', 'plugin-sources.json');
}

/** 读账本；文件不存在或损坏 ⇒ 空账本 + `missingOrCorrupt: true`（绝不抛错阻断启动）。 */
export function readPluginSourcesLedger(profileDir: string): { ledger: IDshPluginSourcesLedger; missingOrCorrupt: boolean } {
	let raw: string | undefined;
	try {
		raw = readFileSync(pluginSourcesLedgerPath(profileDir), 'utf8');
	} catch {
		raw = undefined;
	}
	return parsePluginSourcesLedger(raw);
}

/**
 * 合并写入若干插件的来源条目（读-改-写，原子落位）。
 *
 * @returns 写入后的账本（合并结果）。
 */
export function recordPluginSources(
	profileDir: string,
	updates: Readonly<Record<string, IDshPluginSourceEntry>>,
): IDshPluginSourcesLedger {
	const { ledger } = readPluginSourcesLedger(profileDir);
	let next = ledger;
	for (const [name, entry] of Object.entries(updates)) {
		next = withPluginSource(next, name, entry);
	}
	const file = pluginSourcesLedgerPath(profileDir);
	mkdirSync(dirname(file), { recursive: true });
	// M-1：同毫秒并发写不再碰撞；失败分支清理遗留临时文件，避免传播 .tmp-* 垃圾。
	const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${++tempSequence}-${randomUUID().slice(0, 8)}`;
	try {
		writeFileSync(tmp, serializePluginSourcesLedger(next), 'utf8');
		renameWithRetry(tmp, file);
	} catch (error) {
		try { rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖原始错误 */ }
		throw error;
	}
	return next;
}

/** 读取已装插件的 package.json 版本（读不到返回 undefined）。 */
function readInstalledPluginVersion(installedDir: string): string | undefined {
	try {
		const pkg = JSON.parse(readFileSync(join(installedDir, 'package.json'), 'utf8')) as { version?: unknown };
		return typeof pkg?.version === 'string' && pkg.version ? pkg.version : undefined;
	} catch {
		return undefined;
	}
}

/**
 * H-2：商城插件安装成功后写入 `<profile>/.vssaros/plugin-sources.json`（source: marketplace）。
 * 版本优先取调用方结果，否则读已装 `package.json`；`contentHash` 为解压后插件全目录内容哈希。
 * 读不到版本时返回 undefined（不写半条记录）。
 */
export function recordMarketplacePluginInstall(
	profileDir: string,
	name: string,
	options?: { readonly version?: string; readonly installedDir?: string },
): IDshPluginSourcesLedger | undefined {
	const pluginName = String(name ?? '').trim();
	if (!pluginName) {
		return undefined;
	}
	const installedDir = options?.installedDir ?? join(profileDir, 'node_modules', ...pluginName.split('/'));
	const version = (options?.version && options.version.trim()) || readInstalledPluginVersion(installedDir);
	if (!version) {
		return undefined;
	}
	let contentHash: string | undefined;
	try {
		contentHash = computePluginContentHash(installedDir);
	} catch {
		contentHash = undefined;
	}
	return recordPluginSources(profileDir, {
		[pluginName]: {
			source: 'marketplace',
			version,
			...(contentHash ? { contentHash } : {}),
			updatedAt: new Date().toISOString(),
		},
	});
}
