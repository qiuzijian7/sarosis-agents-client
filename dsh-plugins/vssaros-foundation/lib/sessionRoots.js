// @vssaros/dsh-foundation — session-scoped multi-root workspace grants.
//
// The Host keeps one runtime workspace context per window, but dsh resolves a
// SandboxExecutionPolicy for one Session at a time. This module binds the
// explicit root set carried by `session.start`/`workspace.context` to that
// Session and registers every non-primary root through the official
// `sandboxPolicy.registerWritableRoot()` seam. All consumers then read the
// same `resolve()` result: fs tools, bwrap/Landlock/Seatbelt, the Windows ACL
// runner, and the policy context section in the system prompt.

import { createHash } from 'node:crypto';
import { isAbsolute, normalize, win32, posix } from 'node:path';
import { lstatSync, realpathSync, statSync } from 'node:fs';

export const ROOT_SET_VERSION = 1;

const textOf = value => typeof value === 'string' && value.trim() && value.length <= 4096 && !value.includes('\0')
	? value.trim()
	: undefined;

/** Normalize structured and legacy roots without ever concatenating relatedRoots with workspaceRoot. */
export function normalizeSessionRoots(input) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) { return []; }
	const raw = Array.isArray(input.roots) ? input.roots
		: (Array.isArray(input.relatedRoots) ? input.relatedRoots.map(path => ({ path })) : []);
	const primary = textOf(input.workspaceRoot)
		?? textOf(input.roots?.find?.(root => root?.isPrimary === true)?.path)
		?? textOf(raw[0]?.path ?? raw[0]);
	const seen = new Set();
	const roots = [];
	for (const item of raw) {
		const path = textOf(typeof item === 'string' ? item : item?.path);
		if (!path || seen.has(path)) { continue; }
		seen.add(path);
		roots.push({ path, ...(textOf(item?.name) ? { name: textOf(item.name) } : {}), isPrimary: path === primary });
	}
	if (primary && !seen.has(primary)) { roots.unshift({ path: primary, isPrimary: true }); }
	else if (primary) {
		const ordered = roots.filter(root => root.path === primary).concat(roots.filter(root => root.path !== primary));
		ordered[0].isPrimary = true;
		for (let i = 1; i < ordered.length; i++) { ordered[i].isPrimary = false; }
		roots.splice(0, roots.length, ...ordered);
	}
	if (!primary && roots.length) { roots[0].isPrimary = true; }
	return roots.slice(0, 64);
}

/** Stable version of the ordered root set; root names are display data and do not affect the grant. */
export function rootSetVersion(roots) {
	const paths = normalizeSessionRoots({ roots }).map(root => canonicalExecutionPath(root.path));
	return `${ROOT_SET_VERSION}:${createHash('sha256').update(JSON.stringify(paths)).digest('hex').slice(0, 16)}`;
}

/** Canonical execution-world spelling, without widening a missing path into a parent grant. */
export function canonicalExecutionPath(input) {
	const path = textOf(input);
	if (!path) { return undefined; }
	const windows = /^[a-z]:[\\/]/i.test(path) || /^[\\/]{2}[^\\/]/.test(path);
	const dialect = windows ? win32 : posix;
	if (!dialect.isAbsolute(path)) { return undefined; }
	const normalized = dialect.normalize(path);
	const parsed = dialect.parse(normalized);
	const withoutTrailing = normalized.length > parsed.root.length
		? normalized.replace(windows ? /[\\/]+$/ : /\/+$/, '') : normalized;
	return windows ? withoutTrailing.replace(/\\/g, '/').toLowerCase() : withoutTrailing;
}

/**
 * Resolve an existing physical directory; symbolic-link grants are rejected like official roots.
 *
 * Windows drive-letter and UNC paths are first-class execution-world grants: the earlier
 * `isAbsolute` + drive-letter rejection silently dropped every second root on Windows, so
 * multi-root workspaces never reached `sandboxPolicy.registerWritableRoot()`.
 * A grant that resolves somewhere else than it was spelled is an alias/symlink and stays
 * rejected, matching the official `additionalRoot()` seam.
 */
export function physicalRootPath(input) {
	const value = textOf(input);
	if (!value) { return undefined; }
	const windows = /^[a-z]:[\\/]/i.test(value) || /^[\\/]{2}[^\\/]/.test(value);
	const dialect = windows ? win32 : posix;
	if (!dialect.isAbsolute(value)) { return undefined; }
	let physical;
	try {
		physical = realpathSync.native(value);
		if (!physical || !isAbsolute(physical) || physical.includes('\0')) { return undefined; }
		if (!statSync(physical).isDirectory()) { return undefined; }
	} catch { return undefined; }
	// A symlink/junction grant stays rejected, matching the official `additionalRoot()` seam:
	// authorizing it would silently widen the grant to whatever the link points at. Windows
	// 8.3 short names (`QIUZIJ~1`) are ordinary directories under another spelling and are
	// authorized normally, so `lstat` — not a path comparison — decides.
	try {
		if (lstatSync(value).isSymbolicLink()) { return undefined; }
	} catch { return undefined; }
	return normalize(physical);
}

