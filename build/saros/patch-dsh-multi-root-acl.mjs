/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LOCAL_OLD = '\twindowsAclRunnerArgv(policy) {\n\t\tconst sessionId = policy.sessionId;\n\t\tif (sessionId === void 0 || policy.mode === "read-only") return [';
const LOCAL_NEW = `\twindowsAclRunnerArgv(policy) {
		const sessionId = policy.sessionId;
		const writableRoots = [
			policy.workspaceRoot,
			...(policy.additionalWritableRoots ?? []).map((root) => canonicalPath(root))
		].filter((root, index, all) => all.indexOf(root) === index);
		// VsSaros: repeat --workspace for every explicitly granted root; the runner
		// materializes one standing ACE per directory under the primary write SID.
		const workspaceArgs = writableRoots.flatMap((root) => ["--workspace", root]);
		if (sessionId === void 0 || policy.mode === "read-only") return [`;
const LOCAL_NO_SESSION_OLD = '\t\t\t"--workspace",\n\t\t\tpolicy.workspaceRoot,\n\t\t\t"--temp",\n\t\t\ttmpdir(),';
const LOCAL_NO_SESSION_NEW = '\t\t\t...workspaceArgs,\n\t\t\t"--temp",\n\t\t\ttmpdir(),';
const LOCAL_SESSION_OLD = '\t\t\t"--workspace",\n\t\t\tpolicy.workspaceRoot,\n\t\t\t"--temp",\n\t\t\ttemp.dir,';
const LOCAL_SESSION_NEW = '\t\t\t...workspaceArgs,\n\t\t\t"--temp",\n\t\t\ttemp.dir,';
const LOCAL_MATERIALIZE_OLD = '\t\tconst temp = this.materializeAclGrant(sessionId, policy.workspaceRoot);';
const LOCAL_MATERIALIZE_NEW = '\t\tconst temp = this.materializeAclGrant(sessionId, writableRoots);';
const LOCAL_GRANT_OLD = '\t\tconst writeSid = workspaceWriteSid(workspaceRoot);\n\t\tif (!this.workspaceGrants.has(workspaceRoot)) {';
const LOCAL_GRANT_NEW = `\t\tconst writableRoots = Array.isArray(workspaceRoot) ? workspaceRoot : [workspaceRoot];
		const grantKey = JSON.stringify(writableRoots);
		const writeSid = workspaceWriteSid(writableRoots[0]);
		if (!this.workspaceGrants.has(grantKey)) {`;
const LOCAL_ADD_OLD = '\t\t\t\tgrant.add(workspaceRoot, true);';
const LOCAL_ADD_NEW = '\t\t\t\tfor (const root of writableRoots) grant.add(root, true);';
const LOCAL_SET_OLD = '\t\t\tthis.workspaceGrants.set(workspaceRoot, grant);\n\t\t}\n\t\tconst key = JSON.stringify([String(sessionId), workspaceRoot]);';
const LOCAL_SET_NEW = '\t\t\tthis.workspaceGrants.set(grantKey, grant);\n\t\t}\n\t\tconst key = JSON.stringify([String(sessionId), grantKey]);';
const LOCAL_TEMP_OLD = '\t\t\ttempInsideWorkspace = isTempRootInsideWorkspace(workspaceRoot, tmpdir());';
const LOCAL_TEMP_NEW = '\t\t\tconst workspaceRoots = Array.isArray(workspaceRoot) ? workspaceRoot : [workspaceRoot];\n\t\t\ttempInsideWorkspace = workspaceRoots.some((root) => isTempRootInsideWorkspace(root, tmpdir()));';

