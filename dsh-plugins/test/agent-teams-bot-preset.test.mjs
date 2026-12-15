// @nanmicoder/dsh-agent-teams × @vssaros/dsh-agents —— 自带 Bot preset 兼容的离线回归。
// 跑法：node dsh-plugins/test/agent-teams-bot-preset.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGIN = join(ROOT, 'dsh-plugins', 'agent-teams-vendored');
const BUS = join(ROOT, 'dsh-plugins', 'vssaros-agents', 'lib', 'teamBus.js');
const esm = file => pathToFileURL(file).href;
const { resolveTeamProfile } = await import(esm(join(PLUGIN, 'lib', 'profiles.js')));
const { teamBus } = await import(esm(BUS));
const membersSource = readFileSync(join(PLUGIN, 'lib', 'members.js'), 'utf8');
const compatSource = readFileSync(join(PLUGIN, 'lib', 'harness-compat.js'), 'utf8');

let pass = 0;
const fails = [];
const check = (name, fn) => {
	try { fn(); pass += 1; } catch (e) { fails.push(`${name}: ${e.message}`); }
};

check('profile member 接受 agent_preset 并保留稳定 id', () => {
	const profile = resolveTeamProfile({ dev: { members: [
		{ name: 'reviewer', agent_preset: 'vssaros-reviewer', role: 'review' },
	] } }, 'dev', 8);
	assert.equal(profile.members[0].agentPreset, 'vssaros-reviewer');
});

check('profile member 拒绝未知键与空 agent_preset', () => {
	assert.throws(() => resolveTeamProfile({ dev: { members: [{ name: 'x', agent_preset: '  ' }] } }, 'dev', 8), /agent_preset/);
	assert.throws(() => resolveTeamProfile({ dev: { members: [{ name: 'x', unknown: 1 }] } }, 'dev', 8), /unknown|不允许|unknown field/i);
});

check('工具 schema 与 team.json 校验包含 agent_preset/agentPreset', () => {
	const tools = readFileSync(join(PLUGIN, 'lib', 'tools.js'), 'utf8');
	const state = readFileSync(join(PLUGIN, 'lib', 'state.js'), 'utf8');
	const types = readFileSync(join(PLUGIN, 'lib', 'types', 'types.d.ts'), 'utf8');
	assert.match(tools, /agent_preset: { type: 'string'/);
	assert.match(tools, /agentPreset\.trim\?\.\(\)|const agentPreset = trimmedOptional\(args\.agent_preset\)/);
	assert.match(state, /isOptionalString\(value\['agentPreset'\]\)/);
	assert.match(types, /agentPreset\?: string/);
});

check('teamBus.botPresetOf：bot 名/已有 preset/外部 bot 分流', () => {
	const bus = teamBus({});
	assert.equal(bus.botPresetOf('Code.Reviewer'), 'vssaros-code-reviewer');
	assert.equal(bus.botPresetOf('vssaros-shared'), 'vssaros-shared');
	bus.registerExternalBot({ id: 'dsh-team:root:c1', name: 'dsh-team:c1', onMessage: () => ({}) });
	assert.equal(bus.botPresetOf('dsh-team:c1'), '');
});

check('成员启动链：解析/能力校验/透传/persona 分支/恢复形状', () => {
	assert.match(membersSource, /teamBus\?\.resolveBot/);
	assert.match(membersSource, /teamBus\.botPresets\(\)/);
	assert.match(membersSource, /provider\.capabilities\?\.agentPreset/);
	assert.match(membersSource, /managed activations required/);
	assert.match(membersSource, /\.\.\.agentPreset === undefined \? \{\} : \{ agentPreset \}/);
	assert.match(membersSource, /const persona = agentPreset === undefined \? memberPersona/);
	assert.match(membersSource, /firstPrompt/);
	assert.match(membersSource, /member\.runtimeSetup = setup/);
	// managed activation 只剥离 persona/toolFilter，agentPreset 必须继续透传。
	assert.match(compatSource, /const \{ persona: _persona, toolFilter: _filter, \.\.\.request \} = spec\.request/);
});

if (fails.length) {
	console.error(fails.join('\n'));
	process.exit(1);
}
console.log(`agent-teams-bot-preset: ${pass} passed`);
