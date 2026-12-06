/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 0.2.3-alpha.4 删掉了 `@deepseek-ai/dsh-session` 的 `./surface` 子路径导出，
 * 并把 `lib/types/surface.js` 换成不含 `foldSurface` / `SurfaceManager` 的新实现；
 * 随包的 dsh-better-sidebar 仍按 0.2.2-rc.5 契约 import `foldSurface`。
 * ⇒ 把那份已复核的兼容实现（build/saros/assets/session-surface-compat.js）装成
 * `lib/types/surface-compat.js`，补回 `./surface` 导出。幂等、带版本守卫。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMPAT_SOURCE = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'session-surface-compat.js');
const REVIEWED_VERSION = '0.2.3-alpha.4';

export function patchDshSessionSurfaceSource(manifestText) {
	const manifest = JSON.parse(manifestText);
	if (manifest.name !== '@deepseek-ai/dsh-session' || manifest.version !== REVIEWED_VERSION) {
		throw new Error('DSH session surface patch requires reviewed dsh-session ' + REVIEWED_VERSION + '; received ' + manifest.name + '@' + manifest.version);
	}
	if (manifest.exports?.['./surface']) {
		return { text: manifestText, patched: false };
	}
	manifest.exports['./surface'] = {
		types: './lib/types/surface-compat.d.ts',
		default: './lib/types/surface-compat.js',
	};
	return { text: JSON.stringify(manifest, undefined, 2) + String.fromCharCode(10), patched: true };
}

export function patchDshSessionSurface(runtimeDir) {
	const packageDir = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-session');
	const manifestPath = join(packageDir, 'package.json');
	const compatPath = join(packageDir, 'lib', 'types', 'surface-compat.js');
	const compat = readFileSync(COMPAT_SOURCE, 'utf8');
	const manifestText = readFileSync(manifestPath, 'utf8');
	const manifest = JSON.parse(manifestText);
	if (manifest.name !== '@deepseek-ai/dsh-session' || manifest.version !== REVIEWED_VERSION) {
		throw new Error('DSH session surface patch requires reviewed dsh-session ' + REVIEWED_VERSION + '; received ' + manifest.name + '@' + manifest.version);
	}
	let count = 0;
	if (!existsSync(compatPath) || readFileSync(compatPath, 'utf8') !== compat) {
		writeFileSync(compatPath, compat, 'utf8');
		count++;
	}
	const result = patchDshSessionSurfaceSource(manifestText);
	if (result.patched) {
		writeFileSync(manifestPath, result.text, 'utf8');
		count++;
	}
	return { patched: count, version: manifest.version };
}