const RUNNER_DECL_OLD = '\tlet workspace;';
const RUNNER_DECL_NEW = '\tlet workspace;\n\tconst workspaces = [];';
const RUNNER_CASE_OLD = "\t\tcase '--workspace': workspace = value; break;";
const RUNNER_CASE_NEW = "\t\tcase '--workspace': workspaces.push(value); break;";
const RUNNER_CASE_LIB_OLD = '\t\t\tcase "--workspace":\n\t\t\t\tworkspace = value;\n\t\t\t\tbreak;';
const RUNNER_CASE_LIB_NEW = '\t\t\tcase "--workspace":\n\t\t\t\tworkspaces.push(value);\n\t\t\t\tbreak;';
const RUNNER_REQUIRED_OLD = "\tif (workspace === undefined) fail('missing --workspace')";
const RUNNER_REQUIRED_NEW = "\tif (workspaces.length === 0) fail('missing --workspace')\n\tworkspace = workspaces[0]";
const RUNNER_REQUIRED_LIB_OLD = '\tif (workspace === void 0) fail("missing --workspace");';
const RUNNER_REQUIRED_LIB_NEW = '\tif (workspaces.length === 0) fail("missing --workspace");\n\tworkspace = workspaces[0];';
const RUNNER_VALIDATE_OLD = "\trequireDirectory('--workspace', parsed.workspace);";
const RUNNER_VALIDATE_NEW = "\tfor (const workspaceRoot of parsed.workspaces) requireDirectory('--workspace', workspaceRoot);";
const RUNNER_VALIDATE_LIB_OLD = '\trequireDirectory("--workspace", parsed.workspace);';
const RUNNER_VALIDATE_LIB_NEW = '\tfor (const workspaceRoot of parsed.workspaces) requireDirectory("--workspace", workspaceRoot);';
const RUNNER_RETURN_OLD = '\treturn { workspace, temp, mode, writeSid, tempWriteSid: parsedTempWriteSid, command, args: argv.slice(1) };';
const RUNNER_RETURN_NEW = '\treturn { workspace, workspaces, temp, mode, writeSid, tempWriteSid: parsedTempWriteSid, command, args: argv.slice(1) };';
const RUNNER_RETURN_LIB_OLD = '\t\tworkspace,\n\t\ttemp,';
const RUNNER_RETURN_LIB_NEW = '\t\tworkspace,\n\t\tworkspaces,\n\t\ttemp,';
const RUNNER_TEMP_OLD = '\t\tassertTempRootOutsideWorkspace(parsed.workspace, parsed.temp);';
const RUNNER_TEMP_NEW = '\t\tfor (const workspaceRoot of parsed.workspaces) assertTempRootOutsideWorkspace(workspaceRoot, parsed.temp);';
const RUNNER_TEMP_LIB_OLD = '\tif (parsed.mode === "workspace-write") assertTempRootOutsideWorkspace(parsed.workspace, parsed.temp);';
const RUNNER_TEMP_LIB_NEW = '\tif (parsed.mode === "workspace-write") for (const workspaceRoot of parsed.workspaces) assertTempRootOutsideWorkspace(workspaceRoot, parsed.temp);';
const RUNNER_DIRS_OLD = '\t\t\twritableDirs: parsed.mode === "workspace-write" ? [parsed.workspace] : [],';
const RUNNER_DIRS_NEW = '\t\t\twritableDirs: parsed.mode === "workspace-write" ? parsed.workspaces : [],';

const POLICY_OLD = '\t\tcase "workspace-write": {\n\t\t\tconst additional = policy.additionalWritableRoots;\n\t\t\tconst extra = additional === void 0 ? "" : ` Additional writable directories: ${JSON.stringify(additional)}. On Windows, these additional grants apply to file tools only, not sandboxed processes.`;';
const POLICY_NEW = '\t\tcase "workspace-write": {\n\t\t\tconst additional = policy.additionalWritableRoots;\n\t\t\tconst extra = additional === void 0 ? "" : ` Additional writable directories: ${JSON.stringify(additional)}. The session may write under these roots; use absolute paths or @<root-name>:<relative/path>.`;';

const TOOL_FS_TS_OLD = '  return { ...cwd !== undefined ? { cwd } : {}, signal: exec.signal }';
const TOOL_FS_TS_NEW = '  return { ...cwd !== undefined ? { cwd } : {}, signal: exec.signal, exec }';
const TOOL_FS_LIB_OLD = '\treturn {\n\t\t...cwd !== void 0 ? { cwd } : {},\n\t\tsignal: exec.signal\n\t};';
const TOOL_FS_LIB_NEW = '\treturn {\n\t\t...cwd !== void 0 ? { cwd } : {},\n\t\tsignal: exec.signal,\n\t\texec\n\t};';

/** Replace one reviewed source anchor, refusing an unrecognized or partially patched runtime. */
function patched(source, oldText, newText, label) {
	const parts = source.split(oldText);
	if (parts.length === 2) { return parts.join(newText); }
	if (parts.length === 1 && source.includes(newText)) { return source; }
	throw new Error(`DSH multi-root ACL ${label} source differs from the reviewed patch; refusing a partial repair`);
}

function patchedWithMarker(source, oldText, newText, marker, label) {
	if (source.includes(marker)) {
		return source;
	}
	return patched(source, oldText, newText, label);
}

export function patchSandboxLocalSource(source) {
	let next = source;
	if (source.includes('private windowsAclRunnerArgv(policy: SandboxPolicy): string[] {')) {
		// TS sources stay documentation-only: the shipped Host loads lib/index.js.
		return source;
	}
	for (const [label, oldText, newText] of [
		['argv', LOCAL_OLD, LOCAL_NEW],
		['agentless workspace', LOCAL_NO_SESSION_OLD, LOCAL_NO_SESSION_NEW],
		['session workspace', LOCAL_SESSION_OLD, LOCAL_SESSION_NEW],
		['grant materialization', LOCAL_MATERIALIZE_OLD, LOCAL_MATERIALIZE_NEW],
		['grant identity', LOCAL_GRANT_OLD, LOCAL_GRANT_NEW],
		['grant paths', LOCAL_ADD_OLD, LOCAL_ADD_NEW],
		['grant cache', LOCAL_SET_OLD, LOCAL_SET_NEW],
		['temp boundary', LOCAL_TEMP_OLD, LOCAL_TEMP_NEW],
	]) { next = patched(next, oldText, newText, label); }
	return next;
}

