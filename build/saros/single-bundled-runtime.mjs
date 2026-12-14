/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Same version-directory shape as the single-version gate in check-dsh-release.mjs. */
export const VERSION_DIR_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Keep exactly the build-time pinned bundled runtime (2026-12-14, Build #448).
 *
 * `dsh-runtime/` is gitignored, so a reused build-machine workspace keeps the previous
 * version directory across a bundled upgrade. check-dsh-release.mjs then rejects the
 * package with "单版本模型：... 还残留 ..." during verify-staging — after a multi-minute
 * prepack has already produced the correct runtime. Removing the stale directories here
 * makes the build idempotent on both fresh and reused workspaces.
 *
 * `remove` is injected so this stays pure and testable; prepack passes its own removeTree
 * (extended-length path + rename-aside fallbacks for deep Windows trees). The shared regex
 * also matches `<version>.deleting-<pid>` leftovers from that rename-aside fallback, so they
 * get cleaned here too instead of being reported as stray versions by the single-version gate.
 */
export function pruneOtherRuntimeVersions(runtimeRoot, bundled, remove) {
	if (!existsSync(runtimeRoot)) { return []; }
	const stale = readdirSync(runtimeRoot, { withFileTypes: true })
		.filter(e => e.isDirectory() && VERSION_DIR_RE.test(e.name) && e.name !== bundled)
		.map(e => e.name).sort();
	for (const name of stale) {
		remove(join(runtimeRoot, name));
	}
	return stale;
}
