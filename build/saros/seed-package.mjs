/*---------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Revision 9: ship the creative bundle, but leave activation to the managed Host. */
export const SEED_GENERATOR_REVISION = 9;
export const CHAT_SURFACE_SEED_PACKAGE = '@vssaros/dsh-chat-surface';
export const IMAGES_GEN_SEED_PACKAGE = 'vssaros-images-gen';
const CHAT_SURFACE_ARCHIVE_PREFIX = 'vssaros-dsh-chat-surface-';
const PROFILE_ARCHIVES = '.vssaros/plugins';
const CHAT_SURFACE_LOCK_RE = /file:[^\r\n"'{}\[\],]*?\/vssaros-dsh-chat-surface-[0-9A-Za-z.+-]+\.tgz/g;
export const UNSCOPED_SEED_PLUGINS = Object.freeze(['dsh-ego-browser', 'dsh-vision-router', 'dsh-better-sidebar', 'dsh-deep-ptc-mode', '@nanmicoder/dsh-agent-teams', IMAGES_GEN_SEED_PACKAGE]);
export const SEED_PATH_FILES = Object.freeze(['package.json', 'pnpm-lock.yaml', 'node_modules/.pnpm/lock.yaml']);

export function relativizeSeedPaths(profileDir) {
	const prefix = profileDir.replace(/\\/g, '/');
	let rewritten = 0;
	for (const relative of SEED_PATH_FILES) {
		const file = path.join(profileDir, relative);
		if (!fs.existsSync(file)) { continue; }
		const text = fs.readFileSync(file, 'utf8');
		let fixed = text.replaceAll(`file:${prefix}/`, 'file:');
		if (relative !== 'package.json' && fixed.includes(CHAT_SURFACE_ARCHIVE_PREFIX)) {
			// pnpm can use a realpath cwd but write a relative id through a Windows 8.3/junction alias.
			// Only normalize references that still resolve to the exact archive in this profile.
			const realProfile = fs.realpathSync.native(profileDir);
			fixed = fixed.replace(CHAT_SURFACE_LOCK_RE, ref => {
				const archiveName = path.posix.basename(ref);
				const portable = 'file:' + PROFILE_ARCHIVES + '/' + archiveName;
				if (ref === portable) { return ref; }
				try {
					const actual = fs.realpathSync.native(path.resolve(realProfile, ref.slice('file:'.length)));
					const expected = fs.realpathSync.native(path.join(profileDir, PROFILE_ARCHIVES, archiveName));
					if (actual === expected) { return portable; }
				} catch { /* leave missing refs visible to validation */ }
				return ref;
			});
		}
		if (fixed !== text) { fs.writeFileSync(file, fixed, 'utf8'); rewritten++; }
	}
	return rewritten;
}

export function isRepoSeedPlugin(name) {
	return typeof name === 'string' && name !== '@vssaros/dsh-computer'
		&& (name.startsWith('@vssaros/') || name.startsWith('@tt-a1i/') || UNSCOPED_SEED_PLUGINS.includes(name));
}

/** DSH `plugin add` registers newly added bundles; the seed must not select this optional bundle. */
export function leaveSeedImagesGenInactive(profileDir) {
	const file = path.join(profileDir, 'package.json');
	const manifest = readJson(file);
	const profile = manifest.dsh?.profile;
	if (profile?.bundles?.includes(IMAGES_GEN_SEED_PACKAGE)) {
		profile.bundles = profile.bundles.filter(name => name !== IMAGES_GEN_SEED_PACKAGE);
		fs.writeFileSync(file, JSON.stringify(manifest, undefined, 2) + '\n');
	}
}

export function assertSeedImagesGenInactive(profileDir) {
	const manifest = readJson(path.join(profileDir, 'package.json'));
	if (manifest.dsh?.profile?.bundles?.includes(IMAGES_GEN_SEED_PACKAGE)) {
		throw new Error(`profile seed must not activate ${IMAGES_GEN_SEED_PACKAGE}`);
	}
}

/** CUA is selected once in the managed profile; neither desktop bundle belongs to its build-time seed. */
export function assertSeedComputerUsePolicy(profileDir, plugins) {
	const manifest = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
	const bundles = manifest.dsh?.profile?.bundles ?? [];
	for (const name of ['@vssaros/dsh-computer', '@deepseek-ai/dsh-cua-bundle']) {
		if (bundles.includes(name) || Object.hasOwn(manifest.dependencies ?? {}, name) || Object.hasOwn(plugins, name)
			|| fs.existsSync(path.join(profileDir, 'node_modules', ...name.split('/'), 'package.json'))) {
			throw new Error(`profile seed violates computer-use policy: unexpected ${name}`);
		}
	}
}

/**
 * Same entry snapshot as dshHostSupervisor._readEntryFile: package main plus every JS module
 * below its directory, sorted by relative path and normalized for BOM / CRLF.
 * Version-only cache identity misses same-version plugin fixes and makes installed-app startup
 * refresh stale plugins again; an unreadable entry gets a stable sentinel instead of hiding it.
 */
export function pluginEntrySnapshot(source) {
	const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
	const main = typeof manifest.main === 'string' && manifest.main ? manifest.main : path.join('lib', 'index.js');
	const rel = main.replace(/\\/g, '/').replace(/^\.\//, '');
	const files = new Set([rel]);
	const devWorkspace = fs.existsSync(path.join(source, 'dev', 'package.json'));
	const walk = subdir => {
		for (const entry of fs.readdirSync(path.join(source, subdir), { withFileTypes: true })) {
			if (entry.name === 'node_modules' || entry.name.startsWith('.') || (devWorkspace && subdir === '.' && entry.name === 'dev')) { continue; }
			const file = subdir === '.' ? entry.name : `${subdir}/${entry.name}`;
			if (entry.isDirectory()) { walk(file); }
			else if ((entry.isFile() || entry.isSymbolicLink()) && /\.[cm]?js$/.test(entry.name)) { files.add(file); }
		}
	};
	walk(path.dirname(rel));
	return new Map([...files].sort().map(file => [file,
		fs.readFileSync(path.join(source, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')]));
}

export function pluginEntryFingerprint(source) {
	try {
		const snapshot = JSON.stringify([...pluginEntrySnapshot(source)]);
		return crypto.createHash('sha1').update(snapshot).digest('hex').slice(0, 8);
	} catch {
		return 'unreadable';
	}
}

/**
 * Name the entry files that differ between the repository plugin and the seed copy.
 * Uses the same snapshot as pluginEntryFingerprint so the diagnosis cannot disagree with the gate.
 */
export function seedEntryDiff(source, installed) {
	let repo, seed;
	try { repo = pluginEntrySnapshot(source); } catch { return ['<repository entry unreadable>']; }
	try { seed = pluginEntrySnapshot(installed); } catch { return ['<seed entry unreadable>']; }
	const diff = [];
	for (const file of new Set([...repo.keys(), ...seed.keys()])) {
		const a = repo.get(file), b = seed.get(file);
		if (b === undefined) { diff.push(`${file} (missing in seed)`); }
		else if (a === undefined) { diff.push(`${file} (only in seed)`); }
		else if (a !== b) { diff.push(`${file} (content)`); }
	}
	return diff.sort();
}

/** Equal unreadable entries are not evidence that the shipped code matches. */
export function matchesSeedPluginEntry(source, installed, fingerprint = pluginEntryFingerprint(source)) {
	return fingerprint !== 'unreadable' && fingerprint === pluginEntryFingerprint(installed);
}

/** Keep the directory's complete payload, not npm's publish whitelist; skip only development node_modules. */
export async function archiveSeedPlugin(source, destination) {
	const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
	if (!manifest.name || !manifest.version || !path.isAbsolute(source) || !path.isAbsolute(destination)) { throw new Error('Invalid seed package source/destination'); }
	if (fs.existsSync(destination)) { throw new Error('Seed package archive already exists'); }
	fs.mkdirSync(path.dirname(destination), { recursive: true });
	const tar = await import('tar');
	await tar.c({
		cwd: source, file: destination, gzip: true, portable: true, prefix: 'package', follow: false,
		filter: entry => !entry.split(/[\\/]/).includes('node_modules'),
	}, ['.']);
	let packageFound = false;
	await tar.t({ file: destination, onReadEntry: entry => { if (entry.path === 'package/package.json' || entry.path === 'package/./package.json') { packageFound = true; } } });
	if (!packageFound) { throw new Error('Seed archive is missing package/package.json'); }
	return destination;
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function chatSurfaceVersion(source) {
	const manifest = readJson(path.join(source, 'package.json'));
	if (manifest.name !== CHAT_SURFACE_SEED_PACKAGE || typeof manifest.version !== 'string'
		|| !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
		throw new Error('Invalid chat-surface source package identity');
	}
	return manifest.version;
}

/** Only chat-surface uses the complete archive byte digest in its shipped filename. */
export async function archiveChatSurfaceSeedPlugin(source, profileDir) {
	const version = chatSurfaceVersion(source);
	const parent = path.join(profileDir, PROFILE_ARCHIVES);
	fs.mkdirSync(parent, { recursive: true });
	const temporary = fs.mkdtempSync(path.join(parent, '.chat-surface-'));
	try {
		const archive = await archiveSeedPlugin(source, path.join(temporary, 'payload.tgz'));
		const digest = sha256(fs.readFileSync(archive));
		const target = path.join(parent, CHAT_SURFACE_ARCHIVE_PREFIX + version + '-' + digest + '.tgz');
		// Do not replace an immutable name (rename would silently overwrite on some platforms).
		fs.copyFileSync(archive, target, fs.constants.COPYFILE_EXCL);
		return target;
	} finally {
		fs.rmSync(temporary, { recursive: true, force: true });
	}
}

/** Inventory all regular payload files in archiveSeedPlugin's scope, not just the package version or main entry. */
function chatSurfaceDirectoryPayload(directory) {
	const files = new Map();
	const visit = relative => {
		for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
			if (entry.name === 'node_modules') { continue; }
			const file = relative ? relative + '/' + entry.name : entry.name;
			if (entry.isDirectory()) { visit(file); }
			else if (entry.isFile()) { files.set(file, sha256(fs.readFileSync(path.join(directory, file)))); }
			else { throw new Error('Unsupported chat-surface payload entry: ' + file); }
		}
	};
	visit('');
	return files;
}

async function chatSurfaceArchivePayload(archive) {
	const tar = await import('tar');
	const files = new Map();
	let invalid;
	await tar.t({ file: archive, strict: true, onReadEntry: entry => {
		if (entry.type === 'Directory') { return; }
		const file = entry.path.replace(/^package\/(?:\.\/)?/, '');
		if (file === entry.path || file.includes('\\') || file.split('/').some(segment => !segment || ['.', '..', 'node_modules'].includes(segment))
			|| entry.type !== 'File' || files.has(file)) {
			invalid ??= entry.path;
			return;
		}
		files.set(file, undefined);
		const hash = crypto.createHash('sha256');
		entry.on('data', chunk => hash.update(chunk));
		entry.on('end', () => files.set(file, hash.digest('hex')));
	} });
	if (invalid) { throw new Error('Invalid chat-surface archive payload entry: ' + invalid); }
	return files;
}

function assertSamePayload(expected, actual, label) {
	for (const [file, digest] of expected) {
		if (actual.get(file) !== digest) { throw new Error('chat-surface ' + label + ' differs from source: ' + file); }
	}
	for (const file of actual.keys()) {
		if (!expected.has(file)) { throw new Error('chat-surface ' + label + ' has an unexpected file: ' + file); }
	}
}

/** Validate the portable install spec and both copies of the shipped payload against the current source. */
export async function validateChatSurfaceSeed(profileDir, source) {
	const version = chatSurfaceVersion(source);
	const prefix = CHAT_SURFACE_ARCHIVE_PREFIX + version + '-';
	const spec = readJson(path.join(profileDir, 'package.json')).dependencies?.[CHAT_SURFACE_SEED_PACKAGE];
	const specPrefix = 'file:' + PROFILE_ARCHIVES + '/' + prefix;
	if (typeof spec !== 'string' || !spec.startsWith(specPrefix) || !/^[0-9a-f]{64}\.tgz$/.test(spec.slice(specPrefix.length))) {
		throw new Error('chat-surface profile dependency must be a relative file: reference with the complete SHA-256 filename');
	}
	const file = spec.slice(('file:' + PROFILE_ARCHIVES + '/').length);
	const archiveDir = path.join(profileDir, PROFILE_ARCHIVES);
	const chatArchives = fs.readdirSync(archiveDir).filter(name => name.startsWith(CHAT_SURFACE_ARCHIVE_PREFIX) && name.endsWith('.tgz'));
	if (chatArchives.length !== 1 || chatArchives[0] !== file) { throw new Error('chat-surface seed must contain exactly one referenced archive: ' + file); }
	const archive = path.join(archiveDir, file);
	if (!fs.lstatSync(archive).isFile()) { throw new Error('chat-surface seed archive must be a regular file: ' + file); }
	const digest = sha256(fs.readFileSync(archive));
	if (digest !== spec.slice(specPrefix.length, -4)) { throw new Error('chat-surface archive SHA-256 does not match its filename: ' + file); }

	const integrity = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
	for (const lock of SEED_PATH_FILES.slice(1)) {
		const lockFile = path.join(profileDir, lock);
		if (lock.startsWith('node_modules/') && !fs.existsSync(lockFile)) { continue; }
		const text = fs.readFileSync(lockFile, 'utf8');
		const refs = text.match(CHAT_SURFACE_LOCK_RE) ?? [];
		if (refs.length === 0 || refs.some(ref => ref !== spec)) { throw new Error('chat-surface archive reference in ' + lock + ' does not match profile package.json'); }
		for (const match of text.matchAll(/resolution:\s*\{[^}]*\bintegrity:\s*(sha512-[A-Za-z0-9+/=]+)[^}]*\btarball:\s*([^,}\s]+)/g)) {
			if (match[2] === spec && match[1] !== integrity) {
				throw new Error('chat-surface integrity in ' + lock + ' does not match the seed archive');
			}
		}
	}
	const payload = chatSurfaceDirectoryPayload(source);
	assertSamePayload(payload, await chatSurfaceArchivePayload(archive), 'archive payload');
	const installed = path.join(profileDir, 'node_modules', ...CHAT_SURFACE_SEED_PACKAGE.split('/'));
	assertSamePayload(payload, chatSurfaceDirectoryPayload(installed), 'installed payload');
	return { archive, sha256: digest };
}
