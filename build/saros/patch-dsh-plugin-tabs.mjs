/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.3.0-rc.1';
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

// 0.3.0-rc.1 moved Plugins to a sidebar panel and dropped the settings.section
// entry that used to open it. VsSaros hides the official sidebar Plugins row
// (client.workbenchNav.js), so without restoring this entry the page has no
// visible path. Keep the old upstream PluginsSettingsLink contract: selecting
// the section closes Settings and opens the official Plugins panel through the
// same openList() that provides pluginNavigation.
const BEFORE_ICON = 'function PluginsPanelIcon({size}){return(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconPluginPinwheelOutlineRegular,{size})}';
const AFTER_ICON = BEFORE_ICON
	+ 'function VssarosPluginsSettingsLink({close,openPlugins}){(0,react.useEffect)(()=>{close();openPlugins()},[close,openPlugins]);return null}';
const BEFORE_NAV_PROVIDE = "const disposeNavigation=ctx.reflect.provide(`pluginNavigation`,{openList,openBundle:packageName=>{ctx.layout.selectPanel(PANEL_ID);instance.actions.setTab(`installed`);instance.actions.setView({kind:`package`,name:packageName})}});yield()=>{disposeNavigation()}});";
const AFTER_NAV_PROVIDE = "const disposeNavigation=ctx.reflect.provide(`pluginNavigation`,{openList,openBundle:packageName=>{ctx.layout.selectPanel(PANEL_ID);instance.actions.setTab(`installed`);instance.actions.setView({kind:`package`,name:packageName})}});yield ctx.slots.inject(`settings.section`,()=>ctx.slots.register({name:`settings.section`,id:PANEL_ID,order:15,label:()=>\"插件管理\",inject:()=>({openPlugins:openList})},VssarosPluginsSettingsLink));yield()=>{disposeNavigation()}});";
const SETTINGS_LINK_MARKER = "yield ctx.slots.inject(`settings.section`,()=>ctx.slots.register({name:`settings.section`,id:PANEL_ID,order:15,label:()=>\"插件管理\",inject:()=>({openPlugins:openList})},VssarosPluginsSettingsLink));";
// The dictionaries are minified in place; append the missing key before each closing brace.
// Values are the upstream 0.2.3-alpha.4 settingsEntry translations.
const LOCALE_SETTINGS_ENTRY = [
	['zh', '`插件管理`'],
	['en', '`Plugins`'],
	['ja', '`プラグイン管理`'],
	['es', '`Complementos`'],
	['fr', '`Plugins`'],
	['de', '`Plugins`'],
	['ru', '`Плагины`'],
	['pt', '`Plug-ins`'],
];
function localeStart(source, name) {
	return source.indexOf('const ' + name + '={');
}
function findObjectEnd(source, start) {
	let i = source.indexOf('{', start) + 1;
	let depth = 1;
	let quote = '';
	const templateDepths = [];
	for (; i < source.length; i++) {
		const ch = source[i];
		if (quote) {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (quote === '`' && ch === '$' && source[i + 1] === '{') {
				templateDepths.push(depth);
				depth++;
				i++;
				quote = '';
				continue;
			}
			if (ch === quote) {
				quote = '';
			}
			continue;
		}
		if (ch === '`' || ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '{') {
			depth++;
		} else if (ch === '}') {
			depth--;
			if (depth === 0) {
				return i;
			}
			if (templateDepths.length && depth === templateDepths[templateDepths.length - 1]) {
				templateDepths.pop();
				quote = '`';
			}
		}
	}
	return -1;
}
function patchLocales(source) {
	let next = source;
	for (const [name, value] of LOCALE_SETTINGS_ENTRY) {
		const start = localeStart(next, name);
		if (start < 0) {
			throw new Error('DSH plugin settings entry locale block not found: ' + name);
		}
		const end = findObjectEnd(next, start);
		if (end < 0) {
			throw new Error('DSH plugin settings entry locale block end not found: ' + name);
		}
		const block = next.slice(start, end);
		if (block.includes('settingsEntry:')) {
			continue;
		}
		// Insert before the object's closing brace; existing dictionaries end with a property, not a comma.
		next = next.slice(0, end) + ',settingsEntry:' + value + next.slice(end);
	}
	return next;
}

/**
 * Apply the VsSaros compat patch to one installed copy of the official plugin manager.
 * Returns true only when this call changed the file.
 */
export function patchDshPluginManagerClientAt(dir) {
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== `@deepseek-ai/${NAME}` || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH plugin tabs patch requires @deepseek-ai/${NAME}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
	const path = join(dir, FILE);
	let source = readFileSync(path, 'utf8');
	let next = source;

	// 1) Always show the Installed tab bar, even before a plugins.tab contributor registers.
	const condCount = next.split(BEFORE_COND).length - 1;
	const tailCount = next.split(BEFORE_TAIL).length - 1;
	const tabsAlready = next.includes(AFTER_COND) && !next.includes(BEFORE_COND);
	if (!tabsAlready) {
		if (condCount !== 1 || tailCount !== 1) {
			throw new Error(`DSH plugin tabs patch anchor changed in ${NAME}/${FILE} (cond=${condCount}, tail=${tailCount})`);
		}
		next = next.replace(BEFORE_COND, AFTER_COND).replace(BEFORE_TAIL, AFTER_TAIL);
		if (next.includes(BEFORE_COND) || next.includes(BEFORE_TAIL)) {
			throw new Error(`DSH plugin tabs patch did not fully apply in ${NAME}/${FILE}`);
		}
	}

	// 2) Restore the official Settings -> Plugins entry removed by 0.3.0-rc.1.
	const hasLink = next.includes(SETTINGS_LINK_MARKER);
	if (!hasLink) {
		if (!next.includes(BEFORE_ICON)) {
			throw new Error(`DSH plugin settings entry icon anchor changed in ${NAME}/${FILE}`);
		}
		if (!next.includes(BEFORE_NAV_PROVIDE)) {
			throw new Error(`DSH plugin settings entry navigation anchor changed in ${NAME}/${FILE}`);
		}
		if (next.includes('name:`settings.section`,id:PANEL_ID')) {
			throw new Error(`DSH plugin settings entry is already registered in an unexpected shape in ${NAME}/${FILE}`);
		}
		next = next.replace(BEFORE_ICON, AFTER_ICON).replace(BEFORE_NAV_PROVIDE, AFTER_NAV_PROVIDE);
		if (!next.includes(SETTINGS_LINK_MARKER) || !next.includes(AFTER_ICON)) {
			throw new Error(`DSH plugin settings entry patch did not fully apply in ${NAME}/${FILE}`);
		}
		next = patchLocales(next);
	}

	if (next === source) {
		return false;
	}
	writeFileSync(path, next);
	return true;
}

/**
 * Patch the active runtime copy and, when present, the same-version profile seed copy.
 * The profile is what a packaged/upgraded app materializes, so leaving it unpatched
 * would silently regress the Settings entry.
 */
export function patchDshPluginTabs(runtimeDir) {
	const moduleDir = join(runtimeDir, 'node_modules', '@deepseek-ai', NAME);
	let changed = patchDshPluginManagerClientAt(moduleDir);
	const seedDir = join(runtimeDir, 'profile-seed', 'profiles', 'vssaros', 'node_modules', '@deepseek-ai', NAME);
	if (existsSync(join(seedDir, 'package.json'))) {
		if (patchDshPluginManagerClientAt(seedDir)) {
			changed = true;
		}
	}
	return changed;
}
