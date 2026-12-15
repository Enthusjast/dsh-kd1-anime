import { readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { Failure, invalid } from '../contracts.js'
import { bounded, digest, directory, hasCode } from '../results/media.js'
import { frameTime, parseCall, sheetNames, validateReport, type Moment, type Report, type Strategy } from './protocol.js'
import { declarations, instance, type Values } from './parameters.js'

export type Source = {
  protocol: 1; source: string; sceneClass: string; sha256: string; environment: string; baseRevision?: number
  assets?: Record<string, string>
}
export type Artifact = {
  kind: 'storyboard' | 'frame' | 'poster' | 'video'; file: string; sha256: string; bytes: number; width: number; height: number
}
export type Batch = {
  id: string; createdAt: number; key: string; action: 'inspect' | 'render' | 'frame' | 'measure'; snapshot: string; report: Report
  options: { times?: (number | 'end')[]; at?: number | 'end'; quantities?: string[]; preset?: 'draft' | 'final'; video?: string
    strategy?: Strategy; instanceId?: string; parameters?: Values; inspectionId?: string; videoBatchId?: string }
  artifacts: Artifact[]
}
export type Snapshot = { dir: string; number: number; meta: Source; code: Buffer; hash: string }

export function sceneId(source: string, sceneClass: string) {
  return 'scene_' + digest(JSON.stringify([source, sceneClass])).slice(0, 32)
}

export async function sourceBytes(path: string) {
  const data = await bounded(path, 128 * 1024)
  if (data.includes(0)) invalid('场景源码不能含 NUL。')
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch { invalid('场景必须是 UTF-8 Python 文本。') }
  return data
}

function corrupted(): never {
  throw new Failure('invalid_revision', '源码修订或检查记录损坏，不能据此执行或交付。')
}

export async function record<T>(file: string) {
  const bytes = await bounded(file, 131072)
  try {
    const { body, checksum } = JSON.parse(bytes.toString('utf8'))
    if (!body || checksum !== digest(JSON.stringify(body))) corrupted()
    return body as T
  } catch { corrupted() }
}

export async function save(file: string, body: object) {
  await writeFile(file, JSON.stringify({ body, checksum: digest(JSON.stringify(body)) }), { flag: 'wx', mode: 0o600 })
}

export async function numbers(dir: string) {
  const entries = await readdir(await directory(dir), { withFileTypes: true })
  return entries.filter(e => e.isDirectory() && /^[1-9]\d{0,8}$/.test(e.name)).map(e => Number(e.name)).sort((a, b) => b - a)
}

export async function snapshot(dir: string, number: number): Promise<Snapshot> {
  const folder = await directory(join(dir, String(number)))
  const meta = await record<Source>(join(folder, 'source.json'))
  if (meta.protocol !== 1 || !/^[a-f0-9]{64}$/.test(meta.environment) ||
      Object.keys(meta).some(key => !['protocol', 'source', 'sceneClass', 'environment', 'sha256', 'baseRevision', 'assets'].includes(key)) ||
      basename(dir) !== sceneId(meta.source, meta.sceneClass) ||
      (meta.baseRevision !== undefined && (!Number.isInteger(meta.baseRevision) || meta.baseRevision < 1 || meta.baseRevision >= number))) corrupted()
  parseCall({ action: 'inspect', source: meta.source, sceneClass: meta.sceneClass,
    ...(meta.assets && { assets: Object.keys(meta.assets) }) })
  const code = await sourceBytes(join(folder, 'scene.py'))
  if (digest(code) !== meta.sha256) corrupted()
  return { dir: folder, number, meta, code, hash: digest(JSON.stringify(meta)) }
}

export async function findSource(dir: string, meta: Source, revisions: number[]) {
  for (const n of revisions) {
    const previous = await record<Source>(join(dir, String(n), 'source.json'))
    if (previous.sha256 === meta.sha256 && previous.environment === meta.environment &&
        JSON.stringify(previous.assets) === JSON.stringify(meta.assets)) return snapshot(dir, n)
  }
}

export function batchKey(meta: Source, action: Batch['action'], options: Batch['options'], duration?: number) {
  const inputs = action === 'measure' ? { ...options, duration } : options
  return digest(JSON.stringify([meta.sha256, meta.sceneClass, meta.assets, meta.environment, action, inputs]))
}

// Single and batched decodes must construct the same key, even for different
// requests within a held tick. The public result retains the requested time.
export function decodedOptions(movie: Batch, requested: Moment): Batch['options'] {
  const { instanceId, parameters, inspectionId, preset } = movie.options
  const duration = movie.report.duration!
  const at = requested !== 'end' && requested >= duration ? requested : frameTime(requested, duration)
  return { ...(instanceId && { instanceId, parameters }), inspectionId, preset, at,
    video: movie.artifacts.find(a => a.kind === 'video')!.sha256, videoBatchId: movie.id }
}

export async function batches(snap: Snapshot) {
  const folder = await directory(join(snap.dir, 'results'))
  const entries = await readdir(folder, { withFileTypes: true })
  const result: Batch[] = []
  let controls: ReturnType<typeof declarations> | undefined
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) continue
    const batch = await record<Batch>(join(folder, entry.name, 'batch.json'))
    if (batch.id !== entry.name || batch.snapshot !== snap.hash || !Number.isSafeInteger(batch.createdAt) ||
        !['inspect', 'frame', 'render', 'measure'].includes(batch.action) ||
        !Array.isArray(batch.artifacts) || batch.artifacts.length > 6 || !batch.options ||
        batch.artifacts.some(a => !a || !/^(?:sheet(?:-[2-6])?|poster|frame)\.png$|^video\.mp4$/.test(a.file) ||
          !/^[0-9a-f]{64}$/.test(a.sha256) || !['storyboard', 'video', 'poster', 'frame'].includes(a.kind))) corrupted()
    const { video, videoBatchId, parameters, instanceId, inspectionId, ...options } = batch.options
    if (videoBatchId !== undefined && (!video || typeof videoBatchId !== 'string')) corrupted()
    if (Object.keys(options).some(key => !['times', 'at', 'quantities', 'preset', 'strategy'].includes(key))) corrupted()
    if (video !== undefined && (batch.action !== 'frame' || typeof video !== 'string' || !/^[a-f0-9]{64}$/.test(video))) corrupted()
    if (parameters !== undefined || instanceId !== undefined) {
      controls ??= declarations(snap.code)
      if (!parameters || !instanceId || typeof parameters !== 'object' || Array.isArray(parameters) ||
          Object.keys(parameters).length !== controls.length || Object.values(parameters).some(v => !Number.isFinite(v)) ||
          instance(controls, parameters).instanceId !== instanceId) corrupted()
    }
    parseCall(batch.action === 'inspect'
      ? { ...options, action: batch.action, source: snap.meta.source, sceneClass: snap.meta.sceneClass }
      : { ...options, action: batch.action, experimentId: basename(dirname(snap.dir)), revision: snap.number, ...(inspectionId && { inspectionId }) })
    if ((batch.action === 'inspect' && inspectionId !== undefined) ||
        (batch.artifacts.length || batch.action === 'measure') && batch.key !== batchKey(snap.meta, batch.action, batch.options, batch.report?.duration)) corrupted()
    if (batch.action === 'measure') {
      if (batch.artifacts.length || !batch.report?.measurement) corrupted()
      validateReport(batch.report, { action: batch.action, ...options, duration: batch.report.duration })
    } else validateReport(batch.report, { action: batch.action, ...options })
    if (batch.action === 'inspect' && batch.artifacts.length && !hasStoryboards(batch)) corrupted()
    result.push(batch)
  }
  const byId = new Map(result.map(b => [b.id, b]))
  for (const b of result) {
    if (b.options.inspectionId !== undefined) {
      const basis = byId.get(b.options.inspectionId)
      if (basis?.action !== 'inspect' || !basis.artifacts.length || basis.options.instanceId !== b.options.instanceId) corrupted()
    }
    if (b.options.videoBatchId !== undefined) {
      const movie = byId.get(b.options.videoBatchId)
      if (movie?.action !== 'render' || movie.options.instanceId !== b.options.instanceId || movie.options.preset !== b.options.preset ||
          !movie.artifacts.some(a => a.kind === 'video' && a.sha256 === b.options.video)) corrupted()
      if (b.artifacts.length && (!movie.report.duration || b.report.duration !== movie.report.duration ||
          b.artifacts.length !== 1 || b.artifacts[0]!.kind !== 'frame' || b.artifacts[0]!.file !== 'frame.png' ||
          b.report.actualTime !== frameTime(b.options.at!, movie.report.duration) || b.report.actualTime >= movie.report.duration)) corrupted()
    }
  }
  return result.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id, 'en'))
}

