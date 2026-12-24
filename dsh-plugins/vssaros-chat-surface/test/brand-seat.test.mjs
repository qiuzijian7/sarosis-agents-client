/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

test('brand module mounts in the official mark slot and unmounts its React root', async t => {
 const dom = new JSDOM('<section></section>', { url: 'http://localhost/', pretendToBeVisual: true });
 t.after(() => dom.window.close());
 Object.assign(globalThis, { window: dom.window, document: dom.window.document });
 globalThis.IS_REACT_ACT_ENVIRONMENT = true;
 let chunk;
 vm.runInNewContext(readFileSync(new URL('../lib/client.conversationHeader.js', import.meta.url), 'utf8'), { window: { __ModuleLoader__: { load(r) { chunk = r; } } } });
 const api = chunk.factory(name => { assert.equal(name, 'react'); return React; });
 let seat; const state = {};
 api.install({ slots: { inject(name, fn) { if (name === 'conversation.hero.brand.mark') seat = fn(); }, register(opts, component) { assert.equal(opts.name, 'conversation.hero.brand.mark'); return component; } } }, { state });
 assert.equal(seat, api.__test.VssarosHeroMark);
 const root = createRoot(dom.window.document.querySelector('section'));
 await act(async () => { root.render(React.createElement(seat)); });
 assert.ok(dom.window.document.querySelector('[data-vssaros-hero]'));
 assert.equal(state.heroSkin, true);
 await act(async () => { root.unmount(); });
 assert.equal(dom.window.document.querySelector('[data-vssaros-hero]'), null);
});
test('render wrapper forwards anchor ref and click behavior without replacing the original component', async t => {
 const dom=new JSDOM('<main><section data-conversation-content></section></main>',{url:'http://localhost/',pretendToBeVisual:true});
 t.after(()=>dom.window.close()); Object.assign(globalThis,{window:dom.window,document:dom.window.document});
 let chunk; vm.runInNewContext(readFileSync(new URL('../lib/client.conversationHeader.js',import.meta.url),'utf8'),{window:{__ModuleLoader__:{load(r){chunk=r;}}}});
 const api=chunk.factory(n=>n==='react'?React:{}),doc=dom.window.document;
 let clicks=0, props, ref, wrapped;
 class Original extends React.Component{
  render(){props=this.props; return React.createElement('button',{onClick:this.props.onClick,'aria-label':'Choose workspace'},React.createElement('span',null,'C:\\work\\alpha'));}
 }
 const entry={component:Original,inject:()=>({nativeDependency:42}),options:{name:'conversation.hero.workspace'}};
 api.install({slots:{inject(n,f){if(n==='conversation.session.header.utilities')return ()=>{};return f();},entriesOfSlot:()=>[entry],subscribe:()=>()=>{},register(options,component){if(options.name==='conversation.hero.workspace'){wrapped=component;}return()=>{};}}},{state:{}});
 const refValue={code:42}, onClick=()=>{clicks++;};
 const root=createRoot(doc.querySelector('section'));
 await act(async()=>{root.render(React.createElement(wrapped,{ref:r=>{ref=r;},anchorRef:refValue,useWorkspaces:sel=>sel({}),onClick}));});
 assert.equal(props.onClick,onClick); assert.equal(props.anchorRef,refValue); assert.equal(props.nativeDependency,42);
 assert.equal(Original.prototype.constructor,Original); assert.ok(doc.querySelector('button'));
 doc.querySelector('button').click(); assert.equal(clicks,1);
 await act(async()=>{root.unmount();}); assert.equal(ref,null);
});
test('new window is a right-header utility action using the official button and icon', async t => {
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const bridge = { splitChatPane: async () => { calls.push('split'); }, openDesktopWindow: async () => { calls.push('open'); } };
  const calls = []; dom.window.vssarosDsh = bridge;
  let chunk; dom.window.__ModuleLoader__ = { load(r) { chunk = r; } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.conversationHeader.js', import.meta.url), 'utf8'), { window: dom.window });
  const Button = React.forwardRef((props, ref) => { const { icon: _icon, variant: _variant, size: _size, children, ...rest } = props; return React.createElement('button', { ref, type: 'button', ...rest }, _icon, children); });
  const Icon = props => React.createElement('svg', { ...props, 'data-window-icon': '' });
  const api = chunk.factory(name => {
    if (name === 'react') { return React; }
    assert.equal(name, '@deepseek-ai/dsh-client-ui-primitives/client');
    return { Button, IconWindowOutlineMedium: Icon };
  });
  let contribution;
  api.install({ slots: { inject(k, fn) { if (k === 'conversation.session.header.utilities') { fn(); } }, register(o, component) { if (o.id === 'vssaros-new-window') { contribution = { o, component }; } return () => {}; }, subscribe() { return () => {}; }, entriesOfSlot() { return []; } } }, { state: {} });
  assert.equal(contribution.o.name, 'conversation.session.header.utilities');
  assert.equal(contribution.o.id, 'vssaros-new-window');
  assert.equal(contribution.o.order, 30);
  const root = createRoot(dom.window.document.querySelector('section'));
  await act(async () => { root.render(React.createElement(contribution.component, contribution.o.inject())); });
  const button = dom.window.document.querySelector('[data-native-new-window]');
  assert.equal(button.getAttribute('aria-label'), '新建独立窗口');
  assert.equal(button.getAttribute('title'), '新建独立窗口');
  assert.equal(button.getAttribute('data-vssaros-new-window'), null);
  assert.equal(button.type, 'button');
  assert.ok(button.querySelector('[data-window-icon]'));
  await act(async () => { button.click(); });
  // 必须走 splitChatPane（desktop-only 壳页只消费它）；openDesktopWindow 在 desktop-only 下无人处理 ⇒ 死按钮。
  assert.deepEqual(calls, ['split']);
  await act(async () => { root.unmount(); });
 });
test('missing native API and asynchronous failures are reported without opening a fallback window', async t => {
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' });
  t.after(() => dom.window.close());
  const notices=[]; const calls=[];
  dom.window.vssarosDsh = { splitChatPane: async () => { calls.push('split'); }, openDesktopWindow: async () => { calls.push('open'); } };
  let chunk;
  dom.window.__ModuleLoader__ = { load(r) { chunk = r; } };
  vm.runInNewContext(readFileSync(new URL('../lib/client.conversationHeader.js', import.meta.url), 'utf8'), { window: dom.window });
  const Button = React.forwardRef(({ children, ...props }, ref) => React.createElement('button', { ref, ...props }, children));
  const IconWindowOutlineMedium = () => React.createElement('svg');
  const api = chunk.factory(name => name === 'react' ? React : { Button, IconWindowOutlineMedium });
  let contribution;
  api.install({ slots: { inject(k, fn) { if(k === 'conversation.session.header.utilities') fn(); }, register(o, c) { if (o.id === 'vssaros-new-window') contribution = { o, c }; return () => {}; }, subscribe: () => () => {}, entriesOfSlot: () => [] } }, { state: {} });
  const props = contribution.o.inject();
  const action = contribution.c(props).props;
  dom.window.vssarosDsh = { splitChatPane: async () => { calls.push('split'); }, notify: (kind, message) => notices.push([kind, message]) };
  await action.onClick();
  assert.deepEqual(calls, ['split']);
  dom.window.vssarosDsh = { notify: (kind, message) => notices.push([kind, message]) };
  await action.onClick();
  assert.match(notices[0][1], /不支持新建会话窗口/);
  dom.window.vssarosDsh = { splitChatPane: () => Promise.reject(new Error('blocked')), notify: (kind, message) => notices.push([kind, message]) };
  await action.onClick();
  assert.match(notices[1][1], /新建会话窗口失败.*blocked/);
});