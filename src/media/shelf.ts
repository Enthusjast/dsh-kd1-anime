import { join } from 'node:path'
import { Failure, invalid } from '../contracts.js'
import { validateChapters } from '../chapters.js'
import { sameRef, type Lesson, type Reference } from '../lesson.js'
import { directory } from '../results/media.js'
import { declarations } from '../scenes/parameters.js'
import { parseCall } from '../scenes/protocol.js'
import { selected } from '../scenes/selection.js'
import { batches, mediaBytes, snapshot, type Batch, type Snapshot } from '../scenes/store.js'
import type { Receipt } from './events.js'

export function unavailable(): never {
  throw new Failure('unavailable', '当前会话无此结果，或其来源、检查批次、媒体摘要已改变。')
}

export interface Entry { item: Lesson; snap: Snapshot; results: Batch[]; batch: Batch; earlierCalls?: string[] }

async function load(cwd: string, ref: Receipt) {
  parseCall({ action: 'describe', experimentId: ref.experimentId, revision: ref.revision, batchId: ref.batchId })
  const dir = await directory(join(cwd, 'kd1-experiments', ref.experimentId))
  const snap = await snapshot(dir, ref.revision)
  return { snap, results: await batches(snap), controls: declarations(snap.code) }
}

// Only explicitly recorded results become cards. Linked frames and readings must
// agree with both the selected inspection and the originating parameter instance.
export async function inventory(cwd: string, events: Receipt[], unavailableCalls: Record<string, string>, signal: AbortSignal,
  target?: Reference) {
  const cache = new Map<string, Awaited<ReturnType<typeof load>>>()
  const items = new Map<string, Entry>()
  const choices = new Map<string, Receipt>()
  const edits = new Map<string, Receipt>()
  const readings = new Set<string>()
  for (const r of events) {
    if (r.action === 'select') choices.set(`${r.experimentId}/${r.step}`, r)
    if (r.action === 'chapters') edits.set(r.batchId, r)
    if (r.action === 'measure') readings.add(r.batchId)
  }
  for (const r of events) {
    signal.throwIfAborted()
    if (r.action !== 'frame' && r.action !== 'render') continue
    if (target && target.batchId !== r.batchId) continue
    try {
      const existing = items.get(r.batchId)
      if (existing && (existing.item.experimentId !== r.experimentId || existing.item.revision !== r.revision)) unavailable()
      const key = `${r.experimentId}/${r.revision}`
      let loaded = cache.get(key)
      if (!loaded) { loaded = await load(cwd, r); cache.set(key, loaded) }
      const { snap, results, controls } = loaded
      const batch = existing?.batch ?? results.find(b => b.id === r.batchId)
      const kind = r.action === 'render' ? 'video' : 'frame'
      const artifact = batch?.artifacts.find(a => a.kind === kind)
      if (!batch || !artifact || !r.inspectionId || batch.action !== r.action || r.sourceHash !== snap.meta.sha256 ||
          r.instanceId !== batch.options.instanceId || r.inspectionId !== batch.options.inspectionId || artifact.sha256 !== r.mediaHash) unavailable()
      const poster = batch.artifacts.find(a => a.kind === 'poster')?.sha256
      if (r.posterHash !== undefined && r.posterHash !== poster) unavailable()
      if (r.videoBatchId !== undefined && r.videoBatchId !== batch.options.videoBatchId) unavailable()
      if (existing) {
        if (!target) {
          existing.earlierCalls ??= []
          existing.earlierCalls.push(existing.item.callId)
          // Keep the position of the latest valid receipt without rebuilding the card.
          items.delete(batch.id)
          items.set(batch.id, existing)
        }
        existing.item.callId = r.callId
        continue
      }
      const matches = (b: Batch) => b.options.inspectionId === r.inspectionId && b.options.instanceId === r.instanceId &&
        b.report.duration === batch.report.duration
      const inspection = results.find(b => b.action === 'inspect' && b.id === r.inspectionId)
      if (!inspection || batch.options.videoBatchId && !results.some(parent => parent.id === batch.options.videoBatchId &&
          parent.options.inspectionId === r.inspectionId)) unavailable()
      const frames = results.flatMap(b => {
        if (kind !== 'video' || !matches(b) || b.action !== 'frame' || b.options.videoBatchId !== batch.id ||
            b.options.video !== artifact.sha256 || b.options.preset !== batch.options.preset || b.report.actualTime === undefined) return []
        const still = b.artifacts.find(a => a.kind === 'frame')
        return still ? [{ batchId: b.id, actualTime: b.report.actualTime, sha256: still.sha256 }] : []
      }).sort((a, b) => a.actualTime - b.actualTime)
      const item: Lesson = {
        callId: r.callId, experimentId: r.experimentId, revision: r.revision, batchId: r.batchId, inspectionId: r.inspectionId,
        instanceId: r.instanceId, sha256: artifact.sha256, kind, bytes: artifact.bytes, createdAt: batch.createdAt,
        duration: batch.report.duration ?? 0, audio: batch.report.audio, actualTime: batch.report.actualTime,
        sceneClass: snap.meta.sceneClass, sourceHash: snap.meta.sha256, parameters: batch.options.parameters ?? {}, controls,
        frames, poster,
        readings: results.flatMap(b => matches(b) && readings.has(b.id) && b.report.measurement && typeof b.options.at === 'number'
          ? [{ at: b.options.at, ...b.report.measurement }] : []),
        layout: inspection.report.layout, chapters: [],
        warning: inspection.report.partial ? '局部检查 · Partial inspection' : inspection.report.layout === 'skipped_3d' ?
          '三维未自动检查 · 3D layout unchecked' : inspection.report.diagnostics.length || batch.report.diagnostics.length ?
            '存在诊断，需复核 · Review needed' : undefined,
        diagnostics: [...inspection.report.diagnostics, ...batch.report.diagnostics].slice(0, 8).map(d => `${d.code}${d.time == null ? '' : ` · ${d.time} s`}`),
      }
      const edit = edits.get(batch.id)
      if (edit && edit.mediaHash === item.sha256 && edit.revision === item.revision && edit.instanceId === item.instanceId &&
          edit.experimentId === item.experimentId && edit.inspectionId === item.inspectionId) {
        item.chapters = validateChapters(edit.chapters, item.duration)
      }
      for (const choice of choices.values()) {
        if (choice.batchId === batch.id && choice.experimentId === item.experimentId && choice.revision === item.revision && choice.step && choice.version) {
          item.selectionPending = { step: choice.step, version: choice.version }
        }
      }
      items.set(batch.id, { item, snap, batch, results })
    } catch {
      unavailableCalls[r.callId] = '快照或媒体记录不可用，请检查当前工作区和历史批次。'
    }
  }
  // A decoded child is a chapter marker, not another main card, unless chosen independently.
  if (!target) for (const [id, entry] of items) {
    const parent = entry.batch.options.videoBatchId
    if (parent && events.some(r => r.batchId === parent && r.action === 'render') && !entry.item.selectionPending) items.delete(id)
  }
  return items
}

