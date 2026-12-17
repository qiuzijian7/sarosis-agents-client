// @nanmicoder/dsh-agent-teams —— 新团队自动打开原生「团队协作」页签的回归。
// 跑法：node dsh-plugins/check-agent-teams-auto-open.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = join(ROOT, 'dsh-plugins', 'agent-teams-vendored');
const { createTeamDiscovery } = await import(pathToFileURL(join(PLUGIN, 'lib', 'client', 'workspace-state.js')).href);
const readable = readFileSync(join(PLUGIN, 'lib', 'client', 'WorkspaceActivity.js'), 'utf8');
const bundle = readFileSync(join(PLUGIN, 'lib', 'client.js'), 'utf8');
for (const [name, source] of [['源码', readable], ['bundle', bundle]]) {
	assert.doesNotMatch(source, /!sidebar.isExpanded()/, `${name} 不可拦截已展开右栏中的新团队`);
	const condition = name === '源码' ? 'added !== undefined && sidebar.mounted.getSnapshot() === current) {' : 'added !== void 0 && sidebar.mounted.getSnapshot() === current) {';
	assert.equal(source.split(condition).length - 1, 1, `${name} 必须仅按当前会话绑定决定自动展示`);
}
const discover = createTeamDiscovery();
const team = id => ({ teamId: id, phase: 'running' });
assert.equal(discover([]), undefined, '首次全量恢复不打开');
assert.equal(discover([team('new')]), 'new', '首次发现新团队');
assert.equal(discover([team('new')]), undefined, '重复快照不重开');
assert.equal(discover([team('new'), team('restored'), team('next')]), 'restored', '追加团队选择发现器认定的首个新增者');
console.log('agent-teams-auto-open: passed');
