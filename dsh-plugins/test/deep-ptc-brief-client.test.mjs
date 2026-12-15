import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const clientPath = new URL('../dsh-deep-ptc-mode/lib/client.js', import.meta.url);
const state = {
	rev: 2, updatedTurn: 4, items: [{ id: 'G1', section: 'goal', basis: 'user', status: 'open', text: 'Review the change', quote: 'Review it', from: 'm1' }],
	messages: [{ ref: 'm1', turn: 4, covered: 1, total: 2, unfiled: ['Remaining text'] }],
};
const skillState = {
	phase: 'idle', turn: 4,
	skills: Array.from({ length: 6 }, (_, i) => ({ name: `skill-${i + 1}`, description: `Description ${i + 1}`, enabled: i !== 0, loadedTurn: 4 })),
};

function mount(t, slotId = 'deep-ptc-task-brief') {
	const dom = new JSDOM('<main></main>');
	const container = dom.window.document.querySelector('main');
	const previousWindow = globalThis.window;
	const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
	globalThis.window = dom.window;
	globalThis.IS_REACT_ACT_ENVIRONMENT = true;
	const root = createRoot(container);
	t.after(async () => {
		await act(() => root.unmount());
		globalThis.window = previousWindow;
		globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
		dom.window.close();
	});

	let entry;
	runInNewContext(readFileSync(clientPath, 'utf8'), {
		window: { __ModuleLoader__: { load(value) { entry = value; } } },
	});
	const client = entry.factory(name => name === 'react' ? React : undefined);
	let dictionaries;
	let tail;
	const commands = [];
	const opened = [];
	let enabled = true;
	const ctx = {
		get: key => key === 'sidebarRight' ? { openResourceIn: (...args) => opened.push(args) } : undefined,
		locale: {
			bind: () => (key, args) => dictionaries.en[key]?.replace(/[{]([a-z]+)[}]/gi, (_, name) => args?.[name]) ?? key,
			register(_name, value) { dictionaries = value; },
		},
		effect(start, label) { if (!label) { start(); } },
		configForms: {
			get: () => ({ getSnapshot: () => ({ value: { taskBrief: enabled } }) }),
			whileServed: () => () => {},
		},
		remote: { commands: { execute(sessionId, line) {
			commands.push({ sessionId, line });
			return Promise.resolve({ ok: true, value: { kind: 'success', text: '' } });
		} } },
		inject(_names, start) { start(ctx); },
		slots: {
			inject(_slot, start) { return start(); },
			register(options, View) {
				if (options.name === 'conversation.chat.turnTail' && options.id === slotId) {
					tail = (props, sessionId) => React.createElement(View, { ...props, ...options.inject(sessionId) });
				}
				return () => {};
			},
		},
	};
	client.apply(ctx);
	assert.equal(typeof tail, 'function');
	return {
		container, commands, opened,
		render({ brief = state, skills = skillState, cards, preset = 'deep-ptc', turn = 4, latest = turn, show = true, sessionId = 's1' } = {}) {
			enabled = show;
			return act(() => root.render(tail({
				turn: { turn },
				useProjection: key => ({ agentPreset: preset, deepPtcBrief: brief, deepPtcSkills: skills, deepPtcCards: cards })[key],
				useChat: select => select({ timeline: { turnOrder: [latest] } }),
			}, sessionId)));
		},
	};
}

test('conclusion cards open the exact delivered HTML in the original session, even in history', async t => {
	const ui = mount(t, 'deep-ptc-cards');
	const path = 'C:\\output\\结论 #1.html';
	await ui.render({ sessionId: 'member.1', preset: 'vssaros-agent-teams-exec', cards: { turn: 5, versions: [{ id: 'summary', rev: 1, turn: 4, phase: 'open', title: '结论摘要', subtitle: '核对完成', conclusionPath: path }] } });
	const open = [...ui.container.querySelectorAll('button')].find(button => button.textContent === 'Open conclusion document');
	assert.ok(open);
	assert.match(ui.container.textContent, /核对完成/);
	await act(() => open.click());
	assert.deepEqual(ui.opened, [['member.1', 'dsh-resource://file/session/member.1/C:/output/%E7%BB%93%E8%AE%BA%20%231.html']]);
	assert.deepEqual(ui.commands, []);
});