export function files(cwd: string, snap: Snapshot, batch: Batch) {
  const folder = join(snap.dir, 'results', batch.id)
  return batch.artifacts.map(({ file, ...info }, i) => ({ ...info, index: i + 1, path: relative(cwd, join(folder, file)) }))
}

export async function mediaBytes(snap: Snapshot, batch: Batch, artifact: Artifact) {
  const bytes = await bounded(join(snap.dir, 'results', batch.id, artifact.file), 32 * 1024 ** 2)
  if (artifact.bytes !== bytes.length || digest(bytes) !== artifact.sha256) throw new Failure('invalid_media', '已保存媒体摘要不匹配。')
  return bytes
}

// A new revision first appears with a complete inspection. Existing revisions only gain immutable batches.
export async function commit(dir: string, attempt: string, code: Buffer, meta: Source, parent: Snapshot | undefined,
  existing: Snapshot | undefined, batch: Batch, check: () => Promise<void>) {
  const staged = join(attempt, 'publish')
  const hash = digest(JSON.stringify(meta))
  if (parent && (await snapshot(dir, parent.number)).hash !== parent.hash) corrupted()
  await save(join(staged, 'batch.json'), batch)
  if (!existing) {
    const temp = await directory(join(attempt, 'revision'), true)
    const results = await directory(join(temp, 'results'), true)
    await save(join(temp, 'source.json'), meta)
    await writeFile(join(temp, 'scene.py'), code, { flag: 'wx', mode: 0o400 })
    await rename(staged, join(results, batch.id))
    for (;;) {
      const revisions = await numbers(dir)
      // Choose the candidate number from the same listing used for deduplication. A
      // concurrent publisher can then only win by occupying that very number.
      const concurrent = await findSource(dir, meta, revisions)
      if (concurrent) {
        existing = concurrent
        await rename(join(results, batch.id), staged)
        if (batch.snapshot !== concurrent.hash) {
          batch.snapshot = concurrent.hash
          await unlink(join(staged, 'batch.json'))
          await save(join(staged, 'batch.json'), batch)
        }
        break
      }
      const n = (revisions[0] ?? 0) + 1
      if (n > 999999999) throw new Failure('revision_limit', '修订号已达上限。')
      const folder = join(dir, String(n))
      await check()
      try {
        await rename(temp, folder)
        return { dir: folder, number: n, meta, code, hash }
      } catch (error) {
        if (!hasCode(error, 'EEXIST', 'ENOTEMPTY')) throw error
      }
    }
  }
  const live = await snapshot(dir, existing.number)
  if (live.hash !== existing.hash || batch.snapshot !== live.hash) corrupted()
  const results = await directory(join(live.dir, 'results'))
  if (batch.options.videoBatchId) {
    const movie = await record<Batch>(join(results, batch.options.videoBatchId, 'batch.json'))
    if (movie.id !== batch.options.videoBatchId || movie.snapshot !== live.hash || movie.action !== 'render' ||
        movie.options.inspectionId !== batch.options.inspectionId || movie.options.instanceId !== batch.options.instanceId ||
        movie.options.preset !== batch.options.preset || !movie.artifacts.some(a => a.kind === 'video' && a.sha256 === batch.options.video)) corrupted()
  }
  await check()
  await rename(staged, join(results, batch.id))
  return live
}

