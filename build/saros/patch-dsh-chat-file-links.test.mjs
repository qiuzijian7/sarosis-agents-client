/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { patchDshChatFileLinks } from './patch-dsh-chat-file-links.mjs';

const bundledVersion = JSON.parse(readFileSync(new URL('../../dsh-plugins/dsh-compat.json', import.meta.url))).bundled;
const stagedRuntime = process.env.VSSAROS_STAGED_DSH_RUNTIME;
const runtime = stagedRuntime ? pathToFileURL(`${join(stagedRuntime, 'node_modules/@deepseek-ai')}/`)
	: new URL(`../../dsh-runtime/${bundledVersion}/node_modules/@deepseek-ai/`, import.meta.url);
const chatBundle = readFileSync(new URL('dsh-client-ui-chat/lib/client.js', runtime), 'utf8');
const manifest = readFileSync(new URL('dsh-client-ui-chat/package.json', runtime), 'utf8');
const previewBundle = readFileSync(new URL('dsh-client-ui-sidebar-documentpreview/lib/client.js', runtime), 'utf8');

function fixture(t, source = chatBundle, packageManifest = manifest) {
	const root = mkdtempSync(join(tmpdir(), 'vssaros-chat-file-links-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const packageDir = join(root, 'node_modules/@deepseek-ai/dsh-client-ui-chat');
	const entry = join(packageDir, 'lib/client.js');
	mkdirSync(join(packageDir, 'lib'), { recursive: true });
	writeFileSync(join(packageDir, 'package.json'), packageManifest);
	writeFileSync(entry, source);
	return { root, bundle: () => readFileSync(entry, 'utf8') };
}

function patchedBundle(t) {
	const { root, bundle } = fixture(t);
	const changed = patchDshChatFileLinks(root);
	if (stagedRuntime) {
		assert.equal(changed, 0, 'staged DSH runtime lacks the chat file link fix; rebuild full staging');
	}
	return bundle();
}

function loadOpenFile(source, directory, opened) {
	const addressStart = source.indexOf('const FILE_ADDRESS_PREFIX=');
	const addressEnd = source.indexOf('function fileMediaUrl(', addressStart);
	const callbackStart = source.indexOf('openFile:async(path,options)=>{');
	const callbackEnd = source.indexOf(',resolveFilePath:', callbackStart);
	assert.ok(addressStart >= 0 && addressEnd > addressStart && callbackStart >= 0 && callbackEnd > callbackStart, 'expected the bundled Chat file gesture and resource helpers');
	return runInNewContext(`${source.slice(addressStart, addressEnd)};({${source.slice(callbackStart, callbackEnd)}}).openFile`, {
		ctx: { sessions: {}, sidebarRight: { openResource: (...args) => opened.push(args) } },
		sessionDirectory: () => directory,
		sessionId: 'session',
	});
}

function loadNativePreviewReadPage() {
	const grammarStart = previewBundle.indexOf('const FILE_ADDRESS_PREFIX=');
	const grammarEnd = previewBundle.indexOf('function isWindowsStylePath(', grammarStart);
	const rpcStart = previewBundle.indexOf('function hostFileOf(');
	const rpcEnd = previewBundle.indexOf('function normalizeSuffix(', rpcStart);
	assert.ok(grammarStart >= 0 && grammarEnd > grammarStart && rpcStart >= 0 && rpcEnd > rpcStart, 'expected the native preview resource parser and read callback');
	return runInNewContext(`${previewBundle.slice(grammarStart, grammarEnd)};${previewBundle.slice(rpcStart, rpcEnd)};({ hostFileOf, createReadPage })`);
}

function openedPath(opened) {
	assert.equal(opened.length, 1);
	const [address] = opened[0];
	const file = loadNativePreviewReadPage().hostFileOf(address);
	assert.equal(file.sessionId, 'session');
	return file.path;
}

test('a chat PNG link reaches native preview with its actual Windows drive', async t => {
	const opened = [];
	const cwd = 'F:/AIDemo_qiuzijian/AIDemo';
	const image = `${cwd}/out/T010/G4-真实视口 #1.png`;
	await loadOpenFile(patchedBundle(t), cwd, opened)(`/${image}`);
	assert.equal(opened[0].length, 1, 'the native preview still gets a resource address with no explicit tab type');
	const { hostFileOf, createReadPage } = loadNativePreviewReadPage();
	const file = hostFileOf(opened[0][0]);
	const reads = [];
	const read = createReadPage({ workspaceFiles: { read: (sessionId, path) => reads.push({ sessionId, path }) } });
	await read(file.sessionId, file.path, 0, new AbortController().signal);
	assert.deepEqual(reads, [{ sessionId: 'session', path: image }]);
	assert.equal(win32.resolve(cwd, reads[0].path), win32.resolve(cwd, image));
});

test('chat file opens retain normal drives, relative navigation, UNC and POSIX roots', async t => {
	const source = patchedBundle(t);
	for (const [directory, input, path] of [
		['C:\\repo', '/f:/outside/picture.png', 'f:/outside/picture.png'],
		['\\\\server\\share', '/f:/outside/picture.png', 'f:/outside/picture.png'],
		['C:\\repo', 'F:/outside/picture.png', 'F:/outside/picture.png'],
		['C:\\repo', 'src/main.ts', 'C:/repo/src/main.ts'],
		['C:\\repo', '//server/share/picture.png', '//server/share/picture.png'],
		['C:\\repo', '/home/user/picture.png', '/home/user/picture.png'],
		['/home/user', '/F:/picture.png', '/F:/picture.png'],
		[undefined, '/F:/picture.png', '/F:/picture.png'],
	]) {
		const opened = [];
		await loadOpenFile(source, directory, opened)(input, { line: 32 });
		assert.equal(openedPath(opened), path, `${directory} + ${input}`);
		assert.equal(opened[0][1]?.params.line, 32);
	}
});

test('packaging leaves already-patched bundles alone and rejects unknown inputs', t => {
	const valid = fixture(t);
	patchDshChatFileLinks(valid.root);
	const patched = valid.bundle();
	assert.equal(patchDshChatFileLinks(valid.root), 0);
	assert.equal(valid.bundle(), patched);
	const drifted = fixture(t, 'unexpected bundle');
	assert.throws(() => patchDshChatFileLinks(drifted.root), /anchor changed/);
	assert.equal(drifted.bundle(), 'unexpected bundle');
	const otherVersion = fixture(t, chatBundle, JSON.stringify({ ...JSON.parse(manifest), version: '9.9.9' }));
	assert.throws(() => patchDshChatFileLinks(otherVersion.root), /requires @deepseek-ai/);
});
