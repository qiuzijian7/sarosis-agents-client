/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * dsh profile 的**依赖自愈**（★ 2026-10-29）。
 *
 * 现象（本机反复出现）：supervisor 每次装插件都会跑一次 `dsh plugin add`（内部 pnpm add），
 * pnpm 会**重物化整棵依赖树** ⇒ `compression/node_modules/negotiator` 这类**嵌套副本**
 * 会被装成**缺文件**的残次品（缺 `lib/accept.js`）⇒ Host 启动时
 * `dsh-host-webserver` / `dsh-web-app` / `dsh-host-directory-picker-auto` 四个插件
 * import 全挂在同一条 require 栈上 ⇒ `webStartup/connection` 服务起不来
 * ⇒ **Host 直接 exit code 1** ⇒ 桌面窗口只会报「控制桥不可用（未安装伴生插件或 Host 未运行）」。
 *
 * 真机时间线：10:01 / 10:06 / 10:55 三次启动全是同一个错（host 日志字节数一模一样）。
 * ⇒ **不是偶发，是"每次装插件后必坏"** ⇒ 光手工补一次没用（下次装插件又被覆盖）⇒ 必须自愈 ✓。
 *
 * 修法：体检一次 —— 在**同名同版本的所有副本**里挑文件最全的那份当基准，把其它副本补齐
 *   ⇒ 可重复、自愈 ✓。
 *
 * ★★ 2026-11-07（真机：F5 启动崩溃，Host `StartupError: 3 required plugins did not activate`，
 *   四条 `failed to import: Cannot find module './accept'`）**基准不能再只认顶层**：
 *   原实现拿"顶层 `negotiator`"当基准、只补嵌套副本；而这次 pnpm 把
 *   `node_modules/negotiator`（顶层）**和** `compression/node_modules/negotiator` 都装成缺
 *   `lib/accept.js` 的残次品，只有 `@deepseek-ai/dsh-host-webserver/node_modules/negotiator` 是完整的
 *   ⇒ 顶层基准自己就缺 ⇒ 差集里根本没有 accept.js ⇒ **自愈静默失效** ✗✗。
 *   ⇒ 改成在全部副本里选最完整的一份（不限顶层），顶层残缺也能被补回来 ✓。
 *
 * 为什么不用 `pnpm install` 修：pnpm 正是把它装坏的那一方（重装 = 再坏一次）。
 */

import { constants, promises as fsp } from 'fs';
import { Limiter, Promises } from '../../../../base/common/async.js';
import { dirname, join } from '../../../../base/common/path.js';
import { isDevWorkspace } from './dshPluginStaging.js';

export interface IProfileRepairOptions {
	readonly concurrency?: number;
	readonly excludedPlugin?: string;
}

/** Bounded reads retain input order and settle all workers before propagating an error. */
export async function mapProfileRepairInputs<T, R>(items: readonly T[], operation: (item: T) => Promise<R>, options?: IProfileRepairOptions): Promise<R[]> {
	const requested = options?.concurrency ?? 8;
	const concurrency = Number.isFinite(requested) ? Math.max(1, Math.min(16, Math.floor(requested))) : 8;
	const limiter = new Limiter<R>(concurrency);
	try {
		return await Promises.settled(items.map(item => limiter.queue(() => operation(item))));
	} finally {
		limiter.dispose();
	}
}

/**
 * **补回随包插件缺失的"自带文件"**（★ 2026-10-29）。
 *
 * ★ 为什么需要（真机）：profile 是**半装**的（升级安装失败 ⇒ `node_modules` 被删了却没装回）
 *   ⇒ `@vssaros/dsh-kb/vendor/markdown-it.cjs`、`@vssaros/dsh-agents/cordis.presets.yml`
 *   等**插件自带文件**缺失 ⇒ 该插件 import 失败 ⇒ `webServer`/`connection`/`sessionController`
 *   起不来 ⇒ **3 个必需插件不激活 ⇒ Host exit code 1** ⇒ dsh 的 web server 没起来
 *   ⇒ **桌面窗口一片空白/黑屏**（没有页面可加载）✗✗。
 *
 * ★ 为什么"已装判定"救不了：它只看**版本 + 入口文件** ⇒ 缺自带文件时**仍然判「已装」**
 *   ⇒ **永不重装** ⇒ 死循环（每次启动都一样）✗。
 *
 * ⇒ 这里在**启动前**体检：拿**随包目录**（永远是完整的那份）当基准，
 *   凡是"随包里有、已装里没有"的文件，**直接补回** ⇒ 半装 profile 也能自愈 ✓。
 *
 * ⚠ 只处理**已装**的插件（没装的交给安装流程，不越权）。
 * ⚠ 补不回来就跳过（不阻断启动）—— 让 Host 自己报出来更好。
 */
