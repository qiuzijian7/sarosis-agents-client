import assert from 'node:assert/strict';
import test from 'node:test';
import { observeProgress, enabledBy } from '../lib/connectionDiagnostics.mjs';
const parsed = (lines, source='host-llm') => { const result=[]; for (const l of lines) { if (l.startsWith('[vssaros-conn] ')) { result.push(JSON.parse(l.slice('[vssaros-conn] '.length))); } } return result.filter(x=>x.source===source); };
test('default-off registers no stream hook; config opt-in requires exact numeric 1', () => {
	let on; let count=0; observeProgress({ on(name, fn) { assert.equal(name,'llm/stream'); count++; } }, { enabled:false });
	observeProgress({ on() { on=true; count++; } }, { write:x=>assert.fail(x) });
	assert.equal(count,0); assert.equal(on,undefined);
	assert.equal(enabledBy({vssarosConnectionDiagnostics:{decode:()=>1}}),true); assert.equal(enabledBy({vssarosConnectionDiagnostics:{decode:()=>0}}),false);
	const off=observeProgress({on(name, fn){assert.equal(name,'llm/stream'); this.hook=fn;}},{write:x=>assert.fail(x)}); assert.equal(this?.hook,undefined);
});
test('stream output, return value and errors remain identical; only fixed phase metadata emitted', async () => {
	const logs=[]; let hasHook=false; const host={on(event, fn) { assert.equal(event,'llm/stream'); this.hook=fn; hasHook=true; }};
	observeProgress(host,{enabled:true,write:x=>logs.push(x),now:()=>12}); assert.equal(hasHook,true);
	const cases=[
		{chunks:[{type:'text-delta',text:'SECRET_USER_TEXT'},{type:'finish',reason:{kind:'stop',url:'https://secret.invalid'}}],value:'end', outcomes:['stop']},
		{chunks:[{type:'text-delta',text:''},{type:'finish',reason:{kind:'length'}}],value:'no-output',outcomes:['length']},
		{chunks:[],value:'empty',outcomes:['no-output']},
		{chunks:[{type:'reasoning-delta',text:'SECRET_REASONING'},{type:'finish',reason:{kind:'error'}}],value:'reason',outcomes:['model-error']},
		{chunks:[{type:'tool',payload:'SECRET_TOOL'}],value:'tool',outcomes:['before-finish']},
		{error:new Error('SECRET_RAW_ERROR'),aborted:false,outcomes:['model-error']},
		{error:new Error('SECRET_RAW_CANCEL'),aborted:true,outcomes:['cancelled']},
	];
	for (const trial of cases) {
		const controller=new AbortController(); if(trial.aborted)controller.abort(); const signal=controller.signal; const request={provider:'fixture',model:'fixture-model',sessionId:'session-test',purpose:'main',token:'SECRET_TOKEN',sample:{text:'SECRET_USER_TEXT'},signal};
		const original=async function*(){for(const chunk of trial.chunks) yield chunk;return trial.value;};
		const wrapped=trials => host.hook(request,trials?function*(){throw trial.error;}:original); const output=[]; let result;
		const iterator=wrapped(trial.aborted||Boolean(trial.error));
		if(trial.error){await assert.rejects(async()=>{await iterator.next();},error=>error===trial.error);}else{for(const expected of trial.chunks){const step=await iterator.next();assert.equal(step.done,false);assert.equal(step.value,expected);output.push(step.value);}const final=await iterator.next();assert.equal(final.value,trial.value);assert.equal(final.done,true);assert.deepEqual(output,trial.chunks);assert.equal(await iterator.next().then(x=>x.done),true);}
		const emitted=parsed(logs.splice(0)); assert.deepEqual(emitted.filter(row=>row.event==='outcome'||row.event==='cancelled').map(row=>row.outcome),trial.outcomes);
		assert.ok(!JSON.stringify(emitted).includes('SECRET')); assert.deepEqual([...new Set(emitted.map(x=>x.provider))],['fixture']);
		assert.ok(emitted.every(x=>typeof x.elapsedMs==='number' && x.elapsedMs>=0 && Number.isSafeInteger(x.elapsedMs)));
		assert.equal(emitted.filter(row=>row.event==='outcome'||row.event==='cancelled').length,1);
		const trace=host.hook(request,trial.error ? () => (function*(){throw trial.error;})() : () => original()); if (trial.error) { await assert.rejects(()=>trace.next(), error=>error===trial.error); } else { await trace.next(); } assert.equal(parsed(logs.splice(0)).length,0,'already-wrapped request skips duplicate observation');
	}
});
test('empty chunks and initialization failure are classified, raw rejection unchanged', async () => {
	let hook; const out=[]; observeProgress({on(e,f){hook=f}},{enabled:true,write:x=>out.push(x),now:()=>100});
	const requestFor = provider => ({provider,model:'m',signal:new AbortController().signal});
	const observed=hook(requestFor('first'),()=>(async function*(){yield {type:'text-delta',text:'body'};throw Error('raw failure');})());
	await assert.rejects(async()=>{for await(const v of observed){};},e=>e.message==='raw failure'); const trace=parsed(out.splice(0)).filter(x=>x.event==='outcome'); assert.deepEqual(trace.map(x=>x.outcome),['model-error']);
	const failure=new Error('raw'); const broken=hook(requestFor('second'),()=>{throw failure;}); await assert.rejects(broken.next(),e=>e===failure); assert.equal(parsed(out.splice(0)).filter(x=>x.event==='outcome')[0].outcome,'model-error');
	const early=hook(requestFor('third'),()=>original()); const beforeYield=await early.next(); assert.equal(beforeYield.done,false); await early.return(); assert.deepEqual(parsed(out.splice(0)).filter(x=>x.event==='cancelled'),[]);
	function original(){return{async *[Symbol.asyncIterator](){yield {type:'text-delta',text:'x'};yield {type:'finish',reason:{kind:'stop'}};}};}
});
test('writer failures cannot replace source chunks, return, exception identity or cancellation',async()=>{
	let hook; observeProgress({on(e,f){hook=f}},{enabled:true,write:()=>{throw Error('writer failed');}});
	const failure=new Error('origin error'); const req={provider:'m',model:'m',signal:new AbortController().signal}; const original=function*(){throw failure;}; await assert.rejects(hook(req,original).next(),e=>e===failure);
	const source=async function*(){yield 'SECRET_TEXT';return 42;};
	const iterator=hook({...req,provider:'second'},source); assert.deepEqual(await iterator.next(),{done:false,value:'SECRET_TEXT'}); assert.deepEqual(await iterator.next(),{done:true,value:42});
});
