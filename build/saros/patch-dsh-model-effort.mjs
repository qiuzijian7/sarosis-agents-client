/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.2.3-alpha.4';
const PACKAGE = '@deepseek-ai/dsh-client-ui-model-selection';
const FILE = 'lib/client.js';

// Switching the chat model must never land on `off` (or another low effort) just
// because the adapter's catalog default says so. `efforts` is already ordered from
// off/minimal/low to high/xhigh/max, so its last non-off entry is the highest level
// the provider actually advertised. Manual effort choices (`chooseEffort`) are not
// touched: they carry an explicit effort and must keep working as before.
const HELPER = 'function highestReasoningEffort(reasoning){const efforts=reasoning?.efforts;if(!Array.isArray(efforts))return;for(let i=efforts.length-1;i>=0;i--){const id=efforts[i]?.id;if(id!==void 0&&id!==`off`)return id}return}';

const ANCHORS = [HELPER, 'highestReasoningEffort'];

const changes = [
	[
		'async select(selection){this.assertAvailable();const previous=this.store.getSnapshot().current;',
		'async select(selection){this.assertAvailable();const previous=this.store.getSnapshot().current;if(selection.reasoningEffort===void 0&&(previous===null||previous.provider!==selection.provider||previous.model!==selection.model)){const effort=highestReasoningEffort(this.catalog.reasoningFor(selection));if(effort!==void 0)selection={...selection,reasoningEffort:effort}}',
	],
	[
		'const reasoningEffort=state.current?.provider===group.id&&state.current.model===model.id?state.current?.reasoningEffort??model.reasoning?.defaultEffort:model.reasoning?.defaultEffort;',
		'const reasoningEffort=state.current?.provider===group.id&&state.current.model===model.id?state.current?.reasoningEffort??model.reasoning?.defaultEffort:highestReasoningEffort(model.reasoning)??model.reasoning?.defaultEffort;',
	],
];

/** prepack patches the bundled runtime in place; an already patched source must still carry the reviewed replacements. */
function assertReviewedPatchedSource(source) {
	if (!changes.every(([, after]) => source.includes(after))) {
		throw new Error('DSH model effort patch anchor changed in an already patched runtime');
	}
}

export function patchDshModelEffortSource(source) {
	if (ANCHORS.every(anchor => source.includes(anchor))) {
		assertReviewedPatchedSource(source);
		return source;
	}
	if (ANCHORS.some(anchor => source.includes(anchor))) {
		throw new Error('DSH model effort patch is partially applied');
	}
	for (const [before, after] of changes) {
		if (source.split(before).length !== 2 || source.includes(after)) {
			throw new Error('DSH model effort patch anchor changed');
		}
	}
	let patched = source.replace('function rowId(providerId,modelId)', `${HELPER}function rowId(providerId,modelId)`);
	for (const [before, after] of changes) {
		patched = patched.replace(before, () => after);
	}
	return patched;
}

/** Test helper: derive a pristine upstream source even when prepack already patched the bundled runtime. */
export function revertDshModelEffortSource(source) {
	if (!ANCHORS.every(anchor => source.includes(anchor))) { return source; }
	assertReviewedPatchedSource(source);
	let unpatched = source.replace(HELPER, '');
	for (const [before, after] of changes) {
		unpatched = unpatched.replace(after, () => before);
	}
	return unpatched;
}

export function patchDshModelEffort(runtimeDir) {
	const dir = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-client-ui-model-selection');
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== PACKAGE || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH model effort patch requires ${PACKAGE}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
	const path = join(dir, FILE);
	const source = readFileSync(path, 'utf8');
	const patched = patchDshModelEffortSource(source);
	if (patched === source) { return 0; }
	writeFileSync(path, patched, 'utf8');
	return 1;
}
