import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { Failure, type Args, type Config, type Operation } from '../contracts.js'
import { execute } from '../experiments/index.js'
import { deliver } from './attachments.js'
import { renderJob } from './jobs.js'
import type { RenderQueue } from './queue.js'
import type { PythonSetup } from '../runtime/setup.js'
import { inputs, resultSchema, type Foreground } from './schema.js'

const descriptions = {
  visualize: '按学习者自选主题绘制图解或动画。将内容编排为 scene 图元、文字及可选读数，topic 仅作标题。无需题型编号。先参考 dsh-kd1-anime 技能。',
  compare: '从指定修订派生同尺度对照，列出改动、固定条件和数值差异。用 atTime 在同一秒对照。只有 {参数名} 标签会更新，核对固定文字。',
  probe: '只读探查指定位置的量、单位和方法。parameters 是基准，effectiveParameters 是实际取值。只要读数时选 output:data，不生成图。',
}

class ExperimentError extends HarnessError {}

export function reportFailure(error: unknown, signal: AbortSignal): never {
  signal.throwIfAborted()
  if (!(error instanceof Failure)) throw error
  if (error.code === 'invalid_arguments') throw new ToolArgsError([error.message])
  throw new ExperimentError(error.message, error.code, { cause: error })
}

export function registerTools(ctx: Context, config: Config, queue: RenderQueue, setup?: PythonSetup): void {
  async function dispatch(operation: Operation, args: Args, exec: ToolExecution) {
    exec.signal.throwIfAborted()
    const { agent } = exec
    if (!agent) throw new ToolContextUnavailableError('学习图解需要本地 dsh 会话。')
    // defineTool's implicit root is open, even when every nested object is closed.
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(inputs[operation], key)) throw new ToolArgsError([`kd1_${operation} 不接受参数 ${key}`])
    }
    const { background, ...input } = args
    const render = async (signal: AbortSignal) => {
      try {
        await setup?.wait(signal)
        return await execute(ctx, agent, signal, config, operation, input)
      } catch (error) { return reportFailure(error, signal) }
    }
    if (background) {
      const jobs = ctx.get('jobs')
      if (!jobs) throw new ToolContextUnavailableError('当前宿主没有后台任务服务，请使用前台模式。')
      const jobId = jobs.start({
        kind: 'kd1', label: `学习图解 · kd1_${operation}`, owner: agent.id,
        toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
        run: () => renderJob(queue, render),
      })
      return { kind: 'background' as const, jobId }
    }
    return queue.run(exec.signal, async signal => {
      const result = await render(signal)
      const delivery = await deliver(ctx, agent, signal, result, exec.parent !== undefined)
        .catch(error => reportFailure(error, signal))
      // The worker protocol checks the scene and requested readings; dsh validates
      // the complete canonical JSON against resultSchema before projection.
      return { ...result, kind: 'foreground', ...delivery } as Foreground
    })
  }

  for (const operation of Object.keys(inputs) as Operation[]) {
    ctx.tools.register(defineTool({
      name: `kd1_${operation}`,
      description: descriptions[operation],
      parameters: inputs[operation],
      execute: (args, exec) => dispatch(operation, args, exec),
      output: {
        schema: resultSchema,
        render(_args, value) {
          const text = { type: 'text' as const, text: JSON.stringify(value) }
          if (value.kind === 'background' || value.output === 'data' || !value.image) return [text]
          return [text, { type: 'image', attachment: value.image as ImageAttachmentRef }]
        },
        presentationMeta(_args, value): Record<string, string | number> {
          if (value.kind === 'background') return { jobId: value.jobId }
          return value.output === 'data' ? { revision: value.revision } : { path: value.path, revision: value.revision }
        },
      },
    }))
  }
}
