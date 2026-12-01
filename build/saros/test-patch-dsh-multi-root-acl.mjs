import assert from 'node:assert/strict';
import { patchSandboxLocalSource, patchWindowsAclRunnerSource, patchSandboxPolicySource, patchToolFsSource } from './patch-dsh-multi-root-acl.mjs';

const local = `
\twindowsAclRunnerArgv(policy) {
\t\tconst sessionId = policy.sessionId;
\t\tif (sessionId === void 0 || policy.mode === "read-only") return [
\t\t\t"--workspace",
\t\t\tpolicy.workspaceRoot,
\t\t\t"--temp",
\t\t\ttmpdir(),
\t\t];
\t\tconst temp = this.materializeAclGrant(sessionId, policy.workspaceRoot);
\t\treturn [
\t\t\t"--workspace",
\t\t\tpolicy.workspaceRoot,
\t\t\t"--temp",
\t\t\ttemp.dir,
\t\t];
\t}
\tmaterializeAclGrant(sessionId, workspaceRoot) {
\t\t\ttempInsideWorkspace = isTempRootInsideWorkspace(workspaceRoot, tmpdir());
\t\tconst writeSid = workspaceWriteSid(workspaceRoot);
\t\tif (!this.workspaceGrants.has(workspaceRoot)) {
\t\t\t\tgrant.add(workspaceRoot, true);
\t\t\tthis.workspaceGrants.set(workspaceRoot, grant);
\t\t}
\t\tconst key = JSON.stringify([String(sessionId), workspaceRoot]);
\t}
`;
const runner = `
\tlet workspace;
\t\tcase '--workspace': workspace = value; break;
\tif (workspace === undefined) fail('missing --workspace')
\trequireDirectory('--workspace', parsed.workspace);
\treturn { workspace, temp, mode, writeSid, tempWriteSid: parsedTempWriteSid, command, args: argv.slice(1) };
\t\tassertTempRootOutsideWorkspace(parsed.workspace, parsed.temp);
\t\t\twritableDirs: parsed.mode === "workspace-write" ? [parsed.workspace] : [],
`;

const patchedLocal = patchSandboxLocalSource(local);
assert.ok(patchedLocal.includes('workspaceArgs'));
assert.ok(patchedLocal.includes('for (const root of writableRoots) grant.add(root, true)'));
assert.equal(patchSandboxLocalSource(patchedLocal), patchedLocal, 'runtime patch is idempotent');
const patchedRunner = patchWindowsAclRunnerSource(runner);
assert.ok(patchedRunner.includes('workspaces.push(value)'));
assert.ok(patchedRunner.includes('parsed.workspaces : []'));
assert.equal(patchWindowsAclRunnerSource(patchedRunner), patchedRunner, 'runner patch is idempotent');
const policy = `\t\tcase "workspace-write": {
\t\t\tconst additional = policy.additionalWritableRoots;
\t\t\tconst extra = additional === void 0 ? "" : \` Additional writable directories: \${JSON.stringify(additional)}. On Windows, these additional grants apply to file tools only, not sandboxed processes.\`;
`;
const patchedPolicy = patchSandboxPolicySource(policy);
assert.ok(patchedPolicy.includes('The session may write under these roots'));
assert.equal(patchSandboxPolicySource(patchedPolicy), patchedPolicy, 'policy patch is idempotent');
const toolFs = '  return { ...cwd !== undefined ? { cwd } : {}, signal: exec.signal }';
const patchedToolFs = patchToolFsSource(toolFs);
assert.ok(patchedToolFs.includes('exec }'));
assert.equal(patchToolFsSource(patchedToolFs), patchedToolFs, 'tool fs patch is idempotent');
console.log('dsh multi-root ACL patch source contracts: ok');
