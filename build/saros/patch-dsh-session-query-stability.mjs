/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * 会话查询在「有会话正在写入」时必然失败：
 * `@deepseek-ai/dsh-session-query-sqlite` 的 `_observeStable` 只允许
 * `STABLE_OBSERVATION_ATTEMPTS = 2` 次观察，且两次尝试之间没有任何退避；
 * 每次观察都会比较持久化会话的 revision（由文件 stat 派生：size/mtime/ctime）。
 * 只要查询的两轮 list 之间任一会话追加了事件，revision 就变化 ⇒ 判定不稳定；
 * 第二次仍不稳定就抛 `SESSION_QUERY_PERSISTENCE_FAILED`，工具层映射成
 * `session history storage is unavailable`（日志里的 SessionQueryError）。
 *
 * 修复：
 *  1. 活跃会话（已在内存中运行）的持久化快照 revision 变化不算抖动：它们本来就不走冷读，
 *     只要列表的会话 id 集合一致即可；仅「非活跃会话」的快照变化才需要重试。
 *  2. 给观察阶段更多尝试与短退避，最终错误保留尝试次数。
 * 补丁是幂等的、带版本守卫；prepack 与测试都不应改写未复核的版本。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REVIEWED_VERSION = '0.3.0-rc.1';
const PACKAGE = '@deepseek-ai/dsh-session-query-sqlite';
const FILE = 'lib/index.js';

const ATTEMPTS_ANCHOR = 'const STABLE_OBSERVATION_ATTEMPTS = 2;';
const ATTEMPTS_PATCHED = 'const STABLE_OBSERVATION_ATTEMPTS = 8;\nconst STABLE_OBSERVATION_BACKOFF_MS = 15;';

const LOOP_ANCHOR = '\t\tfor (let attempt = 0; attempt < STABLE_OBSERVATION_ATTEMPTS; attempt += 1) {\n\t\t\tassertNotAborted(signal);';
const LOOP_PATCHED = '\t\tfor (let attempt = 0; attempt < STABLE_OBSERVATION_ATTEMPTS; attempt += 1) {\n\t\t\tassertNotAborted(signal);\n\t\t\tif (attempt > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(STABLE_OBSERVATION_BACKOFF_MS * attempt, 120)));';

const STABILITY_ANCHOR = '\t\t\t\tif (!samePersistenceSnapshots(persisted, after)) continue;';
const STABILITY_PATCHED = '\t\t\t\tif (!samePersistenceSnapshots(persisted, after) && !samePersistenceSnapshotShapeForLive(persisted, after, this.ctx.sessions.list())) continue;';

const HELPER_ANCHOR = 'function samePersistenceSnapshots(before, after) {';
const HELPER_PATCHED = 'function samePersistenceSnapshotShapeForLive(before, after, liveSessions) {\n\tif (before.size !== after.size) return false;\n\tconst live = new Set(liveSessions.map((session) => session.id));\n\tfor (const [id, first] of before) {\n\t\tconst second = after.get(id);\n\t\tif (second === void 0) return false;\n\t\tif (!sameHeader(first.header, second.header)) return false;\n\t\tif (first.revision === second.revision) continue;\n\t\tif (!live.has(id)) return false;\n\t}\n\treturn true;\n}\nfunction samePersistenceSnapshots(before, after) {';

const ERROR_ANCHOR = '\t\tthrow new SessionQueryError("session-search persistence observation did not stabilize after one retry", "SESSION_QUERY_PERSISTENCE_FAILED");';
const ERROR_PATCHED = '\t\tthrow new SessionQueryError(`session-search persistence observation did not stabilize after ${STABLE_OBSERVATION_ATTEMPTS} attempts`, "SESSION_QUERY_PERSISTENCE_FAILED");';

const MARKERS = [ATTEMPTS_PATCHED, LOOP_PATCHED, STABILITY_PATCHED, HELPER_PATCHED, ERROR_PATCHED];
const ANCHORS = [ATTEMPTS_ANCHOR, LOOP_ANCHOR, STABILITY_ANCHOR, HELPER_ANCHOR, ERROR_ANCHOR];

function assertReviewedPatchedSource(source) {
	if (!MARKERS.every((marker) => source.includes(marker))) {
		throw new Error('DSH session query stability patch anchors changed in an already patched runtime');
	}
}

export function patchDshSessionQueryStabilitySource(source) {
	const patchedCount = MARKERS.filter((marker) => source.includes(marker)).length;
	if (patchedCount > 0) {
		assertReviewedPatchedSource(source);
		return source;
	}
	for (const anchor of ANCHORS) {
		if (source.split(anchor).length !== 2) {
			throw new Error('DSH session query stability patch anchor changed');
		}
	}
	let patched = source.replace(ATTEMPTS_ANCHOR, () => ATTEMPTS_PATCHED);
	patched = patched.replace(LOOP_ANCHOR, () => LOOP_PATCHED);
	patched = patched.replace(HELPER_ANCHOR, () => HELPER_PATCHED);
	patched = patched.replace(STABILITY_ANCHOR, () => STABILITY_PATCHED);
	patched = patched.replace(ERROR_ANCHOR, () => ERROR_PATCHED);
	return patched;
}

/** Test helper: derive a pristine upstream source even when prepack already patched the bundled runtime. */
export function revertDshSessionQueryStabilitySource(source) {
	if (!MARKERS.some((marker) => source.includes(marker))) { return source; }
	assertReviewedPatchedSource(source);
	let unpatched = source.replace(ATTEMPTS_PATCHED, () => ATTEMPTS_ANCHOR);
	unpatched = unpatched.replace(LOOP_PATCHED, () => LOOP_ANCHOR);
	unpatched = unpatched.replace(HELPER_PATCHED, () => HELPER_ANCHOR);
	unpatched = unpatched.replace(STABILITY_PATCHED, () => STABILITY_ANCHOR);
	unpatched = unpatched.replace(ERROR_PATCHED, () => ERROR_ANCHOR);
	return unpatched;
}

export function patchDshSessionQueryStability(runtimeDir) {
	const dir = join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh-session-query-sqlite');
	const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	if (manifest.name !== PACKAGE || manifest.version !== REVIEWED_VERSION) {
		throw new Error(`DSH session query stability patch requires ${PACKAGE}@${REVIEWED_VERSION}, got ${manifest.name}@${manifest.version}`);
	}
	const path = join(dir, FILE);
	const source = readFileSync(path, 'utf8');
	const patched = patchDshSessionQueryStabilitySource(source);
	if (patched === source) { return 0; }
	writeFileSync(path, patched, 'utf8');
	return 1;
}
