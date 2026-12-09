/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import es from 'event-stream';
import fs from 'fs';
import cp from 'child_process';
import glob from 'glob';
import path from 'path';
import crypto from 'crypto';
import { Stream } from 'stream';
import File from 'vinyl';
import { createStatsStream } from './stats.ts';
import * as util2 from './util.ts';
import filter from 'gulp-filter';
import rename from 'gulp-rename';
import fancyLog from 'fancy-log';
import ansiColors from 'ansi-colors';
import buffer from 'gulp-buffer';
import * as jsoncParser from 'jsonc-parser';
import ts from 'typescript';
import { getProductionDependencies } from './dependencies.ts';
import type { IExtensionDefinition } from './builtInExtensions.ts';
import { fetchUrls, fetchGithub } from './fetch.ts';
import { createTsgoStream, spawnTsgo } from './tsgo.ts';
import vzip from 'gulp-vinyl-zip';

import { createRequire } from 'module';
const require = createRequire(import.meta.url);

// 2026-09-07 生产事故修复：compile-extensions-build 在 CI（Windows Server 2016）报
// `EMFILE: too many open files, open '<某个模块/资源文件>'` 而失败。
// 成因是聚合层面的文件描述符压力：packageLocalExtensionsStream 用 es.merge 并行跑约 50
// 个扩展流，每个流虽已做单文件背压（见 fromLocalNormal 的 pushNext），但并行总量仍会
// 超过 Windows CRT 的句柄上限；此时任意一次 open（含 require 模块、vsce/vinyl 读文件）
// 都会抛 EMFILE，报错路径只是「不幸的下一个」，与该文件本身无关。
// graceful-fs 会在 EMFILE/ENFILE 时把 open 请求排队并在描述符释放后重试，
// gracefulify 直接 patch 全局 fs 单例，因此 vsce / vinyl-fs / 本文件的
// createReadStream 等所有消费者一并受益。必须在其它模块大量 open 之前执行。
// graceful-fs 是 gulp/vinyl-fs 的传递依赖（根 node_modules 必有）；即便解析失败也只是
// 退回未加固状态，不能因此让整个构建崩掉，故加 try/catch。
try {
	(require('graceful-fs') as { gracefulify(f: typeof fs): void }).gracefulify(fs);
} catch (err) {
	fancyLog(ansiColors.yellow('[extensions] graceful-fs unavailable, EMFILE hardening disabled: ') + String(err));
}

const root = path.dirname(path.dirname(import.meta.dirname));
// const commit = getVersion(root);
// const sourceMappingURLBase = `https://main.vscode-cdn.net/sourcemaps/${commit}`;

function minifyExtensionResources(input: Stream): Stream {
	const jsonFilter = filter(['**/*.json', '**/*.code-snippets'], { restore: true });
	return input
		.pipe(jsonFilter)
		.pipe(buffer())
		.pipe(es.mapSync((f: File) => {
			const errors: jsoncParser.ParseError[] = [];
			const value = jsoncParser.parse(f.contents!.toString('utf8'), errors, { allowTrailingComma: true });
			if (errors.length === 0) {
				// file parsed OK => just stringify to drop whitespace and comments
				f.contents = Buffer.from(JSON.stringify(value));
			}
			return f;
		}))
		.pipe(jsonFilter.restore);
}

function updateExtensionPackageJSON(input: Stream, update: (data: any) => any): Stream {
	const packageJsonFilter = filter('extensions/*/package.json', { restore: true });
	return input
		.pipe(packageJsonFilter)
		.pipe(buffer())
		.pipe(es.mapSync((f: File) => {
			const data = JSON.parse(f.contents!.toString('utf8'));
			f.contents = Buffer.from(JSON.stringify(update(data)));
			return f;
		}))
		.pipe(packageJsonFilter.restore);
}

/**
 * Returns true when the extension's esbuild config externalizes a runtime
 * dependency other than the reserved `vscode` module (e.g. git's
 * `@vscode/fs-copyfile`). Such extensions must ship their node_modules, so we
 * restore production dependencies (see fromLocalNormal) instead of filtering
 * node_modules out of the package — otherwise activation fails at runtime with
 * "Cannot find module '@vscode/fs-copyfile'".
 */