test('the turn-tail brief starts collapsed and the whole summary opens and closes its original details', async t => {
	const { container, commands, render } = mount(t);
	await render();
	const disclosure = container.querySelector('details');
	assert.ok(disclosure, 'the turn-tail card must be a disclosure, not a permanently open section');
	const summary = disclosure.querySelector('summary');
	assert.equal(disclosure.open, false);
	assert.match(summary.textContent, /Task brief.*1 item/);
	assert.doesNotMatch(summary.textContent, /Review the change|Remaining text/);
	summary.click();
	assert.equal(disclosure.open, true);
	assert.match(disclosure.textContent, /Review the change/);
	assert.match(disclosure.textContent, /Review it/);
	assert.match(disclosure.textContent, /Remaining text/);
	const confirmAll = [...disclosure.querySelectorAll('footer button')].find(button => /Confirm/.test(button.textContent));
	assert.ok(confirmAll);
	await act(async () => confirmAll.click());
	assert.deepEqual(commands, [{ sessionId: 's1', line: '/deep-ptc-brief {"rev":2,"op":"confirm"}' }]);
	assert.equal(disclosure.open, true);
	summary.click();
	assert.equal(disclosure.open, false);
});

test('open state stays with the current session and turn, and existing visibility rules still apply', async t => {
	const { container, render } = mount(t);
	await render();
	container.querySelector('summary').click();
	await render({ brief: { ...state, rev: 3 } });
	assert.equal(container.querySelector('details').open, true);
	await render({ sessionId: 's2' });
	assert.equal(container.querySelector('details').open, false);
	container.querySelector('summary').click();
	await render({ sessionId: 's2', turn: 5, brief: { ...state, updatedTurn: 5 } });
	assert.equal(container.querySelector('details').open, false);
	for (const props of [{ turn: 3 }, { latest: 5 }, { show: false }, { brief: { ...state, items: [] } }]) {
		await render(props);
		assert.equal(container.querySelector('details'), null);
	}
});

test('the skill summary starts collapsed and reveals the existing list and controls', async t => {
	const { container, commands, render } = mount(t, 'deep-ptc-skills');
	await render();
	const card = container.querySelector('details');
	assert.ok(card, 'the Skill card must be a disclosure rather than a permanently open section');
	const summary = card.querySelector('summary');
	assert.equal(card.open, false);
	assert.match(summary.textContent, /Skills in context.*6 loaded.*1 leave after your next message/);
	assert.equal(summary.querySelectorAll('button').length, 0);
	assert.equal(commands.length, 0);
	summary.click();
	assert.equal(card.open, true);
	assert.equal(card.querySelectorAll('[role="switch"]').length, 4);
	assert.match(card.textContent, /Description 1/);
	const button = text => [...card.querySelectorAll('button')].find(element => element.textContent === text);
	await act(() => button('Show all 6').click());
	assert.equal(card.querySelectorAll('[role="switch"]').length, 6);
	await act(async () => card.querySelector('[aria-label="skill-1"]').click());
	await act(async () => button('Keep all').click());
	await act(async () => button('Close all').click());
	assert.deepEqual(commands, [
		{ sessionId: 's1', line: '/deep-ptc-skill-state {"action":"set","name":"skill-1","enabled":true}' },
		{ sessionId: 's1', line: '/deep-ptc-skill-state {"action":"all","enabled":true}' },
		{ sessionId: 's1', line: '/deep-ptc-skill-state {"action":"all","enabled":false}' },
	]);
	assert.equal(card.open, true);
	summary.click();
	assert.equal(card.open, false);
});

test('skill disclosure resets on a different session or turn and keeps its original visibility rules', async t => {
	const { container, render } = mount(t, 'deep-ptc-skills');
	await render();
	const card = container.querySelector('details');
	assert.ok(card);
	card.querySelector('summary').click();
	await render({ skills: { ...skillState, skills: skillState.skills.map(row => ({ ...row, enabled: true })) } });
	assert.equal(container.querySelector('details').open, true);
	assert.doesNotMatch(container.querySelector('summary').textContent, /leave/);
	await render({ sessionId: 's2' });
	assert.equal(container.querySelector('details').open, false);
	container.querySelector('summary').click();
	await render({ sessionId: 's2', turn: 5, skills: { ...skillState, turn: 5 } });
	assert.equal(container.querySelector('details').open, false);
	for (const props of [{ latest: 5 }, { preset: 'ptc' }, { skills: { ...skillState, phase: 'running' } }, { skills: { ...skillState, skills: [] } }]) {
		await render(props);
		assert.equal(container.childElementCount, 0);
	}
});
