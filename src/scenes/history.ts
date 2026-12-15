import { join, relative } from 'node:path'
import { Failure, invalid } from '../contracts.js'
import { digest, directory, hasCode } from '../results/media.js'
import { declarations } from './parameters.js'
import { rejectLegacy, type Query } from './protocol.js'
import { selected } from './selection.js'
import { batches, files, fullInspection, mediaBytes, numbers, readiness, snapshot, sourceBytes, type Batch } from './store.js'

function pageKey(cwd: string, args: Query) {
  return digest(JSON.stringify([cwd, args.experimentId, args.revision, args.operation, args.instanceId]))
}

function pageStart(cwd: string, args: Query) {
  if (!args.cursor) return
  const [key, revision, id] = Buffer.from(args.cursor, 'base64url').toString().split(':')
  if (key !== pageKey(cwd, args) || !revision || !/^\d{1,9}$/.test(revision) || !id) invalid('游标不属于本次查询。')
  return { revision: Number(revision), id }
}

async function lookup(dir: string, args: Query, revisions: number[], cursor?: number) {
  if (args.step) return selected(dir, args.experimentId, args.step)
  const pinned = cursor ?? args.revision
  const candidates = pinned ? [pinned] : revisions
  let latest
  for (const n of candidates) {
    const snap = await snapshot(dir, n)
    const history = await batches(snap)
    const match = (b: Batch) => !args.instanceId || args.instanceId === b.options.instanceId
    if (args.batchId) {
      if (history.some(b => match(b) && b.id === args.batchId && (!args.operation || b.action === args.operation))) return { snap, history }
    } else if (history.some(match)) {
      latest ??= { snap, history }
      if (pinned || history.some(b => match(b) && fullInspection(b) && !b.report.diagnostics.length)) return { snap, history }
    }
  }
  if (args.batchId) throw new Failure('batch_missing', '该批次不属于指定的实验、修订、操作或参数实例。')
  if (!latest) invalid('该实验没有匹配的修订或参数实例。')
  return latest
}

export async function describe(cwd: string, args: Query, signal?: AbortSignal) {
  const { experimentId, lightweight } = args
  rejectLegacy(experimentId)
  signal?.throwIfAborted()
  const dir = await directory(join(cwd, 'kd1-experiments', experimentId))
  const revisions = await numbers(dir)
  const cursor = pageStart(cwd, args)
  const found = await lookup(dir, args, revisions, cursor?.revision)
  const { snap, history } = found
  const selection = 'selection' in found ? found.selection : undefined
  const target = selection?.batchId ?? args.batchId
  const matches = history.filter(b => (!target || b.id === target) && (!args.operation || args.operation === b.action) &&
    (!args.instanceId || args.instanceId === b.options.instanceId))
  const offset = cursor ? matches.findIndex(b => b.id === cursor.id) + 1 : 0
  if (cursor && !offset) invalid('游标对应的批次已不可用，请重新查询。')
  const page = matches.slice(offset, offset + (args.limit ?? 12))
  const results = []
  let mediaBytesRead = 0
  for (const batch of page) {
    signal?.throwIfAborted()
    const artifacts = files(cwd, snap, batch)
    let unavailable = false
    if (!lightweight && !selection) for (const artifact of batch.artifacts) {
      signal?.throwIfAborted()
      try { mediaBytesRead += (await mediaBytes(snap, batch, artifact)).length }
      catch (error) {
        if (!hasCode(error, 'ENOENT', 'invalid_media', 'invalid_file')) throw error
        unavailable = true
        Object.assign(artifacts[batch.artifacts.indexOf(artifact)]!, { unavailable: true })
      }
    }
    const { report } = batch
    const facts = readiness(batch, history.find(b => b.id === batch.options.inspectionId))
    results.push({ id: batch.id, createdAt: batch.createdAt, action: batch.action, options: batch.options,
      ...report, temporalCoverage: report.temporalCoverage ?? 'unknown', partial: report.partial === true,
      ...(batch.action === 'measure' && { provenance: 'scene_calculation' }),
      readiness: selection ? { state: 'selected', missing: [], selected: true } : unavailable || lightweight ?
        { state: 'missing', missing: [...facts.missing, 'media_verification'] } : facts,
      media: lightweight ? 'unverified' : unavailable ? 'unavailable' : 'verified', artifacts })
  }
  signal?.throwIfAborted()
  let editingSource
  try {
    const sha256 = digest(await sourceBytes(join(cwd, snap.meta.source)))
    editingSource = { sha256, matchesSnapshot: sha256 === snap.meta.sha256 }
  } catch (error) {
    if (!hasCode(error, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'unsafe_path', 'invalid_file', 'invalid_arguments')) throw error
    editingSource = { unavailable: true }
  }
  signal?.throwIfAborted()
  const more = offset + page.length < matches.length
  return { action: args.action, experimentId, revision: snap.number, revisions: revisions.slice(0, 100), total: revisions.length,
    latestRevision: revisions[0], editingSource, lookup: selection ? 'selected' : target ? 'exact' : args.revision ? 'revision' :
      history.some(b => fullInspection(b) && !b.report.diagnostics.length) ? 'latest_complete' : 'latest_attempt',
    ...snap.meta, snapshotPath: relative(cwd, join(snap.dir, 'scene.py')), results, totalResults: matches.length,
    ...(history.some(b => b.options.instanceId) && { controls: declarations(snap.code) }),
    ...(selection ? { selection } : { mediaBytesRead }),
    ...(more && { nextCursor: Buffer.from(`${pageKey(cwd, args)}:${snap.number}:${page.at(-1)!.id}`).toString('base64url') }) }
}
