// 独立 iframe 内的 Folio WASM 渲染器封装。
export function frameHtml() {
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
export const FRAME_CONTRACT = Object.freeze({ source: 'vssaros-folio-frame', host: 'vssaros-folio-host' });