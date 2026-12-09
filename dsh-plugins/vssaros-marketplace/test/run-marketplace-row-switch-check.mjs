import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { DISABLED_SKILL_FILE, isSkillDisabled, setSkillEnabled, resolveEntryVersion } from '../lib/installedState.js';
import { toInstalledItem } from '../lib/shape.js';

const uiSource = readFileSync(new URL('../lib/client.ui.js', import.meta.url), 'utf8');

function managerHarness(props) {
	const state = []; let cursor = 0;
	const sandbox = vm.createContext({ window: { React: {
		createElement: (type, attrs, ...children) => ({ type, props: attrs || {}, children: children.flat(Infinity).filter(x => x != null && x !== false) }),
		useState: value => { const i = cursor++; if (!(i in state)) state[i] = typeof value === 'function' ? value() : value; return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }]; },
		useRef: value => ({ current: value }), useEffect: () => {}
	} } });
	vm.runInContext(uiSource, sandbox);
	function render() { cursor = 0; return sandbox.window.MarketplaceUI.InstalledManager(props); }
	function nodes(tree) { return typeof tree === 'object' && tree ? [tree, ...tree.children.flatMap(nodes)] : []; }
	return { render, nodes, ui: sandbox.window.MarketplaceUI };
}

test('技能开关真改 SKILL.md 入口，停用后仍算已安装且正文不变', async () => {
	const root = await mkdtemp(join(tmpdir(), 'mp-skill-switch-'));
	await mkdir(join(root, 'skills', 'demo'), { recursive: true });
	const file = join(root, 'skills', 'demo', 'SKILL.md');
	await writeFile(file, '---\nname: demo\nversion: 1.2.3\n---\nhello\n', 'utf8');
	assert.equal(await isSkillDisabled(root, 'demo'), false);
	assert.equal(await resolveEntryVersion(root, { kind: 'skill', storeId: 'demo', version: '1.2.3' }), '1.2.3');
	assert.equal((await setSkillEnabled(root, 'demo', false)).disabled, true);
	assert.equal(await isSkillDisabled(root, 'demo'), true);
	assert.equal(await readFile(join(root, 'skills', 'demo', DISABLED_SKILL_FILE), 'utf8'), '---\nname: demo\nversion: 1.2.3\n---\nhello\n');
	assert.equal(await resolveEntryVersion(root, { kind: 'skill', storeId: 'demo', version: '1.2.3' }), '1.2.3');
	assert.equal((await setSkillEnabled(root, 'demo', true)).disabled, false);
	await access(file);
	assert.equal(await isSkillDisabled(root, 'demo'), false);
});

test('前端清单项保留 Host 给出的三类真实启停状态', () => {
	assert.equal(toInstalledItem({ kind: 'skill', storeId: 's', version: '1', disabled: true }).disabled, true);
	assert.equal(toInstalledItem({ kind: 'plugin', storeId: 'p', version: '1', enabled: false, selfLocked: true }).enabled, false);
	assert.equal(toInstalledItem({ kind: 'plugin', storeId: 'p', version: '1', enabled: false, selfLocked: true }).selfLocked, true);
});

test('已安装的三类 item 行都有独立开关，点开关不进入详情选择', () => {
	const calls = [];
	const fixtures = [
		{ kind: 'skill', slug: 'skill-a', name: '技能 A', version: '1', disabled: false },
		{ kind: 'mcp', slug: 'mcp-a', name: '连接器 A', version: '1' },
		{ kind: 'plugin', slug: 'plugin-a', name: '插件 A', version: '1', enabled: true },
		{ kind: 'knowledge', slug: 'local', name: '本机知识库', isLocal: true, version: '1' }
	];
	const h = managerHarness({ items: fixtures, servers: { 'mcp-a': { disabled: false } }, PkgIcon: () => {},
		onToggleResource: (item, enabled) => calls.push([item.kind, item.slug, enabled]), onDetail: () => {}, onRefresh: () => {}, onMcpConfig: () => {},
		operations: { get: () => ({}) } });
	const tree = h.render();
	const switches = h.nodes(tree).filter(x => x.props['data-installed-toggle']);
	assert.equal(switches.length, 3);
	assert.deepEqual(switches.map(x => x.props['data-installed-toggle']), ['skill:skill-a', 'mcp:mcp-a', 'plugin:plugin-a']);
	assert.equal(switches[0].props['aria-checked'], true);
	const stopped = { preventDefault: () => calls.push('preventDefault'), stopPropagation: () => calls.push('stopPropagation') };
	switches[0].props.onClick(stopped);
	assert.deepEqual(calls.slice(-3), ['preventDefault', 'stopPropagation', ['skill', 'skill-a', false]]);
	const selected = h.nodes(tree).find(x => x.props['data-installed-select'] === 'skill:skill-a');
	assert.ok(selected);
	assert.equal(selected.props.className, 'vs-mp-inventory-row');
});