export async function repairBundledPluginFiles(
	bundledRoot: string,
	installedNmDir: string,
	log: (line: string) => void,
	options?: IProfileRepairOptions,
): Promise<string[]> {
	const repaired: string[] = [];
	let entries;
	try {
		entries = await fsp.readdir(bundledRoot, { withFileTypes: true });
	} catch {
		return repaired;   // 没有随包目录（老构建）⇒ 什么都不做
	}
	const plans = await mapProfileRepairInputs(entries, async entry => {
		if (!entry.isDirectory()) {
			return undefined;
		}
		const srcDir = join(bundledRoot, entry.name);
		let name: string | undefined;
		try {
			const pkg = JSON.parse(await fsp.readFile(join(srcDir, 'package.json'), 'utf8')) as { name?: string };
			name = pkg.name;
		} catch {
			return undefined;
		}
		if (typeof name !== 'string' || !name || name === options?.excludedPlugin) {
			return undefined;
		}
		const destDir = join(installedNmDir, ...name.split('/'));
		try {
			await fsp.stat(destDir);
		} catch {
			return undefined;
		}
		const devWorkspace = await isDevWorkspace(srcDir);
		const excluded = new Set(['test', ...(devWorkspace ? ['dev'] : [])]);
		const have = new Set(await listFiles(destDir, '', excluded));
		const expected = await listFiles(srcDir, '', excluded);
		return { name, srcDir, destDir, devWorkspace, have, expected };
	}, options);
	for (const plan of plans) {
		if (!plan) { continue; }
		const { name, srcDir, destDir, devWorkspace, have, expected } = plan;
		for (const rel of expected) {
			if (have.has(rel)) {
				continue;
			}
			if (devWorkspace && (rel === 'dev' || rel.startsWith('dev/'))) {
				continue;
			}
			// ⚠ 只补**运行时要用的**：`test/` 是构建时有意排除的（实测 71 个"缺失"里大部分是它）
			//   ⇒ 补进去既没用、又涨产物体积 ✗。
			if (rel === 'test' || rel.startsWith('test/')) {
				continue;
			}
			const to = join(destDir, rel);
			try {
				await fsp.mkdir(dirname(to), { recursive: true });
				await fsp.copyFile(join(srcDir, rel), to, constants.COPYFILE_EXCL);
				repaired.push(name + '/' + rel);
			} catch { /* 单个文件补不回来就算了 */ }
		}
	}
	if (repaired.length) {
		log('补回随包插件缺失的自带文件 ' + repaired.length + ' 个：'
			+ repaired.slice(0, 5).join('、') + (repaired.length > 5 ? ' …' : ''));
	}
	return repaired;
}

/** "嵌套副本相对顶层同名包少了哪些文件"的判定（纯逻辑 ⇒ 可单测 ✓）。 */
export function missingFilesInNestedCopy(nestedFiles: readonly string[], topFiles: readonly string[]): string[] {
	const have = new Set(nestedFiles);
	return topFiles.filter(file => !have.has(file));
}

