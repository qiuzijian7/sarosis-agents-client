// 独立 iframe 内的 Folio WASM 渲染器封装。
export function frameHtml() {
	return `<!doctype html><html><head><meta charset=\"utf-8\"><style>
html,body{margin:0;padding:0;background:#1b1b1b;color:#d8d8d8;font:12px system-ui,sans-serif;overflow:hidden}
#surface{position:relative;transform-origin:top left}
#canvas{display:block;background:repeating-conic-gradient(#252525 0% 25%,#2d2d2d 0% 50%) 0 0/16px 16px}
#outline,#handle{position:absolute;pointer-events:none;display:none}
#outline{border:1.5px solid #4fc3f7;box-shadow:0 0 0 1px #102a38 inset}
#handle{width:9px;height:9px;background:#4fc3f7;border:1px solid #fff}
#status{position:absolute;left:8px;top:8px;padding:4px 8px;background:#252526e8;border-radius:4px;max-width:90%;display:none;white-space:pre-wrap}
</style></head><body><div id=\"surface\"><div id=\"outline\"></div><div id=\"handle\"></div></div><div id=\"status\"></div><script>
(function(){
window.__VSSAROS_FOLIO_NONCE__ = window.__VSSAROS_FOLIO_NONCE__ || '';
		const nonce = window.__VSSAROS_FOLIO_NONCE__;
let module=null,engine=null,tree=null,selection=null,documentPath='',draft='',frameStarted=false,mode='edit';
let width=1280,height=720,scale=1,drag=null;
const surface=document.getElementById('surface'),outline=document.getElementById('outline'),handle=document.getElementById('handle'),status=document.getElementById('status');
function send(type,payload){window.parent.postMessage({source:'vssaros-folio-frame',nonce,type,payload},'*');}
function report(message){status.textContent=String(message);status.style.display=message?'block':'none';}
function fail(message){report(message);send('error',{message:String(message)});}
function fromBase64(text){const binary=atob(text||'');const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;}
function nodeAt(id){if(!tree)return null;const walk=node=>{if(node.id===id)return node;for(const child of node.children||[]){const found=walk(child);if(found)return found;}return null;};return walk(tree);}
function rectOf(id){const node=nodeAt(id);return node&&Array.isArray(node.rect)?node.rect:null;}
function drawSelection(){const rect=rectOf(selection);if(!rect){outline.style.display='none';handle.style.display='none';return;}outline.style.display='block';handle.style.display='block';outline.style.left=(rect[0]*scale)+'px';outline.style.top=(rect[1]*scale)+'px';outline.style.width=(rect[2]*scale)+'px';outline.style.height=(rect[3]*scale)+'px';handle.style.left=((rect[0]+rect[2])*scale-5)+'px';handle.style.top=((rect[1]+rect[3])*scale-5)+'px';}
function refresh(){if(!engine||!engine.isOpen())return;engine.frame(performance.now()/1000);try{tree=JSON.parse(engine.tree());}catch(e){tree=null;drawSelection();return;}drawSelection();send('tree',{tree,selection,diagnostics:engine.diagnostics?JSON.parse(engine.diagnostics()):[]});}
function tick(){if(!frameStarted)return;try{refresh();}catch(e){fail('预览帧失败：'+(e&&e.message||e));}requestAnimationFrame(tick);}
function put(path,data,text){if(!module)return;const fs=module.FS;fs.mkdirTree(path.slice(0,path.lastIndexOf('/'))||'/');fs.writeFile(path,text?data:fromBase64(data));}
function wasmOf(path){return path.startsWith('UI/')?'/project/'+path:'/folio/'+path;}
function openDocument(path,text,size){if(!engine)return fail('渲染器未就绪');documentPath=path;draft=text||'';width=Math.max(320,Number(size&&size.width)||1280);height=Math.max(240,Number(size&&size.height)||720);const wasm=wasmOf(path);put(wasm,draft,true);try{engine.close();const ok=engine.open(JSON.stringify({root:path.startsWith('UI/')?'/project':'/folio',document:wasm,width,height}));if(!ok){fail('Folio 文档加载失败：'+JSON.stringify(engine.diagnostics?JSON.parse(engine.diagnostics()):[]));return;}engine.setTransparent(true);engine.frame(performance.now()/1000);refresh();report('');send('opened',{path,version:module.version?module.version():''});}catch(e){fail('Folio 渲染器异常：'+(e&&e.message||e));}}
function applyDraft(text){if(!engine||!documentPath)return;draft=String(text||'');const wasm=wasmOf(documentPath);put(wasm,draft,true);try{engine.filesChanged(JSON.stringify([wasm]));refresh();}catch(e){fail('刷新预览失败：'+(e&&e.message||e));}}
function selectAt(x,y){if(!engine||!engine.isOpen())return;try{const ids=JSON.parse(engine.hitTest(x,y));selection=ids.find(id=>id&&id!=='')??null;drawSelection();let inspection=null;if(selection){inspection=JSON.parse(engine.inspect(selection,JSON.stringify(['position','left','top','width','height','margin','padding'])));}send('selection',{id:selection,rect:rectOf(selection),inspection,tree});}catch(e){send('error',{message:String(e&&e.message||e)});}}
function sendLayout(dx,dy,mode){const rect=rectOf(selection);if(!rect)return;const unit='dp',props={};if(mode==='move'){props.left=Math.round(rect[0]+dx)+unit;props.top=Math.round(rect[1]+dy)+unit;}else{props.width=Math.max(8,Math.round(rect[2]+dx))+unit;props.height=Math.max(8,Math.round(rect[3]+dy))+unit;}send('layout',{id:selection,rect,properties:props,mode});}
window.addEventListener('message',async event=>{
const data=event.data;if(!data||data.source!=='vssaros-folio-host'||data.nonce!==nonce)return;
const {type,payload}=data;try{
if(type==='viewport'){const w=typeof payload.width==='number'?payload.width:innerWidth,h=typeof payload.height==='number'?payload.height:innerHeight;const fc=document.getElementById('canvas');if(payload.fullscreen&&engine&&typeof engine.resize==='function'){engine.resize(w,h);width=w;height=h;scale=1;surface.style.transform='';surface.style.left='0px';surface.style.top='0px';}else{scale=Math.max(.25,Math.min(4,Math.min((w-40)/width,(h-40)/height)));surface.style.transform='scale('+scale+')';surface.style.transformOrigin='top left';surface.style.left=Math.max(0,(w-width*scale)/2)+'px';surface.style.top=Math.max(0,(h-height*scale)/2)+'px';}const bg=payload.fullscreen?'#161616':'#2a2a2a';document.documentElement.style.background=bg;document.body.style.background=bg;if(fc)fc.style.background=payload.fullscreen?'#161616':'';drawSelection();}
else if(type==='boot'){const script=document.createElement('script');script.textContent=payload.script;document.head.appendChild(script);const canvas=document.createElement('canvas');canvas.id='canvas';canvas.tabIndex=0;surface.appendChild(canvas);module=await createFolioEngine({canvas,locateFile:file=>file,wasmBinary:fromBase64(payload.wasm),print:()=>{},printErr:()=>{},preRun:[m=>{m.ENV.FOLIO_ROOT='/folio';}]});for(const asset of payload.assets||[])put(asset.wasm,asset.body,asset.text!==false);engine=new module.Engine();engine.setTransparent(true);send('ready',{version:module.version?module.version():''});send('viewport-request',{});}
else if(type==='open'){openDocument(payload.path,payload.text,payload.size);send('viewport-request',{});}
else if(type==='draft'){applyDraft(payload.text);}
else if(type==='zoom'){scale=Math.max(.25,Math.min(2,Number(payload.scale)||1));surface.style.transform='scale('+scale+')';drawSelection();}
else if(type==='fullscreen'){const box=payload.rect||{width:innerWidth,height:innerHeight};scale=Math.max(.25,Math.min(4,Math.min((box.width-40)/width,(box.height-40)/height)));surface.style.transform='scale('+scale+')';surface.style.transformOrigin='top left';surface.style.left=Math.max(0,(box.width-width*scale)/2)+'px';surface.style.top=Math.max(0,(box.height-height*scale)/2)+'px';document.documentElement.style.background='#2a2a2a';document.body.style.background='#2a2a2a';drawSelection();}
else if(type==='mode'){mode=payload.mode==='play'?'play':'edit';if(mode==='play'){drag=null;selection=null;drawSelection();send('selection',{id:null,rect:null,inspection:null});}else{if(engine&&engine.canvas)engine.canvas.focus();}}
else if(type==='select'){selection=payload.id||null;drawSelection();let inspection=null;if(selection){inspection=JSON.parse(engine.inspect(selection,JSON.stringify(['position','left','top','width','height','margin','padding'])));}send('selection',{id:selection,rect:rectOf(selection),inspection,tree});}
else if(type==='dispose'){frameStarted=false;if(engine)engine.close();}
}catch(e){fail('初始化或操作失败：'+(e&&e.message||e));}
});
surface.addEventListener('pointerdown',event=>{if(mode!=='edit')return;const bounds=surface.getBoundingClientRect(),x=(event.clientX-bounds.left)/scale,y=(event.clientY-bounds.top)/scale;selectAt(x,y);const rect=rectOf(selection);if(!rect)return;const onHandle=Math.abs(x-rect[0]-rect[2])<10&&Math.abs(y-rect[1]-rect[3])<10;drag={x,y,mode:onHandle?'resize':'move'};surface.setPointerCapture(event.pointerId);});
surface.addEventListener('pointermove',event=>{if(!drag||mode!=='edit')return;const bounds=surface.getBoundingClientRect(),dx=(event.clientX-bounds.left)/scale-drag.x,dy=(event.clientY-bounds.top)/scale-drag.y;if(Math.abs(dx)+Math.abs(dy)>2){sendLayout(dx,dy,drag.mode);drag.x+=dx;drag.y+=dy;}});
surface.addEventListener('pointerup',()=>{drag=null;});
frameStarted=true;send('ping',{});send('viewport-request',{});requestAnimationFrame(tick);
})();
</script></body></html>`;
}
export const FRAME_CONTRACT = Object.freeze({ source: 'vssaros-folio-frame', host: 'vssaros-folio-host' });