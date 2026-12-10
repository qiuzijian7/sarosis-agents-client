/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGE = '@deepseek-ai/dsh-client-ui-chat';
const REVIEWED_VERSION = '0.2.3-alpha.4';
const BEFORE = 'openFile:async(path,options)=>{const url=fileAddressFor(sessionId,sessionDirectory(ctx.sessions,sessionId),path);';
// Normalize at the chat click boundary before any tab type claims the address.
// /F:/... is ambiguous on POSIX, so only do this for a known Windows directory.
const AFTER = 'openFile:async(path,options)=>{const directory=sessionDirectory(ctx.sessions,sessionId);const filePath=directory!==void 0&&isWindowsStylePath(directory)&&path.startsWith(`/`)&&path[2]===`:`&&isWindowsStylePath(path.slice(1))?path.slice(1):path;const url=fileAddressFor(sessionId,directory,filePath);';

export function patchDshChatFileLinks(runtimeDir) {
	const dir = join(runtimeDir, 'node_modules', PACKAGE);
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== PACKAGE || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH chat file link patch requires ${PACKAGE}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
	const path = join(dir, 'lib/client.js');
	const source = readFileSync(path, 'utf8');
	const beforeCount = source.split(BEFORE).length - 1;
	const afterCount = source.split(AFTER).length - 1;
	if (beforeCount === 0 && afterCount === 1) {
		return 0;
	}
	if (beforeCount !== 1 || afterCount !== 0 || !source.includes('function isWindowsStylePath(value)')) {
		throw new Error('DSH chat file link patch anchor changed');
	}
	writeFileSync(path, source.replace(BEFORE, () => AFTER), 'utf8');
	return 1;
}
