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

/** Path segments that are never part of a plugin's shipped payload. */
const PLUGIN_CONTENT_EXCLUDED_DIRS = new Set(['node_modules', '.git', 'test', 'tests', '__tests__', 'e2e', 'dist.e2e']);
const PLUGIN_CONTENT_EXCLUDED_FILE = /\.test\.[^/]+$|^\.DS_Store$/;
const PLUGIN_CONTENT_BINARY_EXTENSION = /\.(?:wasm|png|jpe?g|gif|webp|ico|bmp|node|woff2?|ttf|otf|eot|zip|gz|tgz|tar|pdf|mp3|mp4|mov|webm|wav|ogg|dll|exe|so|dylib|bin|dat|sqlite|db|arrow|parquet|onnx|pt|safetensors)$/i;

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Known binary extension or NUL byte in sample ⇒ raw Buffer (no BOM strip / CRLF fold). */
function isBinaryPluginContent(file, bytes) {
	if (file && PLUGIN_CONTENT_BINARY_EXTENSION.test(file)) { return true; }
	const limit = Math.min(bytes.length, 8192);
	for (let i = 0; i < limit; i++) {
		if (bytes[i] === 0) { return true; }
	}
	return false;
}

/** Text files: UTF-8 BOM dropped, CRLF folded to LF. Binary files: raw bytes (mtime/order never participate). */
function normalizePluginContent(bytes, file = '') {
	if (isBinaryPluginContent(file, bytes)) { return bytes; }
	const start = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
	const text = bytes.subarray(start).toString('latin1').replace(/\r\n/g, '\n');
	return Buffer.from(text, 'latin1');
}

/**
 * Full-payload content identity for one plugin directory.
 *
 * The runtime entry fingerprint only covers `main` JS, so same-version edits to skills,
 * locale, assets or cordis.*.yml can slip into a stale seed or staging copy. This digest
 * covers every shipped file (package.json included), keyed by POSIX relative path.
 * Symlinks are not silently skipped: an explicit error is thrown so callers can report drift,
 * except excluded directories whose entry itself is a symlink/junction (skipped like a directory).
 */
export function computePluginContentHash(pluginDir) {
	const root = path.resolve(pluginDir);
	const devWorkspace = fs.existsSync(path.join(root, 'dev', 'package.json'));
	const files = [];
	const walk = relative => {
		const directory = relative ? path.join(root, relative) : root;
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			// N-4：排除目录先于 symlink 判断 —— 排除目录本身是 symlink/junction 时跳过而不抛错；
			// 非排除路径的 symlink 仍显式抛错（与 dshPluginContentHash.ts 同口径）。
			if (entry.isSymbolicLink() && PLUGIN_CONTENT_EXCLUDED_DIRS.has(entry.name)) { continue; }
			if (entry.isSymbolicLink()) {
				throw new Error(`Unsupported plugin payload symlink: ${rel}`);
			}
			if (entry.isDirectory()) {
				if (PLUGIN_CONTENT_EXCLUDED_DIRS.has(entry.name)) { continue; }
				if (!relative && devWorkspace && entry.name === 'dev') { continue; }
				walk(rel);
			} else if (entry.isFile()) {
				if (PLUGIN_CONTENT_EXCLUDED_FILE.test(entry.name)) { continue; }
				files.push(rel);
			}
		}
	};
	walk('');
	files.sort(compareText);
	const digest = crypto.createHash('sha256');
	for (const file of files) {
		const content = normalizePluginContent(fs.readFileSync(path.join(root, ...file.split('/'))), file);
		const fileDigest = crypto.createHash('sha256').update(content).digest('hex');
		digest.update(`${file}\0${fileDigest}\n`);
	}
	return digest.digest('hex');
}

function listBundledPlugins(pluginsRoot) {
	const plugins = new Map();
	for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
		if (!entry.isDirectory()) { continue; }
		const dir = path.join(pluginsRoot, entry.name);
		const manifestFile = path.join(dir, 'package.json');
		if (!fs.existsSync(manifestFile)) { continue; }
		const manifest = readJson(manifestFile);
		const name = typeof manifest.name === 'string' && manifest.name ? manifest.name : entry.name;
		plugins.set(name, { name, dir, version: manifest.version });
	}
	return new Map([...plugins].sort(([a], [b]) => compareText(a, b)));
}