/** 递归列目录下的文件（相对路径，'/' 分隔；跳过 node_modules/.bin）。 */
async function listFiles(dir: string, prefix = '', excluded?: ReadonlySet<string>): Promise<string[]> {
	const out: string[] = [];
	let entries;
	try {
		entries = await fsp.readdir(dir, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const entry of entries) {
		const rel = prefix ? prefix + '/' + entry.name : entry.name;
		if (entry.isDirectory()) {
			if (entry.name === 'node_modules' || entry.name === '.bin' || excluded?.has(rel)) {
				continue;
			}
			out.push(...await listFiles(join(dir, entry.name), rel, excluded));
		} else {
			out.push(rel);
		}
	}
	return out;
}

/** 顶层包名清单（含 @scope/name 形态）。 */
async function topLevelPackages(nmDir: string): Promise<string[]> {
	const out: string[] = [];
	let entries;
	try {
		entries = await fsp.readdir(nmDir, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name === '.bin' || entry.name === '.pnpm') {
			continue;
		}
		if (entry.name.startsWith('@')) {
			let scoped;
			try {
				scoped = await fsp.readdir(join(nmDir, entry.name), { withFileTypes: true });
			} catch {
				continue;
			}
			for (const sub of scoped) {
				if (sub.isDirectory()) {
					out.push(entry.name + '/' + sub.name);
				}
			}
			continue;
		}
		out.push(entry.name);
	}
	return out;
}

export interface IDepsRepairReport {
	/** 补齐的文件（相对 profile 的 node_modules）。 */
	readonly repaired: readonly string[];
	/** 扫过的嵌套副本数。 */
	readonly scanned: number;
}

/**
 * 体检并修好 profile 的依赖树。
 *
 * @param nmDir profile 的 `node_modules` 目录。
 * @param log 日志（每个修复写一行 ⇒ 真机能直接看出修了什么 ✓）。
 */
export async function repairProfileDeps(nmDir: string, log: (line: string) => void, options?: IProfileRepairOptions): Promise<IDepsRepairReport> {
	const repaired: string[] = [];
	let scanned = 0;
	const top = await topLevelPackages(nmDir);

	// ① 收集**同名同版本**的所有副本：顶层 + 每个顶层包自带的一层 node_modules。
	//    ⚠ 按 version 分组：不同大版本的同名包文件结构不同，互相当基准会补进错版本的文件 ✗。
	const copies = new Map<string, string[]>();
	const nested = await mapProfileRepairInputs(top, async pkg => {
		const nestedDir = join(nmDir, pkg, 'node_modules');
		return (await topLevelPackages(nestedDir)).map(name => ({ name, dir: join(nestedDir, name) }));
	}, options);
	const inputs = [...top.map(name => ({ name, dir: join(nmDir, name) })), ...nested.flat()];
	const packages = await mapProfileRepairInputs(inputs, async ({ name, dir }) => {
		let version = '';
		try {
			version = String((JSON.parse(await fsp.readFile(join(dir, 'package.json'), 'utf8')) as { version?: string }).version ?? '');
		} catch { /* Missing manifests retain the existing empty-version group. */ }
		return { key: name + '@' + version, dir };
	}, options);
	for (const { key, dir } of packages) {
		const list = copies.get(key) ?? [];
		list.push(dir);
		copies.set(key, list);
	}

	// ② 每组选**文件最全**的一份当基准（★ 不限顶层：顶层自己也残时，完整副本可能在
	//    `@scope/xxx/node_modules/<name>` 里 —— 2026-11-07 真机就是这种情况）。
	const groups = [...copies.values()].filter(dirs => dirs.length >= 2);
	const inventories = await mapProfileRepairInputs(groups.flat(), async dir => ({ dir, files: await listFiles(dir) }), options);
	const filesByDir = new Map(inventories.map(item => [item.dir, item.files]));
	for (const dirs of groups) {
		const lists = dirs.map(dir => ({ dir, files: filesByDir.get(dir)! }));
		const best = lists.reduce((a, b) => (b.files.length > a.files.length ? b : a));
		if (best.files.length === 0) {
			continue;   // 全都空 ⇒ 没有可用基准
		}
		for (const copy of lists) {
			if (copy === best) {
				continue;
			}
			scanned += 1;
			const missing = missingFilesInNestedCopy(copy.files, best.files);
			for (const file of missing) {
				const from = join(best.dir, file);
				const to = join(copy.dir, file);
				try {
					await fsp.mkdir(join(to, '..'), { recursive: true });
					await fsp.copyFile(from, to, constants.COPYFILE_EXCL);
					const rel = to.slice(nmDir.length + 1).replace(/\\/g, '/');
					repaired.push(rel);
					log(`deps-repair: 补齐 ${rel}（副本缺文件 ⇒ 会让 Host 的插件 import 失败 ✗；基准来自另一份同名包）`);
				} catch {
					// best effort：补不上就让它在 Host 的失败日志里显形
				}
			}
		}
	}
	return { repaired, scanned };
}
