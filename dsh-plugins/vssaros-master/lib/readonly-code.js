import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

const MAX_OUTPUT = 8192;
const MAX_CALLS = 8;
const TIMEOUT_MS = 5000;

async function resolveFile(root, file) {
  if (typeof file !== 'string' || !file || file.length > 512 || file.split(/[\\/]/).some(part => !part || part.startsWith('.') || part.endsWith('.') || part.trim() !== part || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part) || /[:\x00-\x1f]/u.test(part))) throw new Error('Only explicit workspace-relative files are allowed');
  const physical = await realpath(path.resolve(root, file));
  const relative = path.relative(root, physical);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part => part.startsWith('.'))) throw new Error('File is outside the permitted workspace');
  const info = await stat(physical);
  if (!info.isFile() || info.size > 256 * 1024) throw new Error('Expected a regular file no larger than 256 KiB');
  return physical;
}

export function createReadonlyCodeTool({ agent, rootOf, isMember, deniedPaths }) {
  let active = false;
  return {
    name: 'master_readonly_run_code',
    description: 'Execute a fresh, read-only JavaScript program. tools.read(file) and tools.grep(file, pattern) return text for explicit relative files in the current workspace. Finish with a string expression. No shell, writes, jobs or reporting; 5 seconds, 8 calls, 8 KiB output.',
    parameters: { type: 'object', properties: { code: { type: 'string', maxLength: 8192 } }, required: ['code'], additionalProperties: false },
    output: { schema: { type: 'object', properties: { output: { type: 'string' } }, required: ['output'], additionalProperties: false }, render: (_args, value) => [{ type: 'text', text: value.output }] },
    async execute({ code }, execution) {
      if (!execution?.signal || execution.agent !== agent || execution.environment || !isMember()) throw new Error('Read-only program unavailable for this session');
      if (active) throw new Error('A read-only program is already active');
      if (typeof code !== 'string' || !code.trim() || Buffer.byteLength(code) > MAX_OUTPUT) throw new Error('Code must be 1–8192 bytes');
      active = true;
      const stop = new AbortController();
      const signal = AbortSignal.any([execution.signal, stop.signal, AbortSignal.timeout(TIMEOUT_MS)]);
      let worker;
      let inFlight;
      try {
        signal.throwIfAborted();
        const cwd = rootOf();
        if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('Workspace unavailable');
        const root = await realpath(cwd);
        signal.throwIfAborted();
        worker = new Worker(new URL('./readonly-code-worker.js', import.meta.url), { workerData: { code, maxOutput: MAX_OUTPUT }, execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 32 } });
        let calls = 0;
        return await new Promise((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
          worker.once('error', reject);
          worker.once('exit', () => reject(new Error('Read-only worker exited without a result')));
          worker.on('message', async message => {
            try {
              signal.throwIfAborted();
              if ('output' in message) { resolve({ output: message.output }); return; }
              if ('error' in message) throw new Error(message.error);
              if (++calls > MAX_CALLS || !isMember() || rootOf() !== cwd) throw new Error('Call limit exceeded or workspace changed');
              const [file, pattern] = message.values;
              if (message.name !== 'read' && message.name !== 'grep') throw new Error('Tool not allowed');
              const physical = await resolveFile(root, file);
              if (deniedPaths(physical)) throw new Error('Protected path');
              if (message.name === 'grep' && (typeof pattern !== 'string' || !pattern || pattern.length > 256)) throw new Error('Search pattern must be 1–256 characters');
              signal.throwIfAborted();
              if (!isMember() || rootOf() !== cwd) throw new Error('Workspace changed');
              const args = message.name === 'read' ? { file_path: physical, limit: 120 } : { path: physical, pattern };
              const dispatch = agent.ctx.tools.execute({ agent, signal, calls: [{ type: 'tool-call', id: `${execution.callId}:readonly:${calls}`, name: message.name, arguments: JSON.stringify(args) }] });
              inFlight = dispatch;
              const batch = await dispatch;
              signal.throwIfAborted();
              const result = batch.results[0]?.result;
              if (!result || result.isError) throw new Error('Host read/search unavailable or denied');
              const text = (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
              if (Buffer.byteLength(text) > MAX_OUTPUT) throw new Error('Read/search result exceeds 8 KiB');
              worker.postMessage({ id: message.id, text });
            } catch (error) { reject(error); }
          });
        });
      } finally {
        stop.abort();
        // Stop guest execution first and keep the member occupied until an already-dispatched read settles.
        try {
          await Promise.allSettled([worker?.terminate(), inFlight]);
        } finally { active = false; }
      }
    }
  };
}
