import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { defineTool, ToolContextUnavailableError, type InferValue } from '@deepseek-ai/dsh-tools'
import type { PluginConfig } from '../config.js'
import { Failure } from '../contracts.js'
import { workspace } from '../runtime/index.js'
import type { PythonSetup } from '../runtime/setup.js'
import { scene } from '../scenes/index.js'
import { parseCall } from '../scenes/protocol.js'
import { deliver } from './attachments.js'
import { reportFailure } from './errors.js'
import { isolationPlatform } from '../runtime/capability.js'
import { renderJob } from './jobs.js'
import type { RenderQueue } from './queue.js'

const moment = { oneOf: [{ type: 'number' }, { type: 'string', const: 'end' }] } as const
const text = { type: 'string', required: true } as const
const output = {
  oneOf: [{
    type: 'object', additionalProperties: true,
    properties: {
      kind: { ...text, const: 'foreground' }, action: text, experimentId: text,
      revision: { type: 'integer', required: true }, visualReview: text,
      provenance: { type: 'string', enum: ['scene_calculation', 'source_snapshot', 'decoded_video'] },
      measurement: {
        type: 'object', additionalProperties: false,
        properties: {
          physicalTime: { type: 'number', required: true }, method: text, conditions: text,
          values: { type: 'object', required: true, additionalProperties: true },
        },
      },
      image: { type: 'object', additionalProperties: true },
      artifacts: { type: 'array', items: { type: 'object', additionalProperties: true } },
      diagnostics: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  }, {
    type: 'object', additionalProperties: false,
    properties: { kind: { ...text, const: 'background' }, jobId: text },
  }],
} as const

export function registerScene(ctx: Context, settings: PluginConfig, queue: RenderQueue, setup?: PythonSetup) {
  const disabled = !settings.pythonScenes ? '原生场景执行未获授权（pythonScenes 默认关闭）'
    : !isolationPlatform() ? '当前平台不提供所需的本地 Linux x64 隔离' : undefined
  ctx.tools.register(defineTool({
    name: 'kd1_scene',
    description: disabled
      ? `${disabled}，仅 describe 可查询历史。可解释或交付未执行的源码，禁止用 shell 绕过。`
      : '用文件工具编写 ManimGX Python，inspect 冻结并检查源码；frame、render 和 measure 只接受检查过的修订。describe 只读历史。执行须通过本地隔离，禁止 shell 绕过。',
    parameters: {
      action: { ...text, enum: ['inspect', 'frame', 'render', 'measure', 'describe'] },
      source: { type: 'string', description: 'inspect：当前工作区内的相对 .py 路径，不允许链接。' },
      sceneClass: { type: 'string', description: 'inspect：单个入口类名。' },
      assets: { type: 'array', items: { type: 'string' }, description: 'inspect：已获 profile 批准的同目录素材文件名，最多 4 个。场景从 assets/ 读取。' },
      times: { type: 'array', items: moment, description: '替换默认采样，最多 36 个时刻；需要全长时包含 end。' },
      experimentId: { type: 'string' }, revision: { type: 'integer' },
      baseRevision: { type: 'integer', description: 'inspect：从指定修订分支；未提供时沿用调用开始时已有的末版。' },
      at: { ...moment, description: 'frame：秒数或 end。measure：完整检查范围内的秒数，不能用 end。' },
      quantities: { type: 'array', items: { type: 'string' }, description: '仅 measure：可选的量名列表，最多 16 个，取自源码 measure(t) 的 values。' },
      preset: { type: 'string', enum: ['draft', 'final'], description: 'render 默认 draft；frame 默认优先从同版已有视频解码。' },
      background: { type: 'boolean', description: '仅 render：用 job_output 读取完成结果，不要将 jobId 当成成片。' },
    },
    async execute(input, exec) {
      const { agent, signal } = exec
      signal.throwIfAborted()
      if (!agent) throw new ToolContextUnavailableError('学习场景需要本地会话。')
      try {
        const args = parseCall(input)
        if (args.action !== 'describe' && disabled) throw new Failure('execution_denied', `${disabled}。请直接解释或交付未执行的源码，禁止用 shell 绕过。`)
        const run = async (control: AbortSignal) => {
          try {
            if (args.action !== 'describe' && setup) {
              await workspace(ctx, agent, control)
              await setup.wait(control)
            }
            return await scene(ctx, agent, settings, args, control)
          } catch (error) { return reportFailure(error, control) }
        }
        if (args.action === 'render' && args.background) {
          const jobs = ctx.get('jobs')
          if (!jobs) throw new ToolContextUnavailableError('当前宿主没有后台任务服务，请使用前台模式。')
          const jobId = jobs.start({
            kind: 'kd1', label: `原生场景 · ${args.experimentId} · ${args.revision}`, owner: agent.id,
            toolCall: { callId: exec.callId, rootCallId: exec.rootCallId }, run: () => renderJob(queue, run),
          })
          return { kind: 'background' as const, jobId }
        }
        const value = args.action === 'describe' ? await run(signal) : await queue.run(signal, run)
        const preview = 'artifacts' in value && value.artifacts.find(a => a.kind !== 'video')
        const delivery = preview ? await deliver(ctx, agent, signal, {
          experimentId: value.experimentId, revision: value.revision,
          path: join(await workspace(ctx, agent, signal), preview.path), bytes: preview.bytes, sha256: preview.sha256,
        }, exec.parent !== undefined) : { visualReview: args.action === 'measure'
          ? '场景计算值，不是独立验算；未绘图。' : '仅返回记录或诊断，未进行视觉复核。' }
        return { kind: 'foreground', ...value, visualReview: delivery.visualReview,
          ...(delivery.image && { image: { ...delivery.image } }) } as InferValue<typeof output>
      } catch (error) { return reportFailure(error, signal) }
    },
    output: {
      schema: output,
      render(_args, value) {
        const content = { type: 'text' as const, text: JSON.stringify(value) }
        if (value.kind === 'background' || !value.image) return [content]
        return [content, { type: 'image', attachment: value.image as unknown as ImageAttachmentRef }]
      },
      presentationMeta(_args, value): Record<string, string | number> {
        return value.kind === 'background' ? { jobId: value.jobId } : { experimentId: value.experimentId, revision: value.revision }
      },
    },
  }))
}
