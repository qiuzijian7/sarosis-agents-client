/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { dirname, join } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { DSH_CHAT_SURFACE_PLUGIN_NAME } from '../common/dshHarness.js';
import { runPluginPatchTransaction } from './dshPluginPatchTransaction.js';
import { stagePluginDir } from './dshPluginStaging.js';

interface IManifest {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
}

interface IManagedChatSurface {
	readonly sourceProfile: string;
	readonly relativeArchive: string;
	readonly digest: string;
	readonly integrity: string;
	readonly version: string;
	readonly payload: ReadonlyMap<string, string>;
}

const packageName = DSH_CHAT_SURFACE_PLUGIN_NAME;
const installedPath = join('node_modules', ...packageName.split('/'));
const archivePattern = /^file:(\.vssaros\/plugins\/vssaros-dsh-chat-surface-([0-9][0-9A-Za-z.+-]*)-([a-f0-9]{64})\.tgz)$/;
const legacyArchivePattern = /^file:\.vssaros\/plugins\/vssaros-dsh-chat-surface-[0-9][0-9A-Za-z.+-]*\.tgz$/;

async function readManifest(directory: string): Promise<IManifest> {
	return JSON.parse(await fs.readFile(join(directory, 'package.json'), 'utf8')) as IManifest;
}

