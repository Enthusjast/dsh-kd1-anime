import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PluginConfig } from '../config.js'
import { Failure, invalid } from '../contracts.js'
import { bounded, digest, directory, hasCode } from '../results/media.js'
import { workerIdentity } from '../runtime/identity.js'
import { timed } from '../runtime/timing.js'
import { workspace } from '../runtime/index.js'
import { isolate } from '../runtime/isolation.js'
import { isolationAvailable, isolationPlatform } from '../runtime/capability.js'
import { collectMedia, collectReview, verifyVideo, type Run, type Verification } from './media.js'
import { evidence, frameTime, invalidMedia, reviewTimes, sheetNames, type Execution, type Moment, type SceneCall, type SceneRequest } from './protocol.js'
import { declarations, instance } from './parameters.js'
import { describe } from './history.js'
import { saveLesson } from './selection.js'
import { batchKey, batches, commit, decodedOptions, files, findSource, fullInspection, mediaBytes, numbers, readiness, sceneId, snapshot, sourceBytes,
  type Batch, type Snapshot, type Source } from './store.js'

type Guard = { sha256: string; assets: Record<string, string> }
type Reviews = { requested: Moment[]; frames: Map<number, Batch> }

function targets(experimentId: string, revision: number, frame: Batch, sha256: string, inspection?: Batch) {
  if (!inspection || !fullInspection(inspection) || !inspection.report.temporalCoverage || inspection.report.duration !== frame.report.duration) return {}
  const { instanceId, videoBatchId } = frame.options
  const reviewTarget = { experimentId, revision, inspectionId: inspection.id, batchId: frame.id,
    ...(instanceId && { instanceId }), reviewedAt: frame.report.actualTime, reviewedSha256: sha256 }
  return { reviewTarget, ...(videoBatchId && { videoTarget: { ...reviewTarget, batchId: videoBatchId, reviewFrameId: frame.id } }) }
}

function reviewIndex(cwd: string, experimentId: string, snap: Snapshot, movie: Batch, reviews: Reviews, inspection?: Batch) {
  const reviewFrames = []
  const missingReviewFrames = []
  for (const requestedAt of reviews.requested) {
    const frame = movie.report.duration && reviews.frames.get(frameTime(requestedAt, movie.report.duration))
    if (!frame) {
      missingReviewFrames.push(requestedAt)
      continue
    }
    const { sha256, path } = files(cwd, snap, frame)[0]!
    reviewFrames.push({ requestedAt, actualTime: frame.report.actualTime, batchId: frame.id, sha256, path,
      ...targets(experimentId, snap.number, frame, sha256, inspection) })
  }
  return { reviewFrames, ...(missingReviewFrames.length > 0 && { missingReviewFrames }) }
}

function result(cwd: string, experimentId: string, snap: Snapshot, batch: Batch, cached: boolean, inspection?: Batch, reviews?: Reviews) {
  const artifacts = files(cwd, snap, batch)
  const still = batch.action === 'frame' && artifacts.find(item => item.kind === 'frame')
  return {
    action: batch.action, experimentId, revision: snap.number, ...snap.meta,
    snapshotPath: relative(cwd, join(snap.dir, 'scene.py')), batchId: batch.id,
    ...batch.options, ...evidence(batch.report), cached, artifacts, readiness: readiness(batch, inspection),
    ...(still && targets(experimentId, snap.number, batch, still.sha256, inspection)),
    ...(reviews && reviewIndex(cwd, experimentId, snap, batch, reviews, inspection)),
    ...(inspection && { inspectionCoverage: inspection.report.temporalCoverage ?? 'unknown',
      inspectionLayout: inspection.report.layout, inspectionDiagnostics: inspection.report.diagnostics }),
    provenance: batch.action === 'measure' ? 'scene_calculation' : batch.options.video ? 'decoded_video' : 'source_snapshot',
    review: batch.action === 'measure' ? '场景计算值，未经独立验算，不代表数学证明。' :
      '布局和时间线为场景侧采样报告；仅媒体经过独立解码校验，不代表数学证明或视觉复核。',
  }
}

async function matchingBatch(history: Batch[], action: Batch['action'], key: string, snap: Snapshot) {
  for (const item of history) {
    if (item.action !== action || item.key !== key || (!item.artifacts.length && action !== 'measure')) continue
    try {
      let video: Buffer | undefined
      for (const artifact of item.artifacts) {
        const bytes = await mediaBytes(snap, item, artifact)
        if (artifact.kind === 'video') video = bytes
      }
      return { batch: item, video }
    } catch (error) {
      if (!hasCode(error, 'ENOENT', 'invalid_file', 'invalid_media')) throw error
    }
  }
}

