// @nanmicoder/dsh-agent-teams —— 拆分完任务等待用户同意时自动打开原生「团队协作」页签的离线回归。
// 跑法：node dsh-plugins/check-agent-teams-plan-review.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = join(ROOT, 'dsh-plugins', 'agent-teams-vendored');
const { awaitingPlanApproval, createPlanReviewDiscovery } = await import(pathToFileURL(join(PLUGIN, 'lib', 'client', 'workspace-state.js')).href);
const readable = readFileSync(join(PLUGIN, 'lib', 'client', 'WorkspaceActivity.js'), 'utf8');
const bundle = readFileSync(join(PLUGIN, 'lib', 'client.js'), 'utf8');

let pass = 0;
const fails = [];
const check = (name, fn) => {
	try { fn(); pass += 1; } catch (e) { fails.push(`${name}: ${e.message}`); }
};
const team = (overrides = {}) => ({
	workspace: 'ws', teamId: 'team-1', name: 'Plan', captainSessionId: 'captain',
	phase: 'staged', planReviewState: 'awaiting_review',
	members: [{ name: 'researcher' }], tasks: [{ id: 't1' }],
	messageCount: 0, captainInbox: [], ...overrides,
});

check('等待审批判据：staged + awaiting_review + 完整名册/DAG', () => {
	assert.equal(awaitingPlanApproval(team()), true);
	assert.equal(awaitingPlanApproval(team({ planReviewState: undefined })), true);
	assert.equal(awaitingPlanApproval(team({ phase: 'running' })), false);
	assert.equal(awaitingPlanApproval(team({ planReviewState: 'awaiting_feedback' })), false);
	assert.equal(awaitingPlanApproval(team({ members: [] })), false);
	assert.equal(awaitingPlanApproval(team({ tasks: [] })), false);
});

check('拆分完成后才宣布：建团空图 → 补齐 DAG → 只打开一次', () => {
	const discover = createPlanReviewDiscovery();
	assert.equal(discover([team({ members: [], tasks: [] })]), undefined, '首帧/恢复态不重开已关页签');
	assert.equal(discover([team()]), 'team-1', 'DAG 就绪的跃迁必须打开');
	assert.equal(discover([team()]), undefined, '轮询不得反复抢页签');
	assert.equal(discover([team({ planReviewState: 'awaiting_feedback' })]), undefined);
	assert.equal(discover([team()]), 'team-1', '用户改完计划重新等待同意时再打开一次');
});

check('新团队发现时不重复打开两次；审批完成后不因旧快照再开', () => {
	const discover = createPlanReviewDiscovery();
	assert.equal(discover([]), undefined);
	assert.equal(discover([team()]), 'team-1');
	assert.equal(discover([team({ phase: 'running', planReviewState: undefined })]), undefined);
	assert.equal(discover([team({ phase: 'running', planReviewState: undefined })]), undefined);
});

check('WorkspaceMonitor 在审批态跃迁时选中团队并打开原生右栏页签', () => {
	for (const [name, source] of [['源码', readable], ['bundle', bundle]]) {
		assert.match(source, /createPlanReviewDiscovery/, `${name} 必须接入审批态发现器`);
		assert.match(source, /discoverPlanReview\(/, `${name} 必须消费审批态快照`);
		assert.match(source, /review !== (?:undefined|void 0)[\s\S]{0,260}sidebar\.openTab\(TEAM_TAB_KIND\)/, `${name} 必须打开团队协作页签`);
		assert.match(source, /state\.select\(current, review\)/, `${name} 必须选中待审团队`);
		assert.match(source, /sidebar\.mounted\.getSnapshot\(\) === current/, `${name} 必须限制在当前会话`);
		assert.match(source, /discoverPlanReview,/, `${name} 的 effect 依赖必须完整`);
	}
});

if (fails.length) {
	console.error(fails.join('\n'));
	process.exit(1);
}
console.log(`agent-teams-plan-review: ${pass} passed`);
