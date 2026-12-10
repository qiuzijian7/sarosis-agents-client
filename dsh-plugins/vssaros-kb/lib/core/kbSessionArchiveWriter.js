import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, open, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RAW_DIR, resolveRawPath } from './kb.js';
import { extractDocText } from './kbDocExtract.js';
import { resolveOrganizePath } from './kbOrganize.js';
import { MAX_NOTE_CHARS } from '../organize.js';

export const ARCHIVE_RAW_DIR = `${RAW_DIR}/.session-archive`;
export const MAX_ARCHIVE_ITEMS = 20;
export const MAX_ARCHIVE_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_ARCHIVE_TURN_BYTES = 50 * 1024 * 1024;
const DOCUMENTS = new Set(['.md', '.txt', '.pdf', '.docx', '.epub', '.html', '.pptx', '.xlsx']);
const EXTRACTABLE = new Set(['.pdf', '.docx', '.epub']);
const ORIGINAL_NAME = /^original\.(?:md|txt|pdf|docx|epub|html|pptx|xlsx)$/;
const isInside = (root, path) => {
	const rel = relative(root, path);
	return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
const samePath = (a, b) => relative(a, b) === '';
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.ino !== 0n;
const hash = value => createHash('sha256').update(value).digest('hex');

function boundedPath(path) {
	if (typeof path !== 'string' || !path || path.includes('\0') || /^[/\\]{2}/.test(path) || /(^|[/\\])\.\.([/\\]|$)/.test(path)) {
		throw new Error('invalid-path');
	}
	// Refuse Windows drive-relative paths and alternate data streams.
	if (process.platform === 'win32' && (/^[a-z]:[^/\\]/i.test(path) || path.replace(/^[a-z]:/i, '').includes(':'))) {
		throw new Error('invalid-path');
	}
	return path;
}

async function readBounded(file, max, validate = () => {}) {
	const handle = await open(file, 'r');
	try {
		const before = await handle.stat({ bigint: true });
		if (!before.isFile()) { throw new Error('not-a-file'); }
		await validate(before);
		if (before.size > BigInt(max)) { throw new Error('file-limit'); }
		const bytes = Buffer.alloc(Number(before.size));
		let position = 0;
		while (position < bytes.length) {
			const { bytesRead } = await handle.read(bytes, position, bytes.length - position, position);
			if (!bytesRead) { throw new Error('source-changed'); }
			position += bytesRead;
		}
		const after = await handle.stat({ bigint: true });
		if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) { throw new Error('source-changed'); }
		await validate(after);
		return bytes;
	} finally { await handle.close(); }
}

async function readSource(workspace, path, max) {
	const root = await realpath(workspace);
	const spelledRoot = resolve(workspace);
	const requested = resolve(spelledRoot, boundedPath(path));
	if (!isInside(spelledRoot, requested) && !isInside(root, requested)) { throw new Error('outside-workspace'); }
	const canonical = await realpath(requested);
	if (!isInside(root, canonical)) { throw new Error('outside-workspace'); }
	// The record can be absolute, but its stable identity is the approved workspace-relative pathname.
	const identity = relative(root, canonical).split(sep).join('/');
	const bytes = await readBounded(canonical, max, async actual => {
		const current = await realpath(requested);
		if (!samePath(current, canonical) || !isInside(root, current) || !sameFile(actual, await stat(current, { bigint: true }))) {
			throw new Error('source-changed');
		}
	});
	return { identity: process.platform === 'win32' ? identity.toLowerCase() : identity, bytes };
}

