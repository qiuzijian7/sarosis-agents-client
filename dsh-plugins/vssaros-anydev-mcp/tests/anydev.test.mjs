import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from '../lib/index.js';
import { buildArgs } from '../lib/anydev.js';
import { ALL_COMMANDS, isAllowedCommand, isWriteCommand, READ_ONLY_COMMANDS, WRITE_COMMANDS } from '../lib/tools.js';

test('buildArgs quotes JSON for PowerShell and appends args', () => {
  const args = buildArgs('dev env list', ['--extra'], { search: '' }, {});
  assert.deepEqual(args, ['dev', 'env', 'list', '-d', `'{"search":""}'`, '--extra']);
  assert.deepEqual(buildArgs('status', [], undefined, {}), ['status']);
});

test('command allowlist is bounded and split into read/write', () => {
  assert.ok(ALL_COMMANDS.length >= 20);
  assert.equal(new Set(ALL_COMMANDS).size, ALL_COMMANDS.length);
  assert.ok(isAllowedCommand('dev env list'));
  assert.ok(!isAllowedCommand('dev env list; rm -rf /'));
  assert.ok(isWriteCommand('dev env create'));
  assert.ok(!isWriteCommand('dev env status'));
  assert.equal(ALL_COMMANDS.length, READ_ONLY_COMMANDS.length + WRITE_COMMANDS.length);
});

function capture(fn) {
  const sent = [];
  const original = process.stdout.write;
  process.stdout.write = chunk => { sent.push(String(chunk)); return true; };
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = original; }).then(() => sent.map(s => JSON.parse(s.trim())));
}

test('MCP handshake and tools/list use the declared protocol', async () => {
  const messages = await capture(async () => {
    const server = createServer({ run: async () => ({ code: 0, stdout: '', stderr: '' }) });
    await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  });
  assert.equal(messages[0].result.protocolVersion, '2024-11-05');
  assert.equal(messages[0].result.serverInfo.name, 'vssaros-anydev-mcp');
  assert.deepEqual(messages[1].result.tools.map(t => t.name), ['anydev_status', 'anydev_call', 'anydev_list_commands']);
});

test('anydev_call rejects commands outside the allowlist', async () => {
  const messages = await capture(async () => {
    const server = createServer({ run: async () => { throw new Error('should not run'); } });
    await server.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'anydev_call', arguments: { command: 'dev env list; whoami' } } });
  });
  assert.equal(messages[0].result.isError, true);
  assert.match(messages[0].result.content[0].text, /not allowlisted/);
});

test('anydev_status derives connected from statusMatch', async () => {
  const messages = await capture(async () => {
    const server = createServer({ cli: 'fake-cli', run: async command => ({ code: 0, stdout: command === 'status' ? 'Logged in as zijianqiu\n' : '3.5.2\n', stderr: '' }) });
    await server.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'anydev_status', arguments: {} } });
  });
  const payload = JSON.parse(messages[0].result.content[0].text);
  assert.equal(payload.connected, true);
  assert.equal(payload.version, "3.5.2");
});

test('anydev_call maps one allowlisted command to a CLI run with -d JSON', async () => {
  const calls = [];
  const messages = await capture(async () => {
    const server = createServer({ cli: 'fake-cli', run: async (command, opts) => { calls.push({ command, opts }); return { code: 0, stdout: 'ok', stderr: '' }; } });
    await server.handle({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'anydev_call', arguments: { command: 'dev env list', data: { search: '' } } } });
  });
  assert.equal(calls[0].command, 'dev env list');
  assert.deepEqual(calls[0].opts.data, { search: '' });
  assert.equal(messages[0].result.content[0].text, 'ok');
});

test('preset, script and .mcp.json stay wired together', () => {
  const preset = readFileSync(new URL('../../../src/vs/sessions/contrib/agentStudio/common/bundled-tools/bundledMcpPresets.ts', import.meta.url), 'utf8');
  const dot = JSON.parse(readFileSync(new URL('../../../.mcp.json', import.meta.url), 'utf8'));
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(preset, /id: "anydev"/);
  assert.ok(dot.mcpServers.anydev);
  assert.equal(dot.mcpServers.anydev.command, 'node');
  assert.ok(dot.mcpServers.anydev.args.some(arg => arg.endsWith('bin/anydev-mcp.mjs')));
  assert.ok(pkg.files.includes(pkg.bin['vssaros-anydev-mcp']));
});
