import assert from 'node:assert/strict';
import test from 'node:test';
import { collectArchiveCandidates, parseMarkedFinalText } from '../lib/core/kbSessionArchiveCandidates.js';

const e = (type, data) => ({ type, data });
const turn = 4;
const start = e('turn/start', { turn });
const user = e('user/message', { source: {kind:'user'} });
const end = kind => e('turn/end', { turn, reason: { kind } });
const reply = (text, options = {}) => e('assistant/message', { turn, message: { content: [{ type:'text',text }] }, ...options });
const present = (path, forTurn = turn) => e('deliverables/presented',{turn:forTurn, files:[{path,description:'已交付'}]});
const collect = (...events) => collectArchiveCandidates({turn, events});

test('仅接收权威文件记录和最后标记正文', () => {
	assert.deepEqual(collect(start,e('user/message',{source:{kind:'working-directory'}}),user,present('old.md',3), e('tool/call',{turn,name:'present',args:{files:[{path:'未交付.md'}]}}),present('报告.md'),reply('中间稿'),reply('【交付定稿】\n# 最终称谓'),end('completed')), [
		{kind:'file',path:'报告.md',description:'已交付'}, {kind:'text',text:'# 最终称谓'},
	]);
});

test('拒绝失败中断、没有真人来源、无明确边界和不完整回复', () => {
	for(const reason of ['aborted','interrupted','error','max-tokens','unknown']) {
		assert.deepEqual(collect(start,user,present('a.md'),reply('【交付定稿】\n正文'),end(reason)),[]);
	}
	assert.deepEqual(collect(start,present('a.md'),end('completed')),[]);
	assert.deepEqual(collect(user,present('a.md'),end('completed')),[]);
	assert.deepEqual(collect(start,user,present('a.md')),[]);
	assert.deepEqual(collect(start,user,reply('【交付定稿】\n中间'),reply('',{interrupted:true}),end('completed')),[]);
	assert.deepEqual(collect(start,user,reply('【交付定稿】\n中间'),reply('未标记最终'),end('completed')),[]);
});

test('只解析独立的首个非空标记行，并保持正文缩进', () => {
	assert.equal(parseMarkedFinalText('\r\n【交付定稿】\r\n  正文\r\n'),'  正文');
	for(const input of ['前言\n【交付定稿】\n正文','> 【交付定稿】\n正文','```\n【交付定稿】\n```','    【交付定稿】\n正文','【交付定稿】续\n正文','【交付定稿】\n  ']) { assert.equal(parseMarkedFinalText(input),null); }
});
