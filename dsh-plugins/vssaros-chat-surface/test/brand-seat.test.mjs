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
 const api=chunk.factory(()=>React),doc=dom.window.document;
 let clicks=0, props, ref, wrapped;
 class Original extends React.Component{
  render(){props=this.props; return React.createElement('button',{onClick:this.props.onClick,'aria-label':'Choose workspace'},React.createElement('span',null,'C:\\work\\alpha'));}
 }
 const entry={component:Original,inject:()=>({nativeDependency:42}),options:{name:'conversation.hero.workspace'}};
 api.install({slots:{inject(n,f){return f();},entriesOfSlot:()=>[entry],subscribe:()=>()=>{},register(options,component){wrapped=component;return()=>{};}}},{state:{}});
 const refValue={code:42}, onClick=()=>{clicks++;};
 const root=createRoot(doc.querySelector('section'));
 await act(async()=>{root.render(React.createElement(wrapped,{ref:r=>{ref=r;},anchorRef:refValue,useWorkspaces:sel=>sel({}),onClick}));});
 assert.equal(props.onClick,onClick); assert.equal(props.anchorRef,refValue); assert.equal(props.nativeDependency,42);
 assert.equal(Original.prototype.constructor,Original); assert.ok(doc.querySelector('button'));
 doc.querySelector('button').click(); assert.equal(clicks,1);
 await act(async()=>{root.unmount();}); assert.equal(ref,null);
});
