import { spawn } from 'node:child_process';
import { platform, homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_WINDOWS_PATH = join(homedir(), '.workbuddy', 'binaries', 'node', 'cli-connector-packages', 'anydev.exe');

/** Resolve the AnyDev CLI binary from an explicit env override or the WorkBuddy install location. */
export function resolveCli(env = process.env) {
  const explicit = String(env.ANYDEV_CLI || '').trim();
  if (explicit) { return explicit; }
  if (platform() === 'win32') { return DEFAULT_WINDOWS_PATH; }
  return join(homedir(), '.workbuddy', 'binaries', 'node', 'cli-connector-packages', 'bin', 'anydev');
}

/** Quote one argument so PowerShell keeps JSON and shell-injection-prone text intact. */
function quoteForPowerShell(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

/** Build argv for one tool call. Exported for regression tests; starts no process. */
export function buildArgs(command, args = [], data, env = process.env) {
  const out = [...command.split(' ').filter(Boolean)];
  if (data !== undefined && data !== null) {
    const json = typeof data === 'string' ? data : JSON.stringify(data);
    out.push('-d', quoteForPowerShell(json));
  }
  for (const a of args ?? []) { out.push(String(a)); }
  return out;
}

/** Run one AnyDev CLI command and return { code, stdout, stderr }. */
export function runCli(command, { args = [], data, env = process.env, timeoutMs = 120000, cli = resolveCli(env) } = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(cli, buildArgs(command, args, data, env), {
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
      });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error) }); return;
    }
    let stdout = ''; let stderr = ''; let timer;
    const done = (code, reason) => {
      if (timer) { clearTimeout(timer); }
      resolve({ code, stdout, stderr: reason ? `${stderr}\n${reason}`.trim() : stderr });
    };
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => done(-1, String(error?.message ?? error)));
    child.on('close', code => done(code ?? -1));
    timer = setTimeout(() => { child.kill(); done(-1, `anydev command timed out after ${timeoutMs}ms`); }, timeoutMs);
  });
}
