import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { digest } from '../results/media.js'
import type { Chapter } from '../lesson.js'

export interface Receipt {
  callId: string; workspaceId: string; experimentId: string; revision: number; batchId: string
  action: string; instanceId?: string; inspectionId?: string; step?: string; version?: number
  mediaHash?: string; sourceHash?: string; posterHash?: string; videoBatchId?: string; chapters?: Chapter[]
}

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap { 'plugin:dsh-kd1-anime/result': Receipt }
}

export function eventRef(ctx: Context, agent: Agent) {
  return digest(ctx.sandboxPolicy.resolve({ session: agent.session }).workspaceRoot)
}

export function modelContent(value: Record<string, unknown>) {
  if (value.kind === 'background') return value
  const { workspaceId, image, environment, inspectionCoverage, inspectionDiagnostics, timeline, temporalCoverage,
    review, assets, snapshotPath, protocol, ...facts } = value
  if (value.action === 'describe') return { ...facts, snapshotPath, assets, environment }
  if (Array.isArray(value.reviewFrames)) {
    facts.reviewFrames = value.reviewFrames.map(({ requestedAt, actualTime, path, videoTarget }) => ({ requestedAt, actualTime, path, videoTarget }))
  }
  if (Array.isArray(value.artifacts)) facts.artifacts = value.artifacts.map(({ kind, path, sha256 }) => ({ kind, path, sha256 }))
  if (temporalCoverage && typeof temporalCoverage === 'object' && 'intervals' in temporalCoverage) {
    const { intervals, ...coverage } = temporalCoverage
    facts.temporalCoverage = { ...coverage, intervals: Array.isArray(intervals) ? intervals.slice(0, 3) : [] }
  }
  if (Array.isArray(inspectionDiagnostics) && inspectionDiagnostics.length) facts.inspectionDiagnostics = inspectionDiagnostics.slice(0, 3)
  return facts
}

export function hashes(value: Record<string, unknown>) {
  const media = Array.isArray(value.artifacts) && value.artifacts.find(item => item.kind === 'video' || item.kind === 'frame')
  const poster = Array.isArray(value.artifacts) && value.artifacts.find(item => item.kind === 'poster')
  return { ...(media && { mediaHash: String(media.sha256) }), ...(poster && { posterHash: String(poster.sha256) }),
    ...(typeof value.sha256 === 'string' && { sourceHash: value.sha256 }) }
}

// A background completion and a user-triggered preview have no second tool/result.
// Record their exact identity as a non-message event, not a second chat database.
export function publishResult(agent: Agent, callId: string, value: Record<string, unknown>, ctx: Context) {
  if (typeof value.batchId !== 'string' || typeof value.inspectionId !== 'string') return
  appendPluginRecord(agent.session, 'plugin:dsh-kd1-anime/result', { callId, workspaceId: eventRef(ctx, agent),
    experimentId: String(value.experimentId), revision: Number(value.revision), batchId: value.batchId,
    action: String(value.action), inspectionId: value.inspectionId, ...hashes(value),
    ...(typeof value.instanceId === 'string' && { instanceId: value.instanceId }) })
}

export function receipts(events: readonly SessionEvent[], workspaceId: string) {
  const calls = new Set<string>(), records: Receipt[] = [], jobs = new Map<string, string>()
  const unavailable: Record<string, string> = Object.create(null)
  for (const event of events) {
    if (event.type === 'tool/call' && event.data.name === 'kd1_scene') calls.add(event.data.callId)
    let receipt: Receipt
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:dsh-kd1-anime/result') {
      if (!record.data || typeof record.data !== 'object' || !('callId' in record.data) || typeof record.data.callId !== 'string') continue
      receipt = record.data as unknown as Receipt
    }
    else if (event.type === 'tool/result') {
      const { message, meta } = event.data
      const callId = message.source.callId
      if (!calls.delete(callId) || message.isError || !meta || typeof meta !== 'object' || Array.isArray(meta)) continue
      if (typeof meta.jobId === 'string') { jobs.set(callId, meta.jobId); continue }
      if (typeof meta.batchId !== 'string') continue
      receipt = { ...meta, callId } as unknown as Receipt
    } else continue
    if (typeof receipt.experimentId !== 'string' || !/^scene_[a-f0-9]{32}$/.test(receipt.experimentId) ||
        !Number.isSafeInteger(receipt.revision) || typeof receipt.batchId !== 'string') continue
    if (receipt.workspaceId !== workspaceId) { unavailable[receipt.callId] = '工作区已变更，未读取其他目录的同名文件。'; continue }
    if (['frame', 'render', 'measure', 'select', 'chapters'].includes(receipt.action)) records.push(receipt)
  }
  return { records, jobs, unavailable }
}