async function runScene(cwd: string, ctx: Context, agent: Agent, settings: PluginConfig, args: Execution, signal: AbortSignal, guard?: Guard) {
  const check = async () => {
    signal.throwIfAborted()
    if (await workspace(ctx, agent, signal) !== cwd) throw new Failure('permission_denied', '工作区已切换。')
    if (!settings.pythonScenes) throw new Failure('execution_denied', '原生 Python 执行授权已撤销。')
    signal.throwIfAborted()
  }
  const inspect = args.action === 'inspect'
  const experimentId = inspect ? sceneId(args.source, args.sceneClass) : args.experimentId
  if (!experimentId.startsWith('scene_') || (inspect && args.experimentId && args.experimentId !== experimentId)) {
    invalid('请使用与源码、入口和工作区匹配的原生场景 ID。')
  }
  const identity = await workerIdentity(settings.python)
  const root = await directory(join(cwd, 'kd1-experiments'), inspect)
  const dir = await directory(join(root, experimentId), inspect)
  let parent: Snapshot | undefined
  let current: Snapshot | undefined
  let code: Buffer
  let meta: Source
  const assets = new Map<string, Buffer>()
  async function approved(folder: string, path: string, name: string, expected?: string) {
    const sha = settings.sceneAssets[join(dirname(path), name)]
    if (!sha || (expected !== undefined && sha !== expected)) throw new Failure('execution_denied', '该素材未获授权或授权已变更。')
    const bytes = await bounded(join(folder, name), 4 * 1024 ** 2)
    if (digest(bytes) !== sha) throw new Failure('execution_denied', '素材摘要与已批准内容不一致。')
    assets.set(name, bytes)
    return sha
  }
  if (inspect) {
    const revisions = await numbers(dir)
    const n = args.baseRevision ?? revisions[0]
    if (n) parent = await snapshot(dir, n)
    code = await sourceBytes(join(cwd, args.source))
    meta = { protocol: 1, source: args.source, sceneClass: args.sceneClass, sha256: digest(code), environment: identity,
      ...(n !== undefined && { baseRevision: n }) }
    if (args.assets) {
      meta.assets = {}
      for (const name of args.assets.toSorted()) meta.assets[name] = await approved(join(cwd, dirname(args.source)), args.source, name)
    }
    if (guard && (meta.sha256 !== guard.sha256 || Object.keys(meta.assets ?? {}).length !== Object.keys(guard.assets).length ||
        Object.entries(guard.assets).some(([name, sha]) => meta.assets?.[name] !== sha))) {
      throw new Failure('source_changed', '工作副本或素材已改变，请重新检查后再调参。')
    }
    current = await findSource(dir, meta, revisions)
    if (current) meta = current.meta
  } else {
    current = await snapshot(dir, args.revision)
    code = current.code
    meta = current.meta
    if (meta.environment !== identity) throw new Failure('environment_changed', '执行环境与源码检查时不同，请重新 inspect。')
    for (const [name, sha] of Object.entries(meta.assets ?? {})) {
      await approved(join(current.dir, 'assets'), meta.source, name, sha)
    }
  }
  let history = current ? await batches(current) : []
  let options: Batch['options'] = {}
  let inspection: Batch | undefined
  let duration: number | undefined
  let changes = {}
  if (inspect) {
    const controls = declarations(code)
    let base
    if (args.baseInstanceId && parent) {
      const previous = parent.number === current?.number ? history : await batches(parent)
      base = previous.find(b => b.options.instanceId === args.baseInstanceId && fullInspection(b))?.options.parameters
      if (!base || declarations(parent.code).some(c => !controls.some(next => c.name === next.name && next.unit === c.unit))) {
        invalid('基准参数实例不存在、缺少完整检查或单位已改变。')
      }
    }
    const { instanceId, parameters, ...comparison } = instance(controls, args.parameters, base)
    changes = comparison
    if (instanceId) options = { instanceId, parameters }
    if (args.times) options.times = args.times
    options.strategy = args.strategy ?? 'fast'
  } else {
    const inspections = history.filter(b => b.action === 'inspect' && b.artifacts.length)
    const identities = new Set(inspections.map(b => b.options.instanceId))
    if (!args.instanceId && identities.size > 1) invalid('此修订有多组参数。请用 describe 查找并指定 instanceId。')
    const id = args.instanceId ?? inspections[0]?.options.instanceId
    history = history.filter(b => b.options.instanceId === id)
    const candidates = inspections.filter(b => b.options.instanceId === id)
    inspection = args.inspectionId ? candidates.find(b => b.id === args.inspectionId) :
      candidates.find(fullInspection) ?? candidates[0]
    if (!inspection) invalid('此修订或参数实例没有匹配的有效分镜，请重新 inspect。')
    if (id) options = { instanceId: id, parameters: inspection.options.parameters }
    options.inspectionId = inspection.id
    if (args.action === 'measure') {
      if (!fullInspection(inspection)) throw new Failure('inspection_required', '此修订缺少完整检查。请重新 inspect，省略 times 或加入 end。')
      duration = inspection.report.duration!
      if (args.at > duration) throw new Failure('time_out_of_range', `场景计算时刻须在 0 到 ${duration} 秒之间。`)
      options.at = args.at
      if (args.quantities) options.quantities = args.quantities
    } else {
      options.preset = args.preset ?? 'draft'
      if (args.action === 'render') options.strategy = args.strategy ?? 'fast'
    }
  }
  let input = code
  const { instanceId: _id, inspectionId: _basis, ...worker } = options
  let request: SceneRequest = { action: args.action, sceneClass: meta.sceneClass, ...worker, duration,
    ...(assets.size && { assets: [...assets.keys()] }) }
  if (args.action === 'frame') {
    options.at = args.at
    request.at = args.at
    const movie = history.find(item => item.action === 'render' && item.options.inspectionId === options.inspectionId &&
      (args.preset === undefined || args.preset === item.options.preset) &&
      item.artifacts.some(a => a.kind === 'video' && (!args.videoSha256 || a.sha256 === args.videoSha256)))
    if (args.videoSha256 && !movie) invalid('找不到匹配此修订、参数、检查批次和清晰度的视频摘要。')
    if (movie && current) {
      const video = movie.artifacts.find(a => a.kind === 'video')!
      input = await mediaBytes(current, movie, video)
      options = decodedOptions(movie, args.at)
      changes = { at: args.at }
      request = { action: 'decode', preset: options.preset, at: args.at }
    }
  }
  // Review requests never enter the scene sandbox or the render key.
  const reviews: Reviews | undefined = args.action === 'render' && args.reviewFrames ?
    { requested: args.reviewFrames, frames: new Map() } : undefined
  const key = batchKey(meta, args.action, options, duration)
  const hit = current && await matchingBatch(history, args.action, key, current)
  let missing: number[] | undefined
  if (hit && current) {
    if (reviews) {
      if (!hit.video || !hit.batch.report.duration) invalidMedia()
      missing = []
      for (const at of reviewTimes(reviews.requested, hit.batch.report.duration)) {
        const frameKey = batchKey(meta, 'frame', decodedOptions(hit.batch, at))
        const saved = await matchingBatch(history, 'frame', frameKey, current)
        if (saved) reviews.frames.set(at, saved.batch)
        else missing.push(at)
      }
    }
    if (!missing?.length) {
      if (!await isolationAvailable(settings.python)) throw new Failure('execution_denied', '隔离环境不可用，仅可通过 describe 查询历史。')
      await check()
      return { ...result(cwd, experimentId, current, hit.batch, true, inspection, reviews), ...changes }
    }
  } else if (reviews && inspection?.report.duration) {
    reviewTimes(reviews.requested, inspection.report.duration)
  }
  const attempts = await directory(join(root, 'attempts'), true)
  const attempt = await mkdtemp(join(attempts, 'scene-'))
  try {
    const publish = join(attempt, 'publish')
    const run: Run = async (operation, data) => {
      await check()
      const sandbox = await mkdtemp(join(attempt, 'run-'))
      const stage = (name: string, bytes: Buffer) => writeFile(join(sandbox, name), bytes, { mode: 0o400, flag: 'wx', signal })
      if (operation.action === 'sheets') {
        if (typeof data !== 'function' || operation.assets) invalidMedia()
        for (const [i, file] of sheetNames(operation.sampleCount!).entries()) {
          await check()
          await stage(file, await data(i + 1))
        }
      } else {
        if (typeof data === 'function') invalidMedia()
        const file = operation.action === 'png' ? 'input.png' :
          ['verify', 'decode'].includes(operation.action) ? 'input.mp4' : 'scene.py'
        await stage(file, data)
        if (operation.assets) for (const [name, bytes] of assets) await stage(name, bytes)
      }
      await timed(operation.action, 'isolate', () => isolate(ctx, agent, signal, settings, sandbox, operation))
      return directory(join(sandbox, 'out'))
    }
    let batch: Batch
    let verification: Verification | undefined
    if (hit) {
      batch = hit.batch
      verification = await verifyVideo(run, hit.video!, batch.options.preset, batch.report.duration!, missing)
      if (batch.report.audio !== undefined && batch.report.audio !== verification.facts.audio) invalidMedia()
    } else {
      const staged = await directory(publish, true)
      const collected = await timed(args.action, 'collect', () => collectMedia(run, staged, request, input, reviews?.requested))
      verification = collected.verification
      batch = { action: args.action, key, id: randomUUID(), createdAt: Date.now(),
        snapshot: digest(JSON.stringify(meta)), options, report: collected.report, artifacts: collected.artifacts }
    }
    if (identity !== await workerIdentity(settings.python)) throw new Failure('environment_changed', '运行期间绘图环境发生变化，未发布。')
    if (!current && assets.size) {
      const folder = await directory(join(attempt, 'revision'), true)
      const saved = await directory(join(folder, 'assets'), true)
      for (const [name, bytes] of assets) await writeFile(join(saved, name), bytes, { mode: 0o400, flag: 'wx', signal })
    }
    // Publish the verified parent first. Cancellation or disk pressure can leave
    // fewer children, never a review frame pointing at an uncommitted movie.
    const published = hit ? current! : await timed(args.action, 'commit', () => commit(dir, attempt, code, meta, parent, current, batch, check))
    if (reviews && verification?.facts.reviewTimes) {
      for (const [index, at] of verification.facts.reviewTimes.entries()) {
        if (at === null) continue
        await check()
        try {
          const media = await collectReview(verification, await directory(publish, true), index + 1, at)
          if (!media) continue
          const options = decodedOptions(batch, at)
          const frame: Batch = { action: 'frame', id: randomUUID(), key: batchKey(meta, 'frame', options),
            createdAt: Date.now(), snapshot: published.hash, options, ...media }
          await timed('frame', 'commit', () => commit(dir, attempt, code, meta, undefined, published, frame, check))
          reviews.frames.set(at, frame)
        } catch (error) {
          if (!hasCode(error, 'ENOSPC', 'EDQUOT')) throw error
          await rm(publish, { recursive: true, force: true })
        }
      }
      await check()
    }
    return { ...result(cwd, experimentId, published, batch, !!hit, inspection, reviews), ...changes }
  } finally {
    await directory(attempts)
    await rm(attempt, { recursive: true, force: true })
  }
}

