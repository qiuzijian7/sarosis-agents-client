/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const loader = read('../lib/client.js');
const header = read('../lib/client.conversationHeader.js');
const react = createRequire(import.meta.url)('react');

function load() {
	let chunk;
	vm.runInNewContext(header, { window: { __ModuleLoader__: { load(value) { chunk = value; } } } });
	return chunk.factory(spec => { assert.equal(spec, 'react'); return react; });
}

test('Top uses official ownership: no mirrored header, custom popup or extra view tabs', () => {
	const list = (name) => { const match = new RegExp(`const ${name} = \\[([\\s\\S]*?)\];`).exec(loader); assert.ok(match); return match[1]; };
	for (const retired of ['client.preset.js', 'client.workspace.js', 'client.skin.js', 'client.hero.js']) {
		for (const name of ['PART_CHUNKS', 'ALWAYS_CHUNKS', 'BLANK_SESSION_PARTS']) { assert.ok(!list(name).includes(`./${retired}`)); }
	}
	assert.ok(list('ALWAYS_CHUNKS').includes('./client.conversationHeader.js'));
	assert.ok(!header.includes('ConversationRoot_header'));
	assert.ok(!header.includes('conversation.session.header.actions'));
	assert.ok(!header.includes('conversation.view'));
	assert.ok(!header.includes('data-vssaros-mode-seat'));
	assert.ok(!header.includes('data-vssaros-context-chip'));
	assert.ok(header.includes('conversation.hero.brand.mark'));
});

test('A project nickname is joined to a registered workspace, never guessed from a cwd or another drive', () => {
	const { projectTitle } = load().__test;
	const projects = [{ name: '项目 Alpha', roots: [{ path: 'C:\\work\\alpha' }, { path: 'C:\\work\\shared' }], workspace: { path: 'C:\\work\\outside' } }];
	assert.equal(projectTitle(projects, { path: 'c:/work/alpha/' }), '项目 Alpha');
	assert.equal(projectTitle(projects, { path: 'c:/work/shared' }), '项目 Alpha');
	assert.equal(projectTitle(projects, { path: 'D:/work/alpha' }), undefined);
	assert.equal(projectTitle(projects, { path: 'C:/work/not-registered' }), undefined);
	assert.equal(projectTitle(projects, { path: '' }), undefined);
	assert.equal(projectTitle([], undefined), undefined);
});
