import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-query'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { validateChapters } from '../chapters.js'
import type { PluginConfig } from '../config.js'
import { Failure, invalid } from '../contracts.js'
import type { Reference, Shelf } from '../lesson.js'
import { digest } from '../results/media.js'
import { isolationPlatform } from '../runtime/capability.js'
import { workerIdentity } from '../runtime/identity.js'
import { workspace } from '../runtime/index.js'
import type { PythonSetup } from '../runtime/setup.js'
import { scene } from '../scenes/index.js'
import { frameTime, parseCall } from '../scenes/protocol.js'
import { sourceBytes } from '../scenes/store.js'
import type { RenderQueue } from '../tools/queue.js'
import { diagnose } from './doctor.js'
import { eventRef, publishResult, receipts, type Receipt } from './events.js'
import { exportLessons } from './export.js'
import { narrate } from './narration.js'
import { confirmed, inventory, readMedium, resolveItem, unavailable, type Entry } from './shelf.js'

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }
const json = (value: unknown, status = 200) => Response.json(value, { headers, status })
function binary(bytes: Buffer, mime: string) {
  return new Response(bytes as Buffer<ArrayBuffer>, { headers: { ...headers, 'Content-Type': mime, 'Content-Length': String(bytes.length) } })
}

async function preview(ctx: Context, agent: Agent, settings: PluginConfig, entry: Entry, values: unknown, at: unknown,
  control: AbortSignal) {
  const { item, snap } = entry
  if (!item.instanceId || !item.controls.length || !values || typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at >= item.duration) {
    invalid('请指定可调实例和已知画面内的时刻。')
  }
  if (snap.meta.environment !== await workerIdentity(settings.python)) invalid('执行环境已变化，请先由主讲重新检查源码。')
  const args = parseCall({ action: 'inspect', source: snap.meta.source, sceneClass: snap.meta.sceneClass,
    experimentId: item.experimentId, baseRevision: item.revision, baseInstanceId: item.instanceId, parameters: values,
    ...(snap.meta.assets && { assets: Object.keys(snap.meta.assets) }) })
  const inspected = await scene(ctx, agent, settings, args, control, { sha256: item.sourceHash, assets: snap.meta.assets ?? {} })
  if (!('status' in inspected) || inspected.status !== 'ok' || inspected.revision !== item.revision || !inspected.instanceId) {
    invalid('新条件的完整检查未通过，保留原图。')
  }
  const target = { experimentId: item.experimentId, revision: item.revision, instanceId: inspected.instanceId,
    inspectionId: inspected.batchId }
  const result = await scene(ctx, agent, settings, parseCall({ action: 'frame', ...target, at }), control)
  if (!('actualTime' in result) || result.status !== 'ok' || result.actualTime === undefined) invalid('预览不可用，保留原图。')
  const key = `preview-${randomUUID()}`
  try {
    const read = await scene(ctx, agent, settings, { action: 'measure', ...target, at: result.actualTime }, control)
    control.throwIfAborted()
    publishResult(agent, key, read, ctx)
  } catch (error) {
    if (!(error instanceof Failure && error.code === 'missing_measure')) throw error
  }
  control.throwIfAborted()
  publishResult(agent, key, result, ctx)
  return result.batchId
}

// Page by immutable result id, not a mutable offset. Receipts are already in log order.
export function pageReceipts(records: Receipt[], cursor?: unknown) {
  const positions = new Map<string, number>()
  const parents = new Set(records.filter(r => r.action === 'render').map(r => r.batchId))
  const selected = new Set(records.filter(r => r.action === 'select').map(r => r.batchId))
  for (const [index, row] of records.entries()) {
    if (row.videoBatchId && parents.has(row.videoBatchId) && !selected.has(row.batchId)) continue
    if (row.action === 'frame' || row.action === 'render') positions.set(row.batchId, index)
  }
  const end = cursor === undefined ? records.length : typeof cursor === 'string' ? positions.get(cursor) : undefined
  if (end === undefined) invalid('翻页位置已失效，请重新打开当前会话。')
  const indices = [...positions.values()].filter(i => i < end).sort((a,b) => b - a)
  const start = indices[23] ?? 0
  const earlier: Receipt[] = []
  const rows = records.filter((row, i) => {
    if (row.action !== 'render' && row.action !== 'frame') return true
    const position = positions.get(row.batchId)
    if (position === undefined || position < start || position >= end) return false
    if (position === i) return true
    earlier.push(row)
    return false
  })
  return { rows, earlier, nextCursor: indices.length > 24 ? records[start]!.batchId : undefined }
}

