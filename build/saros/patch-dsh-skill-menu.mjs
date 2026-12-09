/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.2.3-alpha.4';

// Forward only a payload-free invalidation. Skill names and paths still come from the
// access-checked, session-scoped skills/list RPC; the existing client owns refetch and repaint.
const hostAnchor = ['	{', '		event: "commands/change",', '		mode: "emit"', '	},'].join('\n');
const hostEvent = hostAnchor.replace('commands/change', 'skills/change');
const clientAnchor = 'ctx.remote.$on(`plugin-manager/changed`,clearAll);';
const clientEvent = 'ctx.remote.$on(`skills/change`,clearAll);';
// Refresh against the live hit. Re-tracking the same draft replaces its hit object
// synchronously during a lexicon update; the old identity guard dropped the refresh.
const menuAnchor = 'if(this.disposed||this.hit!==hit||!this.menu.getSnapshot().open)return;this.fetchCandidates(hit,this.deps.roster.sources(hit.trigger))';
const menuRefresh = 'if(this.hit?.trigger===source.trigger)this.refreshOpenMenu()';
const changes = [
	['dsh-api-remotes', 'lib/index.js', hostAnchor, `${hostAnchor}\n${hostEvent}`],
	['dsh-client-ui-skill', 'lib/client.js', clientAnchor, clientAnchor + clientEvent],
	['dsh-client-ui-input-trigger', 'lib/client.js', menuAnchor, menuRefresh],
];

export function patchDshSkillMenu(runtimeDir) {
	const pending = [];
	for (const [name, file, before, after] of changes) {
		const dir = join(runtimeDir, 'node_modules', '@deepseek-ai', name);
		const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
		if (manifest.name !== `@deepseek-ai/${name}` || manifest.version !== REVIEWED_VERSION) {
			throw new Error(`DSH skill menu patch requires @deepseek-ai/${name}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
		}
		const path = join(dir, file);
		const original = readFileSync(path, 'utf8');
		if (original.split(after).length === 2) { continue; }
		if (original.split(before).length !== 2 || original.includes(after)) {
			throw new Error(`DSH skill menu patch anchor changed in ${name}/${file}`);
		}
		pending.push([path, original.replace(before, () => after)]);
	}
	for (const [path, result] of pending) { writeFileSync(path, result, 'utf8'); }
	return pending.length;
}

