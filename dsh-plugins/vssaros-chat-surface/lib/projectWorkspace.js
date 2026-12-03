/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, parse, resolve } from 'node:path';

const extension = '.code-workspace';
const metadataKey = 'vssaros.chatSurface';
const idPattern = /^host-project:[a-f0-9]{64}$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const maxFileBytes = 1024 * 1024;
const maxPathLength = 4096;
const maxInputRoots = 32;
const maxStreams = 32;
const heartbeatMs = 15_000;
const drainTimeoutMs = 30_000;
const lifetimeMs = 60 * 60_000;
const windows = process.platform === 'win32';
const controlChars = /[\u0000-\u001f\u007f]/;
const decoder = new TextDecoder('utf-8', { fatal: true });

const digest = value => createHash('sha256').update(value).digest('hex');
const idOf = filename => 'host-project:' + digest(windows ? filename.toLowerCase() : filename);
const pathKey = path => windows ? path.toLowerCase() : path;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validName = name => typeof name === 'string' && name.length <= 120 && name.trim() !== '' && !controlChars.test(name);
const problem = (status, code, message, details) => Object.assign(new Error(message), { status, code, details });
const conflict = () => problem(409, 'PROJECT_CONFLICT', '工作区文件已变更，请刷新后重试');

/** Native fully qualified filesystem paths only, not Windows drive-relative or device paths. */
function absoluteRoot(value) {
	if (typeof value !== 'string' || !value || value.length > maxPathLength || controlChars.test(value)) { return undefined; }
	if (windows) {
		const drive = /^[a-z]:[\\/]/i.test(value);
		const unc = /^[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(value);
		if ((!drive && !unc) || /^[\\/]{2}[?.][\\/]/.test(value) || /[:*?"<>|]/.test(drive ? value.slice(2) : value)) { return undefined; }
	} else if (!isAbsolute(value)) { return undefined; }
	const result = normalize(value);
	// Don't strip the slash on /, C:\, or a UNC share root.
	return result === parse(result).root ? result : (windows ? result.replace(/[\\/]+$/, '') : result.replace(/\/+$/, ''));
}

function storedRoot(value, dir) {
	const absolute = absoluteRoot(value);
	if (absolute) { return absolute; }
	if (typeof value !== 'string' || !value || value.length > maxPathLength || controlChars.test(value)
		|| /^[a-z][a-z0-9+.-]*:/i.test(value) || /^[\\/]/.test(value)) { return undefined; }
	return absoluteRoot(resolve(dir, value));
}

function validateInput(input) {
	if (!isObject(input) || Object.keys(input).some(key => !['name', 'folders', 'projectId', 'revision'].includes(key))
		|| !validName(input.name) || !Array.isArray(input.folders) || !input.folders.length || input.folders.length > maxInputRoots) {
		throw problem(400, 'INVALID_PROJECT', '项目名称或源文件夹不合法');
	}
	if (Object.hasOwn(input, 'projectId')
		? typeof input.projectId !== 'string' || !idPattern.test(input.projectId) || typeof input.revision !== 'string' || !revisionPattern.test(input.revision)
		: Object.hasOwn(input, 'revision')) {
		throw problem(400, 'INVALID_PROJECT_IDENTITY', '编辑工作区需要有效的项目 ID 和版本');
	}
	const paths = new Map();
	for (const folder of input.folders) {
		const path = absoluteRoot(folder);
		if (!path) { throw problem(400, 'INVALID_PROJECT_FOLDER', '源文件夹必须是本机的绝对路径'); }
		const key = pathKey(path);
		if (!paths.has(key)) { paths.set(key, path); }
	}
	return { name: input.name, projectId: input.projectId, revision: input.revision, paths: [...paths.values()] };
}

function filenameStem(name) {
	const safe = name.replace(/[\\/:*?"<>|]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
	// A conservative UTF-8 bound also works for filesystems with a 255-byte component limit.
	let stem = '';
	for (const char of safe) {
		if (Buffer.byteLength(stem + char) > 160) { break; }
		stem += char;
	}
	stem = stem.replace(/[ .]+$/g, '') || 'project';
	return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? '_' + stem : stem;
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
const sameVersion = (a, b) => sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const rootOf = (path, name, isPrimary) => ({ path, name: typeof name === 'string' && name.trim() ? name : basename(path) || path, isPrimary });

/** Reject links/special files and never read more than maxFileBytes + 1 even if a file grows after stat. */
async function readFileBounded(path) {
	const before = await lstat(path, { bigint: true });
	if (!before.isFile() || before.size > BigInt(maxFileBytes)) { return undefined; }
	const fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	try {
		const opened = await fh.stat({ bigint: true });
		if (!opened.isFile() || !sameVersion(before, opened)) { return undefined; }
		const buf = Buffer.alloc(Number(opened.size) + 1);
		let total = 0;
		while (total < buf.length) {
			const { bytesRead } = await fh.read(buf, total, buf.length - total, total);
			if (!bytesRead) { break; }
			total += bytesRead;
		}
		if (total !== Number(opened.size) || !sameVersion(opened, await lstat(path, { bigint: true }))) { return undefined; }
		return { bytes: buf.subarray(0, total), file: opened };
	} finally {
		await fh.close();
	}
}

function projectOf(dir, filename, data, revision) {
	if (!isObject(data) || !Array.isArray(data.folders) || !data.folders.length) { return undefined; }
	const roots = [];
	const seen = new Map();
	for (const item of data.folders) {
		// Don't silently drop an unsupported folder and then offer an edit that erases it.
		if (!isObject(item) || Object.hasOwn(item, 'uri') || (Object.hasOwn(item, 'name') && typeof item.name !== 'string')) { return undefined; }
		const path = storedRoot(item.path, dir);
		if (!path) { return undefined; }
		const key = pathKey(path);
		if (seen.has(key)) {
			// Equal bare paths can collapse; ambiguous per-folder labels/settings cannot.
			const metadata = ({ path: _path, ...rest }) => JSON.stringify(rest);
			if (metadata(seen.get(key)) !== metadata(item)) { return undefined; }
			continue;
		}
		seen.set(key, item);
		roots.push(rootOf(path, item.name, roots.length === 0));
	}
	const meta = data[metadataKey];
	const stem = filename.slice(0, -extension.length);
	return { id: idOf(filename), name: validName(meta?.name) ? meta.name : stem, roots, codeWorkspacePath: join(dir, filename), revision };
}

async function readProject(dir, filename) {
	try {
		const stored = await readFileBounded(join(dir, filename));
		if (!stored) { return undefined; }
		const data = JSON.parse(decoder.decode(stored.bytes), (key, value, context) => {
			if (typeof value !== 'number') { return value; }
			// V22+ lets us preserve number tokens exactly, including unrelated large values.
			// On older Node fail closed for values that cannot be safely round-tripped.
			if (context?.source && typeof JSON.rawJSON === 'function') { return JSON.rawJSON(context.source); }
			if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) { throw new Error('Unsupported JSON number'); }
			return value;
		});
		if (isObject(data) && Object.hasOwn(data, metadataKey) && !isObject(data[metadataKey])) { return undefined; }
		const project = projectOf(dir, filename, data, digest(stored.bytes));
		return project && { project, data, file: stored.file };
	} catch (error) {
		if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError || error.message === 'Unsupported JSON number'
			|| ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'EBUSY'].includes(error.code)) { return undefined; }
		throw error;
	}
}

async function registerRoots(paths, registry, previous, dir) {
	const folders = [];
	const registeredRoots = [];
	const seenPaths = new Set();
	const seenIds = new Set();
	const existing = new Map();
	for (const item of previous?.data.folders ?? []) {
		const key = pathKey(storedRoot(item.path, dir));
		if (!existing.has(key)) { existing.set(key, item); }
	}
	for (const requested of paths) {
		if (seenPaths.has(pathKey(requested))) { continue; }
		try {
			const result = await registry.create(requested);
			const path = absoluteRoot(result?.path);
			if (!path) { throw new Error('Host did not return a registered workspace'); }
			const key = pathKey(path);
			const id = typeof result.id === 'string' && result.id ? result.id : undefined;
			if (seenPaths.has(key) || (id && seenIds.has(id))) { continue; }
			seenPaths.add(key);
			if (id) { seenIds.add(id); }
			const retained = existing.get(key);
			const prior = retained ?? existing.get(pathKey(requested));
			const item = retained ?? { ...prior, path: windows ? path.replace(/\\/g, '/') : path };
			folders.push(item);
			registeredRoots.push(rootOf(path, item.name, registeredRoots.length === 0));
		} catch (cause) {
			const error = String(cause?.message ?? cause);
			throw problem(422, 'ROOT_REGISTRATION_FAILED', '未能登记源文件夹，工作区未保存：' + requested, { registeredRoots, failedRoot: { path: requested, error } });
		}
	}
	return { folders, registeredRoots };
}

function streamOf(req, res, streams) {
	let closed = false;
	let blocked = false;
	let pending;
	let drainTimer;
	const end = (destroy = false) => {
		if (closed) { return; }
		closed = true;
		clearInterval(heartbeat);
		clearTimeout(lifetime);
		clearTimeout(drainTimer);
		pending = undefined;
		streams.delete(stream);
		req.off('aborted', disconnect);
		res.off('close', disconnect);
		res.off('error', disconnect);
		res.off('drain', drain);
		if (!res.destroyed && !res.writableEnded) {
			if (destroy || blocked) { res.destroy(); }
			else { res.end(); }
		}
	};
	const disconnect = () => end(true);
	const write = frame => {
		try {
			if (res.write(frame)) { return; }
			blocked = true;
			drainTimer = setTimeout(disconnect, drainTimeoutMs).unref();
		} catch { disconnect(); }
	};
	const drain = () => {
		if (!blocked) { return; }
		blocked = false;
		clearTimeout(drainTimer);
		if (pending !== undefined) {
			const latest = pending;
			pending = undefined;
			write(latest);
		}
	};
	const stream = {
		end,
		push(frame) {
			if (closed) { return; }
			// Every frame is a full snapshot, so a slow reader needs only the newest pending frame.
			if (blocked) { pending = frame; }
			else { write(frame); }
		},
	};
	const heartbeat = setInterval(() => { if (!blocked) { write(': heartbeat\n\n'); } }, heartbeatMs).unref();
	const lifetime = setTimeout(() => end(), lifetimeMs).unref();
	req.once('aborted', disconnect);
	res.once('close', disconnect);
	res.once('error', disconnect);
	res.on('drain', drain);
	streams.add(stream);
	return stream;
}

/** One state owner per authenticated Host route lifetime. The IDE project projection is independent. */
export function createProjectWorkspaces(home, workspaceRegistry) {
	const dir = resolve(home, 'projects');
	const streams = new Set();
	let disposed = false;
	let tail = Promise.resolve();
	function serialize(run) {
		const result = tail.then(run);
		tail = result.catch(() => {});
		return result;
	}
	async function projectDirectory(create = false) {
		if (create) { await mkdir(dir, { recursive: true }); }
		const stat = await lstat(dir, { bigint: true }).catch(error => {
			if (error.code === 'ENOENT') { return undefined; }
			throw error;
		});
		if (stat && !stat.isDirectory()) { throw problem(409, 'UNSAFE_PROJECT_DIRECTORY', '工作区目录不是普通目录'); }
		return stat;
	}
	async function filenames() {
		if (!await projectDirectory()) { return []; }
		return (await readdir(dir)).filter(name => name.length > extension.length && name.toLowerCase().endsWith(extension)).sort();
	}
	async function snapshot() {
		const projects = [];
		for (const filename of await filenames()) {
			const read = await readProject(dir, filename);
			if (read) { projects.push(read.project); }
		}
		return 'data: ' + JSON.stringify({ projects }) + '\n\n';
	}
	function assertLive() {
		if (disposed) { throw problem(503, 'PROJECT_SERVICE_CLOSED', '工作区服务已关闭'); }
	}
	async function persist(data, previous, name, directory) {
		const bytes = Buffer.from(JSON.stringify(data, null, '\t') + '\n');
		if (bytes.length > maxFileBytes) { throw problem(413, 'PROJECT_FILE_TOO_LARGE', '工作区文件过大'); }
		const stage = join(dir, '.project-' + randomUUID() + '.tmp');
		const fh = await open(stage, 'wx', 0o600);
		try {
			try {
				await fh.writeFile(bytes);
				await fh.sync();
			} finally {
				await fh.close();
			}
			const currentDirectory = await projectDirectory();
			if (!currentDirectory || !sameFile(directory, currentDirectory)) { throw conflict(); }
			if (previous) {
				const target = previous.project.codeWorkspacePath;
				const current = await readFileBounded(target).catch(error => {
					if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code)) { return undefined; }
					throw error;
				});
				if (!current || !sameFile(previous.file, current.file) || digest(current.bytes) !== previous.project.revision) { throw conflict(); }
				assertLive();
				await rename(stage, target);
				return projectOf(dir, basename(target), data, digest(bytes));
			}
			const stem = filenameStem(name);
			for (let suffix = 1; suffix <= 1000; suffix++) {
				const filename = stem + (suffix === 1 ? '' : '-' + suffix) + extension;
				try {
					assertLive();
					// Publish a complete file only, with the same no-replace guarantee as wx.
					await link(stage, join(dir, filename));
					return projectOf(dir, filename, data, digest(bytes));
				} catch (error) {
					if (error.code !== 'EEXIST') { throw error; }
				}
			}
			throw problem(409, 'PROJECT_FILENAME_EXHAUSTED', '无法为工作区分配新文件名');
		} finally {
			await unlink(stage).catch(error => { if (error.code !== 'ENOENT') { console.warn('[vssaros-chat-surface] Unable to remove project staging file:', error); } });
		}
	}
	return {
		async save(input) {
			const { name, projectId, revision, paths } = validateInput(input);
			return serialize(async () => {
				assertLive();
				const registry = workspaceRegistry();
				if (typeof registry?.create !== 'function') { throw problem(503, 'WORKSPACE_REGISTRY_UNAVAILABLE', 'Host 工作区登记服务不可用，工作区未保存'); }
				let previous;
				if (projectId) {
					const filename = (await filenames()).find(candidate => idOf(candidate) === projectId);
					if (!filename) { throw problem(404, 'PROJECT_NOT_FOUND', '找不到该 Host 工作区'); }
					previous = await readProject(dir, filename);
					if (!previous || previous.project.revision !== revision) { throw conflict(); }
				}
				const directory = await projectDirectory(!previous);
				if (!directory) { throw conflict(); }
				const { folders, registeredRoots } = await registerRoots(paths, registry, previous, dir);
				const data = {
					...(previous?.data ?? { settings: {} }),
					folders,
					[metadataKey]: { ...previous?.data[metadataKey], name },
				};
				let project;
				try { project = await persist(data, previous, name, directory); }
				catch (error) {
					if (error.status) { error.details = { ...error.details, registeredRoots }; throw error; }
					throw problem(500, 'PROJECT_SAVE_FAILED', '文件夹已登记，但工作区文件未保存：' + String(error?.message ?? error), { registeredRoots });
				}
				if (streams.size) {
					try {
						const frame = await snapshot();
						for (const stream of streams) { stream.push(frame); }
					} catch (error) {
						// The save is durable. Let receivers reconnect for their next full disk snapshot.
						console.warn('[vssaros-chat-surface] Unable to list committed projects:', error);
						for (const stream of streams) { stream.end(); }
					}
				}
				return project;
			});
		},
		async subscribe(req, res) {
			// Initial disk read, subscription, and write broadcasts share ordering: no initial/live gap.
			return serialize(async () => {
				assertLive();
				if (res.destroyed || res.writableEnded) { return; }
				if (streams.size >= maxStreams) { throw problem(503, 'PROJECT_STREAM_LIMIT', '工作区事件订阅已满'); }
				const initial = await snapshot();
				assertLive();
				if (res.destroyed || res.writableEnded) { return; }
				res.writeHead(200, {
					'content-type': 'text/event-stream; charset=utf-8',
					'cache-control': 'no-cache, no-transform',
					'x-accel-buffering': 'no',
				});
				streamOf(req, res, streams).push(initial);
			});
		},
		dispose() {
			disposed = true;
			for (const stream of streams) { stream.end(); }
		},
	};
}