export function resolveItem(entries: Map<string, Entry>, input: Reference): Entry {
  if (!input || typeof input !== 'object') invalid('请从当前会话选择结果。')
  const entry = entries.get(input.batchId)
  if (!entry || !sameRef(entry.item, input)) unavailable()
  return entry
}

export async function confirmed(cwd: string, item: Lesson) {
  const hint = item.selectionPending
  if (!hint) unavailable()
  parseCall({ action: 'notes', experimentId: item.experimentId, step: hint.step, expectedVersion: hint.version })
  const { selection: chosen, result, snap } = await selected(join(cwd, 'kd1-experiments', item.experimentId), item.experimentId, hint.step)
  if (snap.meta.sha256 !== item.sourceHash || chosen.version !== hint.version || chosen.batchId !== item.batchId || chosen.instanceId !== item.instanceId ||
      chosen.revision !== item.revision || chosen.inspectionId !== item.inspectionId ||
      !result.artifacts.some(a => a.kind === item.kind && a.sha256 === item.sha256)) unavailable()
  const { step, version, question, explanation, reasoning, observation, limitations, reviewedAt, reviewedSha256 } = chosen
  return { ...item, selection: { step, version, question, explanation, reasoning, observation, limitations, reviewedAt, reviewedSha256 },
    chapters: chosen.chapters ? validateChapters(chosen.chapters, item.duration) : item.chapters }
}

export async function readMedium(entry: Entry, kind: unknown, hash: unknown) {
  const { item, snap, batch, results } = entry
  if (kind !== 'video' && kind !== 'poster' && kind !== 'frame') invalid('不支持此媒体类型。')
  let source = batch
  if (kind === 'frame' && item.kind === 'video') {
    const frame = item.frames.find(f => f.sha256 === hash)
    if (!frame) unavailable()
    source = results.find(b => b.id === frame.batchId)!
  }
  const media = source.artifacts.find(a => a.kind === kind && a.sha256 === hash)
  if (!media || media.bytes > (kind === 'video' ? 32 : 16) * 1024 ** 2) unavailable()
  return mediaBytes(snap, source, media)
}
