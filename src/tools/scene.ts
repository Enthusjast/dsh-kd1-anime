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
import { reportFailure } from './index.js'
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
  ctx.tools.register(defineTool({
    name: 'kd1_scene',
    description: settings.pythonScenes
      ? 'describe 读历史。原生 ManimGX：先用文件工具写 .py，再 inspect 检查不可变快照。frame 或 render 只接受已检查的修订。隔离不可用时禁止用 shell 绕过。'
      : '仅 describe 可用：查询 v2 参数、可探查轴或历史场景。原生 Python 执行已关闭，不得改用 shell。',
    parameters: {
      action: { ...text, enum: ['inspect', 'frame', 'render', 'describe'] },
      source: { type: 'string', description: 'inspect：当前工作区内的相对 .py 路径，不允许链接。' },
      sceneClass: { type: 'string', description: 'inspect：单个入口类名。' },
      assets: { type: 'array', items: { type: 'string' }, description: 'inspect：已获 profile 批准的同目录素材文件名，最多 4 个。场景从 assets/ 读取。' },
      times: { type: 'array', items: moment, description: '替换默认采样，最多 36 个时刻；需要全长时包含 end。' },
      experimentId: { type: 'string' }, revision: { type: 'integer' },
      baseRevision: { type: 'integer', description: 'inspect：从指定修订分支；未提供时沿用调用开始时已有的末版。' },
      at: { ...moment, description: 'frame：秒数或 end。' },
      preset: { type: 'string', enum: ['draft', 'final'], description: 'render 默认 draft；frame 默认优先从同版已有视频解码。' },
      background: { type: 'boolean', description: '仅 render：用 job_output 读取完成结果，不要将 jobId 当成成片。' },
    },
    async execute(input, exec) {
      const { agent, signal } = exec
      signal.throwIfAborted()
      if (!agent) throw new ToolContextUnavailableError('学习场景需要本地会话。')
      try {
        const args = parseCall(input)
        if (args.action !== 'describe' && !settings.pythonScenes) throw new Failure('execution_denied', '原生场景执行未启用。请使用声明式工具或只交付源码，禁止改用 shell。')
        const run = async (control: AbortSignal) => {
          try {
            if (args.action !== 'describe') await setup?.wait(control)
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
          experimentId: value.experimentId, revision: value.revision, output: 'png',
          path: join(await workspace(ctx, agent, signal), preview.path), bytes: preview.bytes, sha256: preview.sha256,
        }, exec.parent !== undefined) : { visualReview: '仅返回记录或诊断，未进行视觉复核。' }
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
