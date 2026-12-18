/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Saros. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
/** Regression tests for explicit pane close vs. late desktop state updates. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const loadBuild = createRequire(path.join(process.cwd(), 'package.json'))('esbuild').build as typeof import('esbuild').build;
import type { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
const { JSDOM: Dom } = createRequire(path.join(process.cwd(), 'package.json'))('jsdom');

const ROOT = process.cwd();
const SHELL = path.join(ROOT, 'src/vs/sessions/electron-browser/dshDesktop.ts');

type Gate = { resolve(value?: unknown): void; reject(error: unknown): void };
type Call = { method: string; arg: any };
type Mounted = { dom: JSDOM; root: HTMLElement; calls: Call[]; viewIds: () => string[]; delays: Map<number, Function>; gate(method: string): Gate; tick(): Promise<void>; kill(): Promise<void> };

async function mount(initialPane = false): Promise<Mounted> {
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-desktop-close-'));
	const dom = new Dom('<!doctype html><html><body><div id="caption"></div><div id="root"></div><div id="booting"></div></body></html>', { url: 'vscode-file://desktop.test/dshDesktop.html?windowId=1', pretendToBeVisual: true });
	const win = dom.window as any;
	const restore = new Map<string, { owner: object; name: string; old?: PropertyDescriptor }>();
	const previous = (owner: object, name: string) => { restore.set(`${owner === win ? 'window' : 'global'}:${name}`, { owner, name, old: Object.getOwnPropertyDescriptor(owner, name) }); };
	const calls: Call[] = [];
	const gateFor = new Map<string, Gate[]>();
		const listeners = new Map<string, (event: unknown) => void>();
	const views = new Map<string, number>();
	const delays = new Map<number, Function>();
	const intervals = new Map<number, Function>();
	let clock = 1, panes = 0;
	const liveIds = () => [...views.keys()];
	try {
		win.document.getElementById('root')!.getBoundingClientRect = () => ({ x: 0, y: 33, left: 0, top: 33, width: 1280, height: 800, right: 1280, bottom: 833, toJSON() {} });
		if (!win.ResizeObserver) { win.ResizeObserver = class { observe() {} disconnect() {} }; }
		previous(win, 'setTimeout'); previous(win, 'clearTimeout'); previous(win, 'setInterval'); previous(win, 'clearInterval');
		win.setTimeout = (callback: Function, _ms?: number) => { const id = clock++; delays.set(id, callback); return id; };
		win.clearTimeout = (id: number) => { delays.delete(id); };
		win.setInterval = (callback: Function) => { const id = clock++; intervals.set(id, callback); return id; };
		win.clearInterval = (id: number) => { intervals.delete(id); };
		for (const name of ['window', 'document', 'navigator', 'location', 'ResizeObserver', 'HTMLElement', 'Node', 'getComputedStyle']) {
			previous(globalThis, name);
			const value = name === 'window' ? win : name === 'document' ? win.document : name === 'location' ? win.location : name === 'navigator' ? win.navigator : name === 'getComputedStyle' ? win.getComputedStyle.bind(win) : win[name];
			Object.defineProperty(globalThis, name, { configurable: true, value });
		}
		(globalThis as any)._VSCODE_NLS_MESSAGES = {};
		(globalThis as any)._testChromeActions = undefined;
		(globalThis as any)._testDesk = true;
		const handler = (method: string, arg: any): unknown => {
			switch (method) {
				case 'claimDesktopAutoOpen': return true;
				case 'createView': views.set(arg.viewId, arg.ownerWindowId ?? 1); return;
				case 'splitDesktopChat': { const id = `dsh-desktop-pane-1-${++panes}`; views.set(id, 1); return id; }
				case 'listViews': return [...views].map(([viewId, ownerWindowId]) => ({ viewId, ownerWindowId, visible: false }));
				case 'disposeView': views.delete(arg.viewId); return !views.has(arg.viewId);
				case 'getStatus': return { state: 'running', bridge: 'connected', pid: process.pid };
				case 'bootstrap': (calls as any).bootstrap = arg; return { state: 'running', bridge: 'connected', pid: process.pid };
				case 'waitViewSelector': return false;
				default: return;
			}
		};
		(globalThis as any)._testDesktop = { abort() {}, listen: (name: string) => (callback: (value: unknown) => void) => { listeners.set(name, callback); return { dispose() { listeners.delete(name); } }; }, call: (method: string, arg: any) => { calls.push({ method, arg }); const gate = gateFor.get(method)?.shift(); if (!gate) { return Promise.resolve(handler(method, arg)); } return new Promise(resolve => { gate.resolve = (value: unknown) => resolve(handler(method, value)); gate.reject = () => {}; }); } };
				const shims: Record<string,string> = {
			'electron-browser/mainProcessService.js': 'export class ElectronIPCMainProcessService { getChannel() { return globalThis._testDesktop; } dispose() { globalThis._testDesktop.abort(); } }',
			'electron-browser/dshDesktopSplitChrome.js': "export const DESKTOP_PANE_HEAD_H = 32; export class DshDesktopSplitChrome { constructor(_win, _root, actions) { globalThis._testChromeActions = actions; } update() {} toast() {} dispose() {} }",
			'electron-browser/globals.js': 'export const webFrame = { getZoomFactor() { return 1; } };',
			'electron-browser/contextmenu.js': 'export function popup() {}',
		}
		const bundle = path.join(temp, 'shell.ts');
		await loadBuild({ stdin: { contents: `await import(${JSON.stringify(SHELL)});`, resolveDir: path.dirname(SHELL), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: bundle,
			plugins: [{ name: 'desktop-test-doubles', setup(b) { b.onResolve({ filter: /.*/ }, arg => { const key = Object.keys(shims).find(k => arg.path.endsWith(k)); return key ? { path: key, namespace: 'desktop-test' } : undefined; }); b.onLoad({ filter: /.*/, namespace: 'desktop-test' }, arg => ({ contents: shims[arg.path], loader: 'js' })); } }],
			tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } }, logLevel: 'silent' });
		await import(pathToFileURL(bundle).href);
		for (let i = 0; i < 40; i++) { await Promise.resolve(); }
		const actions = (globalThis as any)._testChromeActions;
		assert.ok(actions, 'desktop shell initialized with the real handlers');
		if (initialPane) { await actions.split(); }
		return { dom, root: win.document.getElementById('root')!, calls, viewIds: liveIds, delays, tick: settle, gate(method) { const gate: Gate = { resolve() {}, reject() {} }; gateFor.set(method, [...(gateFor.get(method) ?? []), gate]); return gate; },
			async kill() { (calls as Call[] & { disposed?: boolean }).disposed = true; win.dispatchEvent(new win.Event('beforeunload')); dom.window.close(); for (const { owner, name, old } of restore.values()) { if (old) { Object.defineProperty(owner, name, old); } else { delete (owner as any)[name]; } } fs.rmSync(temp, { recursive: true, force: true }); } };

	} catch (error) { dom.window.close(); fs.rmSync(temp, { recursive: true, force: true }); throw error; }
}
async function settle() { for (let i = 0; i < 20; i++) { await Promise.resolve(); } }
test('a closed pane cannot be turned visible again by delayed visibility requests', async () => {
	const h = await mount(true);
	try {
		const actions = (globalThis as any)._testChromeActions;
		const id = h.viewIds().at(-1)!;
		const main = h.viewIds()[0];
		const hide = h.gate('setViewVisible');
		const focus = h.gate('setViewVisible');
		h.calls.length = 0;
		actions.close(id);
		actions.close(id);
		const hid = h.calls.filter(x => x.method === 'setViewVisible' && x.arg.viewId === id && x.arg.visible === false);
		assert.equal(hid.length, 1, 'do not repeat hiding on duplicate close');
		const hidId = id;
		const timers = [...h.delays.entries()];
		assert.equal(timers.length, 1, 'exactly one grace timer');
		h.delays.clear();
		timers[0][1]();
		await h.tick();
		assert.equal(h.viewIds().includes(id), false, 'removed after grace');
		hide.resolve({ viewId: id, visible: false });
		focus.resolve({ viewId: main, visible: true, focus: true });
		await h.tick();
		assert.equal(h.viewIds().includes(id), false);
		assert.equal(h.calls.filter(x => x.method === 'setViewVisible' && x.arg.viewId === hidId && x.arg.visible === true).length, 0, 'late old request must not show the closed native pane');
		assert.equal(h.calls.filter(x => x.method === 'setViewVisible' && x.arg.viewId === main && x.arg.visible === true && x.arg.focus === true).length, 1, 'main gets its normal focus');
	} finally { await h.kill(); }
});
test('undo cancels a pending native dispose; the restored pane can be shown again', async () => {
	const h = await mount(true);
	try {
		const actions = (globalThis as any)._testChromeActions;
		const id = h.viewIds().at(-1)!;
		actions.close(id);
		assert.equal(h.delays.size, 1);
		actions.undo();
		assert.equal(h.delays.size, 0, 'undo cancels the pending disposal timer');
		await h.tick();
		assert.equal(h.viewIds().includes(id), true);
		assert.equal(h.calls.filter(x => x.method === 'disposeView' && x.arg.viewId === id).length, 0, 'undo does not destroy');
		assert.equal(h.calls.filter(x => x.method === 'setViewVisible' && x.arg.viewId === id && x.arg.visible).length > 0, true, 'restored pane is shown');
	} finally { await h.kill(); }
});