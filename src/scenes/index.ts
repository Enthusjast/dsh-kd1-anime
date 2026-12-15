import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PluginConfig } from '../config.js'
import { Failure, invalid } from '../contracts.js'
import { bounded, digest, directory, hasCode } from '../results/media.js'
import { workerIdentity } from '../runtime/identity.js'
import { workspace } from '../runtime/index.js'
import { isolate } from '../runtime/isolation.js'
import { isolationAvailable, isolationPlatform } from '../runtime/capability.js'
import { collectMedia, type Run } from './media.js'
import { evidence, type Execution, type SceneCall, type SceneRequest } from './protocol.js'
import { declarations, instance } from './parameters.js'
import { describe } from './history.js'
import { saveLesson } from './selection.js'
import { batchKey, batches, commit, files, findSource, fullInspection, mediaBytes, numbers, readiness, sceneId, snapshot, sourceBytes,
  type Batch, type Snapshot, type Source } from './store.js'

function result(cwd: string, experimentId: string, snap: Snapshot, batch: Batch, cached: boolean, inspection?: Batch) {
  const artifacts = files(cwd, snap, batch)
  const still = batch.action === 'frame' && artifacts.find(item => item.kind === 'frame')
  return {
    action: batch.action, experimentId, revision: snap.number, ...snap.meta,
    snapshotPath: relative(cwd, join(snap.dir, 'scene.py')), batchId: batch.id,
    ...batch.options, ...evidence(batch.report), cached, artifacts, readiness: readiness(batch, inspection),
    ...(still && inspection && fullInspection(inspection) && { reviewTarget: {
      experimentId, revision: snap.number, inspectionId: inspection.id, batchId: batch.id,
      ...(batch.options.instanceId && { instanceId: batch.options.instanceId }),
      reviewedAt: batch.report.actualTime, reviewedSha256: still.sha256,
    } }),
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
      for (const artifact of item.artifacts) await mediaBytes(snap, item, artifact)
      return item
    } catch (error) {
      if (!hasCode(error, 'ENOENT', 'invalid_file', 'invalid_media')) throw error
    }
  }
}

async function runScene(cwd: string, ctx: Context, agent: Agent, settings: PluginConfig, args: Execution, signal: AbortSignal) {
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
    const movie = history.find(item => item.action === 'render' && (!args.inspectionId || item.options.inspectionId === args.inspectionId) &&
      (args.preset === undefined || args.preset === item.options.preset) &&
      item.artifacts.some(a => a.kind === 'video' && (!args.videoSha256 || a.sha256 === args.videoSha256)))
    if (args.videoSha256 && !movie) invalid('找不到匹配此修订、参数和清晰度的视频摘要。')
    if (movie && current) {
      const video = movie.artifacts.find(a => a.kind === 'video')!
      input = await mediaBytes(current, movie, video)
      options.video = video.sha256
      options.videoBatchId = movie.id
      options.preset = movie.options.preset
      request = { action: 'decode', preset: options.preset, at: args.at }
    }
  }
  const key = batchKey(meta, args.action, options, duration)
  if (current) {
    const hit = await matchingBatch(history, args.action, key, current)
    if (hit) {
      if (!await isolationAvailable(settings.python)) throw new Failure('execution_denied', '隔离环境不可用，仅可通过 describe 查询历史。')
      await check()
      return { ...result(cwd, experimentId, current, hit, true, inspection), ...changes }
    }
  }
  const attempts = await directory(join(root, 'attempts'), true)
  const attempt = await mkdtemp(join(attempts, 'scene-'))
  try {
    const publish = await directory(join(attempt, 'publish'), true)
    const run: Run = async (operation, data) => {
      await check()
      const sandbox = await mkdtemp(join(attempt, 'run-'))
      const file = operation.action === 'png' ? 'input.png' :
        ['verify', 'decode'].includes(operation.action) ? 'input.mp4' : 'scene.py'
      await writeFile(join(sandbox, file), data, { mode: 0o400, flag: 'wx', signal })
      if (operation.assets) {
        for (const [name, bytes] of assets) await writeFile(join(sandbox, name), bytes, { mode: 0o400, flag: 'wx', signal })
      }
      await isolate(ctx, agent, signal, settings, sandbox, operation)
      return directory(join(sandbox, 'out'))
    }
    const { report, artifacts } = await collectMedia(run, publish, request, input)
    const batch: Batch = { action: args.action, key, id: randomUUID(), createdAt: Date.now(),
      snapshot: digest(JSON.stringify(meta)), options, report, artifacts }
    if (identity !== await workerIdentity(settings.python)) throw new Failure('environment_changed', '运行期间绘图环境发生变化，未发布。')
    if (!current && assets.size) {
      const folder = await directory(join(attempt, 'revision'), true)
      const saved = await directory(join(folder, 'assets'), true)
      for (const [name, bytes] of assets) await writeFile(join(saved, name), bytes, { mode: 0o400, flag: 'wx', signal })
    }
    const published = await commit(dir, attempt, code, meta, parent, current, batch, check)
    return { ...result(cwd, experimentId, published, batch, false, inspection), ...changes }
  } finally {
    await directory(attempts)
    await rm(attempt, { recursive: true, force: true })
  }
}

export async function scene(ctx: Context, agent: Agent, settings: PluginConfig, args: SceneCall, signal: AbortSignal) {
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
      return await runScene(await workspace(ctx, agent, control), ctx, agent, settings, args, control)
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
