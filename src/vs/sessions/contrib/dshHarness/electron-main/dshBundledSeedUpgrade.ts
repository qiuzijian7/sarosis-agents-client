/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { pipeline } from 'stream/promises';
import { generateUuid } from '../../../../base/common/uuid.js';
import { join } from '../../../../base/common/path.js';
import { isSharedProfile } from './dshSharedProfile.js';
import { child, ILockBlock, lockSections, unquote } from './dshProfileLockfile.js';
import { runPluginPatchTransaction } from './dshPluginPatchTransaction.js';
import { stagePluginDir } from './dshPluginStaging.js';

interface IManifest {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	peerDependenciesMeta?: Record<string, { optional?: boolean }>;
	scripts?: Record<string, string>;
	bin?: string | Record<string, string>;
}

interface ISeedUpgrade {
	readonly name: string;
	readonly dir: string;
	readonly bundled: string;
	readonly installed?: string;
}

async function manifest(dir: string): Promise<IManifest> {
	return JSON.parse(await fs.readFile(join(dir, 'package.json'), 'utf8'));
}

async function dependencyVersion(dir: string, modules: string, name: string): Promise<string | undefined> {
	for (const location of [join(dir, 'node_modules'), modules]) {
		try {
			return (await manifest(join(location, ...name.split('/')))).version;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
		}
	}
	return undefined;
}

function dependencyDeclarations(pkg: IManifest): string {
	const sort = (value: Record<string, unknown> = {}) => Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
	return JSON.stringify([
		sort(pkg.dependencies), sort(pkg.optionalDependencies), sort(pkg.peerDependencies), sort(pkg.peerDependenciesMeta),
		typeof pkg.bin === 'string' ? pkg.bin : sort(pkg.bin),
		['preinstall', 'install', 'postinstall'].map(name => pkg.scripts?.[name]),
	]);
}

function field(block: ILockBlock, name: string): string | undefined {
	const prefix = '        ' + name + ': ';
	const line = block.lines.find(line => line.startsWith(prefix));
	return line === undefined ? undefined : unquote(line.slice(prefix.length));
}

function lockRecord(lines: string[], name: string, expectedSpec: string) {
	const { dependencies, packages, snapshots } = lockSections(lines);
	const importer = dependencies && child(lines, dependencies, 6, name);
	const version = importer && field(importer, 'version');
	const spec = version?.split('(')[0];
	if (!importer || field(importer, 'specifier') !== expectedSpec || !version || !spec || !packages || !snapshots) {
		return undefined;
	}
	const pkg = child(lines, packages, 2, name + '@' + spec);
	const snapshot = child(lines, snapshots, 2, name + '@' + version);
	return pkg && snapshot ? { importer, pkg, snapshot, spec, version, packages, snapshots } : undefined;
}