/** packageName -> full content hash for every plugin directory under `pluginsRoot`. */
export function computeBundledPluginsContentHashes(pluginsRoot, opts = {}) {
	const filter = typeof opts === 'function' ? opts : opts?.filter;
	const hashes = {};
	for (const [name, plugin] of listBundledPlugins(pluginsRoot)) {
		if (filter && !filter(name, plugin.dir)) { continue; }
		hashes[name] = computePluginContentHash(plugin.dir);
	}
	return hashes;
}

/**
 * Compare plugin directories in two roots by package name and full content hash.
 * Reports missing plugins, unexpected plugins and payload differences.
 */
export function comparePluginContentHashes(sourceRoot, targetRoot, opts = {}) {
	const filter = typeof opts === 'function' ? opts : opts?.filter;
	const source = listBundledPlugins(sourceRoot);
	const target = listBundledPlugins(targetRoot);
	const mismatches = [];
	let checked = 0;
	for (const [name, plugin] of source) {
		if (filter && !filter(name, plugin.dir)) { continue; }
		checked++;
		let sourceHash;
		try { sourceHash = computePluginContentHash(plugin.dir); }
		catch {
			mismatches.push({ name, reason: 'source-unreadable', sourceHash: null, targetHash: null });
			continue;
		}
		const counterpart = target.get(name);
		if (!counterpart) {
			mismatches.push({ name, reason: 'missing-in-target', sourceHash, targetHash: null });
			continue;
		}
		let targetHash;
		try { targetHash = computePluginContentHash(counterpart.dir); }
		catch {
			mismatches.push({ name, reason: 'target-unreadable', sourceHash, targetHash: null });
			continue;
		}
		if (sourceHash !== targetHash) {
			mismatches.push({ name, reason: 'content-mismatch', sourceHash, targetHash });
		}
	}
	for (const [name, plugin] of target) {
		if (source.has(name)) { continue; }
		if (filter && !filter(name, plugin.dir)) { continue; }
		checked++;
		let targetHash = null;
		try { targetHash = computePluginContentHash(plugin.dir); } catch { /* unreachable payload */ }
		mismatches.push({ name, reason: 'extra-in-target', sourceHash: null, targetHash });
	}
	return { ok: mismatches.length === 0, checked, mismatches };
}

/**
 * Verify a seed marker's `pluginContentHashes` against the repository plugins and the
 * installed profile copies. Returns `{ ok, checked, mismatches }` with the same mismatch
 * shape as comparePluginContentHashes (missing/payload/marker drift are all reported).
 */
