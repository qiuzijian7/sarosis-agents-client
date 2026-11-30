/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import fs from 'node:fs';
import { waitForViewSelector } from '../../common/dshViewSelector.js';

suite('dshHarness / page selector deadline', () => {
	test('a renderer query that never settles cannot hold startup past the budget', async () => {
		let calls = 0;
		const result = await waitForViewSelector(() => {
			calls++;
			return new Promise<boolean>(() => { });
		}, 30, () => false);
		assert.deepStrictEqual({ result, calls }, { result: false, calls: 1 });
	});

	test('a late renderer result cannot restart polling after timeout', async () => {
		let reply!: (ready: boolean) => void;
		let calls = 0;
		const result = await waitForViewSelector(() => {
			calls++;
			return new Promise<boolean>(resolve => { reply = resolve; });
		}, 30, () => false);
		reply(false);
		await new Promise<void>(resolve => setTimeout(resolve, 60));
		assert.deepStrictEqual({ result, calls }, { result: false, calls: 1 });
	});

	test('frame errors during navigation are retried within the same budget', async () => {
		let calls = 0;
		const ready = await waitForViewSelector(async () => {
			if (++calls === 1) { throw new Error('frame navigating'); }
			return true;
		}, 1_000, () => false);
		assert.deepStrictEqual({ ready, calls }, { ready: true, calls: 2 });
	});

	test('a disposed view cannot become ready from an in-flight query', async () => {
		let disposed = false;
		const ready = await waitForViewSelector(async () => { disposed = true; return true; }, 1_000, () => disposed);
		assert.strictEqual(ready, false);
	});

	test('zero budget and disposed views do not execute renderer queries', async () => {
		const query = async () => { assert.fail('query must not run'); };
		assert.strictEqual(await waitForViewSelector(query, 0, () => false), false);
		assert.strictEqual(await waitForViewSelector(query, 1_000, () => true), false);
	});
	test('startup selector waits are wired to the bounded helper without a full-load fallback', () => {
		const source = fs.readFileSync('src/vs/sessions/contrib/dshHarness/electron-main/dshViewHost.ts', 'utf8');
		const begin = source.indexOf('async waitForSelector(');
		const body = source.slice(begin, source.indexOf('async captureAndHide(', begin));
		assert.match(body, /waitForViewSelector/);
		assert.match(body, /mainFrame.executeJavaScript/);
		assert.ok(!body.includes('ready (after load)'));
	});

});