/** Resolve a `@<root-name>:<relative/path>` file path without guessing an ambiguous root. */
export function resolveRootQualifiedPath(input, roots) {
	if (typeof input !== 'string' || !input.startsWith('@')) { return undefined; }
	const body = input.slice(1);
	const colon = body.indexOf(':');
	if (colon <= 0 || body.includes('\0')) {
		return { error: 'root-qualified path must look like @<root-name>:<relative/path>' };
	}
	const name = body.slice(0, colon).trim();
	const relative = body.slice(colon + 1).trim();
	if (!name || !relative) { return { error: 'root-qualified path needs both a root name and a relative path' }; }
	if (/^[a-z]:[\\/]/i.test(relative) || relative.split(/[\\/]/).includes('..')) {
		return { error: 'root-qualified path must be relative and must not escape its root' };
	}
	const list = normalizeSessionRoots({ roots });
	const exact = list.filter(root => root.name === name);
	const matches = exact.length ? exact : list.filter(root => typeof root.name === 'string'
		&& root.name.toLowerCase() === name.toLowerCase());
	if (matches.length > 1) { return { error: `ambiguous workspace root name: ${name}` }; }
	if (!matches.length) { return { error: `unknown workspace root: ${name}` }; }
	const root = matches[0];
	const windows = /^[a-z]:[\\/]/i.test(root.path) || /^[\\/]{2}[^\\/]/.test(root.path);
	const dialect = windows ? win32 : posix;
	if (dialect.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
		return { error: 'root-qualified path must be relative and must not escape its root' };
	}
	const absolutePath = dialect.resolve(root.path, relative);
	const back = dialect.relative(root.path, absolutePath);
	if (back === '..' || back.startsWith(`..${dialect.sep}`) || dialect.isAbsolute(back)) {
		return { error: 'root-qualified path escapes its root' };
	}
	return { root, absolutePath, relativePath: relative };
}

/**
 * Install a dynamic `ctx.fs.resolve` wrapper. It parses `@root:` paths using
 * the current Session's explicit root set, then delegates unchanged paths to
 * the official resolver. The wrapper is reversible on plugin unload.
 */
export function installRootQualifiedFs(ctx, service) {
	if (!ctx || typeof ctx.inject !== 'function' || !service || typeof service.workspaceRootsForSession !== 'function') { return false; }
	try {
		ctx.inject(['fs'], child => child.effect(() => {
			const fs = child.fs ?? child.get?.('fs');
			if (!fs || typeof fs.resolve !== 'function') { return () => {}; }
			const original = fs.resolve;
			const own = Object.prototype.hasOwnProperty.call(fs, 'resolve');
			const patched = async function (requestedPath, options) {
				if (typeof requestedPath !== 'string' || !requestedPath.startsWith('@')) {
					return original.call(this, requestedPath, options);
				}
				const exec = options?.exec;
				const sessionId = exec?.agent?.session?.id ?? options?.sessionId;
				const session = exec?.agent?.session;
				let roots = [];
				try {
					roots = sessionId ? service.workspaceRootsForSession(sessionId)
						: service.workspaceRootsFor({ ...(session?.header?.cwd ? { cwd: session.header.cwd } : {}) });
				} catch { roots = []; }
				const parsed = resolveRootQualifiedPath(requestedPath, roots);
				if (parsed?.error) { throw new Error(`root-qualified path: ${parsed.error}`); }
				if (!parsed?.absolutePath) { throw new Error(`root-qualified path: no session root set available for ${requestedPath}`); }
				return original.call(this, parsed.absolutePath, options);
			};
			try { fs.resolve = patched; } catch { return () => {}; }
			if (fs.resolve !== patched) { return () => {}; }
			return () => {
				if (fs.resolve !== patched) { return; }
				if (own) { fs.resolve = original; } else { delete fs.resolve; }
			};
		}));
		return true;
	} catch { return false; }
}

/** Install the official per-Session writable-root grants. Old Hosts fail closed with no grants. */
export function installSessionWritableRoots(ctx, service) {
	if (!ctx || typeof ctx.inject !== 'function' || !service) { return false; }
	try {
		ctx.inject(['sandboxPolicy'], child => child.effect(() => {
			const policyService = child.sandboxPolicy;
			if (!policyService || typeof policyService.registerWritableRoot !== 'function') { return () => {}; }
			return service.onDidChangeSessionRoots((_sessionId, context, version) => {
				const session = context?.session;
				if (!session) { return; }
				service.disposeSessionRootGrants?.(session);
				const disposers = [];
				const fallback = physicalRootPath(session?.header?.cwd);
				for (const root of normalizeSessionRoots({ roots: context?.workspaceRoots })) {
					const path = physicalRootPath(root.path);
					if (!path || path === fallback) { continue; }
					try { disposers.push(policyService.registerWritableRoot(session, path)); } catch { /* fail closed */ }
				}
				service.rememberSessionRootDisposers?.(session, version, disposers);
			});
		}));
		return true;
	} catch { return false; }
}