export function checkSeedIntegrity(seedDirOrOptions, pluginsRootOrOptions, maybeOptions) {
	let seedDir;
	let pluginsRoot;
	let opts;
	if (seedDirOrOptions && typeof seedDirOrOptions === 'object' && !Buffer.isBuffer(seedDirOrOptions)) {
		opts = { ...seedDirOrOptions };
		seedDir = opts.seedDir;
		pluginsRoot = opts.pluginsRoot ?? opts.repoPluginsDir;
		if (!seedDir && opts.repoRoot) {
			pluginsRoot ??= path.join(opts.repoRoot, 'dsh-plugins');
			const compat = readJson(path.join(opts.repoRoot, 'dsh-plugins', 'dsh-compat.json'));
			seedDir = path.join(opts.repoRoot, 'dsh-runtime', compat.bundled, 'profile-seed');
		}
	} else {
		seedDir = seedDirOrOptions;
		if (pluginsRootOrOptions && typeof pluginsRootOrOptions === 'object') {
			opts = { ...pluginsRootOrOptions };
			pluginsRoot = opts.pluginsRoot ?? opts.repoPluginsDir;
		} else {
			pluginsRoot = pluginsRootOrOptions;
			opts = maybeOptions ?? {};
		}
		if (!pluginsRoot) {
			if (!fs.existsSync(path.join(seedDir, 'seed.json'))) {
				const repoRoot = seedDir;
				pluginsRoot = path.join(repoRoot, 'dsh-plugins');
				const compat = readJson(path.join(pluginsRoot, 'dsh-compat.json'));
				seedDir = path.join(repoRoot, 'dsh-runtime', compat.bundled, 'profile-seed');
			} else {
				// L-2：单参传入某个 seed 目录时从标准布局 <repo>/dsh-runtime/<ver>/profile-seed 推断仓库插件根；
				// 推断不到也不抛 TypeError，返回结构化 mismatch 让调用方汇总。
				const inferred = path.resolve(seedDir, '..', '..', '..', 'dsh-plugins');
				if (fs.existsSync(inferred)) {
					pluginsRoot = inferred;
				} else {
					return {
						ok: false,
						checked: 0,
						mismatches: [{ name: '<plugins-root>', reason: 'missing-plugins-root', sourceHash: null, targetHash: null }],
					};
				}
			}
		}
	}
	const profile = opts.profile ?? 'vssaros';
	const filter = opts.filter ?? isRepoSeedPlugin;
	const marker = readJson(path.join(seedDir, 'seed.json'));
	const profileDir = path.join(seedDir, 'profiles', profile);
	const markerHashes = marker?.pluginContentHashes;
	if (!markerHashes || typeof markerHashes !== 'object' || Array.isArray(markerHashes)) {
		return {
			ok: false,
			checked: 0,
			mismatches: [{ name: '<marker>', reason: 'missing-plugin-content-hashes', sourceHash: null, targetHash: null }],
		};
	}
	const sourcePlugins = [...listBundledPlugins(pluginsRoot)].filter(([name, plugin]) => !filter || filter(name, plugin.dir));
	const sourceNames = new Set(sourcePlugins.map(([name]) => name));
	const mismatches = [];
	let checked = 0;
	for (const [name, plugin] of sourcePlugins) {
		checked++;
		let sourceHash;
		try { sourceHash = computePluginContentHash(plugin.dir); }
		catch {
			mismatches.push({ name, reason: 'source-unreadable', sourceHash: null, targetHash: null });
			continue;
		}
		if (marker.plugins?.[name] !== plugin.version) {
			mismatches.push({ name, reason: 'version-mismatch', sourceHash, targetHash: null });
		}
		const markerHash = typeof markerHashes[name] === 'string' ? markerHashes[name] : null;
		if (markerHash !== sourceHash) {
			mismatches.push({ name, reason: 'marker-content-mismatch', sourceHash, targetHash: markerHash });
		}
		const installedDir = path.join(profileDir, 'node_modules', ...name.split('/'));
		let installedHash;
		try { installedHash = computePluginContentHash(installedDir); }
		catch {
			mismatches.push({ name, reason: 'missing-in-seed', sourceHash, targetHash: null });
			continue;
		}
		if (installedHash !== sourceHash) {
			mismatches.push({ name, reason: 'content-mismatch', sourceHash, targetHash: installedHash });
		}
	}
	for (const name of Object.keys(marker.plugins ?? {})) {
		if (sourceNames.has(name)) { continue; }
		const markerHash = typeof markerHashes[name] === 'string' ? markerHashes[name] : null;
		if (!markerHash) {
			mismatches.push({ name, reason: 'missing-marker-content-hash', sourceHash: null, targetHash: null });
			continue;
		}
		checked++;
		const installedDir = path.join(profileDir, 'node_modules', ...name.split('/'));
		let installedHash;
		try { installedHash = computePluginContentHash(installedDir); }
		catch {
			mismatches.push({ name, reason: 'missing-in-seed', sourceHash: markerHash, targetHash: null });
			continue;
		}
		if (installedHash !== markerHash) {
			mismatches.push({ name, reason: 'content-mismatch', sourceHash: markerHash, targetHash: installedHash });
		}
	}
	return { ok: mismatches.length === 0, checked, mismatches };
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
