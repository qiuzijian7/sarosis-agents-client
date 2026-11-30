/**
 * vssaros-memory/transcript — 会话转录导出（P0：只读、一份会话一个 txt）。
 *
 * 递归扫 <dshHome>/sessions 下的 session.v4.jsonl.zstd，按窗口增量挑「已结束且
 * 含用户消息」的会话；绝不写 <memoryDir> 下的六轨记忆文件。
 *
 * 跳过规则与官方 dreaming_nightly.py 一致：仍在运行的会话不导（下一轮也不
 * 回看），空会话不占分组名额。失败/跳过都进 skipped 清单，计数由调用方核对。
 *
 * @module vssaros-memory/transcript/export
 */
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { decodeZstdFrames, parseJsonl } from './decode.js'
import { redactText } from './redact.js'
import { renderTranscript, safeName } from './render.js'
import { createHash } from 'node:crypto'

const LOG_NAME = 'session.v4.jsonl.zstd'
const FINISHED = new Set(['idle', 'terminated'])

async function collectSessionLogs(root, out) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return // 目录不存在 / 无权限 ⇒ 本轮没有可导的会话，不编造
  }
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      await collectSessionLogs(full, out)
    } else if (entry.isFile() && entry.name === LOG_NAME) {
      out.push({ path: full, id: basename(dirname(full)) })
    }
  }
}

/** 判定一份会话是否可导（纯函数，便于单测）。 */
export function exportableOf(events) {
  const list = Array.isArray(events) ? events : []
  const session = list.find((event) => event?.type === 'session' || event?.type === 'session/create')
  const status = String(session?.status ?? '').toLowerCase()
  if (status && !FINISHED.has(status)) return { ok: false, reason: '会话仍在运行' }
  const lastTurn = [...list].reverse().find(event => event.type === 'turn/start' || event.type === 'turn/end')
  if (lastTurn?.type === 'turn/start') return { ok: false, reason: '会话仍在运行' }
  const hasUser = list.some((event) => {
    const type = String(event?.type ?? '')
    if (type !== 'user.message' && type !== 'user' && type !== 'user/message') return false
    if (event.data?.source?.kind && event.data.source.kind !== 'user') return false
    const text = event.data?.content ?? event.content ?? event.text
    if (typeof text === 'string') return text.trim().length > 0
    if (Array.isArray(text)) return text.some((part) => String(part?.text ?? part ?? '').trim().length > 0)
    return false
  })
  if (!hasUser) return { ok: false, reason: '空会话（无用户消息）' }
  return { ok: true }
}

/**
 * @param {object} options
 * @param {string} options.dshHome  Host 数据根（sessions/ 的父目录）
 * @param {string} options.outDir   本轮 transcripts/ 目录
 * @param {number} [options.since]  窗口起点（ms，含）
 * @param {number} [options.until]  窗口终点（ms，含）
 * @param {number} [options.maxFiles=500]
 * @param {string} [options.memoryDir] 仅用于校验「不写记忆」的语义，不写它
 * @returns {Promise<{files:Array, skipped:Array, manifest:object}>}
 */
export async function exportSessions(options = {}) {
  const {
    dshHome, outDir, memoryDir,
    since = 0,
    until = Date.now(),
    maxFiles = 500,
    decode = decodeZstdFrames,
    redact = redactText,
    render = renderTranscript,
    checkpoints = {},
    checkpointVersion = 'memory-dream-v2',
  } = options
  if (!dshHome || !outDir) throw new Error('exportSessions: 需要 dshHome 与 outDir')

  await mkdir(outDir, { recursive: true })
  const candidates = []
  await collectSessionLogs(join(dshHome, 'sessions'), candidates)
  candidates.sort((a, b) => a.path.localeCompare(b.path))

  const files = []
  const skipped = []
  for (const candidate of candidates) {
    const info = await stat(candidate.path)
    if (info.mtimeMs < since || info.mtimeMs > until) continue
    if (files.length >= maxFiles) {
      skipped.push({ name: candidate.id, why: '超过 maxFiles 上限' })
      continue
    }
    const text = await decode(await readFile(candidate.path))
    const digest = createHash('sha256').update(text).digest('hex')
    if (checkpoints[candidate.id]?.digest === digest && checkpoints[candidate.id]?.version === checkpointVersion) continue
    const events = parseJsonl(text)
    const verdict = exportableOf(events)
    if (!verdict.ok) {
      skipped.push({ name: candidate.id, why: verdict.reason })
      continue
    }
    const sessionEvent = events.find((event) => event?.type === 'session' || event?.type === 'session/create') ?? {}
    const session = sessionEvent.data?.header ?? sessionEvent.data ?? sessionEvent
    const botIdentity = events.findLast(event => event?.type === 'plugin:vssaros/bot-identity' && event.ignorable === true)?.data
    const rendered = render(events, {
      sessionId: candidate.id,
      title: session.title,
      agent: session.agent?.name ?? session.agent,
      createdAt: session.created_at,
    })
    const { text: safeText, hits } = redact(rendered)
    const name = `${safeName(candidate.id)}.txt`
    const path = join(outDir, name)
    await writeFile(path, safeText, 'utf8')
    files.push({ name, path, size: Buffer.byteLength(safeText), redactions: hits.length,
      sourceContext: { sessionId: candidate.id, cwd: session.cwd ?? session.header?.cwd ?? null, agentPreset: session.agentPreset ?? null,
        botIdentity: botIdentity && botIdentity.presetId === session.agentPreset && typeof botIdentity.botId === 'string' ? { botId: botIdentity.botId, presetId: botIdentity.presetId } : null,
        digest, checkpointVersion, mtimeMs: info.mtimeMs } })
  }

  return {
    files,
    skipped,
    manifest: {
      expected: files.length,
      processed: files.length,
      skipped: skipped.length,
      // P0 只读：memoryDir 只记录、不触碰。
      memoryDirTouched: false,
      memoryDir: memoryDir ?? null,
    },
  }
}
