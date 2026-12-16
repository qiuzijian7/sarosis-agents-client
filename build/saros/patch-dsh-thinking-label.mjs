/*---------------------------------------------------------------------------------------------
	*  Copyright (c) Saros. All rights reserved.
	*  Licensed under the MIT License. See License.txt in the project root for license information.
	*--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGE = '@deepseek-ai/dsh-client-ui-chat';
const REVIEWED_VERSION = '0.3.0-rc.1';
// VsSaros wording for the zh-CN running indicator. Both the plain label and
// the elapsed-duration label are localized strings, so the locale source and
// the built client bundle must agree or a later rebuild would restore the old text.
const BEFORE = '深度求索中';
const AFTER = '萨罗斯索中';
const files = ['lib/client.js', 'src/client/locale.ts'];

export function patchDshThinkingLabel(runtimeDir) {
	const dir = join(runtimeDir, 'node_modules', PACKAGE);
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== PACKAGE || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH thinking label patch requires ${PACKAGE}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
	const pending = [];
	for (const file of files) {
		const path = join(dir, file);
		const original = readFileSync(path, 'utf8');
		const beforeCount = original.split(BEFORE).length - 1;
		const afterCount = original.split(AFTER).length - 1;
		if (beforeCount === 0 && afterCount === 2) { continue; }
		if (beforeCount !== 2 || afterCount !== 0) {
			throw new Error(`DSH thinking label patch anchor changed in ${PACKAGE}/${file}`);
		}
		pending.push([path, original.replaceAll(BEFORE, AFTER)]);
	}
	for (const [path, result] of pending) { writeFileSync(path, result, 'utf8'); }
	return pending.length;
}