export function patchWindowsAclRunnerSource(source) {
	if (source.includes('function parseArgs(raw: string[]): ParsedArgs')) {
		// TS source is not executed by the shipped Host; lib/runner.js carries the patch.
		return source;
	}
	let next = source;
	const library = source.includes('case "--workspace":');
	for (const [label, oldText, newText, marker] of [
		['declaration', RUNNER_DECL_OLD, RUNNER_DECL_NEW, '\tconst workspaces = [];'],
		['case', library ? RUNNER_CASE_LIB_OLD : RUNNER_CASE_OLD, library ? RUNNER_CASE_LIB_NEW : RUNNER_CASE_NEW],
		['required', library ? RUNNER_REQUIRED_LIB_OLD : RUNNER_REQUIRED_OLD, library ? RUNNER_REQUIRED_LIB_NEW : RUNNER_REQUIRED_NEW],
		['validation', library ? RUNNER_VALIDATE_LIB_OLD : RUNNER_VALIDATE_OLD, library ? RUNNER_VALIDATE_LIB_NEW : RUNNER_VALIDATE_NEW],
		['return', library ? RUNNER_RETURN_LIB_OLD : RUNNER_RETURN_OLD, library ? RUNNER_RETURN_LIB_NEW : RUNNER_RETURN_NEW],
		['temp boundary', library ? RUNNER_TEMP_LIB_OLD : RUNNER_TEMP_OLD, library ? RUNNER_TEMP_LIB_NEW : RUNNER_TEMP_NEW],
		['writableDirs', RUNNER_DIRS_OLD, RUNNER_DIRS_NEW],
	]) { next = marker ? patchedWithMarker(next, oldText, newText, marker, label) : patched(next, oldText, newText, label); }
	return next;
}

export function patchSandboxPolicySource(source) {
	if (source.includes(POLICY_NEW)) { return source; }
	if (source.includes('function renderPolicyContext(policy: SandboxExecutionPolicy): string {')) {
		// TS source is not executed by the shipped Host; lib/index.js carries the patch.
		return source;
	}
	return patched(source, POLICY_OLD, POLICY_NEW, 'policy context');
}

/** Pass the tool execution (and its Session id) to ctx.fs.resolve for @root paths. */
export function patchToolFsSource(source) {
	if (source.includes(TOOL_FS_TS_NEW) || source.includes(TOOL_FS_LIB_NEW)) { return source; }
	const library = source.includes('...cwd !== void 0');
	return patched(source, library ? TOOL_FS_LIB_OLD : TOOL_FS_TS_OLD,
		library ? TOOL_FS_LIB_NEW : TOOL_FS_TS_NEW, 'tool fs resolve options');
}

/** Patch the reviewed dsh 0.2.2-rc.5 / 0.2.3-alpha.4 / 0.3.0-rc.1 Windows process sandbox to honor additionalWritableRoots. */
export function patchDshMultiRootAcl(runtimeDir) {
	const base = join(runtimeDir, 'node_modules', '@deepseek-ai');
	const localManifest = JSON.parse(readFileSync(join(base, 'dsh-sandbox-local', 'package.json'), 'utf8'));
	const runnerManifest = JSON.parse(readFileSync(join(base, 'dsh-sandbox-windows-acl', 'package.json'), 'utf8'));
	const REVIEWED_VERSIONS = new Set(['0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-rc.1']);
	if (localManifest.name !== '@deepseek-ai/dsh-sandbox-local' || !REVIEWED_VERSIONS.has(localManifest.version)
		|| runnerManifest.name !== '@deepseek-ai/dsh-sandbox-windows-acl' || !REVIEWED_VERSIONS.has(runnerManifest.version)) {
		throw new Error(`DSH multi-root ACL patch requires reviewed packages (${[...REVIEWED_VERSIONS].join(' / ')}); received ${localManifest.version} / ${runnerManifest.version}`);
	}
	const files = [
		{ path: join(base, 'dsh-sandbox-local', 'lib', 'index.js'), patch: patchSandboxLocalSource },
		{ path: join(base, 'dsh-sandbox-local', 'src', 'index.ts'), patch: patchSandboxLocalSource },
		{ path: join(base, 'dsh-sandbox-windows-acl', 'lib', 'runner.js'), patch: patchWindowsAclRunnerSource },
		{ path: join(base, 'dsh-sandbox-windows-acl', 'src', 'runner.ts'), patch: patchWindowsAclRunnerSource },
		{ path: join(base, 'dsh-sandbox-policy', 'lib', 'index.js'), patch: patchSandboxPolicySource },
		{ path: join(base, 'dsh-sandbox-policy', 'src', 'index.ts'), patch: patchSandboxPolicySource },
		{ path: join(base, 'dsh-tool-fs', 'lib', 'index.js'), patch: patchToolFsSource },
		{ path: join(base, 'dsh-tool-fs', 'src', 'session-cwd.ts'), patch: patchToolFsSource },
	];
	let count = 0;
	for (const file of files) {
		const source = readFileSync(file.path, 'utf8');
		const next = file.patch(source);
		if (next !== source) { writeFileSync(file.path, next, 'utf8'); count++; }
	}
	return { patched: count, version: localManifest.version };
}