function titleOf(value) {
	return String(value ?? '').replace(/[\x00-\x1f\x7f<>:"/\\|?*#[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim().replace(/[. ]+$/, '') || '会话定稿';
}

async function extractCopy(ext, bytes, extract, python) {
	const root = await mkdtemp(join(tmpdir(), 'vssaros-kb-archive-extract-'));
	try {
		const file = join(root, `source${ext}`);
		await writeFile(file, bytes, { flag: 'wx' });
		const result = await extract(file, { python });
		return result?.ok && typeof result.text === 'string' ? result.text : '';
	} catch { return ''; }
	finally { await rm(root, { recursive: true, force: true }); }
}

export async function prepareArchiveItem(record, candidate, { remainingBytes = MAX_ARCHIVE_FILE_BYTES, extract = extractDocText, python } = {}) {
	if (typeof record?.sessionId !== 'string' || !record.sessionId || record.sessionId.length > 160 || !Number.isSafeInteger(record.turn) || record.turn < 0) { throw new Error('invalid-source'); }
	let identity = '';
	let body = '';
	let title;
	let original;
	if (candidate?.kind === 'text' && typeof candidate.text === 'string' && candidate.text.trim()) {
		body = candidate.text;
		title = titleOf(body.split(/\r?\n/).find(line => line.trim())?.replace(/^#+ +/, ''));
	} else if (candidate?.kind === 'file' && typeof record.workspace === 'string' && isAbsolute(boundedPath(record.workspace))) {
		const path = boundedPath(candidate.path);
		const ext = extname(path).toLowerCase();
		if (!DOCUMENTS.has(ext)) { throw new Error('unsupported-format'); }
		if (!Number.isSafeInteger(remainingBytes) || remainingBytes < 0) { throw new Error('file-limit'); }
		const source = await readSource(record.workspace, path, Math.min(remainingBytes, MAX_ARCHIVE_FILE_BYTES));
		identity = source.identity;
		title = titleOf(basename(path, extname(path)));
		original = { name: `original${ext}`, bytes: source.bytes, digest: hash(source.bytes) };
		if (ext === '.md' || ext === '.txt') {
			try { body = new TextDecoder('utf-8', { fatal: true }).decode(source.bytes); } catch { /* original is kept */ }
		} else if (EXTRACTABLE.has(ext)) { body = await extractCopy(ext, source.bytes, extract, python); }
	} else { throw new Error('invalid-source'); }
	const key = hash(JSON.stringify([record.sessionId, record.turn, candidate.kind, identity]));
	return { key, title, noteName: `${title}--${key}.md`, sessionId: record.sessionId, turn: record.turn, body: body.slice(0, MAX_NOTE_CHARS), original, description: String(candidate.description ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400) };
}

async function verifyDir(root, path, create = false) {
	if (!isInside(root, path)) { throw new Error('unsafe-target'); }
	let cursor = root;
	for (const part of relative(root, path).split(sep)) {
		cursor = join(cursor, part);
		try {
			if (create) { await mkdir(cursor).catch(error => { if (error.code !== 'EEXIST') { throw error; } }); }
			const info = await lstat(cursor);
			if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(cursor), cursor)) { throw new Error('unsafe-target'); }
		} catch (error) { if (error.code === 'ENOENT') { throw new Error('missing-target'); } throw error; }
	}
}

/** Prevent automatic cache writes through an existing linked directory or file. */
export async function archiveTargetFingerprint(vaultRoot, category) {
	try {
		const registered = await lstat(boundedPath(vaultRoot), { bigint: true });
		if (!registered.isDirectory() || registered.isSymbolicLink() || typeof category !== 'string' || isAbsolute(category)) { return undefined; }
		const root = await realpath(vaultRoot);
		if (!sameFile(registered, await stat(root, { bigint: true }))) { return undefined; }
		const resolved = resolveOrganizePath(root, `${category}/fingerprint.md`);
		if (!resolved.inside) { return undefined; }
		const dir = dirname(resolved.abs);
		await verifyDir(root, dir);
		const target = await lstat(dir, { bigint: true });
		return hash(JSON.stringify([await realpath(root), String(registered.dev), String(registered.ino), await realpath(dir), String(target.dev), String(target.ino)]));
	} catch { return undefined; }
}

export async function verifyArchiveDerivedTargets(vaultRoot) {
	const root = await realpath(vaultRoot);
	const dir = join(root, '.kb', 'nav');
	await verifyDir(root, dir, true);
	for (const file of [join(root, '.kb', 'kernel.json'), ...['index.md', 'overview.md', 'insights.md'].map(name => join(dir, name))]) {
		try {
			const info = await lstat(file);
			if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !samePath(await realpath(file), file)) { throw new Error('unsafe-target'); }
		} catch (error) { if (error.code !== 'ENOENT') { throw error; } }
	}
}

async function putExclusive(root, file, bytes) {
	const dir = dirname(file);
	await verifyDir(root, dir);
	const temporary = join(dir, `.session-archive-${randomUUID()}.tmp`);
	const h = await open(temporary, 'wx');
	try {
		try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
		await verifyDir(root, dir);
		try { await link(temporary, file); return true; } catch (error) { if (error.code === 'EEXIST') { return false; } throw error; }
	} finally { await unlink(temporary).catch(() => {}); }
}

async function readExisting(root, file, limit) {
	await verifyDir(root, dirname(file));
	const current = await lstat(file, { bigint: true });
	if (!current.isFile() || current.isSymbolicLink() || !samePath(await realpath(file), file)) { return null; }
	if (current.size > BigInt(limit)) { return null; }
	return readBounded(file, limit, async opened => {
		await verifyDir(root, dirname(file));
		if (!sameFile(current, opened) || !samePath(await realpath(file), file)) { throw new Error('unsafe-target'); }
	});
}

export async function readArchiveOriginal(vaultRoot, key, name) {
	if (!/^[a-f0-9]{64}$/.test(key ?? '') || !ORIGINAL_NAME.test(name ?? '')) { return null; }
	const registered = await lstat(boundedPath(vaultRoot), { bigint: true });
	if (!registered.isDirectory() || registered.isSymbolicLink()) { return null; }
	const root = await realpath(vaultRoot);
	if (!sameFile(registered, await stat(root, { bigint: true }))) { return null; }
	const target = resolveRawPath(root, `${ARCHIVE_RAW_DIR}/${key}/${name}`);
	return target.inside ? readExisting(root, target.abs, MAX_ARCHIVE_FILE_BYTES) : null;
}

const noteMarker = item => `---\nsessionArchiveKey: ${item.key}\nsessionArchiveVisibility: local-only\n`;
function markdownOf(item, original, note) {
	const linkPath = original ? relative(dirname(note), original).split(sep).map(encodeURIComponent).join('/') : '';
	const src = original ? `\n- [查看保留的原件](${linkPath})` : '';
	const header = `${noteMarker(item)}sessionArchiveSession: ${JSON.stringify(item.sessionId)}\nsessionArchiveTurn: ${item.turn}\n---\n\n# ${item.title}\n\n`;
	const intro = item.description ? `${item.description}\n\n` : '';
	const tail = `\n\n## 交付来源\n\n- 会话回合：${item.turn}${src}\n`;
	const body = item.body.trim() ? item.body : '仅原件，未提取正文。';
	return header + intro + body.slice(0, MAX_NOTE_CHARS - header.length - intro.length - tail.length) + tail;
}

// Caller holds the vault lock and has revalidated the selected settings generation.
export async function publishArchiveItem({ vaultRoot, category, fingerprint }, item) {
	if (fingerprint && await archiveTargetFingerprint(vaultRoot, category) !== fingerprint) { throw new Error('missing-target'); }
	const registered = await lstat(boundedPath(vaultRoot));
	if (!registered.isDirectory() || registered.isSymbolicLink() || isAbsolute(category)) { throw new Error('unsafe-target'); }
	const root = await realpath(vaultRoot);
	if (!sameFile(await lstat(vaultRoot, { bigint: true }), await stat(root, { bigint: true }))) { throw new Error('unsafe-target'); }
	const target = resolveOrganizePath(root, `${category}/${item.noteName}`);
	if (!target.inside) { throw new Error('unsafe-target'); }
	const dir = dirname(target.abs);
	await verifyDir(root, dir);
	let original;
	if (item.original) {
		const raw = resolveRawPath(root, `${ARCHIVE_RAW_DIR}/${item.key}/${item.original.name}`);
		if (!raw.inside) { throw new Error('unsafe-target'); }
		await verifyDir(root, dirname(raw.abs), true);
		if (!await putExclusive(root, raw.abs, item.original.bytes)) {
			const bytes = await readExisting(root, raw.abs, MAX_ARCHIVE_FILE_BYTES);
			if (!bytes || hash(bytes) !== item.original.digest) { throw new Error('original-conflict'); }
		}
		original = raw.abs;
	}
	for (let n = 0; n <= 20; n++) {
		const note = n === 0 ? target.abs : join(dir, `${item.noteName.slice(0, -3)}-${n}.md`);
		const created = await putExclusive(root, note, markdownOf(item, original, note));
		if (!created) {
			const bytes = await readExisting(root, note, MAX_NOTE_CHARS * 4);
			if (!bytes?.toString('utf8').startsWith(noteMarker(item))) { continue; }
		}
		return { status: 'archived', created, note: relative(root, note).split(sep).join('/'), ...(original ? { original: relative(root, original).split(sep).join('/') } : {}) };
	}
	throw new Error('note-name-conflict');
}
