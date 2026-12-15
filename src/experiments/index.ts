import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Failure, invalid } from '../contracts.js'
import type { Args, Config, Operation, Parameters, Result } from '../contracts.js'
import { request, response, type Request } from '../protocol.js'
import { directory, hasCode } from '../results/media.js'
import { run, workspace } from '../runtime/index.js'
import { commitRevision, keys, lookup, publish, revision } from './store.js'

function merge(base: Parameters, changes: unknown) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) invalid('请提供参数变更对象。')
  const parameters = { ...base }
  for (const [name, value] of Object.entries(changes)) {
    if (!Object.hasOwn(base, name)) invalid('原场景没有参数 ' + name + '，请新建图解。')
    if (typeof base[name] !== typeof value) invalid('修改参数时不能改变类型：' + name)
    parameters[name] = value
  }
  return parameters
}

export async function execute(ctx: Context, agent: Agent, signal: AbortSignal, config: Config,
  operation: Operation, args: Args): Promise<Result> {
  const first = operation === 'visualize'
  const comparing = operation === 'compare'
  const view = comparing ? 'side_by_side' : 'graph'
  if (args.view !== undefined && args.view !== view) invalid('当前操作仅支持视图 ' + view)
  const experimentId = first ? 'exp_' + randomUUID() : args.experimentId
  if (typeof experimentId !== 'string' || !/^exp_[a-f0-9-]{36}$/.test(experimentId)) invalid('无效的 experimentId。')
  const selected = first ? 1 : comparing ? args.baseRevision : args.revision
  if (typeof selected !== 'number' || !Number.isInteger(selected) || selected < 1 || selected > 999999999) invalid('修订号必须是正整数。')
  const cwd = await workspace(ctx, agent, signal)
  try {
    const root = await directory(join(cwd, 'kd1-experiments'), true)
    const dir = join(root, experimentId)
    let parent: Request | undefined
    if (!first) parent = await revision(dir, selected)
    const base = parent?.parameters
    const input = request({
      protocolVersion: 2, requestId: randomUUID(), operation,
      topic: parent?.topic ?? args.topic,
      scene: comparing && args.atTime !== undefined ? { ...parent!.scene, time: args.atTime } : parent?.scene ?? args.scene,
      ...(comparing && args.atTime !== undefined && { atTime: args.atTime }),
      parameters: comparing ? merge(base!, args.changes) : base ?? (args.parameters === undefined ? {} : args.parameters),
      ...(comparing && { base }),
      ...(operation === 'probe' && { probe: {
        axis: args.axis, at: args.at, ...(args.quantities !== undefined && { quantities: args.quantities }),
      } }),
      output: args.output === undefined ? 'png' : args.output,
    })
    const { parameters } = input
    const key = await keys(input, config.python)
    const artifacts = await directory(join(root, 'artifacts'), true)
    let product = await lookup(artifacts, key.view, input)
    if (!product) {
      const attempts = await directory(join(root, 'attempts'), true)
      const attempt = await mkdtemp(join(attempts, input.requestId + '-'))
      // An interrupted attempt is never resumed from a PID or treated as a revision.
      await writeFile(join(attempt, 'status.json'), JSON.stringify({ status: 'unknown', requestId: input.requestId }), { flag: 'wx' })
      try {
        const result = response(await run(ctx, agent, signal, config, attempt, JSON.stringify(input)), input)
        signal.throwIfAborted()
        if (await workspace(ctx, agent, signal) !== cwd) throw new Failure('workspace_changed', '工作区已切换，未提交修订。')
        product = await publish(artifacts, key.view, input, attempt, result)
      } finally {
        await directory(attempts)
        await rm(attempt, { recursive: true, force: true })
      }
    }
    signal.throwIfAborted()
    if (first) await directory(dir, true)
    const number = input.probe ? selected : await commitRevision(dir, input, comparing ? selected : undefined, parent, product, key, signal)
    const { result, path, cached } = product
    const common = {
      experimentId, revision: number, topic: input.topic, parameters, effectiveParameters: result.effectiveParameters,
      view, cached, time: input.probe?.axis === 't' ? input.probe.at : input.scene.time ?? 0,
      observations: result.observations, assumptions: result.assumptions,
      ...(input.probe && { probe: input.probe }),
      ...(result.warnings && { warnings: result.warnings }),
    }
    if (input.output === 'data') return { ...common, output: 'data' }
    const { path: _file, bytes, sha256, ...media } = result.artifacts[0]!
    const fixed: Parameters = {}
    const changes: Record<string, { from: number | string; to: number | string }> = {}
    if (comparing && base) {
      for (const [name, value] of Object.entries(parameters)) {
        if (base[name] === value) fixed[name] = value
        else changes[name] = { from: base[name]!, to: value }
      }
    }
    return {
      ...common, output: input.output, path: path!, bytes, sha256, media,
      ...(input.atTime !== undefined && { atTime: input.atTime }),
      ...(comparing && { baseRevision: selected, changes, fixed,
        baseObservations: result.baseObservations, differences: result.differences }),
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    if (hasCode(error, 'ENOENT')) throw new Failure('artifact_missing', '找不到本次生成的文件。')
    if (hasCode(error, 'EACCES', 'EPERM', 'EROFS')) throw new Failure('permission_denied', '工作区写入或读取被拒绝。')
    if (hasCode(error, 'ENOSPC', 'EDQUOT')) throw new Failure('storage_full', '工作区空间不足。')
    throw error
  }
}
