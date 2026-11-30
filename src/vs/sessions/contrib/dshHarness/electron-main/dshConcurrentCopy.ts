/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * **并发目录复制**（`fs.cp` 的串行实现的替代品，首启提速用）。
 *
 * 背景：profile 种子在打包版里是 3 万多个小文件，`fsp.cp({ recursive: true })` 逐文件串行
 * `open → read → write`，每个文件还要过一次 Windows Defender 实时扫描 ⇒ 首启要几分钟。
 * 这里把「遍历」与「落盘」拆开：先按 Node 自己的目录语义收集清单，再用固定大小的 worker 池
 * 并发 `copyFile` —— 文件之间没有顺序依赖，串行只是实现选择，不是需求。
 *
 * 语义刻意对齐 `fsp.cp(src, dest, { recursive: true, force: true })`：
 * - 只处理**文件 / 目录 / 符号链接**；`dereference: true` 时链接按目标内容复制成真实文件/目录
 *   （Windows 非管理员创建 symlink 会 EPERM，这正是种子复制必须解引用的原因）；
 * - 目标已存在的文件被覆盖；目录一律 `recursive` 创建；不保留 mtime（`fs.cp` 默认也不保留）；
 * - 任一个文件失败即抛错，**已复制的部分不在这里清理**（与 `fsp.cp` 一致，由调用方决定回滚）。
 */
import { promises as fsp } from 'fs';
import { join } from '../../../../base/common/path.js';

const COPY_FILE_RETRY_DELAYS_MS: readonly number[] = [100, 250, 500, 1_000, 2_000];

export interface ICopyFileRetryOptions {
	readonly retryDelaysMs?: readonly number[];
	readonly copyFile?: (from: string, to: string) => Promise<void>;
	readonly sleep?: (delayMs: number) => Promise<void>;
	/** Upgrade-only fast path: skip writes only after comparing the actual file bytes. */
	readonly skipUnchanged?: boolean;
	/** Only for seed-owned upgrade paths: remove the link itself before copying, never its target. */
	readonly replaceLinkedTargets?: boolean;
}

/** Bounded-memory byte comparison; never use timestamps alone as a content proof. */
async function sameFileContents(from: string, to: string, replaceLinkedTargets = false): Promise<boolean> {
	let targetInfo;
	try { targetInfo = await fsp.lstat(to, { bigint: true }); } catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return false; }
		throw error;
	}
	if (targetInfo.isSymbolicLink()) {
		if (!replaceLinkedTargets) { throw new Error(`Refusing to overwrite a linked profile file: ${to}`); }
		await fsp.unlink(to);
		return false;
	}
	if (!targetInfo.isFile()) { return false; }
	const source = await fsp.open(from, 'r');
	let target: Awaited<ReturnType<typeof fsp.open>> | undefined;
	try {
		target = await fsp.open(to, 'r');
		const sourceInfo = await source.stat({ bigint: true });
		const before = await target.stat({ bigint: true });
		if (!sourceInfo.isFile() || sourceInfo.size !== before.size || before.ino !== targetInfo.ino || before.dev !== targetInfo.dev) { return false; }
		const a = Buffer.allocUnsafe(64 * 1024);
		const b = Buffer.allocUnsafe(a.length);
		let position = 0;
		for (;;) {
			const [left, right] = await Promise.all([source.read(a, 0, a.length, position), target.read(b, 0, b.length, position)]);
			if (left.bytesRead !== right.bytesRead || !a.subarray(0, left.bytesRead).equals(b.subarray(0, right.bytesRead))) { return false; }
			if (!left.bytesRead) { break; }
			position += left.bytesRead;
		}
		const [sourceAfter, sourcePathAfter, targetAfter, pathAfter] = await Promise.all([source.stat({ bigint: true }), fsp.stat(from, { bigint: true }), target.stat({ bigint: true }), fsp.lstat(to, { bigint: true })]);
		const stable = (a: typeof before, b: typeof before) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
		return !pathAfter.isSymbolicLink() && stable(sourceInfo, sourceAfter) && stable(sourceAfter, sourcePathAfter) && stable(before, targetAfter) && stable(targetAfter, pathAfter);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') { return false; }
		throw error;
	} finally {
		await Promise.all([source.close(), target?.close()]);
	}
}