function lockKey(value: string): string {
	return "'" + value.replace(/'/g, "''") + "'";
}

/**
 * Upgrade the shipped payload against the profile's already resolved graph. A changed
 * dependency declaration, unknown lock layout, or missing package takes the installer path.
 * The caller holds the profile write lock and has quiesced the owning Host.
 */
export async function upgradeBundledPluginFromSeed(
	seed: string,
	profile: string,
	want: ISeedUpgrade,
	matches: (sourceDir: string, installedDir: string) => boolean,
): Promise<boolean> {
	if (!want.installed || !/^(?:@[\w-]+\/)?[\w-]+$/.test(want.name)
		|| !/^\d[\w.+-]*$/.test(want.bundled) || await isSharedProfile(profile)) {
		return false;
	}
	const modulePath = join('node_modules', ...want.name.split('/'));
	const shipped = join(seed, modulePath);
	const installed = join(profile, modulePath);
	const profileModules = join(profile, 'node_modules');
	const scope = want.name.startsWith('@') ? join(profileModules, want.name.split('/')[0]) : profileModules;
	if (!(await fs.lstat(scope)).isDirectory() || !(await fs.lstat(installed)).isDirectory()) {
		return false;
	}
	const [seedPkg, sourcePkg, installedPkg, seedProfile, userProfile, seedLock, userLock, layout] = await Promise.all([
		manifest(shipped), manifest(want.dir), manifest(installed), manifest(seed), manifest(profile),
		fs.readFile(join(seed, 'pnpm-lock.yaml'), 'utf8'),
		fs.readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'),
		fs.readFile(join(profileModules, '.modules.yaml'), 'utf8'),
	]);
	const declarations = dependencyDeclarations(seedPkg);
	if (seedPkg.name !== want.name || installedPkg.name !== want.name || sourcePkg.name !== want.name
		|| seedPkg.version !== want.bundled || sourcePkg.version !== want.bundled || installedPkg.version !== want.installed
		|| declarations !== dependencyDeclarations(installedPkg) || declarations !== dependencyDeclarations(sourcePkg)
		|| !/^\s*(?:"nodeLinker":\s*"hoisted"|nodeLinker:\s*hoisted)\s*,?\s*$/m.test(layout)
		|| ![seedLock, userLock].every(lock => /^lockfileVersion:\s*['"]?9\.0['"]?\s*$/m.test(lock))) {
		return false;
	}

	const localName = want.name.replace(/^@/, '').replace('/', '-');
	const seedSpec = seedProfile.dependencies?.[want.name];
	const oldSpec = userProfile.dependencies?.[want.name];
	const archivePrefix = 'file:.vssaros/plugins/' + localName + '-';
	if (!seedSpec?.startsWith(archivePrefix) || !/^[\w.+-]+\.tgz$/.test(seedSpec.slice(archivePrefix.length)) || !oldSpec) {
		return false;
	}
	const seedRecord = lockRecord(seedLock.split(/\r?\n/), want.name, seedSpec);
	const lines = userLock.split(/\r?\n/);
	const current = lockRecord(lines, want.name, oldSpec);
	if (!seedRecord || seedRecord.spec !== seedSpec || !current || !current.spec.startsWith(archivePrefix)
		|| !/^[\w.+-]+$/.test(current.spec.slice(archivePrefix.length))) {
		return false;
	}
	const dependencies = { ...seedPkg.peerDependencies, ...seedPkg.optionalDependencies, ...seedPkg.dependencies };
	const seedModules = join(seed, 'node_modules');
	const resolutions = await Promise.all(Object.keys(dependencies).map(async name => {
		if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) { return false; }
		const [expected, actual] = await Promise.all([
			dependencyVersion(shipped, seedModules, name),
			dependencyVersion(installed, profileModules, name),
		]);
		const required = !Object.hasOwn(seedPkg.optionalDependencies ?? {}, name)
			&& (Object.hasOwn(seedPkg.dependencies ?? {}, name) || seedPkg.peerDependenciesMeta?.[name]?.optional === false);
		return expected === actual && (!required || actual !== undefined);
	}));
	if (resolutions.includes(false)) { return false; }

	const archiveBytes = await fs.readFile(join(seed, seedSpec.slice('file:'.length)));
	const integrity = 'sha512-' + createHash('sha512').update(archiveBytes).digest('base64');
	if (!seedRecord.pkg.lines.includes(`    resolution: {integrity: ${integrity}, tarball: ${seedSpec}}`)) {
		return false;
	}
	const digest = createHash('sha256').update(archiveBytes).digest('hex');
	const spec = archivePrefix + want.bundled + '-' + digest + '.tgz';
	const version = spec + current.version.slice(current.spec.length);
	const packageKey = want.name + '@' + spec;
	const snapshotKey = want.name + '@' + version;
	const pkg = ['  ' + lockKey(packageKey) + ':', `    resolution: {integrity: ${integrity}, tarball: ${spec}}`, ...seedRecord.pkg.lines.slice(2)];
	const snapshot = ['  ' + lockKey(snapshotKey) + ':' + (current.snapshot.lines.length === 1 ? ' {}' : ''), ...current.snapshot.lines.slice(1)];
	const importer = [current.importer.lines[0], '        specifier: ' + lockKey(spec), '        version: ' + lockKey(version)];
	const edits = [{ at: current.importer.start, count: current.importer.lines.length, replacement: importer }];
	for (const [key, parent, content] of [[packageKey, current.packages, pkg], [snapshotKey, current.snapshots, snapshot]] as const) {
		const existing = child(lines, parent, 2, key);
		if (existing && JSON.stringify(existing.lines.slice(1)) !== JSON.stringify(content.slice(1))) {
			return false;
		}
		if (!existing) {
			edits.push({ at: parent.end, count: 0, replacement: ['', ...content] });
		}
	}
	for (const { at, count, replacement } of edits.sort((a, b) => b.at - a.at)) {
		lines.splice(at, count, ...replacement);
	}

	const archiveDir = join(profile, '.vssaros', 'plugins');
	if (!(await fs.lstat(join(profile, '.vssaros'))).isDirectory() || !(await fs.lstat(archiveDir)).isDirectory()) {
		return false;
	}
	const archive = join(profile, spec.slice('file:'.length));
	const manifestFile = join(profile, 'package.json');
	const lockFile = join(profile, 'pnpm-lock.yaml');
	const replace = async (file: string, data: string | Buffer): Promise<void> => {
		const temp = file + '.' + generateUuid() + '.tmp';
		try {
			await fs.writeFile(temp, data, { flag: 'wx' });
			await fs.rename(temp, file);
		} finally {
			await fs.rm(temp, { force: true });
		}
	};
	// pnpm can hoist a registry copy over the seed's unpacked directory. The archive
	// selected by its importer is the actual payload we also hand to future installs.
	const payload = await fs.mkdtemp(join(archiveDir, '.upgrade-'));
	try {
		const tar = await import('tar');
		let unexpectedEntry = false;
		await pipeline([archiveBytes], tar.x({
			cwd: payload, strip: 1, strict: true,
			filter: (path, entry) => {
				const valid = path.replace(/\\/g, '/').startsWith('package/')
					&& !path.split(/[\\/]/).some(part => part === '..' || part === 'node_modules')
					&& 'type' in entry && (entry.type === 'File' || entry.type === 'Directory');
				unexpectedEntry ||= !valid;
				return valid;
			},
		}));
		const payloadPkg = await manifest(payload);
		if (unexpectedEntry || payloadPkg.name !== want.name || payloadPkg.version !== want.bundled
			|| dependencyDeclarations(payloadPkg) !== declarations || !matches(want.dir, payload)) {
			return false;
		}
		const migratedLock = lines.join(userLock.includes('\r\n') ? '\r\n' : '\n');
		if (!lockRecord(lines, want.name, spec)) { return false; }
		await runPluginPatchTransaction(profile, async () => {
			await replace(archive, archiveBytes);
			userProfile.dependencies = { ...userProfile.dependencies, [want.name]: spec };
			await replace(manifestFile, JSON.stringify(userProfile, null, 2) + '\n');
			await replace(lockFile, migratedLock);
			await stagePluginDir({
				sourceDir: payload, destDir: installed, preserveNodeModules: true,
				verify: async dir => matches(want.dir, dir) && (await manifest(dir)).version === want.bundled,
			});
		}, async () => { /* Atomic package replacement restores the original directory on failure. */ });
		return true;
	} finally {
		await fs.rm(payload, { recursive: true, force: true });
	}
}
