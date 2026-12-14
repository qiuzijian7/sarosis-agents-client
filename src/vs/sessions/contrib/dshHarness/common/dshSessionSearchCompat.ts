/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Treat a legacy null turn-end reason as unknown metadata, not as a fabricated outcome. */
export function tolerateNullSessionSearchReason(source: string): string {
	const declaration = /^function turnEndText\(reason\) \{\s*(?:if \(reason === null\) return "";\s*)?switch \(reason\.kind\) \{/gm;
	const matches = [...source.matchAll(declaration)];
	if (matches.length !== 1) {
		throw new Error('dsh session search compatibility: unsupported turnEndText source contract');
	}
	if (matches[0][0].includes('if (reason === null) return "";')) {
		return source;
	}
	return source.replace(declaration, text => text.replace('switch (reason.kind)', 'if (reason === null) return "";\n\tswitch (reason.kind)'));
}

/**
 * Keep session search working while another session is actively writing.
 * The upstream SQLite query engine allows only two observation attempts with no backoff, and treats
 * any persisted-session revision change (stat-derived size/mtime/ctime) as instability. A live
 * session that is appending during the query therefore poisons the snapshot even though it is
 * never cold-read. Accept live-session revision churn when the rest of the snapshot is stable,
 * and give cold observation a few backed-off retries before failing.
 */
export function stabilizeSessionQueryObservation(source: string): string {
	// Keep every string local so the function stays self-contained after `Function.prototype.toString()`
	// is embedded into the generated preload (module-level constants are not serialized).
	const attemptsAnchor = 'const STABLE_OBSERVATION_ATTEMPTS = 2;';
	const attemptsPatched = 'const STABLE_OBSERVATION_ATTEMPTS = 8;\nconst STABLE_OBSERVATION_BACKOFF_MS = 15;';
	const loopAnchor = '\t\tfor (let attempt = 0; attempt < STABLE_OBSERVATION_ATTEMPTS; attempt += 1) {\n\t\t\tassertNotAborted(signal);';
	const loopPatched = '\t\tfor (let attempt = 0; attempt < STABLE_OBSERVATION_ATTEMPTS; attempt += 1) {\n\t\t\tassertNotAborted(signal);\n\t\t\tif (attempt > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(STABLE_OBSERVATION_BACKOFF_MS * attempt, 120)));';
	const helperAnchor = 'function samePersistenceSnapshots(before, after) {';
	const helperPatched = 'function samePersistenceSnapshotShapeForLive(before, after, liveSessions) {\n\tif (before.size !== after.size) return false;\n\tconst live = new Set(liveSessions.map((session) => session.id));\n\tfor (const [id, first] of before) {\n\t\tconst second = after.get(id);\n\t\tif (second === void 0) return false;\n\t\tif (!sameHeader(first.header, second.header)) return false;\n\t\tif (first.revision === second.revision) continue;\n\t\tif (!live.has(id)) return false;\n\t}\n\treturn true;\n}\nfunction samePersistenceSnapshots(before, after) {';
	const checkAnchor = '\t\t\t\tif (!samePersistenceSnapshots(persisted, after)) continue;';
	const checkPatched = '\t\t\t\tif (!samePersistenceSnapshots(persisted, after) && !samePersistenceSnapshotShapeForLive(persisted, after, this.ctx.sessions.list())) continue;';
	const errorAnchor = '\t\tthrow new SessionQueryError("session-search persistence observation did not stabilize after one retry", "SESSION_QUERY_PERSISTENCE_FAILED");';
	const errorPatched = '\t\tthrow new SessionQueryError(`session-search persistence observation did not stabilize after ${STABLE_OBSERVATION_ATTEMPTS} attempts`, "SESSION_QUERY_PERSISTENCE_FAILED");';
	const markers = [attemptsPatched, loopPatched, helperPatched, checkPatched, errorPatched];
	if (markers.some(marker => source.includes(marker))) {
		if (!markers.every(marker => source.includes(marker))) {
			throw new Error('dsh session search compatibility: query stability patch is partially applied');
		}
		return source;
	}
	const anchors = [attemptsAnchor, loopAnchor, helperAnchor, checkAnchor, errorAnchor];
	for (const anchor of anchors) {
		if (source.split(anchor).length !== 2) {
			throw new Error('dsh session search compatibility: unsupported query-sqlite observation contract');
		}
	}
	let patched = source.replace(attemptsAnchor, () => attemptsPatched);
	patched = patched.replace(loopAnchor, () => loopPatched);
	patched = patched.replace(helperAnchor, () => helperPatched);
	patched = patched.replace(checkAnchor, () => checkPatched);
	patched = patched.replace(errorAnchor, () => errorPatched);
	return patched;
}

/**
 * Patch only the pinned Host query extractor in memory; leave logs and dependency files intact.
 *
 * ★★ 2026-11-24：从「精确版本门禁」改成**版本无关的能力探测**。
 *   旧实现 `version !== '0.2.2-rc.2'` 直接抛错 ⇒ bundled 升到 rc.5 / 0.2.3 时 Host 启动即崩
 *   （这是 0.2.3 迁移清单里最硬的一处阻断点）。现在不按版本拒绝：
 *     · profile 里 `@deepseek-ai/dsh-session-query` 与运行时版本不一致 ⇒ 警告并**跳过** patch，不抛；
 *     · `tolerateNullSessionSearchReason` 只认一种历史源码形状，形状变了 ⇒ 原样返回 + 日志，
 *       不把「上游自己修好了 / 改了实现」当成启动错误 ✗；
 *   因此今后换 dsh 版本这里不需要再改代码，只需按新接口另做能力适配。
 *
 * ★ 2026-12-14：同时给 `dsh-session-query-sqlite` 的内存源码补丁，用于当前安装版
 *   （Host 由安装版 `out/main.js` 启动，preload 每次都重新生成）。形状变了同样只告警并跳过。
 */
export function renderSessionSearchCompatPreload(version: string): string {
	return `import { registerHooks as registerSessionSearchHooks } from 'node:module';
import { readFileSync as readSessionSearchFile } from 'node:fs';
import { dirname as sessionSearchDirname, resolve as sessionSearchResolve } from 'node:path';
import { fileURLToPath as sessionSearchFilePath } from 'node:url';
const tolerateNullSessionSearchReason = ${tolerateNullSessionSearchReason.toString()};
const stabilizeSessionQueryObservation = ${stabilizeSessionQueryObservation.toString()};
registerSessionSearchHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith('file:')) return result;
    const normalized = sessionSearchFilePath(url).replaceAll('\\\\', '/');
    if (normalized.endsWith('/@deepseek-ai/dsh-session-query/lib/index.js')) {
      const manifest = JSON.parse(readSessionSearchFile(sessionSearchResolve(sessionSearchDirname(sessionSearchFilePath(url)), '../package.json'), 'utf8'));
      if (manifest.name !== '@deepseek-ai/dsh-session-query' || manifest.version !== ${JSON.stringify(version)}) {
        console.warn('[vssaros-session-search-compat] profile/runtime version mismatch; skip patch');
        return result;
      }
      const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
      let patched = source;
      try {
        patched = tolerateNullSessionSearchReason(source);
      } catch (e) {
        console.warn('[vssaros-session-search-compat] source shape changed; skip patch: ' + String(e && e.message ? e.message : e));
        return result;
      }
      if (patched === source) return result;
      console.info('[vssaros-session-search-compat] null turn-end reason is non-searchable metadata');
      return { ...result, source: patched };
    }
    if (normalized.endsWith('/@deepseek-ai/dsh-session-query-sqlite/lib/index.js')) {
      const manifest = JSON.parse(readSessionSearchFile(sessionSearchResolve(sessionSearchDirname(sessionSearchFilePath(url)), '../package.json'), 'utf8'));
      if (manifest.name !== '@deepseek-ai/dsh-session-query-sqlite' || manifest.version !== ${JSON.stringify(version)}) {
        console.warn('[vssaros-session-search-compat] query-sqlite profile/runtime version mismatch; skip patch');
        return result;
      }
      const source = typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
      let patched = source;
      try {
        patched = stabilizeSessionQueryObservation(source);
      } catch (e) {
        console.warn('[vssaros-session-search-compat] query-sqlite source shape changed; skip patch: ' + String(e && e.message ? e.message : e));
        return result;
      }
      if (patched === source) return result;
      console.info('[vssaros-session-search-compat] session-search observation tolerates live-session revision churn');
      return { ...result, source: patched };
    }
    return result;
  }
});
`;
}
