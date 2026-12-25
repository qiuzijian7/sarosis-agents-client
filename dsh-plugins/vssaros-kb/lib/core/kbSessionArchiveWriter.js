import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RAW_DIR, resolveRawPath } from './kb.js';
import { extractDocText } from './kbDocExtract.js';
import { extractHtmlText } from './kbHtmlExtract.js';
import { resolveOrganizePath } from './kbOrganize.js';
import { MAX_NOTE_CHARS } from '../organize.js';
import { redactSecrets } from './kbIngestQueue.js';

export const ARCHIVE_RAW_DIR = `${RAW_DIR}/.session-archive`;
export const MAX_ARCHIVE_ITEMS = 20;
export const MAX_ARCHIVE_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_ARCHIVE_TURN_BYTES = 50 * 1024 * 1024;
const DOCUMENTS = new Set(['.md', '.txt', '.pdf', '.docx', '.epub', '.html', '.pptx', '.xlsx']);
const EXTRACTABLE = new Set(['.pdf', '.docx', '.epub']);
const HTML_EXTRACTABLE = new Set(['.html']);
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

/** HTML 不落临时文件、不跑 python：直接把已读到的字节转成 Markdown。 */
async function extractHtml(bytes, extractHtmlTextFn) {
	try {
		const result = await extractHtmlTextFn(bytes);
		return result?.ok && typeof result.text === 'string' ? result.text : '';
	} catch { return ''; }
}

/** 有原件但正文为空（首版只存 HTML 原件）⇒ 从已保存的原件补正文，不改归档键/文件名。 */
async function backfillHtmlBody(root, item, original, extractHtmlTextFn) {
	if (!item.original || !original?.endsWith('.html') || item.body.trim()) { return item; }
	try {
		const bytes = await readExisting(root, original, MAX_ARCHIVE_FILE_BYTES);
		if (!bytes || hash(bytes) !== item.original.digest) { return item; }
		const body = await extractHtml(bytes, extractHtmlTextFn);
		return body.trim() ? { ...item, body: body.slice(0, MAX_NOTE_CHARS) } : item;
	} catch { return item; }
}

/** 已写入的笔记是「仅原件」占位时，用同一归档身份补正文；不覆盖用户手工内容。 */
async function refreshHtmlNote(root, note, item, original, extractHtmlTextFn) {
	if (!item.original?.name.endsWith('.html')) { return; }
	try {
		const bytes = await readExisting(root, note, MAX_NOTE_CHARS * 4);
		const current = bytes?.toString('utf8');
		if (!current || !current.startsWith(noteMarker(item)) || !current.includes('仅原件，未提取正文。')) { return; }
		// 重放时 item 已带正文（新提取器可用），首版重放仍是空正文 ⇒ 先从已存原件补一次。
		const filled = item.body.trim() ? item : await backfillHtmlBody(root, item, original, extractHtmlTextFn);
		if (!filled.body.trim()) { return; }
		const content = markdownOf(filled, original, note);
		const h = await open(note, 'r+');
		try { await h.writeFile(content); await h.truncate(Buffer.byteLength(content, 'utf8')); } finally { await h.close(); }
	} catch { /* 补写失败保持原笔记不变 */ }
}

