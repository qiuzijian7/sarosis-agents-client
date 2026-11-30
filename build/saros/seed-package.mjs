/*---------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as tar from 'tar';

/** Revision 5: cache identity includes entry JS content, not only package versions. */
export const SEED_GENERATOR_REVISION = 5;
export const UNSCOPED_SEED_PLUGINS = Object.freeze(['dsh-ego-browser', 'dsh-vision-router', 'dsh-better-sidebar']);
export const SEED_PATH_FILES = Object.freeze(['package.json', 'pnpm-lock.yaml', 'node_modules/.pnpm/lock.yaml']);

export function relativizeSeedPaths(profileDir) {
	const prefix = profileDir.replace(/\\/g, '/');
	let rewritten = 0;
	for (const relative of SEED_PATH_FILES) {
		const file = path.join(profileDir, relative);
		if (!fs.existsSync(file)) { continue; }
		const text = fs.readFileSync(file, 'utf8');
		const fixed = text.replaceAll(`file:${prefix}/`, 'file:');
		if (fixed !== text) { fs.writeFileSync(file, fixed, 'utf8'); rewritten++; }
	}
	return rewritten;
}

export function isRepoSeedPlugin(name) {
	return typeof name === 'string' && (name.startsWith('@vssaros/') || name.startsWith('@tt-a1i/') || UNSCOPED_SEED_PLUGINS.includes(name));
}

/**
 * Same entry snapshot as dshHostSupervisor._readEntryFile: package main plus every JS module
 * below its directory, sorted by relative path and normalized for BOM / CRLF.
 * Version-only cache identity misses same-version plugin fixes and makes installed-app startup
 * refresh stale plugins again; an unreadable entry gets a stable sentinel instead of hiding it.
 */
export function pluginEntryFingerprint(source) {
	try {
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
		const snapshot = JSON.stringify([...files].sort().map(file => [file,
			fs.readFileSync(path.join(source, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')]));
		return crypto.createHash('sha1').update(snapshot).digest('hex').slice(0, 8);
	} catch {
		return 'unreadable';
	}
}

/** Keep the directory's complete payload, not npm's publish whitelist; skip only development node_modules. */
export async function archiveSeedPlugin(source, destination) {
	const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
	if (!manifest.name || !manifest.version || !path.isAbsolute(source) || !path.isAbsolute(destination)) { throw new Error('Invalid seed package source/destination'); }
	if (fs.existsSync(destination)) { throw new Error('Seed package archive already exists'); }
	fs.mkdirSync(path.dirname(destination), { recursive: true });
	await tar.c({
		cwd: source, file: destination, gzip: true, portable: true, prefix: 'package', follow: false,
		filter: entry => !entry.split(/[\\/]/).includes('node_modules'),
	}, ['.']);
	let packageFound = false;
	await tar.t({ file: destination, onReadEntry: entry => { if (entry.path === 'package/package.json' || entry.path === 'package/./package.json') { packageFound = true; } } });
	if (!packageFound) { throw new Error('Seed archive is missing package/package.json'); }
	return destination;
}
