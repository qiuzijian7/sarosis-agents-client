/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../../src/vs/platform/update/electron-main/updateService.win32.ts', import.meta.url);
const source = ts.createSourceFile(file.pathname, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
const service = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'Win32UpdateService');
function methods(...names) {
	return names.map(name => service.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(source) === name)?.getText(source) ?? '').join('\n');
}

function fixture({ veto = false, hookError, commitError, quitRequested = false, exitDuringQuit = false, armError } = {}) {
	const calls = [];
	const state = { type: 'ready', update: { version: 'fixture' }, staged: true };
	const stage = { commitPath: 'transaction.commit', installerExited: false };
	const context = {
		StateType: { Ready: 'ready', Restarting: 'restarting' },
		localize: (_key, text) => text,
		State: { Restarting: update => ({ type: 'restarting', update }) },
		runBeforeUpdateInstallHooks: async () => { calls.push('prepare'); if (hookError) { throw hookError; } },
		runAfterUpdateInstallAbortHooks: async () => { calls.push('restore'); },
		writeFileSync: (_path, value, options) => { if (commitError) { throw commitError; } calls.push([value, options.flag]); },
		process: { argv: ['VsSaros.exe', '--user-data-dir', 'fixture'] },
		app: { relaunch: options => calls.push(['fallback relaunch', ...options.args]) },
	};
	const code = ts.transpileModule('class Fixture { ' + methods('handleRelaunch', 'restartStagedUpdate') + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const Fixture = vm.runInNewContext(code + '\nFixture', context);
	const instance = Object.assign(new Fixture(), {
		state, availableUpdate: { stage, updateFilePath: 'legacy.flag' },
		async failInstall(_attempt, message) { this.state = { type: 'idle', error: message }; calls.push('failed'); },
		async armStagedUpdate() { calls.push('arm'); if (armError) { throw armError; } },
		async unlink() { calls.push('disarm'); },
		lifecycleMainService: { quitRequested, quit: async shouldRestart => { assert.equal(shouldRestart, true); calls.push('quit'); stage.installerExited = exitDuringQuit; return veto; } },
		logService: { trace() {}, error: () => calls.push('error') },
		doQuitAndInstall() { calls.push('legacy install'); },
		setState(value) { this.state = value; calls.push(value.type); },
	});
	return { state, instance, calls };
}

test('normal relaunch does not authorize a staged update', () => {
	const { instance, calls } = fixture();
	assert.equal(instance.handleRelaunch(), false);
	assert.deepEqual(calls, []);
});

test('explicit restart authorizes a staged update once and only after successful quit', async () => {
	const { instance, calls, state } = fixture();
	await instance.restartStagedUpdate(state, instance.availableUpdate.stage);
	assert.deepEqual(calls, ['prepare', 'arm', 'restarting', 'quit', ['commit', 'wx']]);
});

test('veto restores the same Ready update without committing', async () => {
	const { instance, calls, state } = fixture({ veto: true });
	await instance.restartStagedUpdate(state, instance.availableUpdate.stage);
	assert.equal(instance.state, state);
	assert.deepEqual(calls, ['prepare', 'arm', 'restarting', 'quit', 'ready', 'disarm', 'restore']);
});

test('an activity or ownership veto never quits, never commits and runs recovery', async () => {
	const failure = new Error('tasks-changed');
	const { instance, calls, state } = fixture({ hookError: failure });
	await assert.rejects(instance.restartStagedUpdate(state, instance.availableUpdate.stage), failure);
	assert.equal(instance.state, state);
	assert.deepEqual(calls, ['prepare', 'disarm', 'restore']);
});

test('an installer that does not acknowledge the startup barrier never quits the app', async () => {
	const failure = new Error('no armed receipt');
	const { instance, calls, state } = fixture({ armError: failure });
	await assert.rejects(instance.restartStagedUpdate(state, instance.availableUpdate.stage), failure);
	assert.equal(instance.state, state);
	assert.deepEqual(calls, ['prepare', 'arm', 'disarm', 'restore']);
});

test('ordinary quit already in progress never receives update authorization', async () => {
	const { instance, calls, state } = fixture({ quitRequested: true });
	await instance.restartStagedUpdate(state, instance.availableUpdate.stage);
	assert.equal(instance.state, state);
	assert.deepEqual(calls, []);
});

test('installer exit while the app is quitting does not authorize replacement', async () => {
	const { instance, calls, state } = fixture({ exitDuringQuit: true });
	await instance.restartStagedUpdate(state, instance.availableUpdate.stage);
	assert.deepEqual(calls, ['prepare', 'arm', 'restarting', 'quit', 'error', ['fallback relaunch', '--user-data-dir', 'fixture', '--update-relaunch']]);
});

test('a quit veto cannot restore Ready after the installer exited', async () => {
	const { instance, calls, state } = fixture({ veto: true, exitDuringQuit: true });
	await instance.restartStagedUpdate(state, instance.availableUpdate.stage);
	assert.equal(instance.state.type, 'idle');
	assert.deepEqual(calls, ['prepare', 'arm', 'restarting', 'quit', 'failed', 'disarm', 'restore']);
});

test('a failed commit after quit logs and requests an ordinary relaunch, never reports success', async () => {
	const { instance, calls, state } = fixture({ commitError: new Error('disk write failed') });
	await instance.restartStagedUpdate(state, instance.availableUpdate.stage);
	assert.deepEqual(calls, ['prepare', 'arm', 'restarting', 'quit', 'error', ['fallback relaunch', '--user-data-dir', 'fixture', '--update-relaunch']]);
});

test('stale acknowledgement is not reused and fresh acknowledgement follows the restart request', async () => {
	const calls = [];
	const files = new Map([['tx.armed', 'armed']]);
	const context = {
		localize: (_key, text) => text,
		pfs: { Promises: {
			async exists(file) { return files.has(file); },
			async writeFile(file, value) { calls.push(value); files.set(file, value); },
		} },
		async readFile(file) { return files.get(file); },
		async timeout() {
			if (files.has('tx.restart')) { calls.push('fresh barrier'); files.set('tx.armed', 'armed'); }
			else { calls.push('old barrier released'); files.delete('tx.armed'); }
		},
	};
	const code = ts.transpileModule('class Fixture { ' + methods('armStagedUpdate') + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const Fixture = vm.runInNewContext(code + '\nFixture', context);
	const instance = Object.assign(new Fixture(), { lifecycleMainService: { quitRequested: false } });
	await instance.armStagedUpdate({ basePath: 'tx', installerExited: false });
	assert.deepEqual(calls, ['old barrier released', 'restart', 'fresh barrier']);
});


test('package-cache cleanup cannot delete another installer’s live transaction or shutdown flag', async () => {
	const removed = [];
	const names = ['CodeSetup-saros-current.exe', 'CodeSetup-saros-old.exe.tmp.meta', 'stage-live.restart', 'stage-live.armed', 'stage-live.commit', 'session-ending.flag'];
	const filter = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'isPackageCacheFile')?.getText(source) ?? '';
	const code = ts.transpileModule(filter + '\nclass Fixture { ' + methods('cleanup') + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const Fixture = vm.runInNewContext(code + '\nFixture', {
		shouldKeepPartialFile: (file, _quality, version) => file.includes(version),
		pfs: { Promises: { async readdir() { return names; } } },
		path: { join: (...parts) => parts.join('/') },
	});
	const instance = Object.assign(new Fixture(), { cachePath: '/cache', productService: { quality: 'saros' }, async unlink(file) { removed.push(file); } });
	await instance.cleanup('current');
	assert.deepEqual(removed, ['/cache/CodeSetup-saros-old.exe.tmp.meta']);
});

test('ordinary startup releases the retiring EXE instead of waiting for its installer', async () => {
	const main = new URL('../../src/vs/code/electron-main/main.ts', import.meta.url);
	const ast = ts.createSourceFile(main.pathname, fs.readFileSync(main, 'utf8'), ts.ScriptTarget.Latest, true);
	const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'CodeMain');
	const body = cls.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(ast) === 'checkInnoSetupMutex').getText(ast);
	const visits = [];
	let locked = true;
	const code = ts.transpileModule('class Fixture { ' + body.replace("await import('@vscode/windows-mutex')", 'WindowsMutex') + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const Fixture = vm.runInNewContext(code + '\nFixture', {
		isWindows: true,
		WindowsMutex: { isActive(name) { visits.push(name); return locked; } },
		async retry(check) { visits.push('wait'); locked = false; await check(); },
	});
	const product = { win32MutexName: 'fixture', quality: 'saros' };
	const logger = { info() {}, warn: message => assert.fail(message), error: (message, error) => assert.fail(message + ' ' + error) };
	const instance = new Fixture();
	assert.equal(await instance.checkInnoSetupMutex(product, logger), true);
	assert.deepEqual(visits, ['fixture-stage-committing']);
	instance.updateRelaunch = true;
	assert.equal(await instance.checkInnoSetupMutex(product, logger), false);
	assert.deepEqual(visits.slice(1), ['fixture-stage-committing', 'wait', 'fixture-stage-committing']);
});

test('flat staged update initialization survives Electron without the appUpdate path', async () => {
	const seen = [];
	const written = [];
	const listeners = [];
	let newWindow;
	const window = () => ({ once(event, callback) { assert.equal(event, 'session-end'); listeners.push(callback); } });
	const code = ts.transpileModule('class Parent { async initialize() { seen.push("initialized"); } } class Fixture extends Parent { ' + methods('initialize', 'configureSessionEndSignal') + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	const Fixture = vm.runInNewContext(code + '\nFixture', {
		seen, app: { setPath() { throw new Error('Failed to set path'); }, on(event, callback) { assert.equal(event, 'browser-window-created'); newWindow = callback; } },
		BrowserWindow: { getAllWindows: () => [window()] }, writeFileSync: (...args) => written.push(args),
		path: { join: (...parts) => parts.join('/') }, getWindowsRelease: async () => 'fixture', release: () => 'fixture',
	});
	const instance = Object.assign(new Fixture(), {
		usesStagedSetup: true, productService: { target: 'user' }, cachePath: Promise.resolve('/cache'),
		async unlink() {}, nativeHostMainService: { async isAdmin() { return false; } },
		telemetryService: { publicLog2() {} }, logService: { trace() {}, warn() {} },
	});
	await instance.initialize();
	assert.deepEqual(seen, ['initialized']);
	newWindow({}, window());
	assert.equal(listeners.length, 2);
	assert.deepEqual(written, []);
	listeners[1]();
	assert.deepEqual(written, [['/cache/session-ending.flag', 'session-ending']]);
});
