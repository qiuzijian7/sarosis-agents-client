/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.2.3-alpha.4';
const NAME = 'dsh-client-ui-plugin-manager';
const FILE = 'lib/client.js';
// The upstream page hides the whole tab bar (including its own fixed Installed tab)
// until a `plugins.tab` contributor registers. That contributor's client injects
// `remote.pluginManager`, so a pending/optional connector leaves the page looking
// like a plain settings section with no tabs at all. The Installed tab is part of
// the page, not a contribution: always draw the bar and let contributions append.
const BEFORE_COND = 'tabs.length>0?(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs';
const AFTER_COND = '(0,react_jsx_runtime.jsx)(`div`,{className:PluginManagerPage_module_css_default.pageTabs';
const BEFORE_TAIL = ':null]})}),(0,react_jsx_runtime.jsx)(ClientSyncNotice';
const AFTER_TAIL = ']})}),(0,react_jsx_runtime.jsx)(ClientSyncNotice';

export function patchDshPluginTabs(runtimeDir) {
	const dir = join(runtimeDir, 'node_modules', '@deepseek-ai', NAME);
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== `@deepseek-ai/${NAME}` || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH plugin tabs patch requires @deepseek-ai/${NAME}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
	const path = join(dir, FILE);
	const source = readFileSync(path, 'utf8');
	const condCount = source.split(BEFORE_COND).length - 1;
	const tailCount = source.split(BEFORE_TAIL).length - 1;
	const already = source.includes(AFTER_COND) && !source.includes(BEFORE_COND);
	if (already && tailCount === 0) { return false; }
	if (condCount !== 1 || tailCount !== 1) {
		throw new Error(`DSH plugin tabs patch anchor changed in ${NAME}/${FILE} (cond=${condCount}, tail=${tailCount})`);
	}
	const next = source.replace(BEFORE_COND, AFTER_COND).replace(BEFORE_TAIL, AFTER_TAIL);
	if (next.includes(BEFORE_COND) || next.includes(BEFORE_TAIL)) {
		throw new Error(`DSH plugin tabs patch did not fully apply in ${NAME}/${FILE}`);
	}
	writeFileSync(path, next);
	return true;
}