/** 暂态文件锁最多重试五次；耗尽后保留原错误，绝不跳过失败文件。 */
export async function copyFileWithRetry(from: string, to: string, options?: ICopyFileRetryOptions): Promise<void> {
	const delays = options?.retryDelaysMs ?? COPY_FILE_RETRY_DELAYS_MS;
	const copy = options?.copyFile ?? ((source, target) => fsp.copyFile(source, target));
	const sleep = options?.sleep ?? (delayMs => new Promise<void>(resolve => setTimeout(resolve, delayMs)));
	for (let attempt = 0; ; attempt++) {
		try {
			if (options?.replaceLinkedTargets && !options.skipUnchanged) {
				const info = await fsp.lstat(to).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') { throw error; } return undefined; });
				if (info?.isSymbolicLink()) { await fsp.unlink(to); }
			}
			if (options?.skipUnchanged && await sameFileContents(from, to, options.replaceLinkedTargets)) { return; }
			await copy(from, to);
			return;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | undefined)?.code;
			if ((code !== 'EBUSY' && code !== 'EPERM') || attempt >= delays.length) {
				throw error;
			}
			await sleep(delays[attempt]);
		}
	}
}

export interface IConcurrentCopyOptions extends ICopyFileRetryOptions {
	/** 文件级并发度（默认 16）。 */
	readonly concurrency?: number;
	/** 是否跟随符号链接复制目标内容（对应 `fs.cp` 的 `dereference`）。 */
	readonly dereference?: boolean;
	/** Excluded directories are pruned before traversal, matching fs.cp filter semantics. */
	readonly filter?: (source: string) => boolean;
}

interface IFileToCopy {
	readonly from: string;
	readonly to: string;
}

export async function copyDirectoryConcurrently(srcDir: string, destDir: string, options?: IConcurrentCopyOptions): Promise<void> {
	const limit = Math.max(1, options?.concurrency ?? 16);
	const dereference = options?.dereference === true;
	const dirs: string[] = [destDir];
	const files: IFileToCopy[] = [];
	const links: IFileToCopy[] = [];
	if (options?.filter && !options.filter(srcDir)) { return; }

	const walk = async (from: string, to: string): Promise<void> => {
		for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
			const sourcePath = join(from, entry.name);
			const targetPath = join(to, entry.name);
			if (options?.filter && !options.filter(sourcePath)) { continue; }
			let isDirectory = entry.isDirectory();
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				if (!dereference) {
					// 非解引用分支：原样复制链接（种子链路只用 dereference: true，这里仅为对齐 fs.cp 语义）。
					links.push({ from: sourcePath, to: targetPath });
					continue;
				}
				const stats = await fsp.stat(sourcePath); // stat 跟随链接；lstat 才是链接本身
				isDirectory = stats.isDirectory();
				isFile = stats.isFile();
			}
			if (isDirectory) {
				dirs.push(targetPath);
				await walk(sourcePath, targetPath);
			} else if (isFile) {
				files.push({ from: sourcePath, to: targetPath });
			}
		}
	};
	await walk(srcDir, destDir);

	for (const dir of dirs) {
		if (options?.skipUnchanged) {
			const info = await fsp.lstat(dir).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') { throw error; } return undefined; });
			if (info?.isSymbolicLink()) {
				if (!options.replaceLinkedTargets) { throw new Error(`Refusing to copy into a linked profile directory: ${dir}`); }
				try { await fsp.rmdir(dir); } catch { await fsp.unlink(dir); }
			}
		}
		await fsp.mkdir(dir, { recursive: true });
	}

	// Create parent directories before copying links; fs.cp retains its link semantics.
	for (const link of links) {
		const target = process.platform === 'win32' ? await fsp.stat(link.from).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== 'ENOENT') { throw error; }
			return undefined;
		}) : undefined;
		if (target?.isDirectory()) {
			// Directory links are junctions on Windows; retaining that type avoids an admin-only symlink.
			await fsp.symlink(await fsp.realpath(link.from), link.to, 'junction');
		} else {
			await fsp.cp(link.from, link.to, { dereference: false, force: true });
		}
	}

	let next = 0;
	let failure: unknown;
	const workers = Array.from({ length: Math.max(1, Math.min(limit, files.length)) }, async () => {
		while (failure === undefined) {
			const index = next++;
			if (index >= files.length) {
				return;
			}
			const file = files[index];
			try {
				await copyFileWithRetry(file.from, file.to, options);
			} catch (e) {
				failure = e;
				return;
			}
		}
	});
	await Promise.all(workers);
	if (failure !== undefined) {
		throw failure;
	}
}
