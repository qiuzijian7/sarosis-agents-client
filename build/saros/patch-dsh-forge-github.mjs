/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGE = '@deepseek-ai/dsh-experimental-forge-github';
const VERSION = '0.2.3-alpha.4';
const RUNNER_START = 'return async (args, signal, input) => {\n\t\tconst result = await execa(config.ghCommand, args, {';
const PATCHED_RUNNER_START = String.raw`return async (args, signal, input) => {
		// Windows can reject multiline process arguments. gh accepts field values through stdin.
		if (process.platform === "win32" && input === void 0 && args[0] === "api" && args[1] === "graphql") {
			const queryIndex = args.findIndex((arg, index) => args[index - 1] === "-f" && arg.startsWith("query=") && /[\r\n]/.test(arg));
			if (queryIndex !== -1) {
				input = args[queryIndex].slice("query=".length);
				args = args.slice();
				args.splice(queryIndex - 1, 2, "-F", "query=@-");
			}
		}
		const result = await execa(config.ghCommand, args, {`;

export function patchDshForgeGithub(runtimeDir) {
	const dir = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-experimental-forge-github');
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== PACKAGE || manifest.version !== VERSION) {
		throw new Error(`DSH Forge patch requires ${PACKAGE}@${VERSION}, received ${manifest.name}@${manifest.version}`);
	}
	const entry = join(dir, 'lib', 'index.js');
	const text = readFileSync(entry, 'utf8');
	if (text.includes(PATCHED_RUNNER_START)) {
		return;
	}
	if (text.split(RUNNER_START).length !== 2) {
		throw new Error('DSH Forge GitHub runner changed');
	}
	writeFileSync(entry, text.replace(RUNNER_START, PATCHED_RUNNER_START), 'utf8');
}