function esbuildExternalsNeedRestore(extensionPath: string, esbuildConfigFileName: string): boolean {
	const configPath = path.join(extensionPath, esbuildConfigFileName);
	if (!fs.existsSync(configPath)) {
		return false;
	}
	const text = fs.readFileSync(configPath, 'utf8');
	const match = text.match(/external\s*:\s*\[([^\]]*)\]/);
	if (!match) {
		return false;
	}
	return match[1].split(',').some(part => {
		const token = part.trim().replace(/['"`]/g, '');
		return token.length > 0 && token !== 'vscode';
	});
}

function fromLocal(extensionPath: string, forWeb: boolean, _disableMangle: boolean): Stream {

	let esbuildConfigFileName = forWeb
		? 'esbuild.browser.mts'
		: 'esbuild.mts';

	let hasEsbuild = fs.existsSync(path.join(extensionPath, esbuildConfigFileName));

	// Fallback: check for .esbuild.mts/.esbuild.ts (used by extensions with their own build system, e.g. copilot)
	if (!hasEsbuild && !forWeb) {
		for (const fallback of ['.esbuild.mts', '.esbuild.ts']) {
			if (fs.existsSync(path.join(extensionPath, fallback))) {
				esbuildConfigFileName = fallback;
				hasEsbuild = true;
				break;
			}
		}
	}

	let input: Stream;
	let isBundled = false;

	if (hasEsbuild) {
		const isStandardEsbuild = !esbuildConfigFileName.startsWith('.');
		// esbuild bundles most deps, but some extensions (e.g. git) externalize a
		// native runtime dep like `@vscode/fs-copyfile`. Those deps must be shipped
		// inside the extension's node_modules, otherwise activation fails at runtime
		// with "Cannot find module '@vscode/fs-copyfile'". Detect this case and
		// restore production dependencies (see fromLocalNormal) instead of filtering
		// node_modules out of the package.
		const restoresProdDeps = isStandardEsbuild && esbuildExternalsNeedRestore(extensionPath, esbuildConfigFileName);
		input = isStandardEsbuild
			? es.merge(
				fromLocalEsbuild(extensionPath, esbuildConfigFileName),
				// Also collect the extension files (dist, chat-webview-out, etc.)
				// so that webview bundles and other assets are included in the package.
				fromLocalNormal(extensionPath, restoresProdDeps),
				// Standard esbuild extensions need a separate type check step
				...getBuildRootsForExtension(extensionPath).map(root => typeCheckExtensionStream(root, forWeb)),
			)
			// Extensions with their own build system (e.g. .esbuild.mts) handle type checking internally
			: es.merge(
				fromLocalEsbuild(extensionPath, esbuildConfigFileName),
				fromLocalNormal(extensionPath, restoresProdDeps),
			);
		isBundled = true;
	} else {
		// tsc-compiled extensions: only restore production dependencies when the
		// extension actually declares runtime deps in `dependencies`.
		// agentmemory-memory has an empty `dependencies` (its native modules such as
		// better-sqlite3 / @vscode/sqlite3 live in the app root node_modules) but a
		// huge `optionalDependencies` (@xenova/transformers). getProductionDependencies
		// (npm ls --all --omit=dev) would recursively enumerate thousands of files
		// across those packages, and the Windows build machine then hits
		// "EMFILE: too many open files" while packaging the extension.
		let hasRuntimeDeps = false;
		try {
			const pkgJson = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf8'));
			hasRuntimeDeps = Object.keys(pkgJson.dependencies ?? {}).length > 0;
		} catch { /* keep false */ }
		input = fromLocalNormal(extensionPath, hasRuntimeDeps);
	}

	return updateExtensionPackageJSON(input, data => {
		delete data.scripts;
		delete data.devDependencies;
		if (data.main && isBundled) {
			// esbuild extensions bundle the extension host entry into dist/;
			// rewrite `main` from the tsc dev output (out/) to the bundled
			// output (dist/) so the desktop extension host can load it.
			// (Upstream VS Code uses the same replace; deleting `main` here
			// left the packaged extension with no entry point and broke
			// activation → "command ... not found".)
			data.main = data.main.replace('/out/', '/dist/');
		}
		return data;
	});
}

function typeCheckExtensionStream(tsconfigPath: string, forWeb: boolean): Stream {
	// Skip tsgo type checking for web build (will be done in a separate step)
	if (forWeb) {
		return es.readArray([]);
	}
	return createTsgoStream(tsconfigPath, {
		taskName: `typechecking extension (tsgo)`,
		noEmit: true,
	});
}

export function typeCheckExtension(tsconfigPath: string, noEmit: boolean): Promise<void> {
	return spawnTsgo(tsconfigPath, { taskName: 'typechecking extension (tsgo)', noEmit });
}

export async function esbuildExtensions(taskName: string, isWatch: boolean, configs: readonly { script: string }[]): Promise<void> {
	await Promise.all(configs.map(({ script }) => new Promise<void>((resolve, reject) => {
		const args = [script, `--rootDirName=extensions/${path.basename(path.dirname(script))}`];
		if (isWatch) {
			args.push('--watch');
		}
		const child = cp.fork(path.join(import.meta.dirname, 'esbuild-runner.mjs'), args, {
			cwd: root,
			stdio: ['ignore', 'inherit', 'inherit', 'ipc']
		});
		child.once('error', reject);
		child.once('close', code => {
			if (code === 0) {
				resolve();
			} else {
				reject(new Error(`${taskName} failed for ${script} (exit code ${code})`));
			}
		});
	})));
}

export function getBuildRootsForExtension(extensionPath: string): string[] {
	const tsconfigFiles = glob.sync('{src/**,*/,}tsconfig.json', { cwd: extensionPath, ignore: '**/node_modules/**' });
	return tsconfigFiles
		.map(file => path.join(extensionPath, file))
		.filter(filePath => {
			const fail = (diagnostic: ts.Diagnostic): never => {
				throw new Error(`${filePath}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
			};
			const config = ts.getParsedCommandLineOfConfigFile(filePath, {}, {
				...ts.sys,
				onUnRecoverableConfigFileDiagnostic: fail
			});
			if (!config) {
				throw new Error(`Unable to parse ${filePath}`);
			}
			if (config.errors.length > 0) {
				fail(config.errors[0]);
			}
			return config.options.noEmit !== true;
		});
}

export function fromLocalEsbuild(extensionPath: string, esbuildConfigFileName: string): Stream {
	const esbuildConfigPath = path.join(extensionPath, esbuildConfigFileName);
	const result = es.through();

	const args = [
		esbuildConfigPath,
		`--rootDirName=extensions/${path.basename(extensionPath)}`
	];

	let hasError = false;

	// CI 只在 gulp 的错误对象里保留文本（Error message tracking）；子进程 stderr 是
	// 按 data 事件转发的，进程被快速终止时这些行可能来不及落进日志，只剩
	// "esbuild exited with code 1"。因此在这里留一份有界副本，失败时并入 Error。
	const MAX_DIAGNOSTICS = 16 * 1024;
	const ANSI = /\x1b\[[0-9;]*m/g;

	function runEsbuild(configPath: string, onDone: () => void) {
		const label = `${path.basename(extensionPath)}/${path.basename(configPath)}`;
		let diagnostics = '';
		const capture = (data: Buffer) => {
			diagnostics = (diagnostics + data.toString('utf8')).slice(-MAX_DIAGNOSTICS);
		};
		const describeFailure = (reason: string) => {
			const output = diagnostics.replace(ANSI, '').trim();
			return `esbuild ${reason} [${label}]${output ? `\n--- esbuild output ---\n${output}` : ' (no output captured)'}`;
		};
		const child = cp.fork(
			path.join(import.meta.dirname, 'esbuild-runner.mjs'),
			[configPath, ...args.slice(1)],
			{
				env: { ...process.env, FORCE_COLOR: '1' },
				stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
				silent: true
			}
		);

		child.stdout?.on('data', (data) => {
			capture(data);
			process.stdout.write(data);
		});

		child.stderr?.on('data', (data) => {
			capture(data);
			process.stderr.write(data);
		});

		child.on('error', (err: Error & { code?: string }) => {
			hasError = true;
			err.message = describeFailure(`could not start (${err.message})`);
			result.emit('error', err);
		});

		child.on('exit', (code: number, signal: NodeJS.Signals | null) => {
			if (code === 0 && !hasError) {
				onDone();
			} else if (!hasError) {
				result.emit('error', new Error(describeFailure(`exited with code ${code}${signal ? ` (signal ${signal})` : ''}`)));
			}
		});
	}

	// Run main esbuild config, then optionally run esbuild.webview.mts if present
	runEsbuild(esbuildConfigPath, () => {
		const webviewConfigPath = path.join(extensionPath, 'esbuild.webview.mts');
		if (fs.existsSync(webviewConfigPath)) {
			runEsbuild(webviewConfigPath, () => {
				result.end();
			});
		} else {
			result.end();
		}
	});

	return result;
}

// 2026-09-06 生产事故修复：CI（Windows Server 2016 / Node 22）在
// `getProductionDependencies(...).flatMap(dep => walkFiles(dep))` 抛
// RangeError: Maximum call stack size exceeded，导致 compile-extensions-build 与
// vscode-win32-x64 双双失败、最终无 exe 可归档。
// 两个成因，均已消除：
//   1) `out.push(...walkFiles(full))` 用扩展运算符展开子结果，元素即实参，
//      单目录文件数上万时直接击穿调用栈上限；
//   2) node_modules 下存在指向祖先目录的 junction / 自引用链接（npm workspace
//      自链接 vssaros 等），Windows junction 的 dirent.isDirectory() 同样为 true，
//      朴素递归会无限下钻。
// 改为显式栈迭代（无递归）+ realpath 去重断环 + 深度上限兜底 + 真实子树包含性检查。
//
// 2026-09-07 追加：仅靠 realpath 去重只能「断环」，拦不住「顺着 junction 把整个仓库
// 合法遍历一遍」——vssaros → 仓库根、extensions\node_modules\typescript → 根
// node_modules\typescript 都会让文件列表暴涨到全仓规模（20 万+），随后打包阶段并发
// open 触发 EMFILE（报错路径形如 .../typescript/node_modules/@octokit/... 即穿越
// junction 后的仓库根内容）。这里加真实路径包含性检查：只收集物理位于起始目录真实
// 子树内的文件，任何指向外部的 junction / 符号链接一律不下钻。
const WALK_MAX_DEPTH = 64;

// Windows 路径大小写不敏感：统一小写后比较前缀，避免 realpath 规范化后大小写差异误判。
const normalizePath = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;

function walkFiles(dir: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	let rootReal: string;
	try {
		rootReal = fs.realpathSync(dir);
	} catch {
		return out;
	}
	seen.add(rootReal);
	const rootPrefix = normalizePath(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep);

	const stack: Array<{ dir: string; depth: number }> = [{ dir, depth: 0 }];
	while (stack.length) {
		const { dir: current, depth } = stack.pop()!;
		if (depth > WALK_MAX_DEPTH) {
			continue;
		}
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				// 断环：junction / 符号链接可能指回祖先目录，realpath 去重可终止
				let real: string;
				try {
					real = fs.realpathSync(full);
				} catch {
					continue;
				}
				// 包含性检查：真实路径逃出起始目录子树（junction 指向仓库根 / 根
				// node_modules 等）一律不下钻，否则整个仓库会被卷入文件列表。
				if (!normalizePath(real).startsWith(rootPrefix)) {
					continue;
				}
				if (seen.has(real)) {
					continue;
				}
				seen.add(real);
				stack.push({ dir: full, depth: depth + 1 });
			} else if (entry.isFile()) {
				out.push(full);
			}
		}
	}
	return out;
}

function fromLocalNormal(extensionPath: string, restoreProductionDependencies = false): Stream {
	const vsce = require('@vscode/vsce') as typeof import('@vscode/vsce');
	const result = es.through();

	vsce.listFiles({
		cwd: extensionPath,
		// PackageManager.None tells vsce to skip its production-dependency
		// enumeration (`npm list --production`). That result is discarded below
		// anyway: node_modules is filtered out (these local extensions are fully
		// bundled via esbuild/vite and ship no node_modules), and
		// updateExtensionPackageJSON strips dependencies. The npm list call is
		// strict — it aborts the whole build with ELSPROBLEMS on any missing /
		// extraneous / invalid dep (e.g. copilot's `tslib` peer dep, which
		// legacy-peer-deps skips installing) — for zero benefit. Verified: with
		// None, vsce returns the extension's own files only (no node_modules),
		// which is exactly what the node_modules filter below keeps.
		packageManager: vsce.PackageManager.None,
	})
		.then(fileNames => {
			const files = fileNames
				.filter(fileName => !fileName.startsWith('node_modules') && !fileName.includes('/node_modules/'))
				.map(fileName => path.join(extensionPath, fileName))
				.filter(filePath => {
					// Filter out directories — vsce may list them, but fs.createReadStream
					// throws EISDIR on directories
					try {
						return fs.statSync(filePath).isFile();
					} catch {
						return false;
					}
				});

			let allFiles: string[];
			if (restoreProductionDependencies) {
				// Restore production dependencies for tsc-compiled extensions that
				// declare runtime deps (e.g. git's @vscode/fs-copyfile). Upstream VS Code
				// enumerates these via vsce with PackageManager.Npm; we switched to
				// PackageManager.None to avoid npm ls on bundled/esbuild extensions, so we
				// recover them explicitly here for the tsc branch only.
				// 2026-10-28 生产事故修复（exe 出不来）：`dependencies` 带 `file:../..` 自引用时
				// （extensions/agentmemory-memory 的 `vssaros`，2026-10-21 随 jieba 一起加入），
				// npm ls 会把**仓库根**当成一个生产依赖 ⇒ walkFiles 顺着 junction 遍历整个仓库
				// （含根 node_modules，20 万+ 文件），打包阶段并发 open 触发 EMFILE ⇒
				// compile-extensions-build 与 vscode-win32-x64 双双失败、最终无 exe 可归档。
				// ★ 2026-10-29 修正判据（第三次改这处，前两次都只对了一半）：
				//   `npm ls --all` 在**扩展目录**里返回的是**整个 hoist 后的根树**（实测 1805 项），
				//   而不是"这个扩展自己的依赖"。而根 node_modules 的内容 = **根的生产依赖**
				//   ⇒ 它们**本来就进 node_modules.asar**（gulp 的 deps 流）⇒ 扩展流**不需要再拷一遍**
				//   （拷一遍 = asar 胖一倍 + 又是 EMFILE 的温床）。
				//   ⇒ 扩展流只带**物理位于本扩展自己 node_modules 下**的那份（扩展专属依赖）。
				//   ⚠ 但"根里有的"不等于"根的生产依赖里有的"：@vscode/fs-copyfile（git 扩展）与
				//     @vscode/markdown-it-katex（markdown-math 扩展）原先**不在根 package.json**
				//     ⇒ 不进 asar ⇒ 产物缺这两个包 ⇒ 运行期 ERR_MODULE_NOT_FOUND
				//     （2026-10-29 CI 现场，strip-before-pack 的产物内容门禁判死）。
				//     ⇒ 已把这两个包补进**根 package.json 的 dependencies**（asar 的唯一真源）。
				// ① 允许：扩展自己的 node_modules、distro 的 .build/distro/npm；
				// ② 排除：realpath 就是**仓库根**（`file:../..` 自引用 ⇒ 整个仓库会被当成一个依赖
				//    去 walk ⇒ 20 万+ 文件 ⇒ EMFILE）、以及**逃出仓库**的 junction；
				// ③ 排除 optionalDependencies 的闭包（按包名判定 ⇒ 不受 hoist 影响）：
				//    extensions/agentmemory-memory 的 @xenova/transformers + iii-sdk
				//    （onnxruntime 157MB + opentelemetry 42MB 的整条链）——代码里本来就有 try/catch 降级。
				const allowedDepRoots: string[] = [normalizePath(path.join(root, '.build')) + path.sep];
				try {
					allowedDepRoots.push(normalizePath(fs.realpathSync(path.join(extensionPath, 'node_modules'))) + path.sep);
				} catch { /* 没有 node_modules ⇒ 只剩 distro 侧 */ }
				// 仓库根本身（realpath）：`file:../..` 自引用（extensions/agentmemory-memory 的 vssaros）
				// —— 它的 realpath **就是**仓库根，必须显式排除（walkFiles 的"在仓库内"检查挡不住它）。
				const repoRealNoSep = normalizePath(fs.realpathSync(root));
				const allDeps = getProductionDependencies(extensionPath, { omitOptional: true });
				const localDeps = allDeps.filter(dep => {
					try {
						const real = normalizePath(fs.realpathSync(dep));
						// ① 自引用（realpath === 仓库根）—— 排除：否则整个仓库会被当成一个依赖去 walk
						//    （20 万+ 文件 ⇒ EMFILE ⇒ 打包崩 ⇒ 无 exe）。
						if (real === repoRealNoSep) {
							return false;
						}
						// ② 逃出仓库（junction 指向别处）—— 排除。
						if (!real.startsWith(repoRealNoSep + path.sep)) {
							return false;
						}
						// ③ 只认"物理在本扩展自己 node_modules 下"的依赖（根里那份进 asar，不用再拷）。
						return allowedDepRoots.some(p => (real + path.sep).startsWith(p));
					} catch {
						return false;
					}
				});
				if (localDeps.length !== allDeps.length) {
					// 必须在日志里可见：被跳过的分两类 —— 自引用/逃出仓库（不可随包），
					// 以及"根里的那份"（已在 asar 里，不必重复拷）。
					fancyLog(ansiColors.yellow(`[deps] ${path.basename(extensionPath)}: shipped ${localDeps.length}/${allDeps.length} deps (rest: hoisted-to-root → already in asar, or self-link)`));
				}
				const productionDependencyFiles = localDeps.flatMap(dep => {
					// dep is the absolute package dir (e.g. .../node_modules/@vscode/fs-copyfile).
					// Rebuild an absolute path so gulp/vinyl and fs.statSync agree on it —
					// path.relative() already contains the `node_modules/` prefix, so joining
					// it under `node_modules` again would produce a bogus double prefix.
					const relative = path.relative(extensionPath, dep);
					return walkFiles(dep)
						// Only ship the package's runtime payload: skip dev shims (.bin),
						// nested node_modules and non-runtime folders (@types, test, tests,
						// docs, examples, src) — they massively bloat the package and can
						// exhaust the file descriptor limit (EMFILE) on the Windows build
						// machine when a dependency tree is deep.
						.filter(f => {
							const rel = path.relative(dep, f);
							const parts = rel.split(path.sep);
							if (parts.includes('node_modules') || parts.includes('.bin')) {
								return false;
							}
							return !parts.some(p => p === '@types' || p === 'test' || p === 'tests' || p === 'docs' || p === 'examples' || p === 'src');
						})
						.map(f => path.join(extensionPath, relative, path.relative(dep, f)));
				}).filter(f => {
					// Tolerate broken symlinks / vanished files (e.g. .bin shims on Windows)
					try {
						return fs.statSync(f).isFile();
					} catch {
						return false;
					}
				});
				allFiles = [...files, ...productionDependencyFiles];
			} else {
				allFiles = files;
			}

			// Push files one-by-one with backpressure to avoid EMFILE
			// when packaging large extensions with many files.
			// 2026-10-28：再补一层 —— 队列里的每个文件原本都握着 createReadStream 打开的描述符
			// （createReadStream 的 open 走 Node 内部实现，绕不过 graceful-fs 的排队，见文件头注释），
			// 随包文件上千时仍会 EMFILE（CI 实测点在 extensions/agentmemory-memory 的依赖树）。
			// 小文件直接读成 Buffer：句柄立刻归还，队列里不再挂住 fd。
			const BUFFERED_COPY_MAX_BYTES = 2 * 1024 * 1024;
			let i = 0;
			function pushNext() {
				if (i >= allFiles.length) {
					result.end();
					return;
				}
				const filePath = allFiles[i++];
				const stat = fs.statSync(filePath);
				const file = new File({
					path: filePath,
					stat,
					base: extensionPath,
					contents: stat.size <= BUFFERED_COPY_MAX_BYTES ? fs.readFileSync(filePath) : fs.createReadStream(filePath)
				});
				// Respect stream backpressure: if the writable can't accept
				// more data, wait for 'drain' before pushing the next file.
				if (!result.write(file)) {
					result.once('drain', () => setImmediate(pushNext));
				} else {
					setImmediate(pushNext);
				}
			}
			pushNext();
		})
		.catch(err => result.emit('error', err));

	return result.pipe(createStatsStream(path.basename(extensionPath)));
}

const baseHeaders = {
	'X-Market-Client-Id': 'VSCode Build',
	'User-Agent': 'VSCode Build',
};

export function fromMarketplace(serviceUrl: string, { name: extensionName, version, sha256, metadata, platforms }: IExtensionDefinition): Stream {
	const url = `${serviceUrl}/publishers/${metadata!.publisherId!.publisherName}/vsextensions/${extensionName}/${version}/vspackage`;
	fancyLog('Downloading extension:', ansiColors.yellow(`${extensionName}@${version}`), '...');

	const options = {
		base: url,
		nodeFetchOptions: { headers: baseHeaders },
		checksumSha256: sha256
	};

	// Filter out files that are not for the target platform
	const platformFilter = util2.filter((data) => {
		if (!platforms || platforms.length === 0) {
			return true;
		}

		// All platforms list (taken from VS Code's packaging)
		const allPlatforms = ['win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64', 'linux-armhf', 'alpine-x64', 'alpine-arm64', 'darwin-x64', 'darwin-arm64'];
		const filePath = data.path;

		// Check if the file has a platform directory
		for (const p of allPlatforms) {
			if (filePath.includes(`/bin/${p}/`) || filePath.includes(`\\bin\\${p}\\`)) {
				return platforms.includes(p);
			}
		}

		return true;
	});

	const packageJsonFilter = filter(['**/package.json'], { restore: true });

	return fetchUrls('', options)
		.pipe(vzip.src())
		.pipe(filter('extension/**', { dot: true }))
		.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension[\\/]?/, '')))
		.pipe(platformFilter)
		.pipe(packageJsonFilter)
		.pipe(buffer())
		.pipe(es.mapSync((f: File) => {
			// Filter unnecessary fields from package.json
			const data = JSON.parse(f.contents!.toString('utf8'));
			delete data.scripts;
			delete data.devDependencies;
			f.contents = Buffer.from(JSON.stringify(data));
			return f;
		}))
		.pipe(packageJsonFilter.restore);
}

export function packageMarketplaceExtensionsStream(forWeb: boolean): Stream {
	const hasGithubToken = !!process.env['GITHUB_TOKEN'];
	const hasMarketplaceServiceUrl = !!process.env['VSCODE_MARKETPLACE_SERVICE_URL'] || !!process.env['MARKETPLACE_SERVICE_URL'];

	const extensions = builtInExtensions.concat(forWeb ? webBuiltInExtensions : [])
		.filter(extension => !forWeb || !marketplaceWebExtensionsExclude.has(extension.name));
	const streams = extensions.map(extension => {
		if (!extension.metadata && !extension.repo) {
			return fromLocal(path.join(root, 'extensions', extension.name), forWeb, false);
		}

		// Skip GitHub-only extensions when no token
		if (!extension.metadata && extension.repo && !hasGithubToken) {
			fancyLog(`Skipping GitHub-only extension (no GITHUB_TOKEN):`, ansiColors.yellow(extension.name));
			return es.readArray([]);
		}

		if (hasMarketplaceServiceUrl && extension.metadata) {
			const serviceUrl = process.env['VSCODE_MARKETPLACE_SERVICE_URL'] || process.env['MARKETPLACE_SERVICE_URL'];
			return fromMarketplace(serviceUrl!, extension);
		}

		// Extensions with metadata but no GitHub repo (e.g. tdb-am-gateway) → local
		if (extension.metadata && !extension.repo) {
			fancyLog('No GitHub repo configured, using local extension source:', ansiColors.yellow(`${extension.name}@${extension.version}`));
			return fromLocal(path.join(root, 'extensions', extension.name), forWeb, false);
		}

		// Skip GitHub extensions when no token (also covers extensions with metadata + repo)
		if (extension.repo && !hasGithubToken) {
			fancyLog(`Skipping GitHub extension (no GITHUB_TOKEN):`, ansiColors.yellow(extension.name));
			return es.readArray([]);
		}

		return fromGithub(extension);
	});

	return es.merge(streams.filter((s): s is Stream => s !== null));
}

export function fromVsix(vsixPath: string, extension: IExtensionDefinition): Stream {
	const contents = fs.readFileSync(vsixPath);
	if (extension.sha256 && crypto.createHash('sha256').update(contents).digest('hex') !== extension.sha256) {
		throw new Error(`Checksum mismatch for ${vsixPath}`);
	}
	return es.readArray([new File({ path: path.resolve(vsixPath), contents })])
		.pipe(vzip.src())
		.pipe(filter('extension/**', { dot: true }))
		.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension[\\/]?/, '')));
}

export function fromGithub(extension: IExtensionDefinition): NodeJS.ReadWriteStream {
	const { name, version, repo, sha256 } = extension;
	fancyLog('Downloading extension from GitHub:', ansiColors.yellow(`${name}@${version}`), '...');

	// Extract owner/repo from full GitHub URL (e.g. https://github.com/microsoft/vscode-js-debug → microsoft/vscode-js-debug)
	const repoPath = repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');

	// Match VSIX asset by name (flexible: handles different naming conventions)
	const assetName = `${name}-${version}.vsix`;

	return fetchGithub(repoPath, {
		version,
		name: (n: string) => n === assetName || (n.endsWith('.vsix') && n.includes(name)),
		checksumSha256: sha256
	})
		.pipe(vzip.src())
		.pipe(filter('extension/**', { dot: true }))
		.pipe(rename(p => p.dirname = p.dirname!.replace(/^extension\/?/, '')));
}

const nativeExtensions = [
	'git',
];

const excludedExtensions = [
	'copilot',
	'vscode-api-tests',
	'vscode-colorize-tests',
	'vscode-colorize-perf-tests',
	'vscode-test-resolver',
	'ms-vscode.node-debug',
	'ms-vscode.node-debug2',
];

const marketplaceWebExtensionsExclude = new Set([
	'ms-vscode.node-debug',
	'ms-vscode.node-debug2',
	'ms-vscode.js-debug-companion',
	'ms-vscode.js-debug',
	'ms-vscode.vscode-js-profile-table'
]);

const productJson = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../product.json'), 'utf8'));
const builtInExtensions: IExtensionDefinition[] = productJson.builtInExtensions || [];
const webBuiltInExtensions: IExtensionDefinition[] = productJson.webBuiltInExtensions || [];

type ExtensionKind = 'ui' | 'workspace' | 'web';
export interface IExtensionManifest {
	name?: string;
	main?: string;
	browser?: string;
	type?: ExtensionKind;
	capabilities?: {
		virtualWorkspaces?: boolean | { supported: boolean | 'limited'; description?: string };
		untrustedWorkspaces?: { supported?: boolean | 'limited'; description?: string };
	};
}

export interface IScannedBuiltinExtension {
	extensionPath: string;
	packageJSON: any;
	packageNLS: any | undefined;
	readmePath: string | undefined;
	changelogPath: string | undefined;
}

export function scanBuiltinExtensions(extensionsRoot: string): IScannedBuiltinExtension[] {
	const result: IScannedBuiltinExtension[] = [];
	if (!fs.existsSync(extensionsRoot)) {
		return result;
	}
	for (const entry of fs.readdirSync(extensionsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isDirectory() || entry.isSymbolicLink()) {
			continue;
		}
		const extensionPath = path.join(extensionsRoot, entry.name);
		const manifestPath = path.join(extensionPath, 'package.json');
		if (!fs.existsSync(manifestPath)) {
			continue;
		}
		const packageJSON = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
		if (!isWebExtension(packageJSON)) {
			continue;
		}
		const packageNLSPath = path.join(extensionPath, 'package.nls.json');
		const files = fs.readdirSync(extensionPath);
		const resource = (pattern: RegExp) => {
			const file = files.find(file => pattern.test(file));
			return file ? `${entry.name}/${file}` : undefined;
		};
		result.push({
			extensionPath: entry.name,
			packageJSON,
			packageNLS: fs.existsSync(packageNLSPath) ? JSON.parse(fs.readFileSync(packageNLSPath, 'utf8')) : undefined,
			readmePath: resource(/^readme(?:\.md|\.txt)?$/i),
			changelogPath: resource(/^changelog(?:\.md|\.txt)?$/i)
		});
	}
	return result;
}

export function isWebExtension(manifest: IExtensionManifest): boolean {
	// Copilot extension always gets packaged for desktop AND web
	if (manifest.name === 'copilot') {
		return true;
	}

	const webUISupported = typeof manifest.browser === 'string';
	if (!webUISupported) {
		return false;
	}

	const virtualWorkspaces = manifest.capabilities?.virtualWorkspaces;
	const virtualSupported = typeof virtualWorkspaces === 'object' ? virtualWorkspaces.supported : virtualWorkspaces;
	if (virtualSupported === 'limited' || virtualSupported === false) {
		return false;
	}

	if (manifest.capabilities?.untrustedWorkspaces?.supported === 'limited' || manifest.capabilities?.untrustedWorkspaces?.supported === false) {
		return false;
	}

	return true;
}

export function packageNonNativeLocalExtensionsStream(forWeb: boolean, disableMangle: boolean): Stream {
	return doPackageLocalExtensionsStream(forWeb, disableMangle, false);
}

export function packageNativeLocalExtensionsStream(forWeb: boolean, disableMangle: boolean): Stream {
	return doPackageLocalExtensionsStream(forWeb, disableMangle, true);
}

export function packageAllLocalExtensionsStream(forWeb: boolean, disableMangle: boolean): Stream {
	return es.merge([
		packageNonNativeLocalExtensionsStream(forWeb, disableMangle),
		packageNativeLocalExtensionsStream(forWeb, disableMangle)
	]);
}

/**
 * @param forWeb build the extensions that have web targets
 * @param disableMangle disable the mangler
 * @param native build the extensions that are marked as having native dependencies
 */
function doPackageLocalExtensionsStream(forWeb: boolean, disableMangle: boolean, native: boolean): Stream {
	const nativeExtensionsSet = new Set(nativeExtensions);
	const localExtensionsDescriptions = (
		(glob.sync('extensions/*/package.json') as string[])
			.map(manifestPath => {
				const absoluteManifestPath = path.join(root, manifestPath);
				const extensionPath = path.dirname(path.join(root, manifestPath));
				const extensionName = path.basename(extensionPath);
				return { name: extensionName, path: extensionPath, manifestPath: absoluteManifestPath };
			})
			.filter(({ name }) => native ? nativeExtensionsSet.has(name) : !nativeExtensionsSet.has(name))
			.filter(({ name }) => excludedExtensions.indexOf(name) === -1)
			.filter(({ name }) => builtInExtensions.every(b => b.name !== name))
			.filter(({ manifestPath }) => (forWeb ? isWebExtension(require(manifestPath)) : true))
	);
	const localExtensionsStream = minifyExtensionResources(
		es.concat(
			...localExtensionsDescriptions.map(extension => {
				return fromLocal(extension.path, forWeb, disableMangle)
					.pipe(rename(p => p.dirname = `extensions/${extension.name}/${p.dirname}`));
			})
		)
	);

	return localExtensionsStream;
}

/**
 * Same as `packageAllLocalExtensionsStream` but without minifying the extension resources.
 */
export function packageNonMinifiedLocalExtensionsStream(forWeb: boolean, disableMangle: boolean): Stream {
	const nativeExtensionsSet = new Set(nativeExtensions);
	const localExtensionsDescriptions = (
		(glob.sync('extensions/*/package.json') as string[])
			.map(manifestPath => {
				const absoluteManifestPath = path.join(root, manifestPath);
				const extensionPath = path.dirname(path.join(root, manifestPath));
				const extensionName = path.basename(extensionPath);
				return { name: extensionName, path: extensionPath, manifestPath: absoluteManifestPath };
			})
			.filter(({ name }) => nativeExtensionsSet.has(name))
			.filter(({ name }) => excludedExtensions.indexOf(name) === -1)
			.filter(({ name }) => builtInExtensions.every(b => b.name !== name))
	);

	return es.concat(
		...localExtensionsDescriptions.map(extension => {
			return fromLocal(extension.path, forWeb, disableMangle)
				.pipe(rename(p => p.dirname = `extensions/${extension.name}/${p.dirname}`));
		})
	);
}

/**
 * Package the copilot extension for the build.
 * Copilot is in the excludedExtensions list, so this returns an empty stream.
 */
export function packageCopilotExtensionStream(_forWeb: boolean): Stream {
	return es.readArray([]);
}