/** The seed's dependency spec selects the archive; loose installation files never select it. */
export async function readManagedChatSurface(sourceProfile: string | undefined): Promise<IManagedChatSurface | undefined> {
	if (!sourceProfile) {
		return undefined;
	}
	const spec = (await readManifest(sourceProfile)).dependencies?.[packageName];
	const match = spec && archivePattern.exec(spec);
	if (!match) {
		// A development checkout can still use an older prebuilt seed. The release guard
		// requires a managed archive in new installer artifacts.
		if (spec === undefined || (typeof spec === 'string' && legacyArchivePattern.test(spec))) {
			return undefined;
		}
		throw new Error('Invalid bundled chat-surface archive spec');
	}
	const [, relativeArchive, version, digest] = match;
	const bytes = await fs.readFile(join(sourceProfile, relativeArchive));
	const installed = await readManifest(join(sourceProfile, installedPath));
	if (createHash('sha256').update(bytes).digest('hex') !== digest || installed.name !== packageName || installed.version !== version) {
		throw new Error('Bundled chat-surface archive and seed do not match');
	}
	const payload = await readPayload(join(sourceProfile, installedPath));
	return { sourceProfile, relativeArchive, digest, version, payload, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
}

function unquote(text: string): string {
	return text.trim().replace(/^(['"])(.*)\1$/, '$2');
}

interface ILockBlock {
	start: number;
	end: number;
	lines: string[];
}

function block(lines: string[], start: number): ILockBlock {
	const indent = lines[start].match(/^ */)![0].length;
	let end = start + 1;
	while (end < lines.length && (lines[end].trim() === '' || lines[end].startsWith(' '.repeat(indent + 1)))) {
		end++;
	}
	while (end > start + 1 && lines[end - 1].trim() === '') {
		end--;
	}
	return { start, end, lines: lines.slice(start, end) };
}

function child(lines: string[], parent: ILockBlock, indent: number, key: string): ILockBlock | undefined {
	const field = new RegExp('^ {' + indent + '}(\\S.*):(?:\\s+\\{\\})?\\s*$');
	const matches: number[] = [];
	for (let i = parent.start + 1; i < parent.end; i++) {
		const match = field.exec(lines[i]);
		if (match && unquote(match[1]) === key) {
			matches.push(i);
		}
	}
	return matches.length === 1 ? block(lines, matches[0]) : undefined;
}

function lockSections(lines: string[]) {
	const top = { start: -1, end: lines.length, lines };
	const importers = child(lines, top, 0, 'importers');
	const root = importers && child(lines, importers, 2, '.');
	return {
		dependencies: root && child(lines, root, 4, 'dependencies'),
		packages: child(lines, top, 0, 'packages'),
		snapshots: child(lines, top, 0, 'snapshots'),
	};
}

function selectedRecords(lines: string[], spec: string) {
	const { dependencies, packages, snapshots } = lockSections(lines);
	const entry = dependencies && child(lines, dependencies, 6, packageName);
	const declared = entry?.lines.find(line => line.startsWith('        specifier: '))?.slice('        specifier: '.length);
	const version = entry?.lines.find(line => line.startsWith('        version: '))?.slice('        version: '.length);
	const pkg = packages && child(lines, packages, 2, packageName + '@' + spec);
	const snapshot = snapshots && child(lines, snapshots, 2, packageName + '@' + spec);
	return { entry, pkg, snapshot, matches: declared !== undefined && version !== undefined && unquote(declared) === spec && unquote(version) === spec };
}

function lockMatches(text: string, spec: string, integrity: string): boolean {
	const records = selectedRecords(text.split(/\r?\n/), spec);
	const resolution = records.pkg?.lines.find(line => line.startsWith('    resolution:')) ?? '';
	const hash = /\bintegrity:\s*(sha512-[A-Za-z0-9+/=]+)/.exec(resolution);
	const archive = /\btarball:\s*([^,}]+)/.exec(resolution);
	return records.matches && hash?.[1] === integrity && !!archive && unquote(archive[1]) === spec
		&& records.snapshot?.lines.length === 1 && records.snapshot.lines[0].trimEnd().endsWith(': {}');
}

/** Transplant only the verified self-contained pnpm record. No registry lookup or unrelated resolution. */
function migrateLockfile(text: string, seedLock: string, spec: string, integrity: string): string {
	const newline = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split(/\r?\n/);
	const version = lines.find(line => line.startsWith('lockfileVersion: '));
	if (!version || unquote(version.slice('lockfileVersion: '.length)) !== '9.0' || !lockMatches(seedLock, spec, integrity)) {
		throw new Error('Unsupported profile lockfile or invalid managed chat-surface seed records');
	}
	const source = selectedRecords(seedLock.split(/\r?\n/), spec);
	const current = selectedRecords(lines, spec);
	const target = lockSections(lines);
	const entries = [
		{ from: source.entry, current: current.entry, parent: target.dependencies },
		{ from: source.pkg, current: current.pkg, parent: target.packages },
		{ from: source.snapshot, current: current.snapshot, parent: target.snapshots },
	];
	const changes = entries.map(({ from, current, parent }) => {
		if (!from || !parent) {
			throw new Error('Cannot locate managed chat-surface lockfile records');
		}
		return { position: current?.start ?? parent.end, count: current ? current.end - current.start : 0, replacement: from.lines };
	});
	for (const { position, count, replacement } of changes.sort((a, b) => b.position - a.position)) {
		lines.splice(position, count, ...replacement);
	}
	const result = lines.join(newline);
	if (!lockMatches(result, spec, integrity)) {
		throw new Error('Managed chat-surface lockfile records did not converge');
	}
	return result;
}

/** Compare the complete shipped payload, excluding only the package manager's dependencies. */
async function readPayload(directory: string): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	async function visit(relative: string): Promise<void> {
		for (const entry of await fs.readdir(join(directory, relative), { withFileTypes: true })) {
			if (entry.name === 'node_modules') {
				continue;
			}
			const name = join(relative, entry.name);
			if (entry.isDirectory()) {
				await visit(name);
			} else if (entry.isFile()) {
				files.set(name, createHash('sha256').update(await fs.readFile(join(directory, name))).digest('hex'));
			} else {
				throw new Error('Unsupported managed chat-surface payload entry: ' + name);
			}
		}
	}
	await visit('');
	return files;
}

async function payloadMatches(directory: string, expected: ReadonlyMap<string, string>): Promise<boolean> {
	try {
		const actual = await readPayload(directory);
		return actual.size === expected.size && [...expected].every(([file, digest]) => actual.get(file) === digest);
	} catch {
		return false;
	}
}

export async function managedChatSurfaceMatches(profile: string, artifact: IManagedChatSurface): Promise<boolean> {
	try {
		const spec = 'file:' + artifact.relativeArchive;
		const target = join(profile, installedPath);
		if ((await readManifest(profile)).dependencies?.[packageName] !== spec
			|| !lockMatches(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), spec, artifact.integrity)
			|| createHash('sha256').update(await fs.readFile(join(profile, artifact.relativeArchive))).digest('hex') !== artifact.digest) {
			return false;
		}
		return await payloadMatches(target, artifact.payload);
	} catch {
		return false;
	}
}

/** Call only with exclusive ownership of a writable profile. The package manager owns its lockfile. */
export async function reconcileManagedChatSurface(profile: string, artifact: IManagedChatSurface): Promise<boolean> {
	if (await managedChatSurfaceMatches(profile, artifact)) {
		return false;
	}
	const bytes = await fs.readFile(join(artifact.sourceProfile, artifact.relativeArchive));
	if (createHash('sha256').update(bytes).digest('hex') !== artifact.digest) {
		throw new Error('Bundled chat-surface archive changed before migration');
	}
	await runPluginPatchTransaction(profile, async () => {
		const archive = join(profile, artifact.relativeArchive);
		await fs.mkdir(dirname(archive), { recursive: true });
		const archiveTemp = join(dirname(archive), '.' + generateUuid() + '.tgz');
		const manifestFile = join(profile, 'package.json');
		const manifestTemp = join(profile, '.' + generateUuid() + '.json');
		const lockFile = join(profile, 'pnpm-lock.yaml');
		const lockTemp = join(profile, '.' + generateUuid() + '.yaml');
		try {
			await fs.writeFile(archiveTemp, bytes, { flag: 'wx' });
			await fs.rename(archiveTemp, archive);
			const manifest = await readManifest(profile);
			manifest.dependencies = { ...manifest.dependencies, [packageName]: 'file:' + artifact.relativeArchive };
			await fs.writeFile(manifestTemp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
			await fs.rename(manifestTemp, manifestFile);
			const spec = 'file:' + artifact.relativeArchive;
			const lock = await fs.readFile(lockFile, 'utf8');
			const seedLock = await fs.readFile(join(artifact.sourceProfile, 'pnpm-lock.yaml'), 'utf8');
			await fs.writeFile(lockTemp, migrateLockfile(lock, seedLock, spec, artifact.integrity), { flag: 'wx' });
			await fs.rename(lockTemp, lockFile);
			if ((await readManifest(profile)).dependencies?.[packageName] !== spec
				|| !lockMatches(await fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), spec, artifact.integrity)) {
				throw new Error('Managed chat-surface lockfile did not resolve the bundled archive');
			}
			// The seed copy was materialized from this archive at build time and verified
			// against its payload by the release gate. Never rematerialize the whole profile.
			const source = join(artifact.sourceProfile, installedPath);
			await stagePluginDir({ sourceDir: source, destDir: join(profile, installedPath), verify: directory => payloadMatches(directory, artifact.payload) });
		} finally {
			await fs.rm(archiveTemp, { force: true });
			await fs.rm(manifestTemp, { force: true });
			await fs.rm(lockTemp, { force: true });
		}
	}, async () => { /* Only metadata was written before staging; staging rolls back its own directory. */ });
	return true;
}