function hasStoryboards(b: Batch) {
  const count = b.report.sampledAt?.length
  if (!count) return false
  const files = sheetNames(count)
  return files.length === b.artifacts.length && b.artifacts.every((a, i) => a.kind === 'storyboard' && a.file === files[i])
}

export function fullInspection(b: Batch) {
  return b.action === 'inspect' && !b.report.partial && !!b.report.duration && b.report.layout !== 'unchecked' && hasStoryboards(b)
}

export function readiness(batch: Batch, inspection?: Batch) {
  const basis = batch.action === 'inspect' ? batch : inspection
  const missing = ['independent_reasoning', 'teaching_review']
  if (batch.action !== 'measure') missing.push('visual_review')
  const coverage = basis?.report.temporalCoverage
  if (!coverage) missing.push('temporal_coverage')
  else if (coverage.budgetExhausted || coverage.reasons.includes('truncated')) missing.push('coverage_budget')
  else if (!coverage.checkedFrames && basis?.report.layout !== 'skipped_3d') missing.push('frame_coverage')
  if (basis?.report.layout === 'skipped_3d') missing.push('3d_view_check')
  const incomplete = !basis || !fullInspection(basis)
  if (incomplete) missing.push('full_inspection')
  const state = batch.report.diagnostics.length || basis?.report.diagnostics.length ? 'needs_revision' :
    basis?.report.partial ? 'preview' : incomplete || !coverage?.checkedFrames || coverage.budgetExhausted ||
      coverage.reasons.includes('truncated') ? 'missing' : 'complete'
  return { state, missing }
}
