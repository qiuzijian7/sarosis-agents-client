/* Copyright (c) Sarosis. Licensed under the MIT License. */
/** Synthetic, labelled recall benchmark. No personal memory or model credentials are read. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { MemoryStore, ArchiveStore } from '../lib/store.js'
import { createMemoryRepository } from '../lib/repository.js'
import { searchMemory, readMemorySource, boundMemorySections, tokenUpperBound } from '../lib/retrieval.js'

const output = resolve(process.argv[2] ?? 'benchmark-results')
mkdirSync(output, { recursive: true })
const facts = [
	['事务', '写入事务失败时回滚所有记忆轨，成功后才通知订阅者', '多个文件只写成功一半怎么办'],
	['归档', '归档必须先写入并回读确认，再删除主轨条目', '旧资料搬家失败能否删掉原件'],
	['权限', '子代理不能直接修改项目关键事实，必须进入待确认队列', '委派出去的小助手能否改团队长期约定'],
	['版本', '更新记忆需要版本前置条件，版本冲突时重新加载', '两个人同时编辑同一条知识怎样避免覆盖'],
	['固定', '人工固定的用户规则禁止模型覆盖', '我明确保留的习惯怎么防止机器人更改'],
	['预算', '全局用户项目和Bot四轨共用合计注入预算', '发送给模型的长期知识太多如何控制上下文大小'],
	['摘要', '项目KEY默认自动摘要，按稳定条目ID展开全文', '团队重点信息太长但需要按需查看详情'],
	['中文', '中文全文检索使用分词和二元组BM25排序', '没有空格的汉字文本怎样搜得到'],
	['纠正', '用户纠正产生待确认候选，在回合末尾归并', '我指出之前说错了之后怎样保存新知识'],
	['验证', '工具验证成功才产生验证完成候选，模型自报不够', '助手声称已经测过应该相信吗'],
	['恢复', '失败后成功恢复的工具结果生成带来源的候选', '出错然后修好有哪些经验值得记住'],
	['检查点', 'Dream按会话内容摘要保存检查点，重试跳过已完成分析', '夜间整理中断后如何避免从头重复处理'],
	['路由', 'Dream项目事实写入来源会话所属项目', '处理多个仓库时知识应该放回哪里'],
	['锁', '记忆锁按实际物理存储路径加锁，路径大小写归一化', '目录别名能不能导致两个进程同时写'],
	['幂等', '操作ID确保重试不会重复写入同一事实', '网络重发同一个写请求会产生两条记录吗'],
	['超时', '数据库请求超时固定为30秒，旧的10秒配置已经废弃', '数据库请求现在允许等待多久'],
]
const dir = mkdtempSync(join(tmpdir(), 'memory-benchmark-'))
try {
	const store = createMemoryRepository(new MemoryStore(dir, { entryDatePrefix: false }), new ArchiveStore(dir))
	const agent = { session: { header: { cwd: join(dir, 'project-a') } } }
	const other = { session: { header: { cwd: join(dir, 'project-b') } } }
	store.transaction(facts.map(([, content]) => ({ action: 'add', target: 'key', args: [content], agent })))
	const crossIds = [store.add('key', '数据库请求超时固定为10秒', other).entryId]
	const staleIds = [store.add('key', '数据库请求超时固定为10秒', agent).entryId]
	const archived = store.archiveEntry('key', '数据库请求超时固定为10秒', agent, { entryId: staleIds[0], expectedRevision: 1 })
	if (!archived.ok) throw new Error('benchmark stale fixture archive failed: ' + archived.message)
	store.transaction(Array.from({ length: 240 }, (_, index) => ({ action: 'add', target: 'key', args: [`历史项目 ${index} 的界面颜色、按钮位置和发布记录`], agent })))
	const records = store.recordsOf('key', agent)
	const queries = facts.flatMap(([label, content, paraphrase]) => [
		{ label, kind: 'lexical', query: label, expected: records.find(row => row.content === content).id },
		{ label, kind: 'paraphrase', query: paraphrase, expected: records.find(row => row.content === content).id },
	])
	const latency = []
	const bm25 = queries.map(item => {
		const result = searchMemory(store, agent, { query: item.query, tracks: ['key'], limit: 3 })
		latency.push(result.latencyMs)
		return { ...item, ids: result.matches.map(row => row.entryId), latencyMs: result.latencyMs, tokens: result.tokens }
	})
	const substring = queries.map(item => ({ ...item, ids: records.filter(row => row.content.includes(item.query)).slice(0, 3).map(row => row.id) }))
	const metrics = results => ({ recallAt3: results.filter(row => row.ids.includes(row.expected)).length / results.length,
		lexicalRecallAt3: results.filter(row => row.kind === 'lexical' && row.ids.includes(row.expected)).length / (results.length / 2),
		paraphraseRecallAt3: results.filter(row => row.kind === 'paraphrase' && row.ids.includes(row.expected)).length / (results.length / 2) })
	latency.sort((a, b) => a - b)
	const contamination = results => ({ staleFactRetrievalRate: results.filter(row => row.ids.some(id => staleIds.includes(id))).length / results.length,
		crossProjectRetrievalRate: results.filter(row => row.ids.some(id => crossIds.includes(id))).length / results.length })
	const answerCases = ['数据库请求超时固定为多少秒', '数据库请求现在允许等待多久', '10秒超时旧配置', '30秒数据库超时']
	const answerResults = answerCases.map(query => {
		const recalled = searchMemory(store, agent, { query, tracks: ['key'], limit: 3 })
		const sources = recalled.matches.map(row => readMemorySource(store, 'key', row.entryId, agent)).filter(row => row.ok)
		const answer = sources.find(row => /数据库请求超时固定为30秒/.test(row.content)) ? '30秒' : 'unknown'
		const evidence = sources.find(row => /数据库请求超时固定为30秒/.test(row.content))
		return { query, answer, expected: '30秒', citedIds: evidence ? [evidence.entryId] : [], staleUsed: evidence ? staleIds.includes(evidence.entryId) : false, crossProjectUsed: evidence ? crossIds.includes(evidence.entryId) : false }
	})
	const readbackDenials = [...staleIds, ...crossIds].map(entryId => ({ entryId, denied: !readMemorySource(store, 'key', entryId, agent).ok }))
	const report = { fixture: { facts: facts.length, distractors: 240, queries: queries.length, synthetic: true },
		substring: metrics(substring), bm25: { ...metrics(bm25), p50LatencyMs: latency[Math.floor(latency.length * .5)], p95LatencyMs: latency[Math.floor(latency.length * .95)],
			...contamination(bm25) },
		answerUse: { evaluator: 'deterministic grounded source reader; no LLM', cases: answerResults, accuracy: answerResults.filter(row => row.answer === row.expected).length / answerResults.length,
			staleFactMisuseRate: answerResults.filter(row => row.staleUsed).length / answerResults.length, crossProjectMisuseRate: answerResults.filter(row => row.crossProjectUsed).length / answerResults.length, readbackDenials },
		injection: { configuredBudget: 8192, tokenUpperBound: tokenUpperBound(boundMemorySections(['memory\n' + '全局'.repeat(20000), 'user\n' + '用户'.repeat(20000), 'key\n' + records.map(row => row.content).join('\n'), 'bot\n' + 'Bot'.repeat(20000)], 8192).join('\n\n')) },
		limits: ['stale-fact retrieval is a proxy; no model answer-use evaluation', 'synthetic labelled set; no real-user effectiveness claim', 'UTF-8 byte bound, not a measured model tokenizer count'] }
	writeFileSync(join(output, 'lexical-results.json'), JSON.stringify({ report, queries: bm25, records }, null, 2))
	writeFileSync(join(output, 'vector-fixture.json'), JSON.stringify({ records, queries, staleIds, crossIds }, null, 2))
	console.log(JSON.stringify(report, null, 2))
} finally { rmSync(dir, { recursive: true, force: true }) }
