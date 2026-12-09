import { TOOLS, ALL_COMMANDS, isAllowedCommand, isWriteCommand } from './tools.js';
import { runCli, resolveCli } from './anydev.js';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'vssaros-anydev-mcp', version: '0.1.0' };
const CAPABILITIES = { tools: {} };

export function createServer(options = {}) {
  const run = options.run ?? runCli;
  const cli = options.cli ?? resolveCli();
  const env = options.env ?? process.env;

  const send = message => { process.stdout.write(JSON.stringify(message) + '\n'); };
  const ok = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const text = value => ({ content: [{ type: "text", text: String(value ?? "") }] });

  async function callTool(name, params) {
    if (name === "anydev_list_commands") {
      return text(JSON.stringify({ cli, readOnly: ALL_COMMANDS.filter(c => !isWriteCommand(c)), write: ALL_COMMANDS.filter(isWriteCommand) }, null, 2));
    }
    if (name === "anydev_status") {
      const [version, status] = await Promise.all([run("version", { cli, env }), run("status", { cli, env })]);
      const connected = /Logged in as/i.test(status.stdout);
      return text(JSON.stringify({ cli, version: version.stdout.trim(), status: status.stdout.trim(), connected, stderr: [version.stderr, status.stderr].filter(Boolean).join(" | ") }, null, 2));
    }
    if (name === "anydev_call") {
      const command = String(params?.command ?? "").trim();
      if (!isAllowedCommand(command)) { return { ...text(`Command not allowlisted: ${command}`), isError: true }; }
      const result = await run(command, { cli, env, data: params?.data, args: params?.args });
      const body = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
      return { ...text(body || `(no output, exit ${result.code})`), isError: result.code !== 0 };
    }
    return { ...text(`Unknown tool: ${name}`), isError: true };
  }

  async function handle(message) {
    if (!message || typeof message !== "object") { return; }
    const { id, method, params } = message;
    if (method === "initialize") { ok(id, { protocolVersion: PROTOCOL_VERSION, capabilities: CAPABILITIES, serverInfo: SERVER_INFO }); return; }
    if (method === "notifications/initialized" || method === "initialized") { return; }
    if (method === "ping") { ok(id, {}); return; }
    if (method === "tools/list") { ok(id, { tools: TOOLS }); return; }
    if (method === "tools/call") {
      try { ok(id, await callTool(params?.name, params?.arguments ?? {})); }
      catch (error) { fail(id, -32603, String(error?.message ?? error)); }
      return;
    }
    if (id !== undefined) { fail(id, -32601, `Method not found: ${method}`); }
  }

  let buffer = '';
  return {
    handle,
    onLine(line) {
      if (!line.trim()) { return; }
      try { void handle(JSON.parse(line)); } catch { /* ignore malformed frames; keep the stream alive */ }
    },
    feed(chunk) {
      buffer += chunk; let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1); this.onLine(line);
      }
    },
    start(input = process.stdin) {
      input.setEncoding('utf8');
      input.on('data', chunk => this.feed(chunk));
      input.on('end', () => { if (buffer.trim()) { this.onLine(buffer); buffer = ''; } });
      return this;
    },
  };
}