export async function listPage(cwd: string, records: Receipt[], errors: Record<string, string>, signal: AbortSignal, cursor?: unknown) {
  const { rows, earlier, nextCursor } = pageReceipts(records, cursor)
  // Validate cache hits too, even when the original call precedes this page's cursor.
  const entries = await inventory(cwd, earlier.length ? earlier.concat(rows) : rows, errors, signal)
  const callBatches: Record<string, string> = Object.create(null)
  const items = []
  for (const { item, earlierCalls } of entries.values()) {
    items.push(item)
    callBatches[item.callId] = item.batchId
    if (earlierCalls) for (const call of earlierCalls) callBatches[call] = item.batchId
  }
  return { items, callBatches, nextCursor }
}

export function registerLessons(ctx: Context, settings: PluginConfig, queue: RenderQueue, setup?: PythonSetup) {
  const lifetime = new AbortController()
  const tasks = new Set<Promise<Response>>()
  const cache = new WeakMap<Agent, { seq: number; workspaceId: string; data: ReturnType<typeof receipts> }>()
  async function access(agent: Agent, workspaceId: string) {
    const seq = agent.session.seq
    const last = cache.get(agent)
    if (last?.seq === seq && last.workspaceId === workspaceId) return last.data
    const { events } = await ctx.sessionQuery.readSession(agent.session.id)
    const data = receipts(events, workspaceId)
    cache.set(agent, { seq, workspaceId, data })
    return data
  }
  async function handle(request: Request) {
    const signal = AbortSignal.any([lifetime.signal, request.signal])
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '需要 JSON 请求。' }, 415)
    const text = await request.text()
    if (text.length > 32768) return json({ error: '请求过大。' }, 413)
    const input = JSON.parse(text)
    const { op, sessionId } = input
    if (op === 'status' || op === 'doctor') {
      if (op === 'status') return json(await diagnose(settings, false, signal))
      return json(await queue.run(signal, control => diagnose(settings, true, control)))
    }
    if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(sessionId)) invalid('会话标识无效。')
    const found = await ctx.sessionController.resolveAgent(sessionId as SessionId)
    if (!('agent' in found)) unavailable()
    const { agent } = found
    if (agent.session.id !== sessionId || agent.session.header.delegationDepth) unavailable()
    const cwd = await workspace(ctx, agent, signal, true)
    const workspaceId = eventRef(ctx, agent)
    if (input.workspaceId !== undefined && input.workspaceId !== workspaceId) unavailable()
    const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
    const canWrite = policy.mode === 'danger-full-access' || policy.mode === 'workspace-write' && !!ctx.get('sandbox')
    const canExecute = settings.pythonScenes && isolationPlatform() && canWrite
    const write = ['preview', 'chapters', 'voice', 'measure'].includes(op)
    const check = async (control: AbortSignal) => {
      if (await workspace(ctx, agent, control, !write) !== cwd || eventRef(ctx, agent) !== workspaceId) unavailable()
    }
    if (write) await check(signal)
    if (op === 'permission') return json({ workspaceId, canExecute, canWrite })
    const events = await access(agent, workspaceId)
    if (!['list','media','source','selected','chapters','export','preview','voice','measure'].includes(op)) invalid('未知学习操作。')
    if ('path' in input || 'cwd' in input || 'root' in input || 'source' in input || 'python' in input) invalid('拒绝任意路径。')
    if (input.ref && Object.keys(input.ref).some(k => !['experimentId','revision','instanceId','inspectionId','batchId','kind','sha256'].includes(k))) invalid('只接受媒体引用。')
    const errors = { ...events.unavailable }
    const list = op === 'list' || op === 'export'
    if (!list && !input.ref) unavailable()
    if (op === 'list') {
      const page = await listPage(cwd, events.records, errors, signal, input.cursor)
      const jobs: Record<string, string> = Object.create(null)
      for (const [call, id] of events.jobs) {
        try { jobs[call] = ctx.get('jobs')?.get(id as JobId, agent.id).status ?? 'unknown' }
        catch { jobs[call] = 'unknown' }
      }
      await check(signal)
      return json({ ...page, jobs, unavailable: errors, workspaceId, canExecute, canWrite } satisfies Shelf)
    }
    const entries = await inventory(cwd, events.records, errors, signal, list ? undefined : input.ref)
    if (op === 'export') {
      if (!Array.isArray(input.items) || input.items.length > 12) invalid('课程长度无效。')
      const items = input.items.map((claim: Reference & { step: string; version: number; reviewedAt: number; reviewedSha256: string }) => {
        const { item } = resolveItem(entries, claim)
        if (!item.selectionPending || item.selectionPending.step !== claim.step || item.selectionPending.version !== claim.version) unavailable()
        return { ...item, selection: { ...item.selectionPending, reviewedAt: claim.reviewedAt, reviewedSha256: claim.reviewedSha256 } }
      })
      const bytes = await exportLessons(cwd, items, input.options, signal)
      await check(signal)
      return binary(bytes, 'application/zip')
    }
    const entry = resolveItem(entries, input.ref)
    const { item, snap } = entry
    let response: Response
    if (op === 'media') {
      const bytes = await readMedium(entry, input.kind, input.sha256)
      response = binary(bytes, input.kind === 'video' ? 'video/mp4' : 'image/png')
    } else if (op === 'source') {
      let changed = true
      try { changed = digest(await sourceBytes(join(cwd, snap.meta.source))) !== item.sourceHash }
      catch { /* The immutable source remains viewable after a working copy was moved. */ }
      response = json({ path: snap.meta.source, code: snap.code.toString('utf8'), changed })
    } else if (op === 'selected') {
      response = json(await confirmed(cwd, item))
    } else if (op === 'chapters') {
      if (item.kind !== 'video') invalid('章节只属于视频。')
      let chapters
      try { chapters = validateChapters(input.chapters, item.duration) }
      catch { invalid('章节重叠、时间越界或包含不安全的文字。') }
      await readMedium(entry, 'video', item.sha256)
      await check(signal)
      appendPluginRecord(agent.session, 'plugin:dsh-kd1-anime/result', { action: 'chapters', callId: item.callId, workspaceId,
        experimentId: item.experimentId, revision: item.revision, inspectionId: item.inspectionId,
        batchId: item.batchId, mediaHash: item.sha256, ...(item.instanceId && { instanceId: item.instanceId }), chapters })
      response = json({ ...item, chapters })
    } else if (op === 'measure') {
      const at = input.at
      if (!canExecute || typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at >= item.duration ||
          frameTime(at, item.duration) !== at || item.kind === 'frame' && at !== item.actualTime) unavailable()
      const reading = await queue.run(signal, async control => {
        await check(control)
        await setup?.wait(control)
        await readMedium(entry, item.kind, item.sha256)
        const result = await scene(ctx, agent, settings, parseCall({ action: 'measure', experimentId: item.experimentId,
          revision: item.revision, inspectionId: item.inspectionId, ...(item.instanceId && {instanceId: item.instanceId}), at }), control)
        if (!('measurement' in result) || !result.measurement) unavailable()
        await check(control)
        publishResult(agent, `measure-${randomUUID()}`, result, ctx)
        return { at, ...result.measurement }
      })
      response = json(reading)
    } else if (op === 'preview') {
      if (!canExecute || !['left', 'right'].includes(input.slot)) unavailable()
      const key = JSON.stringify([sessionId, workspaceId, item.experimentId, input.slot])
      const id = await queue.preview(key, signal, async control => {
        await check(control)
        await setup?.wait(control)
        return preview(ctx, agent, settings, entry, input.values, input.at, control)
      })
      const current = await access(agent, workspaceId)
      const output = await inventory(cwd, current.records, {}, signal, { ...item, batchId: id })
      response = json(output.get(id)?.item ?? unavailable())
    } else if (op === 'voice') {
      if (!canExecute || item.kind !== 'video') unavailable()
      const cues = item.chapters.length ? item.chapters : (await confirmed(cwd, item)).chapters
      if (!cues.length) invalid('请先添加旁白章节。')
      const bytes = await queue.run(signal, async control => {
        await check(control)
        await setup?.wait(control)
        return narrate(settings.python, await readMedium(entry, 'video', item.sha256), cues, control)
      })
      response = binary(bytes, 'video/mp4')
    } else invalid('未知学习操作。')
    await check(signal)
    return response
  }
  ctx.effect(() => {
    // Connection only admits authenticated owner peers to exact fetch routes.
    const unregister = ctx.connection.fetch.register({ path: '/api/kd1/lesson', methods: ['POST'], requestBody: 'buffered',
      fetch(request) {
        const task = handle(request).catch(error => {
          if (error instanceof Failure) return json({ error: error.message, code: error.code }, error.code === 'invalid_arguments' ? 400 : 403)
          if (error?.name === 'AbortError') return json({ error: '请求已取消。' }, 499)
          return json({ error: '会话、工作区或结果不可用，请检查权限与记录。' }, 409)
        })
        tasks.add(task)
        void task.finally(() => tasks.delete(task))
        return task
      },
    })
    return async () => { lifetime.abort(); await unregister(); await Promise.allSettled(tasks) }
  })
}
