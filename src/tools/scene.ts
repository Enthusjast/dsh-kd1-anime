import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { defineTool, ToolContextUnavailableError, type InferValue } from '@deepseek-ai/dsh-tools'
import type { PluginConfig } from '../config.js'
import { Failure } from '../contracts.js'
import { workspace } from '../runtime/index.js'
import { startTiming, timed } from '../runtime/timing.js'
import type { PythonSetup } from '../runtime/setup.js'
import { scene } from '../scenes/index.js'
import { parseToolCall } from '../scenes/protocol.js'
import { deliver } from './attachments.js'
import { reportFailure } from './errors.js'
import { isolationPlatform } from '../runtime/capability.js'
import { renderJob } from './jobs.js'
import type { RenderQueue } from './queue.js'
import { eventRef, hashes, modelContent, publishResult } from '../media/events.js'

const moment = { oneOf: [{ type: 'number' }, { type: 'string', const: 'end' }] } as const
const text = { type: 'string', required: true } as const
const target = {
  experimentId: text, revision: { type: 'integer', required: true }, inspectionId: text, instanceId: { type: 'string' },
  batchId: text, reviewedAt: { type: 'number', required: true }, reviewedSha256: text,
} as const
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
    : !isolationPlatform() ? '需要本地 Windows x64 AppContainer 或非 root Linux x64 隔离' : undefined
  ctx.tools.register(defineTool({
    name: 'kd1_scene',
    description: disabled
      ? `仅用于数理教学。${disabled}。describe 只读，主讲获写权限可 select 或 notes。只解释或交付未执行源码，禁止用 shell 绕过。`
      : '只为数学、物理和数理建模创作本机隔离场景。纯文科请求不要调用。/dsh-kd1-anime 讲数理新概念默认同轮依次交 3–6 段：直觉、原因、应用与边界。先做好并交付第一段，不等继续；指定单片、静图或读数从其要求。每段独立 ManimGX .py，inspect 后一次 render 带 reviewFrames，缺帧才 frame，缺读数才 measure。describe 只读；仅明确要求存档且实看验算后才 select、notes。用 read/write 直接读写场景，不用 bash 建目录、探测或执行。',
    parameters: {
      action: { ...text, enum: ['inspect', 'frame', 'render', 'measure', 'describe', 'select', 'notes'] },
      parameters: { type: 'object', additionalProperties: true, description: 'inspect：已声明的参数名到有限数值，如 {"length_m":9}。未覆盖项取默认值或指定实例。' },
      baseInstanceId: { type: 'string', description: 'inspect：与 baseRevision 一起显式继承基准参数。' },
      instanceId: { type: 'string', description: '多组参数时指定 inspect 返回的实例 ID。' },
      strategy: { type: 'string', enum: ['fast', 'standard', 'thorough'], description: 'inspect/render 默认 fast。仅疑似运动遮挡用 standard，短暂交叉才 thorough。' },
      videoSha256: { type: 'string', description: 'frame：锁定特定视频。' },
      operation: { type: 'string', enum: ['inspect', 'frame', 'render', 'measure'] },
      limit: { type: 'integer', description: 'describe 每页 1–24 项。' }, cursor: { type: 'string' },
      lightweight: { type: 'boolean', description: 'describe 列表不读取媒体，不作交付依据。' },
      batchId: { type: 'string', description: 'describe 精确查询；select 选择帧或视频。' },
      inspectionId: { type: 'string', description: '绑定同实例的检查批次。select 必填。' },
      step: { type: 'string', description: '稳定步骤标识，小写字母开头，可含数字和连字符。describe 指定步骤时只另传 experimentId。' },
      expectedVersion: { type: 'integer', description: 'select/notes：上次已选版本号，首次 select 用 0。' },
      measureId: { type: 'string', description: '读数参与结论时传同刻 measure 的 batchId。' }, reviewFrameId: { type: 'string', description: '选视频时提供从该视频解码的已看帧批次。' },
      reviewedSha256: { type: 'string' }, reviewedAt: { type: 'number', description: '所看 PNG 的 actualTime。' },
      videoTarget: { type: 'object', additionalProperties: false, properties: { ...target, reviewFrameId: text },
        description: 'select 成片：原样传已读帧的 videoTarget，不用在外层重复其字段。' },
      reviewTarget: { type: 'object', additionalProperties: false, properties: target,
        description: 'select 静图：原样传已读帧的 reviewTarget。与 videoTarget 二选一。' },
      question: { type: 'string', description: 'select 必填。写明当前问题。' },
      explanation: { type: 'string', description: 'select 必填：面向学习者的解释。' },
      reasoning: { type: 'string', description: 'select 必填：独立依据、条件与容差。' },
      observation: { type: 'string', description: 'select 必填：实际读图所见。' },
      limitations: { type: 'string', description: 'select 必填：未核实范围。' }, warningReason: { type: 'string' },
      source: { type: 'string', description: 'inspect：当前工作区内相对 .py 路径，例如 kd1-lessons/demo.py，Windows 也用正斜杠，不允许链接。' },
      sceneClass: { type: 'string', description: 'inspect：单个入口类名。' },
      assets: { type: 'array', items: { type: 'string' }, description: 'inspect：已获 profile 批准的同目录素材文件名，最多 4 个。场景从 assets/ 读取。' },
      times: { type: 'array', items: moment, description: 'inspect 通常取起点、关键变化及 end 共 3–6 个时刻，替换默认采样，最多 36 个。全长须含 end 或省略 times。' },
      experimentId: { type: 'string' }, revision: { type: 'integer' },
      baseRevision: { type: 'integer', description: 'inspect：从指定修订分支；未提供时沿用调用开始时已有的末版。' },
      at: { ...moment, description: 'frame：秒数或 end。measure：完整检查范围内的秒数，不能用 end。' },
      quantities: { type: 'array', items: { type: 'string' }, description: '仅 measure：可选的量名列表，最多 16 个，取自源码 measure(t) 的 values。' },
      preset: { type: 'string', enum: ['draft', 'final'], description: '每段默认只做一次 draft 720p。明确高清直接 final，不例行双渲染。frame 优先从同版已有视频解码。' },
      reviewFrames: { type: 'array', items: moment, description: 'render 一次验片抽帧，1–4 个秒数或 end，通常选 2–4 个能说明原因的时刻。实际读图后选视频用 videoTarget，选静图用 reviewTarget。' },
      chapters: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { start: { type: 'number', required: true }, end: { type: 'number', required: true }, text } }, description: 'select 视频：至多 12 段不重叠的字幕与章节，秒数和纯文本。' },
      background: { type: 'boolean', description: '仅 render：用 job_output 读取完成结果，不要将 jobId 当成成片。' },
    },
    async execute(input, exec) {
      const { agent, signal } = exec
      signal.throwIfAborted()
      if (!agent) throw new ToolContextUnavailableError('学习场景需要本地会话。')
      let finish: ReturnType<typeof startTiming>
      try {
        const args = parseToolCall(input)
        finish = startTiming(args.action === 'render' && args.background ? 'enqueue' : args.action, 'tool')
        let dequeued: ReturnType<typeof startTiming>
        const execute = args.action !== 'describe' && args.action !== 'select' && args.action !== 'notes'
        if (execute && disabled) throw new Failure('execution_denied', `${disabled}。请直接解释或交付未执行的源码，禁止用 shell 绕过。`)
        const run = async (control: AbortSignal) => {
          dequeued?.()
          try {
            if (execute && setup) {
              await workspace(ctx, agent, control)
              await timed(args.action, 'setup', () => setup.wait(control))
            }
            return await scene(ctx, agent, settings, args, control)
          } catch (error) { return reportFailure(error, control) }
        }
        if (args.action === 'render' && args.background) {
          const jobs = ctx.get('jobs')
          if (!jobs) throw new ToolContextUnavailableError('当前宿主没有后台任务服务，请使用前台模式。')
          dequeued = startTiming(args.action, 'queue')
          const jobId = jobs.start({
            kind: 'kd1', label: `原生场景 · ${args.experimentId} · ${args.revision}`, owner: agent.id,
            toolCall: { callId: exec.callId, rootCallId: exec.rootCallId }, run: () => renderJob(queue, control => timed('render', 'tool', async () => {
              const value = await run(control)
              if ('batchId' in value) publishResult(agent, exec.callId, value, ctx)
              return value
            })),
          })
          return { kind: 'background' as const, jobId }
        }
        if (args.action !== 'describe') dequeued = startTiming(args.action, 'queue')
        const value = args.action === 'describe' ? await run(signal) : await queue.run(signal, run)
        const workspaceId = eventRef(ctx, agent)
        const preview = 'artifacts' in value && value.artifacts.find(a => a.kind !== 'video')
        const delivery = preview ? await timed(args.action, 'attachment', async () => deliver(ctx, agent, signal, {
          experimentId: value.experimentId, revision: value.revision,
          path: join(await workspace(ctx, agent, signal), preview.path), bytes: preview.bytes, sha256: preview.sha256,
        }, exec.parent !== undefined)) : { visualReview: args.action === 'measure'
          ? '场景计算值，不是独立验算；未绘图。只要读数就只报数值、单位与条件。位置符号决定在哪侧，速度符号只表示运动方向。判断是否越界须按未舍入值、正方向和临界时刻交叉核对，证据不足不推断。' : '仅返回记录或诊断，未进行视觉复核。' }
        return { kind: 'foreground', ...value, workspaceId, visualReview: delivery.visualReview,
          ...(delivery.image && { image: { ...delivery.image } }) } as InferValue<typeof output>
      } catch (error) { return reportFailure(error, signal) }
      finally { finish?.() }
    },
    output: {
      schema: output,
      render(_args, value) {
        const content = { type: 'text' as const, text: JSON.stringify(modelContent(value)) }
        if (value.kind === 'background' || !value.image) return [content]
        return [content, { type: 'image', attachment: value.image as unknown as ImageAttachmentRef }]
      },
      presentationMeta(_args, value): Record<string, string | number> {
        if (value.kind === 'background') return { jobId: value.jobId }
        const meta: Record<string, string | number> = { experimentId: value.experimentId, revision: value.revision }
        for (const key of ['action', 'workspaceId', 'instanceId', 'inspectionId', 'batchId', 'step', 'version', 'videoBatchId']) {
          const field = value[key]
          if (typeof field === 'string' || typeof field === 'number') meta[key] = field
        }
        if ('cached' in value && value.cached) meta.cached = 1
        return { ...meta, ...hashes(value) }
      },
    },
  }))
}