export async function prepareArchiveItem(record, candidate, { remainingBytes = MAX_ARCHIVE_FILE_BYTES, extract = extractDocText, htmlExtract = extractHtmlText, python } = {}) {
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
		else if (HTML_EXTRACTABLE.has(ext)) { body = await extractHtml(source.bytes, htmlExtract); }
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

const PLACEHOLDER = '仅原件，未提取正文。';
const ARCHIVE_MARKER = /^---[\r\n]+sessionArchiveKey: ([a-f0-9]{64})[\r\n]+sessionArchiveVisibility: local-only(?:[\r\n]|$)/;

/** 把占位句就地换成提取正文；frontmatter、描述、来源与原件链接原样保留。 */
function replacePlaceholder(content, body) {
	const at = content.indexOf(PLACEHOLDER);
	if (at < 0 || !body.trim()) { return ''; }
	const budget = Math.max(0, MAX_NOTE_CHARS - (content.length - PLACEHOLDER.length));
	if (!budget) { return ''; }
	return content.slice(0, at) + body.slice(0, budget) + content.slice(at + PLACEHOLDER.length);
}

/**
 * 启动后的一次性修复：首版只保存 HTML 原件、笔记里写着占位句的托管笔记补上可读正文。
 * 只认带 sessionArchiveKey 且 local-only 的归档笔记，不碰人工笔记、不新建文件、不改键。
 * @returns {{ scanned: number, repaired: number, skipped: number }}
 */
export async function repairArchiveHtmlNotes(vaultRoot, { htmlExtract = extractHtmlText } = {}) {
	const result = { scanned: 0, repaired: 0, skipped: 0 };
	let root;
	try {
		const registered = await lstat(boundedPath(vaultRoot), { bigint: true });
		if (!registered.isDirectory() || registered.isSymbolicLink()) { return result; }
		root = await realpath(vaultRoot);
		if (!sameFile(registered, await stat(root, { bigint: true }))) { return result; }
	} catch { return result; }
	const pending = [join(root, '知识库列表')];
	while (pending.length && result.scanned < 2000) {
		const dir = pending.pop();
		let entries = [];
		try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
		for (const entry of entries) {
			if (entry.name.startsWith('.')) { continue; }
			const file = join(dir, entry.name);
			if (entry.isDirectory()) { pending.push(file); continue; }
			if (entry.isSymbolicLink() || !entry.name.endsWith('.md')) { continue; }
			result.scanned++;
			try {
				const bytes = await readExisting(root, file, MAX_NOTE_CHARS * 4);
				const content = bytes?.toString('utf8');
				const key = ARCHIVE_MARKER.exec(content ?? '')?.[1];
				if (!key || !content.includes(PLACEHOLDER)) { result.skipped++; continue; }
				const name = /\[查看保留的原件\]\([^)]*\/(original\.[a-z]+)\)/i.exec(content)?.[1];
				if (name !== 'original.html') { result.skipped++; continue; }
				const original = await readArchiveOriginal(root, key, name);
				if (!original) { result.skipped++; continue; }
				const extracted = await extractHtml(original, htmlExtract);
				const next = replacePlaceholder(content, extracted);
				if (!next || next === content) { result.skipped++; continue; }
				const h = await open(file, 'r+');
				try { await h.writeFile(next); await h.truncate(Buffer.byteLength(next, 'utf8')); } finally { await h.close(); }
				result.repaired++;
			} catch { result.skipped++; }
		}
	}
	return result;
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

/**
 * ★ 2026-12-25（P0-4，评审 §5.2.4 轨道 A）：会话归档 → 统一 Ingest Envelope。
 * `transcript` 是原始轮次正文（local-only、已脱敏），`result.original` 是交付物原件
 * （由 publishArchiveItem 完整备份到 `数据源/raw/.session-archive/`）；两者都登记为
 * `raw_artifact_refs`，交给统一幂等异步队列落盘 `数据源/raw/`。
 * 返回**普通对象**（会被队列的 createEnvelope 再校验），不写明文凭据。
 */
export function sessionIngestEnvelopeOf({ record = {}, item = {}, result = {}, transcript = '' } = {}) {
	const content = typeof transcript === 'string' ? redactSecrets(transcript) : '';
	const content_hash = hash(JSON.stringify([
		String(record.sessionId ?? ''), record.turn, String(item.key ?? ''),
		String(result.note ?? ''), String(result.original ?? ''), content,
	]));
	/* ★ R1 整改 H-2①：`source_id` 必须拼入 `item.key`，否则同回合投递多个 published 交付物时
	   第 2 个起被 `identityKeyOf` 判成重复、静默丢弃（content_hash 已含 item.key 但 identityKey 不含）。 */
	const itemKey = String(item.key ?? '');
	return {
		source_type: 'session_chat',
		source_id: `${String(record.sessionId ?? '')}:${String(record.turn ?? '')}:${itemKey}`,
		revision: 1,
		content_hash,
		canonical_url: '',
		captured_at: new Date().toISOString(),
		actor: '',
		thread_id: String(record.sessionId ?? ''),
		target_kb: '',
		visibility: 'local-only',
		status: 'received',
		capture_method: 'session_archive',
		policy_tag: 'local-only',
		retention_days: 365,
		raw_artifact_refs: [result.original, result.note].filter(v => typeof v === 'string' && v).map(String),
		content,
	};
}

// Caller holds the vault lock and has revalidated the selected settings generation.
export async function publishArchiveItem({ vaultRoot, category, fingerprint, htmlExtract = extractHtmlText }, item) {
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
		const created = await putExclusive(root, note, markdownOf(await backfillHtmlBody(root, item, original, htmlExtract), original, note));
		if (!created) {
			const bytes = await readExisting(root, note, MAX_NOTE_CHARS * 4);
			if (!bytes?.toString('utf8').startsWith(noteMarker(item))) { continue; }
			await refreshHtmlNote(root, note, item, original, htmlExtract);
		}
		return { status: 'archived', created, note: relative(root, note).split(sep).join('/'), ...(original ? { original: relative(root, original).split(sep).join('/') } : {}) };
	}
	throw new Error('note-name-conflict');
}
