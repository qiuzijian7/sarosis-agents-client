import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { blankCards, foldCardsState, records, CARDS_EVENT } from '../dsh-deep-ptc-mode/lib/card-state.mjs';
import { readCardInput } from '../dsh-deep-ptc-mode/lib/cards.mjs';
import { apply as applyBundledSkills } from '../dsh-deep-ptc-mode/lib/bundled-skills.mjs';

const pkg = new URL('../dsh-deep-ptc-mode/', import.meta.url);
// Only the tool-overrides schema builder is unavailable outside DSH. The preset and
// all its transformations still run from the shipped source.
const schemaStub = 'data:text/javascript,' + encodeURIComponent(`
  const chain = { required: () => chain, default: () => chain };
  export default { array: () => chain, object: () => chain, string: () => chain };
`);
const hooks = registerHooks({ resolve(specifier, context, next) {
	if (specifier === '@deepseek-ai/schemastery' && context.parentURL === new URL('lib/tool-overrides.mjs', pkg).href) {
		return { url: schemaStub, shortCircuit: true };
	}
	return next(specifier, context);
} });
const { deriveDeepPtc } = await import(new URL('lib/model.mjs', pkg)).finally(() => hooks.deregister());
const upstream = { id: 'ptc', plugins: [
	{ id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'Base persona', suffix: 'Base instructions' } },
	{ id: 'present', name: '@deepseek-ai/dsh-tool-present' },
] };
const skillName = 'deep-ptc-conclusion-delivery';

test('Deep PTC opts in only on explicit requests and does not mutate the base preset', () => {
	const before = structuredClone(upstream);
	const { preset } = deriveDeepPtc(upstream, {}, 'win32');
	const { suffix } = preset.plugins.find(row => row.id === 'persona').config;
	assert.match(suffix, /only when the user explicitly asks/i);
	assert.match(suffix, /ordinary replies[^\n]*goal completion/i);
	assert.match(suffix, /respect an explicitly requested non-HTML format/i);
	assert.match(suffix, /defer[^\n]*the requested work is ready/i);
	assert.ok(suffix.includes(skillName));
	assert.ok(preset.plugins.some(row => row.name === 'dsh-deep-ptc-mode/bundled-skills'));
	assert.deepEqual(upstream, before);
});

test('both safe-mode paths omit the workflow when bundled skills are not mounted', () => {
	for (const safeKeepsExecution of [false, true]) {
		const { preset } = deriveDeepPtc(upstream, { safeMode: true, safeKeepsExecution }, 'win32');
		assert.ok(!preset.plugins.find(row => row.id === 'persona').config.suffix.includes(skillName));
		assert.ok(!preset.plugins.some(row => row.name === 'dsh-deep-ptc-mode/bundled-skills'));
	}
});

test('the registered conclusion skill defines four sections, offline verification and safe delivery', () => {
	const registrations = [];
	applyBundledSkills({ inject(names, load) {
		assert.deepEqual(names, ['skills']);
		load({ skills: { register: skill => registrations.push(skill) } });
	} });
	const entries = registrations.filter(skill => skill.name === skillName);
	assert.equal(entries.length, 1);
	const { content, path } = entries[0];
	assert.ok(path.endsWith('conclusion-delivery.md'));
	for (const term of ['背景', '解决方案', '设计框架', '参考文献', 'Mermaid', 'SVG', 'offline']) {
		assert.ok(content.includes(term), term);
	}
	assert.match(content, /verify[\s\S]*`present`[\s\S]*`ui_card`/i);
	assert.match(content, /includeSvg: true/);
	assert.match(content, /explicitly requests another format/i);
	assert.match(content, /card[^\n]*unavailable[^\n]*plain.text/i);
	assert.match(content, /no shell commands or reply actions/i);
	assert.match(content, /<a href=/);
	assert.match(content, /conclusionPath/);
});

test('the card fold preserves only exact HTML paths published in its own turn', () => {
	const path = 'C:/output/结论 #1.html';
	const start = foldCardsState(blankCards(), { type: 'turn/start', data: { turn: 4 } });
	const body = readCardInput({ title: '结论', subtitle: '摘要', conclusionPath: path }).card;
	assert.equal(body.conclusionPath, path);
	assert.ok(readCardInput({ title: '结论', subtitle: '摘要', conclusionPath: 'https://example.com/a.html' }).issues);
	const add = state => foldCardsState(state, { type: CARDS_EVENT, data: records.show(state, 'conclusion', body) });
	assert.equal(add(start).versions[0].conclusionPath, undefined);
	const delivered = foldCardsState(start, { type: 'deliverables/presented', data: { turn: 4, files: [{ path }] } });
	assert.equal(add(delivered).versions[0].conclusionPath, path);
	const next = foldCardsState(delivered, { type: 'turn/start', data: { turn: 5 } });
	assert.equal(add(next).versions[0].conclusionPath, undefined);
});
