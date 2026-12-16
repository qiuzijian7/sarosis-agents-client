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
		const C = { window: '#161616', panel: '#1e1e1e', raised: '#272727', hover: '#2e2e2e', selected: '#363b41', canvas: '#2a2a2a', line: '#323232', text: '#d2d2d2', dim: '#858585', faint: '#5e5e5e', accent: '#7d9bb8', warning: '#c2b577' };

		function api(path, options = {}) {
			return fetch(ROUTE + path, options).then(async response => {
				const body = await response.json().catch(() => ({ ok: false, error: '响应不是 JSON' }));
				if (!response.ok || body.ok === false) { throw new Error(body.error || body.code || ('HTTP ' + response.status)); }
				return body;
			});
		}

		function FolioDesignerHost(props) {
			return h(FolioDesigner, props);
		};

		function FolioDesigner() {
			const [state, setState] = React.useState({
				phase: 'loading', message: '', documents: [], path: '', text: '', savedText: '',
				mtimeMs: 0, size: { width: 1280, height: 720 }, dirty: false, tree: null, frameReady: false,
			});
			const update = React.useCallback(patch => setState(current => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) })), []);
			const [mode, setMode] = React.useState('edit');
			const [launching, setLaunching] = React.useState(false);
			const frameRef = React.useRef(null);
			const bootPayloadRef = React.useRef(null);
			const nonceRef = React.useRef('folio-' + Math.random().toString(36).slice(2));
			const stateRef = React.useRef(state);
			stateRef.current = state;
			const modeRef = React.useRef(mode);
			modeRef.current = mode;
			const post = React.useCallback((type, payload = {}) => {
				const frame = frameRef.current;
				if (frame && frame.contentWindow) {
					frame.contentWindow.postMessage({ source: FRAME_CONTRACT.host, nonce: nonceRef.current, type, payload }, '*');
				}
			}, []);
			const sendViewport = React.useCallback(() => {
				const frame = frameRef.current;
				const rect = frame ? frame.getBoundingClientRect() : null;
				post('viewport', { width: rect ? rect.width : window.innerWidth, height: rect ? rect.height : window.innerHeight, fullscreen: true });
			}, [post]);
			const refreshRecent = React.useCallback(async () => {
				try { const list = await api('/api/recent'); update({ documents: list.documents || [] }); }
				catch (error) { update({ message: String(error.message || error) }); }
			}, []);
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
				update({ path, text: documentText, savedText: documentText, mtimeMs: baseline, size: dimensions || { width: 1280, height: 720 }, dirty: false, message: '' });
				post('open', { path, text: documentText, size: dimensions });
			}, [post]);

			React.useEffect(() => {
				let disposed = false;
				async function boot() {
					try {
						const project = await api('/api/project');
						if (disposed) { return; }
						if (!project.ok) { update({ phase: 'error', message: project.error }); return; }
						const [engine, assets] = await Promise.all([api('/api/engine'), api('/api/assets')]);
						if (disposed) { return; }
						update({ phase: 'renderer', documents: project.recent?.length ? project.recent : (project.documents || []).map(path => ({ path })) });
						bootPayloadRef.current = { script: engine.script, wasm: engine.wasm, assets: assets.assets || [] };
						post('boot', bootPayloadRef.current);
					} catch (error) {
						if (!disposed) { update({ phase: 'error', message: String(error.message || error) }); }
					}
				}
				boot();
				return () => { disposed = true; post('dispose'); };
			}, [post]);

			React.useEffect(() => {
				const onMessage = event => {
					const data = event.data;
					if (!data || data.source !== FRAME_CONTRACT.source || data.nonce !== nonceRef.current) { return; }
					const payload = data.payload || {};
					if (data.type === 'viewport-request') { sendViewport(); return; }
					if (data.type === 'ping') {
						if (bootPayloadRef.current) { post('boot', bootPayloadRef.current); }
						sendViewport();
					} else if (data.type === 'ready') {
						update({ phase: 'ready', frameReady: true });
						post('mode', { mode: modeRef.current });
						const current = stateRef.current;
						if (current.path) { post('open', { path: current.path, text: current.text, size: current.size }); }
						else if (current.documents[0]) { void openDocument(current.documents[0].path || current.documents[0]).catch(error => update({ message: String(error.message || error) })); }
					} else if (data.type === 'tree') {
						update({ tree: payload.tree });
					} else if (data.type === 'layout') {
						const current = stateRef.current;
						if (!current.tree || !payload.id || modeRef.current !== 'edit') { return; }
						const result = layoutEdit(current.text, current.tree, payload.id, payload.properties);
						if (!result.changed) { return; }
						update({ text: result.text, dirty: true });
						post('draft', { text: result.text });
					} else if (data.type === 'error') {
						update({ message: String(payload.message || '预览失败'), phase: 'ready' });
					}
				};
				window.addEventListener('message', onMessage);
				return () => window.removeEventListener('message', onMessage);
			}, [openDocument, post, sendViewport]);

			React.useEffect(() => { post('mode', { mode }); }, [mode, post]);
			React.useEffect(() => {
				const frame = frameRef.current;
				if (!frame || typeof ResizeObserver === 'undefined') { return; }
				const observer = new ResizeObserver(() => sendViewport());
				observer.observe(frame);
				return () => observer.disconnect();
			}, [sendViewport]);
			const S = {
				root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: C.window, color: C.text, font: '12px/1.45 Inter, system-ui, sans-serif', userSelect: 'none' },
				topbar: { display: 'flex', alignItems: 'center', gap: '8px', height: '38px', padding: '0 10px', background: C.window, borderBottom: '1px solid ' + C.line, flex: 'none' },
				label: { color: C.dim, fontSize: '11px', whiteSpace: 'nowrap' },
				button: { font: 'inherit', color: C.text, background: C.raised, border: '1px solid ' + C.line, borderRadius: '4px', height: '24px', padding: '0 9px', cursor: 'pointer', whiteSpace: 'nowrap' },
				select: { font: 'inherit', color: C.text, background: C.raised, border: '1px solid ' + C.line, borderRadius: '4px', height: '24px', padding: '0 4px', minWidth: '150px', maxWidth: '260px' },
				segmented: { display: 'flex', border: '1px solid ' + C.line, borderRadius: '4px', overflow: 'hidden', flex: 'none' },
				segmentedButton: active => ({ font: 'inherit', color: active ? '#ececec' : C.dim, background: active ? C.selected : C.raised, border: 0, height: '22px', padding: '0 11px', cursor: 'pointer' }),
				canvas: { flex: 1, minHeight: 0, overflow: 'auto', background: C.canvas, position: 'relative' },
				frame: { border: 0, width: '100%', height: '100%', display: 'block', background: C.canvas },
				status: { color: C.warning, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
				spacer: { flex: 1 },
			};
			const launchStudio = async () => {
				if (launching) { return; }
				setLaunching(true);
				try {
					const result = await api('/api/launch-studio', { method: 'POST' });
					update({ message: result.launched === false ? (result.reason || 'Folio Studio 已启动') : 'Folio Studio 已启动' });
				} catch (error) { update({ message: String(error.message || error) }); }
				finally { setLaunching(false); }
			};
			const basename = value => String(value || '').split(/[\\/]/).pop();
			const frameDoc = frameHtml().replace("window.__VSSAROS_FOLIO_NONCE__ = window.__VSSAROS_FOLIO_NONCE__ || ''", 'window.__VSSAROS_FOLIO_NONCE__ = ' + JSON.stringify(nonceRef.current) + ';');
			return h('div', { style: S.root, className: 'studio', 'data-vssaros-folio': 'designer' },
				h('header', { style: S.topbar, 'data-vssaros-folio': 'topbar' },
					h('span', { style: S.label }, '最新修改'),
					h('select', { style: S.select, value: state.path, title: '切换最近修改的 RML 文件', 'data-vssaros-folio': 'recent', onFocus: () => void refreshRecent(), onChange: event => { const path = event.target.value; if (path) { void openDocument(path).catch(error => update({ message: String(error.message || error) })); } } },
						state.documents.length ? state.documents.map(item => h('option', { key: item.path || item, value: item.path || item }, basename(item.path || item))) : h('option', { value: '' }, state.phase === 'loading' ? '正在发现 RML…' : '暂无 RML')),
					h('div', { style: S.segmented, role: 'group', 'aria-label': 'Canvas mode' }, h('button', { style: S.segmentedButton(mode === 'edit'), onClick: () => setMode('edit'), title: 'Select and edit elements', 'data-vssaros-folio': 'mode-edit' }, 'Edit'), h('button', { style: S.segmentedButton(mode === 'play'), onClick: () => setMode('play'), title: 'Interact with the document as a player would', 'data-vssaros-folio': 'mode-play' }, 'Play')),
					h('span', { style: S.status, title: state.message || 'Status', 'data-vssaros-folio': 'status' }, ''),
					h('span', { style: S.spacer }),
					h('button', { style: S.button, disabled: launching, onClick: launchStudio, title: '启动已安装的 Folio Studio.exe', 'data-vssaros-folio': 'launch-studio' }, launching ? '正在开启…' : '开启 Folio Studio')),
				h('div', { style: S.canvas, 'data-vssaros-folio': 'preview' },
					h('iframe', { ref: frameRef, style: S.frame, title: 'Folio 离线渲染器', sandbox: 'allow-scripts', srcDoc: frameDoc, 'data-vssaros-folio': 'frame' })),
				state.message ? h('div', { style: { ...S.status, height: '22px', padding: '0 10px', flex: 'none', borderTop: '1px solid ' + C.line }, role: 'status', 'data-vssaros-folio': 'message' }, state.message) : null);
		};
		function activate(ctx) {
			const install = sidebar => {
				if (!sidebar || typeof sidebar.registerTab !== 'function') { return () => {}; }
				try {
					return sidebar.registerTab({
						id: TAB_ID, title: 'Folio', description: 'agent 编辑器的 RML 可视化预览', order: 85,
						createTab: () => {
							const instanceId = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') ? globalThis.crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
							return { tab: { id: TAB_ID + ':' + instanceId, type: TAB_ID, title: 'Folio', meta: { instanceId } } };
						},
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
