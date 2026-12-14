window.__ModuleLoader__.load({
	id: '@vssaros/dsh-folio',
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const React = require('react');
		const h = React.createElement;
		const frameModule = { exports: {} };
		(function (module, exports) {
				// 独立 iframe 内的 Folio WASM 渲染器封装。
		exports.frameHtml = function frameHtml() {
			return `<!doctype html><html><head><meta charset=\"utf-8\"><style>
		html,body{margin:0;padding:0;background:#1b1b1b;color:#d8d8d8;font:12px system-ui,sans-serif;overflow:hidden}
		#surface{position:relative;transform-origin:top left}
		#canvas{display:block;background:repeating-conic-gradient(#252525 0% 25%,#2d2d2d 0% 50%) 0 0/16px 16px}
		#outline{position:absolute;pointer-events:none;display:none}
		#outline{border:1.5px solid #4fc3f7;box-shadow:0 0 0 1px #102a38 inset}
		.handle{position:absolute;width:9px;height:9px;background:#4fc3f7;border:1px solid #fff;pointer-events:auto;display:none;box-sizing:border-box}
		.handle-e{right:-5px;top:calc(50% - 5px);cursor:ew-resize}
		.handle-s{bottom:-5px;left:calc(50% - 5px);cursor:ns-resize}
		.handle-se{right:-5px;bottom:-5px;cursor:nwse-resize}
		#status{position:absolute;left:8px;top:8px;padding:4px 8px;background:#252526e8;border-radius:4px;max-width:90%;display:none;white-space:pre-wrap}
		</style></head><body><div id=\"surface\"><div id=\"outline\"><span class=\"handle handle-e\" data-handle=\"e\"></span><span class=\"handle handle-s\" data-handle=\"s\"></span><span class=\"handle handle-se\" data-handle=\"se\"></span></div></div><div id=\"status\"></div><script>
		(function(){
		window.__VSSAROS_FOLIO_NONCE__ = window.__VSSAROS_FOLIO_NONCE__ || '';
				const nonce = window.__VSSAROS_FOLIO_NONCE__;
		let module=null,engine=null,tree=null,selection=null,documentPath='',draft='',frameStarted=false,mode='edit';
		let width=1280,height=720,scale=1,drag=null,offset=[0,0,0,0];
		const surface=document.getElementById('surface'),outline=document.getElementById('outline'),handles=Array.from(document.querySelectorAll('.handle')),status=document.getElementById('status');
		function send(type,payload){window.parent.postMessage({source:'vssaros-folio-frame',nonce,type,payload},'*');}
		function report(message){status.textContent=String(message);status.style.display=message?'block':'none';}
		function fail(message){report(message);send('error',{message:String(message)});}
		function fromBase64(text){const binary=atob(text||'');const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;}
		function nodeAt(id){if(!tree)return null;const walk=node=>{if(node.id===id)return node;for(const child of node.children||[]){const found=walk(child);if(found)return found;}return null;};return walk(tree);}
		function rectOf(id){const node=nodeAt(id);return node&&Array.isArray(node.rect)?node.rect:null;}
		function drawSelection(){const rect=rectOf(selection);if(!rect){outline.style.display='none';for(const h of handles)h.style.display='none';return;}const r=[rect[0]+offset[0],rect[1]+offset[1],Math.max(8,rect[2]+offset[2]),Math.max(8,rect[3]+offset[3])];outline.style.display='block';outline.style.left=r[0]+'px';outline.style.top=r[1]+'px';outline.style.width=r[2]+'px';outline.style.height=r[3]+'px';for(const h of handles)h.style.display='block';}
		function refresh(){if(!engine||!engine.isOpen())return;engine.frame(performance.now()/1000);try{tree=JSON.parse(engine.tree());}catch(e){tree=null;drawSelection();return;}drawSelection();send('tree',{tree,selection,diagnostics:engine.diagnostics?JSON.parse(engine.diagnostics()):[]});}
		function tick(){if(!frameStarted)return;try{refresh();}catch(e){fail('预览帧失败：'+(e&&e.message||e));}requestAnimationFrame(tick);}
		function put(path,data,text){if(!module)return;const fs=module.FS;fs.mkdirTree(path.slice(0,path.lastIndexOf('/'))||'/');fs.writeFile(path,text?data:fromBase64(data));}
		function wasmOf(path){return path.startsWith('UI/')?'/project/'+path:'/folio/'+path;}
		function openDocument(path,text,size){if(!engine)return fail('渲染器未就绪');documentPath=path;draft=text||'';width=Math.max(320,Number(size&&size.width)||1280);height=Math.max(240,Number(size&&size.height)||720);const wasm=wasmOf(path);put(wasm,draft,true);try{engine.close();const ok=engine.open(JSON.stringify({root:path.startsWith('UI/')?'/project':'/folio',document:wasm,width,height}));if(!ok){fail('Folio 文档加载失败：'+JSON.stringify(engine.diagnostics?JSON.parse(engine.diagnostics()):[]));return;}engine.setTransparent(true);engine.frame(performance.now()/1000);refresh();report('');send('opened',{path,version:module.version?module.version():''});}catch(e){fail('Folio 渲染器异常：'+(e&&e.message||e));}}
		function applyDraft(text){if(!engine||!documentPath)return;draft=String(text||'');const wasm=wasmOf(documentPath);put(wasm,draft,true);try{engine.filesChanged(JSON.stringify([wasm]));refresh();}catch(e){fail('刷新预览失败：'+(e&&e.message||e));}}
		function selectAt(x,y){if(!engine||!engine.isOpen())return;try{const ids=JSON.parse(engine.hitTest(x,y));selection=ids.find(id=>id&&id!=='')??null;drawSelection();let inspection=null;if(selection){inspection=JSON.parse(engine.inspect(selection,JSON.stringify(['position','left','top','width','height','margin','padding'])));}send('selection',{id:selection,rect:rectOf(selection),inspection,tree});}catch(e){send('error',{message:String(e&&e.message||e)});}}
		function sendLayout(active,snapshot){const rect=rectOf(selection);if(!rect||!active)return;const ratio=Math.min(width,height)/1080||1,unit='dp',props={},toDp=v=>Math.round(v/ratio)+unit;if(active.kind==='move'){props.left=toDp(rect[0]+snapshot[0]);props.top=toDp(rect[1]+snapshot[1]);}else{if(active.handle!=='s')props.width=toDp(Math.max(8,rect[2]+snapshot[2]));if(active.handle!=='e')props.height=toDp(Math.max(8,rect[3]+snapshot[3]));}send('layout',{id:selection,rect,properties:props,mode:active.kind});}
		window.addEventListener('message',async event=>{
		const data=event.data;if(!data||data.source!=='vssaros-folio-host'||data.nonce!==nonce)return;
		const {type,payload}=data;try{
		if(type==='viewport'){const w=typeof payload.width==='number'?payload.width:innerWidth,h=typeof payload.height==='number'?payload.height:innerHeight;const fc=document.getElementById('canvas');if(payload.fullscreen&&engine&&typeof engine.resize==='function'){engine.resize(w,h);width=w;height=h;scale=1;surface.style.transform='';surface.style.left='0px';surface.style.top='0px';}else{scale=Math.max(.25,Math.min(4,Math.min((w-40)/width,(h-40)/height)));surface.style.transform='scale('+scale+')';surface.style.transformOrigin='top left';surface.style.left=Math.max(0,(w-width*scale)/2)+'px';surface.style.top=Math.max(0,(h-height*scale)/2)+'px';}const bg=payload.fullscreen?'#161616':'#2a2a2a';document.documentElement.style.background=bg;document.body.style.background=bg;if(fc)fc.style.background=payload.fullscreen?'#161616':'';drawSelection();}
		else if(type==='boot'){const script=document.createElement('script');script.textContent=payload.script;document.head.appendChild(script);const canvas=document.createElement('canvas');canvas.id='canvas';canvas.tabIndex=0;surface.appendChild(canvas);module=await createFolioEngine({canvas,locateFile:file=>file,wasmBinary:fromBase64(payload.wasm),print:()=>{},printErr:()=>{},preRun:[m=>{m.ENV.FOLIO_ROOT='/folio';}]});for(const asset of payload.assets||[])put(asset.wasm,asset.body,asset.text!==false);engine=new module.Engine();engine.setTransparent(true);send('ready',{version:module.version?module.version():''});send('viewport-request',{});}
		else if(type==='open'){openDocument(payload.path,payload.text,payload.size);send('viewport-request',{});}
		else if(type==='draft'){applyDraft(payload.text);}
		else if(type==='zoom'){scale=Math.max(.25,Math.min(2,Number(payload.scale)||1));surface.style.transform='scale('+scale+')';drawSelection();}
		else if(type==='fullscreen'){const box=payload.rect||{width:innerWidth,height:innerHeight};scale=Math.max(.25,Math.min(4,Math.min((box.width-40)/width,(box.height-40)/height)));surface.style.transform='scale('+scale+')';surface.style.transformOrigin='top left';surface.style.left=Math.max(0,(box.width-width*scale)/2)+'px';surface.style.top=Math.max(0,(box.height-height*scale)/2)+'px';document.documentElement.style.background='#2a2a2a';document.body.style.background='#2a2a2a';drawSelection();}
		else if(type==='mode'){mode=payload.mode==='play'?'play':'edit';if(mode==='play'){drag=null;offset=[0,0,0,0];selection=null;drawSelection();send('selection',{id:null,rect:null,inspection:null});}else{if(engine&&engine.canvas)engine.canvas.focus();if(document.getElementById('canvas'))document.getElementById('canvas').focus();}}
		else if(type==='select'){selection=payload.id||null;offset=[0,0,0,0];drawSelection();let inspection=null;if(selection){inspection=JSON.parse(engine.inspect(selection,JSON.stringify(['position','left','top','width','height','margin','padding'])));}send('selection',{id:selection,rect:rectOf(selection),inspection,tree});}
		else if(type==='dispose'){frameStarted=false;if(engine)engine.close();}
		}catch(e){fail('初始化或操作失败：'+(e&&e.message||e));}
		});
		function point(event){const bounds=surface.getBoundingClientRect();return [(event.clientX-bounds.left)/scale,(event.clientY-bounds.top)/scale];}
		function point(event){const bounds=surface.getBoundingClientRect();return [(event.clientX-bounds.left)/scale,(event.clientY-bounds.top)/scale];}
		function beginDrag(next){drag=next;window.addEventListener('pointermove',onMove);window.addEventListener('pointerup',onUp);}
		function onMove(event){if(!drag||mode!=='edit')return;const [x,y]=point(event);const dx=x-drag.x,dy=y-drag.y;if(drag.kind==='move')offset=[dx,dy,0,0];else offset=[0,0,drag.handle!=='s'?dx:0,drag.handle!=='e'?dy:0];drawSelection();}
		function onUp(){const active=drag;const snapshot=offset.slice();drag=null;offset=[0,0,0,0];window.removeEventListener('pointermove',onMove);window.removeEventListener('pointerup',onUp);if(active&&(active.kind==='resize'||active.kind==='move'))sendLayout(active,snapshot);drawSelection();}
		for(const h of handles)h.addEventListener('pointerdown',event=>{if(mode!=='edit'||event.button!==0||!selection)return;event.stopPropagation();event.preventDefault();const [x,y]=point(event);beginDrag({kind:'resize',handle:h.getAttribute('data-handle'),x,y});});
		surface.addEventListener('pointerdown',event=>{const [x,y]=point(event);if(mode!=='edit'){if(engine&&engine.isOpen()){try{const ids=JSON.parse(engine.hitTest(x,y));const hit=ids.find(id=>id&&id!=='')??null;let inspection=null;if(hit){inspection=JSON.parse(engine.inspect(hit,JSON.stringify(['position','left','top','width','height','margin','padding'])));}send('selection',{id:hit,rect:rectOf(hit),inspection,tree,mode:'play'});}catch(e){}}return;}if(event.target.closest&&event.target.closest('.handle'))return;selectAt(x,y);const rect=rectOf(selection);if(!rect)return;beginDrag({kind:'move',x,y});});
		frameStarted=true;send('ping',{});send('viewport-request',{});requestAnimationFrame(tick);
		})();
		</script></body></html>`;
		}
		
		exports.FRAME_CONTRACT = Object.freeze({ source: 'vssaros-folio-frame', host: 'vssaros-folio-host' });
		})(frameModule, frameModule.exports);
		const { frameHtml, FRAME_CONTRACT } = frameModule.exports;
const AGENT_OVERLAY_CSS = `.fa-wrap{position:absolute;inset:0;pointer-events:none;z-index:40;overflow:hidden;font:11px/1.5 system-ui,sans-serif}
.fa-wrap[data-phase=idle]{opacity:0;transition:opacity .4s}.fa-wrap[data-phase=active]{opacity:1}
.fa-cursor{position:absolute;left:16px;top:40px;width:10px;height:16px;border-left:2px solid #4fc3f7;background:rgba(14,99,156,.35);transition:left .6s ease,top .6s ease}
.fa-cursor::after{content:"Agent";position:absolute;top:-16px;left:0;background:#0e639c;color:#fff;font-size:9px;padding:1px 5px;border-radius:3px;white-space:nowrap}
.fa-wrap.fa-run .fa-cursor{animation:fa-move 2.4s ease-in-out infinite}@keyframes fa-move{0%{left:16px;top:40px}35%{left:52%;top:46%}70%{left:30%;top:60%}100%{left:16px;top:40px}}
.fa-ring{position:absolute;left:52%;top:46%;width:18px;height:18px;border:2px solid #4fc3f7;border-radius:50%;opacity:0}
.fa-wrap.fa-run .fa-ring{animation:fa-ring 1s ease-out infinite}@keyframes fa-ring{0%{transform:scale(.4);opacity:.9}100%{transform:scale(3);opacity:0}}
.fa-box{position:absolute;left:calc(52% - 60px);top:calc(46% - 20px);width:120px;height:40px;border:1.5px solid #4fc3f7;box-shadow:0 0 0 1px rgba(79,195,247,.25);opacity:0}
.fa-wrap.fa-run .fa-box{animation:fa-box 2.4s ease-in-out infinite}@keyframes fa-box{0%,100%{opacity:.15}30%,70%{opacity:1}}
.fa-steps{position:absolute;right:10px;top:10px;display:flex;flex-direction:column;gap:4px}
.fa-step{background:#252526e8;border:1px solid #3c3c3c;border-radius:3px;padding:3px 8px;color:#858585;transition:all .3s}
.fa-wrap.fa-run .fa-step:nth-child(1){animation:fa-step 2.4s .1s ease-in-out infinite}
.fa-wrap.fa-run .fa-step:nth-child(2){animation:fa-step 2.4s .5s ease-in-out infinite}
.fa-wrap.fa-run .fa-step:nth-child(3){animation:fa-step 2.4s .9s ease-in-out infinite}
.fa-wrap.fa-run .fa-step:nth-child(4){animation:fa-step 2.4s 1.3s ease-in-out infinite}
.fa-wrap.fa-run .fa-step:nth-child(5){animation:fa-step 2.4s 1.7s ease-in-out infinite}
@keyframes fa-step{0%,100%{color:#858585;border-color:#3c3c3c}30%,70%{color:#fff;border-color:#4fc3f7;background:#0e639c}}
.fa-diff{position:absolute;left:10px;bottom:36px;background:#1e4620e8;color:#b5cea8;border-radius:3px;padding:4px 8px;font:10px ui-monospace,monospace;opacity:0}
.fa-wrap.fa-run .fa-diff{animation:fa-flash 1.2s ease-in-out infinite}@keyframes fa-flash{0%,100%{opacity:.4}50%{opacity:1}}
.fa-track{position:absolute;left:10px;right:10px;bottom:20px;height:4px;background:#333;border-radius:2px;overflow:hidden}
.fa-track-fill{height:100%;width:0;background:#4fc3f7}.fa-wrap.fa-run .fa-track-fill{animation:fa-track 2.4s linear infinite}@keyframes fa-track{from{width:0}to{width:100%}}
.fa-badge{position:absolute;left:10px;top:10px;background:#0e639c;color:#fff;border-radius:10px;padding:3px 9px;font-size:10px;opacity:0}
.fa-wrap.fa-run .fa-badge{animation:fa-badge 2.4s ease-in-out infinite}@keyframes fa-badge{0%,100%{opacity:.45;transform:scale(1)}50%{opacity:1;transform:scale(1.08)}}`;
const AGENT_OVERLAY_HTML = `<div class="fa-cursor"></div><div class="fa-ring"></div><div class="fa-box"></div><div class="fa-badge">Agent · mockup → apply</div><div class="fa-steps"><div class="fa-step">1 读取 RML</div><div class="fa-step">2 生成 Mockup</div><div class="fa-step">3 等待同意</div><div class="fa-step">4 写回 RML</div><div class="fa-step">5 引擎验收</div></div><div class="fa-diff">+ width: 240dp  ·  agent 写盘</div><div class="fa-track"><div class="fa-track-fill"></div></div><div class="fa-label" style="display:none"></div><div class="fa-detail" style="display:none"></div>`;
		const layoutModule = { exports: {} };
		(function (module, exports) {
		// @vssaros/dsh-folio — RML 源文本映射与最小布局写回。
		const RAW_CONTENT = new Set(['style', 'script', 'text']);
		const OPAQUE = new Set(['text', 'select', 'tabset']);
		const LAYOUT_PROPERTIES = new Set(['left', 'top', 'width', 'height']);
		const NUMBER_AND_UNIT = /^-?\d*\.?\d+(?:dp|px|%|vw|vh)$/;
		exports.parseRml = function parseRml(text) {
			const roots = []; const stack = []; let body = null; let index = 0;
			while (index < text.length) {
				const open = text.indexOf('<', index); if (open === -1) { break; }
				if (text.startsWith('<!--', open)) { const end = text.indexOf('-->', open + 4); index = end === -1 ? text.length : end + 3; continue; }
				if (text[open + 1] === '!' || text[open + 1] === '?') { const end = text.indexOf('>', open); index = end === -1 ? text.length : end + 1; continue; }
				if (text[open + 1] === '/') {
					const end = text.indexOf('>', open); const tag = text.slice(open + 2, end === -1 ? text.length : end).trim().toLowerCase();
					for (let depth = stack.length - 1; depth >= 0; depth--) {
						if (stack[depth].tag !== tag) { continue; }
						for (let closing = stack.length - 1; closing > depth; closing--) { stack[closing].closeStart = open; stack[closing].end = open; }
						stack[depth].closeStart = open; stack[depth].end = end === -1 ? text.length : end + 1; stack.length = depth; break;
					}
					index = end === -1 ? text.length : end + 1; continue;
				}
				const match = /^[A-Za-z_][\w:.-]*/.exec(text.slice(open + 1, open + 80)); if (!match) { index = open + 1; continue; }
				const element = { tag: match[0].toLowerCase(), start: open, end: text.length, openEnd: text.length, closeStart: text.length, selfClosing: false, attributes: [], children: [], parent: stack[stack.length - 1] ?? null };
				if (element.parent) { element.parent.children.push(element); } else { roots.push(element); }
				if (element.tag === 'body' && !body) { body = element; }
				let at = open + 1 + match[0].length;
				for (;;) {
					while (at < text.length && /\s/.test(text[at])) { at++; } if (at >= text.length) { break; }
					if (text[at] === '>') { at++; break; }
					if (text[at] === '/' && text[at + 1] === '>') { element.selfClosing = true; at += 2; break; }
					const name = /^[A-Za-z_:][\w:.-]*/.exec(text.slice(at, at + 80)); if (!name) { at++; continue; }
					const attribute = { name: name[0], start: at, end: at + name[0].length, value: '', valueStart: -1, valueEnd: -1 };
					at += name[0].length; while (at < text.length && /\s/.test(text[at])) { at++; }
					if (text[at] === '=') {
						at++; while (at < text.length && /\s/.test(text[at])) { at++; }
						const quote = text[at];
						if (quote === '"' || quote === "'") {
							at++; const finish = text.indexOf(quote, at); attribute.valueStart = at; attribute.valueEnd = finish === -1 ? text.length : finish; attribute.value = text.slice(attribute.valueStart, attribute.valueEnd); at = finish === -1 ? text.length : finish + 1;
						}
					}
					attribute.end = at; element.attributes.push(attribute);
				}
				element.openEnd = at; if (!element.selfClosing && !RAW_CONTENT.has(element.tag)) { stack.push(element); } index = at;
			}
			return { roots, body };
		}
		exports.attributeOf = function attributeOf(element, name) { return element.attributes.find(attribute => attribute.name.toLowerCase() === name.toLowerCase()) ?? null; }
		exports.mapTree = function mapTree(tree, body) {
			const byId = new Map(); if (!tree || !body || tree.tag !== body.tag) { return byId; }
			const walk = (node, element) => {
				byId.set(node.id, element); if (OPAQUE.has(element.tag)) { return; }
				const live = Array.isArray(node.children) ? node.children : []; let next = 0;
				for (const child of element.children) {
					if (exports.attributeOf(child, 'data-for')) { continue; }
					const candidate = live[next]; if (!candidate || candidate.tag !== child.tag) { return; } next++; walk(candidate, child);
				}
			};
			walk(tree, body); return byId;
		}
		function styleDeclarations(value) {
			const out = []; let offset = 0;
			for (const part of value.split(';')) {
				const colon = part.indexOf(':');
				if (colon >= 0 && part.slice(0, colon).trim()) {
					const body = part.slice(colon + 1); const leading = body.length - body.trimStart().length; const textValue = body.trim(); const start = offset + colon + 1 + leading;
					out.push({ name: part.slice(0, colon).trim().toLowerCase(), from: start, to: start + textValue.length });
				}
				offset += part.length + 1;
			}
			return out;
		}
		exports.setLayoutProperty = function setLayoutProperty(text, element, name, value) {
			if (!LAYOUT_PROPERTIES.has(name) || !NUMBER_AND_UNIT.test(value)) { return null; }
			const style = exports.attributeOf(element, 'style');
			if (style && style.valueStart >= 0 && style.valueEnd > style.valueStart) {
				const found = styleDeclarations(style.value).find(entry => entry.name === name);
				if (found) { return { from: style.valueStart + found.from, to: style.valueStart + found.to, text: value }; }
			}
			const insertion = element.openEnd - (element.selfClosing ? 2 : 1);
			if (!style) { return { from: insertion, to: insertion, text: ` style="${name}: ${value};"` }; }
			if (style.valueStart < 0 || style.valueEnd === style.valueStart) { return null; }
			const separator = style.value.trim() && !style.value.trimEnd().endsWith(';') ? '; ' : ' ';
			return { from: style.valueEnd, to: style.valueEnd, text: `${separator}${name}: ${value};` };
		}
		exports.applyLayoutEdits = function applyLayoutEdits(text, edits) {
			const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to); let previous = 0;
			for (const edit of sorted) {
				if (!Number.isInteger(edit.from) || !Number.isInteger(edit.to) || edit.from < 0 || edit.to > text.length || edit.from > edit.to || edit.from < previous || typeof edit.text !== 'string') { return null; }
				previous = edit.to;
			}
			let out = text; for (const edit of sorted.reverse()) { out = out.slice(0, edit.from) + edit.text + out.slice(edit.to); } return out;
		}
		exports.layoutEdit = function layoutEdit(text, tree, id, properties) {
			const document = exports.parseRml(text); const element = exports.mapTree(tree, document.body).get(id);
			if (!element || !properties || typeof properties !== 'object') { return { text, changed: false, reason: 'unmapped' }; }
			let current = text;
			for (const [name, value] of Object.entries(properties)) {
				if (!LAYOUT_PROPERTIES.has(name) || typeof value !== 'string') { return { text, changed: false, reason: 'property' }; }
				const documentNow = exports.parseRml(current); const target = documentNow.body ? exports.mapTree(tree, documentNow.body).get(id) : null;
				if (!target) { return { text, changed: false, reason: 'remap' }; }
				const edit = exports.setLayoutProperty(current, target, name, value); if (!edit) { return { text, changed: false, reason: 'target' }; }
				const next = exports.applyLayoutEdits(current, [edit]); if (next === null) { return { text, changed: false, reason: 'edits' }; } current = next;
			}
			return { text: current, changed: current !== text };
		}
		})(layoutModule, layoutModule.exports);
		const { layoutEdit } = layoutModule.exports;
		const TAB_ID = 'vssaros-folio:design';
		const ROUTE = '/x/folio';
const PROJECT_KEY = 'vssaros-folio.projectRoot';
function projectRootOf() { try { return window.localStorage.getItem(PROJECT_KEY) || ''; } catch { return ''; } }
function setProjectRoot(root) { try { if (root) { window.localStorage.setItem(PROJECT_KEY, root); } else { window.localStorage.removeItem(PROJECT_KEY); } } catch { /* 忽略隐私模式 */ } }

		function api(path, options = {}) {
			const root = projectRootOf();
			const url = root ? ROUTE + path + (path.includes('?') ? '&' : '?') + 'root=' + encodeURIComponent(root) : ROUTE + path;
			return fetch(url, options).then(async response => {
				const body = await response.json().catch(() => ({ ok: false, error: '响应不是 JSON' }));
				if (!response.ok || body.ok === false) { throw new Error(body.error || body.code || ('HTTP ' + response.status)); }
				return body;
			});
		}

		function useFolioState() {
			const [state, setState] = React.useState({
				phase: 'loading', message: '', project: null, documents: [], path: '', text: '', savedText: '',
				mtimeMs: 0, size: { width: 1280, height: 720 }, dirty: false, selection: null, tree: null,
				zoom: 1, newName: '', diagnostics: [], frameReady: false,
			});
			return [state, (patch) => setState(current => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }))];
		}

		const FOLIO_SINGLETON_KEY = Symbol.for('vssaros.folio.designerSingleton');
		function FolioDesignerHost(props) {
			const registry = globalThis[FOLIO_SINGLETON_KEY] || (globalThis[FOLIO_SINGLETON_KEY] = { owner: null, count: 0 });
			const [primary, setPrimary] = React.useState(registry.owner === null);
			React.useEffect(() => {
				registry.count += 1;
				if (registry.owner === null) { registry.owner = registry.count; setPrimary(true); }
				return () => { registry.count -= 1; if (registry.count === 0) { registry.owner = null; } };
			}, []);
			if (!primary) { return h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: '#858585', background: '#161616', font: '12px system-ui' }, 'data-vssaros-folio': 'duplicate' }, 'Folio Studio is already open in another panel.'); }
			return h(FolioDesigner, props);
		};

		function FolioDesigner(props) {
			const [state, update] = useFolioState();
			const [bootKey, setBootKey] = React.useState(0);
			const [pickerOpen, setPickerOpen] = React.useState(false);
			const [pickerProjects, setPickerProjects] = React.useState([]);
			const [pickerInput, setPickerInput] = React.useState('');
			const [pickerError, setPickerError] = React.useState('');
			const frameRef = React.useRef(null);
			const bootPayloadRef = React.useRef(null);
			const nonceRef = React.useRef('folio-' + Math.random().toString(36).slice(2));
			const stateRef = React.useRef(state);
			stateRef.current = state;
			const uiRef = React.useRef(null);
			const post = React.useCallback((type, payload = {}) => {
				const frame = frameRef.current;
				if (frame && frame.contentWindow) {
					frame.contentWindow.postMessage({ source: FRAME_CONTRACT.host, nonce: nonceRef.current, type, payload }, '*');
				}
			}, []);
			const sendViewport = React.useCallback((fullscreen = false) => {
				const frame = frameRef.current;
				const rect = frame ? frame.getBoundingClientRect() : null;
				post('viewport', { width: rect ? rect.width : window.innerWidth, height: rect ? rect.height : window.innerHeight, fullscreen });
			}, [post]);
			const openDocument = React.useCallback(async (path, text, mtimeMs, size) => {
				const current = stateRef.current;
				if (current.dirty && current.path !== path && !window.confirm('当前界面有未保存改动，切换后会丢失草稿。继续吗？')) { return; }
				let documentText = text;
				let baseline = mtimeMs;
				let dimensions = size;
				if (documentText === undefined) {
					const loaded = await api('/api/document?path=' + encodeURIComponent(path));
					documentText = loaded.text; baseline = loaded.mtimeMs; dimensions = loaded.size;
				}
				update({ path, text: documentText, savedText: documentText, mtimeMs: baseline, size: dimensions || { width: 1280, height: 720 }, dirty: false, selection: null, message: '' });
				post('open', { path, text: documentText, size: dimensions });
			}, [post]);
React.useEffect(() => {
let timer = null, last = stateRef.current.mtimeMs || 0;
const styles = document.createElement('style'); styles.textContent = AGENT_OVERLAY_CSS; document.head.appendChild(styles);
const host = document.querySelector('[data-vssaros-folio=preview]');
if (host) { const el = document.createElement('div'); el.id = 'vssaros-folio-agent-overlay'; el.className = 'fa-wrap'; el.dataset.phase = 'idle'; el.innerHTML = AGENT_OVERLAY_HTML; host.appendChild(el); }
const show = (label, detail) => { const el = document.getElementById('vssaros-folio-agent-overlay'); if (!el) return; el.dataset.phase = 'active'; el.querySelector('.fa-label').textContent = label; el.querySelector('.fa-detail').textContent = detail || ''; el.classList.remove('fa-run'); void el.offsetWidth; el.classList.add('fa-run'); clearTimeout(el._t); el._t = setTimeout(() => { el.dataset.phase = 'idle'; el.classList.remove('fa-run'); }, 3200); };
const poll = async () => { const current = stateRef.current; if (!current.path) return; try { const loaded = await api('/api/document?path=' + encodeURIComponent(current.path)); if (loaded.ok && loaded.mtimeMs && Math.abs(loaded.mtimeMs - last) > 1) { last = loaded.mtimeMs; show('Agent 修改了 RML', current.path); await openDocument(current.path); } } catch (e) {} };
timer = setInterval(poll, 1200);
return () => { clearInterval(timer); styles.remove(); const el = document.getElementById('vssaros-folio-agent-overlay'); if (el) el.remove(); };
}, [post]);


			React.useEffect(() => {
				const onClick = event => {
					const button = event.target?.closest?.('[data-vssaros-folio-property-apply]');
					if (!button) { return; }
					const key = button.getAttribute('data-vssaros-folio-property-apply');
					const field = document.querySelector('[data-vssaros-folio-property=' + key + ']');
					if (!field || !field.value) { return; }
					const current = stateRef.current;
					const result = layoutEdit(current.text, current.tree, current.selection.id, { [key]: field.value });
					update({ text: result.text, dirty: result.text !== current.savedText, message: key + ' 已写入草稿，按保存写回磁盘' });
					post('draft', { text: result.text });
				};
				document.addEventListener('click', onClick, true);
				return () => document.removeEventListener('click', onClick, true);
			}, [post, update]);

			React.useEffect(() => {
				let disposed = false;
				async function boot() {
					try {
						const project = await api('/api/project');
						if (disposed) { return; }
						if (!project.ok) { update({ phase: 'error', message: project.error }); return; }
						const [engine, assets] = await Promise.all([api('/api/engine'), api('/api/assets')]);
						if (disposed) { return; }
						update({ phase: 'renderer', project, documents: project.documents || [] });
						bootPayloadRef.current = { script: engine.script, wasm: engine.wasm, assets: assets.assets || [] };
					post('boot', bootPayloadRef.current);
					} catch (error) {
						if (!disposed) { update({ phase: 'error', message: String(error.message || error) }); }
					}
				}
				boot();
				return () => { disposed = true; post('dispose'); };
			}, [post, bootKey]);

			React.useEffect(() => {
				const onMessage = event => {
					const data = event.data;
					if (!data || data.source !== FRAME_CONTRACT.source || data.nonce !== nonceRef.current) { return; }
						const payload = data.payload || {};
					if (data.type === 'viewport-request') { sendViewport(uiRef.current.canvasFullscreen); return; }
					if (data.type === 'ping') {
					if (bootPayloadRef.current) { post('boot', bootPayloadRef.current); }
					sendViewport(uiRef.current.canvasFullscreen);
				} else if (data.type === 'ready') {
						update({ phase: 'ready', frameReady: true, message: 'Folio 渲染器 ' + (payload.version || '') + ' 已就绪' });
						const current = stateRef.current;
						post('mode', { mode: uiRef.current.mode === 'play' ? 'play' : 'edit' });
						if (current.path) { post('open', { path: current.path, text: current.text, size: current.size }); }
						else if (current.documents[0]) { void openDocument(current.documents[0]).catch(error => update({ message: String(error.message || error) })); }
					} else if (data.type === 'selection') {
						update({ selection: payload, tree: payload.tree || stateRef.current.tree });
						if (payload.id && (ui.mode === 'edit' || payload.mode === 'play')) { setUi(current => ({ ...current, rightBottom: 'Properties' })); }
					} else if (data.type === 'tree') {
						update({ tree: payload.tree, diagnostics: payload.diagnostics || [] });
					} else if (data.type === 'layout') {
						const current = stateRef.current;
						if (!current.tree || !payload.id) { return; }
						const result = layoutEdit(current.text, current.tree, payload.id, payload.properties);
				if (!result.changed) { setHint('布局属性未写入草稿：' + (result.reason || '未映射')); return; }
						update({ text: result.text, dirty: true, message: '布局已写入草稿，按保存写回磁盘' });
						post('draft', { text: result.text });
					} else if (data.type === 'error') {
						update({ message: String(payload.message || '预览失败'), phase: 'ready' });
					}
				};
				window.addEventListener('message', onMessage);
				return () => window.removeEventListener('message', onMessage);
			}, [openDocument, post]);

			const createDocument = async () => {
				try {
					const created = await api('/api/document', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: state.newName || 'untitled' }) });
					const project = await api('/api/project');
					update({ documents: project.documents || [], newName: '' });
					await openDocument(created.path, created.text, created.mtimeMs, created.size);
				} catch (error) { update({ message: String(error.message || error) }); }
			};
			const saveDocument = async () => {
				const current = stateRef.current;
				if (!current.path) { return; }
				try {
					const saved = await api('/api/document?path=' + encodeURIComponent(current.path) + '&expectedMtimeMs=' + encodeURIComponent(current.mtimeMs), {
						method: 'PUT', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: current.text,
					});
					update({ savedText: current.text, dirty: false, mtimeMs: saved.mtimeMs, message: '已保存到 ' + current.path });
				} catch (error) { update({ message: String(error.message || error) }); }
			};
			const setText = text => update({ text, dirty: text !== stateRef.current.savedText, message: '' });
			const setZoom = zoom => { update({ zoom }); post('zoom', { scale: zoom }); };
		const C = { window: '#161616', panel: '#1e1e1e', raised: '#272727', hover: '#2e2e2e', selected: '#363b41', canvas: '#2a2a2a', line: '#323232', text: '#d2d2d2', dim: '#858585', faint: '#5e5e5e', accent: '#7d9bb8', warning: '#c2b577', error: '#c77878', mono: "'Roboto Mono', Consolas, Menlo, monospace" };
		const S = {
			root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: C.window, color: C.text, font: '12px/1.45 Inter, system-ui, sans-serif', userSelect: 'none' },
			topbar: { display: 'flex', alignItems: 'center', gap: '8px', height: '38px', padding: '0 10px', background: C.window, borderBottom: '1px solid ' + C.line, flex: 'none' },
			brand: { fontWeight: 650, letterSpacing: '.01em', marginRight: '6px' },
			button: { font: 'inherit', color: C.text, background: C.raised, border: '1px solid ' + C.line, borderRadius: '4px', height: '24px', padding: '0 9px', cursor: 'pointer', whiteSpace: 'nowrap' },
			input: { font: 'inherit', color: C.text, background: C.raised, border: '1px solid ' + C.line, borderRadius: '4px', height: '24px', padding: '0 7px' },
			select: { font: 'inherit', color: C.text, background: C.raised, border: '1px solid ' + C.line, borderRadius: '4px', height: '24px', padding: '0 4px', minWidth: '130px' },
			segmented: { display: 'flex', border: '1px solid ' + C.line, borderRadius: '4px', overflow: 'hidden', flex: 'none' },
			segmentedButton: active => ({ font: 'inherit', color: active ? '#ececec' : C.dim, background: active ? C.selected : C.raised, border: 0, height: '22px', padding: '0 11px', cursor: 'pointer' }),
			status: { color: C.dim, marginLeft: '6px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
			spacer: { flex: 1 },
			version: { color: C.faint, fontFamily: C.mono, fontSize: '11px', background: 'none', border: 0, padding: '2px 4px', cursor: 'pointer' },
			workspace: { position: 'relative', flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' },
			left: { width: '210px', flex: 'none', background: C.panel, borderRight: '1px solid ' + C.line, display: 'flex', flexDirection: 'column', minHeight: 0 },
			right: { width: '270px', flex: 'none', background: C.panel, borderLeft: '1px solid ' + C.line, display: 'flex', flexDirection: 'column', minHeight: 0 },
			center: { flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 },
			group: { display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden', background: C.panel },
			groupFill: { flex: 1 },
			groupBottom: { flex: '0 0 31%', minHeight: '140px', borderTop: '1px solid ' + C.line },
			tabs: { display: 'flex', alignItems: 'stretch', height: '28px', flex: 'none', background: C.window, borderBottom: '1px solid ' + C.line, overflowX: 'auto', overflowY: 'hidden' },
			tab: active => ({ font: 'inherit', color: active ? '#e2e2e2' : C.dim, background: active ? C.panel : 'transparent', border: 0, borderRight: '1px solid ' + C.line, padding: '0 12px', cursor: 'pointer', whiteSpace: 'nowrap' }),
			panel: { flex: 1, minHeight: 0, overflow: 'auto', padding: '8px', background: C.panel, color: C.text },
			panelTitle: { fontSize: '10.5px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.08em', color: C.dim, margin: '2px 0 6px' },
			row: { display: 'flex', alignItems: 'center', gap: '5px', height: '22px', padding: '0 8px', whiteSpace: 'nowrap', overflow: 'hidden', cursor: 'default' },
			rowSelected: { background: C.selected, color: '#f0f0f0' },
			treeName: { color: '#a8b8c8' },
			treeId: { color: '#b8a8c8' },
			treeText: { color: C.dim, marginLeft: '6px' },
			canvas: { flex: 1, minHeight: 0, overflow: 'auto', background: C.canvas, position: 'relative' },
			frame: () => ({ border: 0, width: ui.canvasFullscreen ? '100vw' : state.size.width + 20, height: ui.canvasFullscreen ? 'calc(100vh - 38px)' : state.size.height + 20, display: 'block', background: C.canvas }),
			code: { width: '100%', height: '100%', minHeight: 0, resize: 'none', padding: '8px', background: C.panel, color: C.text, border: 0, fontFamily: C.mono, fontSize: '12px', lineHeight: 1.45, outline: 'none', userSelect: 'text' },
			propertyRow: { display: 'flex', alignItems: 'center', height: '24px', gap: '6px', borderBottom: '1px solid ' + C.line },
			propertyName: { width: '96px', color: C.dim, flex: 'none', overflow: 'hidden', textOverflow: 'ellipsis' },
			propertyValue: { flex: 1, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: C.mono },
			problem: { display: 'flex', gap: '8px', padding: '4px 2px', borderBottom: '1px solid ' + C.line, color: C.text },
			hintbar: { display: 'flex', alignItems: 'center', gap: '12px', height: '22px', padding: '0 8px', borderTop: '1px solid ' + C.line, color: C.dim, fontSize: '12px', flex: 'none' },
			hint: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
			link: { font: 'inherit', color: C.text, background: 'none', border: 0, padding: 0, cursor: 'pointer' },
		};
			const openPicker = async () => {
				setPickerError(''); setPickerInput(projectRootOf()); setPickerOpen(true);
				try { const list = await api('/api/projects'); setPickerProjects(list.projects || []); } catch (error) { setPickerError(String(error.message || error)); }
			};
			const chooseRoot = async root => {
				const value = String(root || '').trim(); if (!value) { setPickerError('请填写项目根目录'); return; }
				try {
					const checked = await api('/api/project?root=' + encodeURIComponent(value));
					if (!checked.ok) { setPickerError(checked.error || '该目录不是有效的 Folio 项目'); return; }
					setProjectRoot(value); setPickerOpen(false); setPickerError('');
					update({ path: '', text: '', savedText: '', dirty: false, selection: null, tree: null, phase: 'loading', message: '正在打开 ' + value });
					post('dispose'); setBootKey(current => current + 1);
				} catch (error) { setPickerError(String(error.message || error)); }
			};
			const pickerLayer = pickerOpen ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 10000, background: '#000a', display: 'flex', alignItems: 'center', justifyContent: 'center' }, 'data-vssaros-folio': 'project-picker' },
				h('div', { style: { width: '520px', maxWidth: '92vw', maxHeight: '80vh', overflow: 'auto', background: C.window, border: '1px solid ' + C.line, borderRadius: '8px', padding: '16px', color: C.text } },
					h('div', { style: { display: 'flex', alignItems: 'center', marginBottom: '10px' } }, h('b', { style: { fontSize: '14px' } }, 'Open Folio project'), h('span', { style: S.spacer }), h('button', { style: S.button, onClick: () => setPickerOpen(false) }, '✕')),
					h('div', { style: { color: C.dim, fontSize: '11px', marginBottom: '10px' } }, '选择已发现的 Folio 项目，或手动输入包含 UI/ 与 Plugins/Folio 的项目根目录。'),
					pickerProjects.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '12px' } }, pickerProjects.map((item, index) => h('button', { key: index, style: { ...S.button, height: 'auto', padding: '7px 9px', textAlign: 'left', whiteSpace: 'normal', wordBreak: 'break-all', opacity: item.ok ? 1 : .55 }, disabled: !item.ok, title: item.error || item.root, onClick: () => chooseRoot(item.root) }, item.root + (item.ok ? '' : '（无效：' + (item.error || '') + '）')))) : h('div', { style: { color: C.dim, fontSize: '11px', marginBottom: '12px' } }, '正在查找项目…'),
					h('div', { style: { display: 'flex', gap: '6px' } }, h('input', { style: { ...S.input, flex: 1 }, value: pickerInput, placeholder: 'F:/path/to/project', onChange: event => setPickerInput(event.target.value) }), h('button', { style: S.button, onClick: () => chooseRoot(pickerInput) }, 'Open')),
					pickerError ? h('div', { style: { color: C.warning, fontSize: '11px', marginTop: '10px' } }, pickerError) : null
				)
			) : null;
		const TABS = { left: ['Files', 'Library'], center: ['Canvas', 'Docs'], bottom: ['Code', 'Problems', 'Activity', 'Screen Reader', 'Terminal'], rightTop: ['Outline'], rightBottom: ['Properties', 'Data'] };
		const [ui, setUi] = React.useState({ left: 'Files', center: 'Canvas', bottom: 'Code', rightTop: 'Outline', rightBottom: 'Properties', mode: 'edit', canvasFullscreen: false });
		uiRef.current = ui;
		const [hint, setHint] = React.useState('');
		const [messagesOpen, setMessagesOpen] = React.useState(false);
		const [messages, setMessages] = React.useState([]);
		React.useEffect(() => { if (state.message) { setMessages(list => [...list.slice(-19), state.message]); } }, [state.message]);
		React.useEffect(() => {
			post('mode', { mode: ui.mode === 'play' ? 'play' : 'edit' });
			const timer = window.setTimeout(() => sendViewport(ui.canvasFullscreen), ui.canvasFullscreen ? 600 : 0);
			return () => window.clearTimeout(timer);

		}, [ui.canvasFullscreen, ui.mode, state.size.width, state.size.height, post]);
		React.useEffect(() => {
			const frame = frameRef.current;
			if (!frame || typeof ResizeObserver === 'undefined') { return; }
			const observer = new ResizeObserver(() => sendViewport(ui.canvasFullscreen));
			observer.observe(frame);
			return () => observer.disconnect();
		}, [sendViewport, ui.canvasFullscreen]);

		const basename = value => String(value || '').split(/[\\/]/).pop();
		const tabBar = (key, names) => h('div', { style: S.tabs, 'data-vssaros-folio-tabs': key }, names.map(name => h('button', { key: name, style: S.tab(ui[key] === name), title: 'Show ' + name + ' panel', onClick: () => setUi(current => ({ ...current, [key]: name })), 'data-vssaros-folio-tab': name }, name)));
		const title = text => h('div', { style: S.panelTitle }, text);
		const frameDoc = frameHtml().replace("window.__VSSAROS_FOLIO_NONCE__ = window.__VSSAROS_FOLIO_NONCE__ || ''", 'window.__VSSAROS_FOLIO_NONCE__ = ' + JSON.stringify(nonceRef.current) + ';');
		const nodeRows = (node, depth = 0, path = '') => {
			if (!node) { return []; }
			const id = path || node.id || '';
			const classes = String(node.attributes?.class || '').split(/\s+/).filter(Boolean);
			const out = [h('div', { key: id || 'root', title: id || 'body', style: { ...S.row, ...(state.selection?.id === id ? S.rowSelected : {}), paddingLeft: 6 + depth * 12 }, onClick: () => post('select', { id }) },
				h('span', { style: S.treeName }, id === '' ? 'body' : (node.tag || 'div')),
				node.attributes?.id ? h('span', { style: S.treeId }, '#' + node.attributes.id) : null,
				classes.slice(0, 2).map(name => h('span', { key: name, style: { color: '#a8b8a8' } }, '.' + name)),
				node.text?.trim() ? h('span', { style: S.treeText }, node.text.trim().slice(0, 30)) : null)];
			for (const [index, child] of (node.children || []).entries()) { out.push(...nodeRows(child, depth + 1, id === '' ? String(index) : id + '/' + index)); }
			return out;
		};
		const propertiesBody = () => {
			const selection = state.selection || {};
			const computed = selection.inspection?.computed || {};
			const rect = selection.rect || [];
			const editable = ui.mode === 'edit' && !!selection.id && !!state.tree;
			const fields = ['left', 'top', 'width', 'height'];
			const readonly = ['display', 'position', 'font-size', 'color'];
			const commit = (key, value) => {
				const current = stateRef.current;
				if (!current.selection?.id || !current.tree) { return; }
				const result = layoutEdit(current.text, current.tree, current.selection.id, { [key]: value });
				if (!result.changed) { setHint('布局属性未写入草稿：' + (result.reason || '未映射')); return; }
				update({ text: result.text, dirty: result.text !== current.savedText, message: key + ' 已写入草稿，按保存写回磁盘' });
				post('draft', { text: result.text });
			};
			const rows = [];
			if (!selection.id) { rows.push(h('div', { key: 'empty', style: { color: C.dim, padding: '8px' } }, 'Select an element on the canvas or in Outline.')); }
			else {
				rows.push(h('div', { key: 'selected', style: S.propertyRow }, h('span', { style: S.propertyName }, 'element'), h('span', { style: S.propertyValue }, selection.inspection?.tag || selection.id)));
				for (const key of fields) {
					rows.push(h('div', { key, style: S.propertyRow }, h('span', { style: S.propertyName }, key),
						h('input', { key: key + ':' + (computed[key] || ''), style: { ...S.input, flex: 1, minWidth: 0, height: '20px', background: editable ? C.raised : 'transparent', border: editable ? '1px solid ' + C.line : 0, fontFamily: C.mono },
						disabled: !editable, defaultValue: computed[key] === '-' ? '' : (computed[key] || ''), placeholder: '-', 'data-vssaros-folio-property': key,
						onKeyDown: event => { if (event.key === 'Enter') { event.target.blur(); event.preventDefault(); } },
						onBlur: event => { if (event.target.value && event.target.value !== (computed[key] || '')) { commit(key, event.target.value); } } })), h('button', { key: key + ':apply', style: { ...S.button, height: '20px', padding: '0 6px' }, 'data-vssaros-folio-property-apply': key, onClick: () => { const field = document.querySelector('[data-vssaros-folio-property=' + key + ']'); if (field && field.value) { commit(key, field.value); } } }, '✓'));
				}
				for (const key of readonly) { rows.push(h('div', { key, style: S.propertyRow }, h('span', { style: S.propertyName }, key), h('span', { style: S.propertyValue }, String(computed[key] || '-')))); }
				rows.push(h('div', { key: 'rect', style: S.propertyRow }, h('span', { style: S.propertyName }, 'rect'), h('span', { style: S.propertyValue }, rect.length ? rect.map(value => Math.round(value)).join(', ') : '-')));
			}
			return h('div', { style: { ...S.panel, padding: '4px 8px' }, 'data-vssaros-folio': 'inspector' }, rows);
		};

		const body = name => {
			if (name === 'Files') { return h('div', { style: S.panel, 'data-vssaros-folio': 'files' }, title('UI / screens'), state.documents.map(path => h('div', { key: path, title: path, style: { ...S.row, ...(state.path === path ? S.rowSelected : {}) }, onClick: () => void openDocument(path).catch(error => update({ message: String(error.message || error) })), 'data-vssaros-folio-file': path }, '▸ ', basename(path), state.dirty && state.path === path ? h('span', { style: { color: C.accent } }, '●') : null)), h('div', { style: { ...S.row, marginTop: '8px', color: C.dim } }, 'New document:'), h('input', { style: S.input, value: state.newName, placeholder: 'name.rml', onChange: event => update({ newName: event.target.value }) }), h('button', { style: { ...S.button, marginTop: '6px' }, onClick: createDocument, 'data-vssaros-folio': 'create' }, 'New Document…')); }
			if (name === 'Library') { return h('div', { style: S.panel }, title('Recipes'), h('div', { style: S.row }, '▸ Default screen'), h('div', { style: S.row }, '▸ HUD'), title('Engine'), h('div', { style: S.row }, 'Folio Studio WASM')); }
			if (name === 'Outline') { return h('div', { style: { ...S.panel, padding: '4px 0' }, 'data-vssaros-folio': 'outline' }, state.tree ? nodeRows(state.tree) : h('div', { style: { color: C.dim, padding: '10px' } }, 'No document.')); }
			if (name === 'Properties') { return propertiesBody(); }

			if (name === 'Problems') { return h('div', { style: S.panel }, state.diagnostics?.length ? state.diagnostics.slice(0, 12).map((entry, index) => h('div', { key: index, style: S.problem, title: entry.message }, h('span', { style: { color: entry.severity === 'error' ? C.error : C.warning } }, entry.severity || 'note'), h('span', null, entry.message), h('span', { style: { color: C.dim, fontFamily: C.mono } }, entry.code))) : h('div', { style: { color: C.dim, padding: '10px' } }, 'No problems.')); }
			if (name === 'Activity') { return h('div', { style: S.panel }, title('Activity'), h('div', { style: S.row }, state.frameReady ? 'Idle — renderer ready' : 'Waiting for renderer'), h('div', { style: S.row }, 'Documents: ' + state.documents.length)); }
			if (name === 'Screen Reader') { return h('div', { style: S.panel }, title('Screen Reader'), h('div', { style: { color: C.dim } }, state.path ? basename(state.path) : 'No document open.')); }
			if (name === 'Terminal') { return h('div', { style: { ...S.panel, fontFamily: C.mono, color: C.dim, userSelect: 'text' } }, 'Folio Studio — offline renderer', '\n', state.message || 'No active build.'); }
			if (name === 'Docs') { return h('div', { style: { ...S.panel, color: C.dim, lineHeight: 1.7, userSelect: 'text' } }, title('Folio Studio'), 'Edit selects and edits elements. Play interacts with the document. Drag elements or their bottom-right handle to write layout properties back to the RML draft.'); }
			if (name === 'Data') { return h('div', { style: S.panel }, title('Data'), h('div', { style: { color: C.dim } }, 'No data model open.')); }
			return h('div', { style: S.panel }, 'No panel.');
		};
		const codePanel = h('textarea', { style: S.code, value: state.text, spellCheck: false, 'data-vssaros-folio': 'source', onChange: event => { setText(event.target.value); post('draft', { text: event.target.value }); }, 'aria-label': 'RML 源码' });
		const canvasInner = h('div', { style: ui.canvasFullscreen ? { flex: 1, minHeight: 0, overflow: 'auto', background: C.window, position: 'relative' } : { position: 'relative' } }, h('iframe', { ref: frameRef, style: S.frame(), title: 'Folio 离线渲染器', sandbox: 'allow-scripts', srcDoc: frameDoc, 'data-vssaros-folio': 'frame' }));
		const canvasPanel = h('div', { style: ui.canvasFullscreen ? { position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', flexDirection: 'column', background: C.window, color: C.text } : S.canvas, 'data-vssaros-folio': 'preview', onMouseOver: event => setHint(event.target?.closest?.('[title]')?.getAttribute('title') || '') },
			ui.canvasFullscreen ? h('div', { style: { ...S.topbar, flex: 'none' }, 'data-vssaros-folio': 'canvas-toolbar' }, h('span', { style: S.brand }, 'Folio Studio · Canvas'), h('div', { style: S.segmented }, h('button', { style: S.segmentedButton(ui.mode === 'edit'), onClick: () => { setUi(current => ({ ...current, mode: 'edit' })); post('mode', { mode: 'edit' }); }, title: 'Select and edit elements' }, 'Edit'), h('button', { style: S.segmentedButton(ui.mode === 'play'), onClick: () => { setUi(current => ({ ...current, mode: 'play' })); post('mode', { mode: 'play' }); }, title: 'Interact with the document as a player would' }, 'Play')), h('span', { style: S.spacer }), h('button', { style: S.button, onClick: () => setUi(current => ({ ...current, canvasFullscreen: false })), title: 'Exit canvas fullscreen', 'data-vssaros-folio': 'exit-fullscreen' }, '⤡ Exit Fullscreen')) : null,
			canvasInner);
		return h('div', { style: S.root, className: 'studio', 'data-vssaros-folio': 'designer' }, pickerLayer,
			h('header', { style: S.topbar, 'data-vssaros-folio': 'topbar' },
				h('span', { style: S.brand }, 'Folio Studio'),
				h('button', { style: S.button, title: state.project?.root || 'Open a project folder', onClick: openPicker, 'data-vssaros-folio': 'project' }, state.project ? basename(state.project.root) : 'Open project…'),
				h('button', { style: S.button, title: 'Save (Ctrl+S)', disabled: !state.dirty || !state.path, onClick: saveDocument, 'data-vssaros-folio': 'save' }, state.dirty ? 'Save 1' : 'Saved'),
				state.dirty ? h('button', { style: S.button, title: 'Revert unsaved changes', onClick: () => { setText(state.savedText); post('draft', { text: state.savedText }); } }, 'Revert') : null,
				h('div', { style: S.segmented, role: 'group', 'aria-label': 'Canvas mode' }, h('button', { style: S.segmentedButton(ui.mode === 'edit'), onClick: () => { setUi(current => ({ ...current, mode: 'edit' })); post('mode', { mode: 'edit' }); }, title: 'Select and edit elements', 'data-vssaros-folio': 'mode-edit' }, 'Edit'), h('button', { style: S.segmentedButton(ui.mode === 'play'), onClick: () => { setUi(current => ({ ...current, mode: 'play' })); post('mode', { mode: 'play' }); }, title: 'Interact with the document as a player would', 'data-vssaros-folio': 'mode-play' }, 'Play')),
				h('span', { style: S.status, title: state.message || 'Status', 'data-vssaros-folio': 'status' }, state.message || (state.phase === 'loading' ? 'Discovering Folio project…' : state.phase === 'renderer' ? 'Starting Folio Studio renderer…' : '')),
				h('span', { style: S.spacer }), h('button', { style: S.button, title: 'Show the canvas fullscreen', onClick: () => setUi(current => ({ ...current, canvasFullscreen: true })), 'data-vssaros-folio': 'fullscreen' }, '⛶ Fullscreen'), h('button', { style: S.version, title: 'Folio Studio 2.1.0 layout', onClick: () => update({ message: 'Folio Studio 2.1.0 layout' }) }, 'v2.1.0')),
			h('div', { style: S.workspace, 'data-vssaros-folio': 'workspace' },
				h('div', { style: S.left }, tabBar('left', TABS.left), body(ui.left)),
				h('div', { style: S.center }, h('div', { style: { ...S.group, ...S.groupFill } }, tabBar('center', TABS.center), ui.center === 'Canvas' ? canvasPanel : body(ui.center)), h('div', { style: { ...S.group, ...S.groupBottom } }, tabBar('bottom', TABS.bottom), ui.bottom === 'Code' ? codePanel : body(ui.bottom))),
				h('div', { style: S.right }, h('div', { style: { ...S.group, flex: '0 0 46%' } }, tabBar('rightTop', TABS.rightTop), body(ui.rightTop)), h('div', { style: { ...S.group, flex: 1, borderTop: '1px solid ' + C.line } }, tabBar('rightBottom', TABS.rightBottom), body(ui.rightBottom)))),
			h('footer', { style: S.hintbar, 'data-vssaros-folio': 'hintbar' }, h('span', { style: S.hint, 'data-vssaros-folio': 'hint' }, hint || 'Click preview elements to inspect; drag to adjust layout; use Save to write the RML draft.'), h('button', { style: S.link, title: 'Every status message this session', onClick: () => setMessagesOpen(value => !value) }, 'Messages' + (messages.length ? ' (' + messages.length + ')' : '')),
				messagesOpen ? h('div', { style: { position: 'absolute', right: '8px', bottom: '26px', width: '360px', maxHeight: '220px', overflow: 'auto', background: C.raised, border: '1px solid ' + C.line, padding: '8px', zIndex: 30, whiteSpace: 'pre-wrap', userSelect: 'text' } }, messages.join('\n') || 'No messages.') : null),
		);
	};
		function activate(ctx) {
			const install = sidebar => {
				if (!sidebar || typeof sidebar.registerTab !== 'function') { return () => {}; }
				try {
					return sidebar.registerTab({
						id: TAB_ID, title: 'Folio', description: '不启动 UE 创建、编辑并调整 Folio 界面', order: 85, single: true,
						component: FolioDesignerHost,
					});
				} catch (error) { console.warn('[vssaros-folio] 右栏注册失败：' + String(error && error.message || error)); return () => {}; }
			};
			try {
				const existing = ctx.get?.('betterSidebar');
				if (existing) { return install(existing); }
			} catch { /* Proxy 假 ctx 的缺省行为 */ }
			if (typeof ctx.inject === 'function') { ctx.inject(['betterSidebar'], scoped => install(scoped.betterSidebar)); }
			return () => {};
		}

		exports.apply = activate;
		exports.inject = [];
		exports.name = 'vssaros-folio';
		return module.exports;
	},
});