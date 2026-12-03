/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

function fixture() {
	const streams = [];
	class EventSource {
		constructor(url) { this.url = url; streams.push(this); }
		close() { this.closed = true; }
		send(data) { this.onmessage?.({ data }); }
	}
	let definition;
	const window = { EventSource, __ModuleLoader__: { load: value => { definition = value; } } };
	new Function('window', readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'))(window);
	const { createProjectWorkspacesSource } = definition.factory(() => { throw new Error('unexpected require'); }).__test;
	assert.equal(typeof createProjectWorkspacesSource, 'function', 'a shared subscribable project source is required');
	return { source: createProjectWorkspacesSource(EventSource), streams };
}

const project = { id: 'project-a', name: 'Project A', codeWorkspacePath: '/projects/a.code-workspace', revision: 'r1', roots: [{ path: '/repo/a', name: 'a', isPrimary: true }] };

describe('chat-surface project workspace source', () => {
	test('both mounted surfaces share one event stream and react to a snapshot', () => {
		const { source, streams } = fixture();
		assert.equal(streams.length, 0);
		const header = [], sidebar = [];
		const stopHeader = source.subscribe(() => header.push(source.getSnapshot()));
		const stopSidebar = source.subscribe(() => sidebar.push(source.getSnapshot()));
		assert.equal(streams.length, 1);
		assert.equal(streams[0].url, '/x/chat-surface/api/projects/events');
		streams[0].send(JSON.stringify({ projects: [project] }));
		assert.deepEqual(header, [[project]]);
		assert.deepEqual(sidebar, [[project]]);
		stopHeader();
		assert.equal(streams[0].closed, undefined);
		stopSidebar();
		assert.equal(streams[0].closed, true);
	});

	test('a fresh baseline replaces stale projects; invalid frames and retired streams cannot overwrite it', () => {
		const { source, streams } = fixture();
		const stop = source.subscribe(() => {});
		streams[0].send(JSON.stringify({ projects: [project] }));
		streams[0].send('not JSON');
		streams[0].send(JSON.stringify({ projects: [null] }));
		streams[0].send(JSON.stringify({ projects: [{ ...project, roots: [null] }] }));
		streams[0].send(JSON.stringify({ projects: [{ ...project, codeWorkspacePath: 42 }] }));
		assert.deepEqual(source.getSnapshot(), [project]);
		// Native EventSource keeps the same object on reconnect and receives a new baseline.
		streams[0].send(JSON.stringify({ projects: [] }));
		assert.deepEqual(source.getSnapshot(), []);
		stop();
		const again = source.subscribe(() => {});
		assert.equal(streams.length, 2);
		streams[0].send(JSON.stringify({ projects: [project] }));
		assert.deepEqual(source.getSnapshot(), []);
		again();
	});
});
