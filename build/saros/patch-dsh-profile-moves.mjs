/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CONSTRUCTOR = '\t\tthis.linkedTargets = new Map(resolution.linkedRoots.map((root) => [root.name, root.realPath]));';
const PUBLISH = '\t\tfor (const { name, realPath } of successor.linkedRoots) targets.set(name, realPath);';
const TARGET = '\t\t\tconst target = root?.realPath ?? (entry?.scope === "profile" ? canonicalPath(entry.packageDir) : void 0);';
const CONSTRUCTOR_PATCH = `${CONSTRUCTOR}\n\t\t// VsSaros: remember npm profile targets across remove/install upgrade generations.\n\t\tfor (const name of resolution.localPackageNames) this.linkedTargets.set(name, canonicalPath(join(resolution.profileDir, "node_modules", name)));`;
const PUBLISH_PATCH = `${PUBLISH}\n\t\tfor (const name of successor.localPackageNames) targets.set(name, canonicalPath(join(successor.profileDir, "node_modules", name)));`;
const TARGET_PATCH = '\t\t\tconst target = root?.realPath ?? (entry?.scope === "profile" ? canonicalPath(entry.packageDir) : successor.localPackageNames.includes(name) ? canonicalPath(join(successor.profileDir, "node_modules", name)) : void 0);';

/** Track npm package moves as well as linked roots; preserve the upstream restart checks. */
export function patchDshProfileMovesSource(source) {
	const constructorPatched = source.includes(CONSTRUCTOR_PATCH);
	const publishPatched = source.includes(PUBLISH_PATCH);
	const targetPatched = source.includes(TARGET_PATCH);
	if (constructorPatched && publishPatched && targetPatched) { return source; }
	if (constructorPatched || publishPatched || targetPatched || source.split(CONSTRUCTOR).length !== 2 || source.split(PUBLISH).length !== 2 || source.split(TARGET).length !== 2) {
		throw new Error('DSH profile resolution source differs from the reviewed patch; refusing a partial repair');
	}
	return source.replace(CONSTRUCTOR, CONSTRUCTOR_PATCH).replace(PUBLISH, PUBLISH_PATCH).replace(TARGET, TARGET_PATCH);
}

/** Apply to the build runtime, including when reusing an existing installation. */
export function patchDshProfileMoves(runtimeDir) {
	const packageDir = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-app-boot');
	const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
	const REVIEWED_VERSIONS = new Set(['0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-rc.1']);
	if (manifest.name !== '@deepseek-ai/dsh-app-boot' || !REVIEWED_VERSIONS.has(manifest.version)) {
		throw new Error(`DSH profile move patch requires reviewed dsh-app-boot (${[...REVIEWED_VERSIONS].join(' / ')}); received ${manifest.name}@${manifest.version}`);
	}
	const path = join(packageDir, 'lib', 'index.js');
	const source = readFileSync(path, 'utf8');
	const patched = patchDshProfileMovesSource(source);
	if (patched !== source) { writeFileSync(path, patched, 'utf8'); }
	return { patched: patched !== source, version: manifest.version };
}