export async function scene(ctx: Context, agent: Agent, settings: PluginConfig, args: SceneCall, signal: AbortSignal, guard?: Guard) {
  try {
    if (args.action === 'describe') {
      const cwd = await workspace(ctx, agent, signal, true)
      const history = await describe(cwd, args, signal)
      if (await workspace(ctx, agent, signal, true) !== cwd) throw new Failure('permission_denied', '工作区已切换。')
      return history
    }
    if (args.action === 'select' || args.action === 'notes') {
      const header = agent.session.header
      if (header.delegationDepth || header.origin === 'subagent') throw new Failure('permission_denied', '仅主讲可以选择版本和导出笔记。')
      const cwd = await workspace(ctx, agent, signal)
      return await saveLesson(cwd, args, async () => {
        if (await workspace(ctx, agent, signal) !== cwd) throw new Failure('permission_denied', '工作区已切换。')
      })
    }
    if (!settings.pythonScenes || !isolationPlatform()) throw new Failure('execution_denied', '未授权或平台不支持原生 Python 隔离执行。仅可查询历史或交付未运行的源码。')
    const deadline = AbortSignal.timeout(args.action === 'measure' ? Math.min(settings.timeoutMs, 10000) : settings.timeoutMs)
    const revoked = new AbortController()
    const control = AbortSignal.any([signal, deadline, revoked.signal])
    const stop = agent.ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'sandbox/mode' && event.data.mode === 'read-only') {
        revoked.abort(new Failure('read_only', '工作区写入授权已撤销，场景操作已停止。'))
      }
    })
    try {
      return await runScene(await workspace(ctx, agent, control), ctx, agent, settings, args, control, guard)
    } catch (error) {
      if (deadline.aborted) throw new Failure('timeout', '场景执行超时，已停止本次操作。')
      revoked.signal.throwIfAborted()
      throw error
    } finally { stop() }
  } catch (error) {
    signal.throwIfAborted()
    if (hasCode(error, 'ENOENT')) invalid('源码、实验、修订或所需文件不存在。')
    if (hasCode(error, 'EACCES', 'EPERM', 'EROFS', 'ELOOP', 'ENOTDIR')) throw new Failure('permission_denied', '无法访问本地目录或场景文件。')
    if (hasCode(error, 'ENOSPC', 'EDQUOT')) throw new Failure('storage_full', '保存场景的空间不足。')
    throw error
  }
}
