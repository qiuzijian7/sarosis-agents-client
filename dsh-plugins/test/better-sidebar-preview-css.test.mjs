/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const bundles = new URL('../dsh-better-sidebar/lib/', import.meta.url);
const clientFiles = ['client.js', 'client-registry.js', 'client-editor.js', 'client-mermaid.js', 'client-locale.js', 'client-terminal.js'];
const executablePath = process.env.DSH_REFERENCE_BROWSER;
const html = '<!doctype html><style>h1 { color: rgb(20, 50, 100) }</style><h1>Rendered HTML</h1><button onclick="this.textContent = \'Clicked\'">Click me</button>';

test('all bundles that use the sidebar CSS module agree on its classes', async () => {
	const classNames = await Promise.all(clientFiles.map(async file => {
		const source = await readFile(new URL(file, bundles), 'utf8');
		assert.doesNotMatch(source, /require\("@deepseek-ai\/dsh-session\/surface"\)/, file);
		return /"editorCmHidden": "([^"]+)"/.exec(source)?.[1];
	}));
	for (const name of classNames.slice(0, 4)) {
		assert.ok(name, 'the core, registry, editor and mermaid bundles must contain the shared module');
	}
	assert.equal(new Set(classNames.filter(Boolean)).size, 1, JSON.stringify(classNames));
});

test('the sidebar Preview button hides CodeMirror and renders the saved file', { skip: !executablePath }, async () => {
	const { chromium } = await import('playwright');
	const browser = await chromium.launch({ executablePath });
	try {
		const editor = await readFile(new URL('client-editor.js', bundles), 'utf8');
		for (const file of clientFiles.slice(0, 2)) {
			const page = await browser.newPage({ locale: 'en-US' });
			page.setDefaultTimeout(5000);
			const errors = [];
			const requests = [];
			page.on('request', request => { if (requests.length < 20) { requests.push(new URL(request.url()).pathname); } });
			page.on('pageerror', error => errors.push(error.message));
			const origin = 'http://127.0.0.1:18423';
			await page.route(origin + '/', route => route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: '<!doctype html><div id="root" style="display:flex;height:90vh"></div>',
			}));
			await page.route('**/sidebar/api/**', route => route.fulfill({
				json: { ok: true, value: route.request().url().endsWith('/fs.read')
					? { kind: 'text', content: html, size: html.length, mtimeMs: 1000 }
					: { events: [], lastSeq: 0 } },
			}));
			await page.route('**/sidebar/bundle/editor.js', route => route.fulfill({
				contentType: 'text/javascript; charset=utf-8',
				body: route.request().method() === 'HEAD' ? '' : editor,
			}));
			await page.route('**/sidebar/html/**/preview.html', route => route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: html,
			}));
			await page.goto(origin);
			await page.addScriptTag({ path: join(dirname(require.resolve('react/package.json')), 'umd/react.production.min.js') });
			await page.addScriptTag({ path: join(dirname(require.resolve('react-dom/package.json')), 'umd/react-dom.production.min.js') });
			await page.evaluate(() => {
				const jsx = (type, props, key) => React.createElement(type, { ...props, key });
				const external = {
					react: React,
					'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: React.Fragment },
					'react-dom': ReactDOM,
					'react-dom/client': ReactDOM,
					'@deepseek-ai/dsh-client-ui-primitives': new Proxy({}, { get: (_, key) => key === 'then' ? undefined : () => null }),
					'@deepseek-ai/dsh-client-ui-slots': {},
				};
				window.__ModuleLoader__ = { load: ({ factory }) => { window.sidebar = factory(id => external[id]); } };
				window.modules = { import: async id => external[id] };
			});
			// Expose the existing private entry points in the fixture. The
			// editor, mode controls, chunk loader and style injection are real.
			const core = await readFile(new URL(file, bundles), 'utf8');
			const exposed = core.replace(/return module\.exports;(?=\s*}\s*}\);)/, 'return { EditorHost, createSidebarStore, createBetterSidebarService, builtinViewers, setChunkModuleSystem };');
			assert.notEqual(exposed, core, file);
			await page.addScriptTag({ content: exposed });
			await page.evaluate(() => {
				const { EditorHost, createSidebarStore, createBetterSidebarService, builtinViewers, setChunkModuleSystem } = window.sidebar;
				setChunkModuleSystem(window.modules);
				const scope = { sessionId: 'preview-test', cwd: '/test' };
				const store = createSidebarStore();
				store.setSession(scope.sessionId);
				const service = createBetterSidebarService(store);
				for (const descriptor of builtinViewers()) {
					service.registerFileViewer(descriptor);
				}
				const ctx = { get: name => name === 'betterSidebar' ? service : undefined };
				const tab = { id: 'editor:/test/preview.html', type: 'editor', title: 'preview.html', path: '/test/preview.html', line: 1 };
				ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(EditorHost, {
					ctx, scope, store, tab, visible: true, expanded: [], revealed: [],
					onToggleDir() {}, onReferenceFile() {},
				}));
			});
			try {
				const source = page.locator('.cm-editor');
				await source.waitFor({ state: 'visible' });
				await page.getByRole('button', { name: 'Preview', exact: true }).click();
				await page.locator('[class$="_editorCmHidden"] .cm-editor').waitFor({ state: 'attached' });
				assert.equal(await source.isVisible(), false, file);
				const iframe = page.locator('iframe[class$="_editorHtml"]');
				await iframe.waitFor({ state: 'visible' });
				const frame = iframe.contentFrame();
				const heading = frame.getByRole('heading', { name: 'Rendered HTML' });
				assert.equal(await heading.evaluate(element => getComputedStyle(element).color), 'rgb(20, 50, 100)');
				await frame.getByRole('button', { name: 'Click me' }).click();
				await frame.getByRole('button', { name: 'Clicked' }).waitFor();
				await page.getByRole('button', { name: 'Edit', exact: true }).click();
				await source.waitFor({ state: 'visible' });
				assert.equal(await iframe.count(), 0);
				assert.deepEqual(errors, []);
			} catch (error) {
				throw new Error(file + ': ' + error.message + '\n' + errors.join('\n') + '\n' + await page.locator('body').innerText() + '\n' + requests.join(', '), { cause: error });
			} finally {
				await page.close();
			}
		}
	} finally {
		await browser.close();
	}
});
