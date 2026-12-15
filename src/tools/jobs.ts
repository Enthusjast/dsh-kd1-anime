import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-jobs/view'
import type { RenderQueue } from './queue.js'

declare module '@deepseek-ai/dsh-jobs/view' {
  interface JobKindMap {
    kd1: 'kd1'
  }
}

// The host owns the job after start(); do not keep the originating call's signal.
export function renderJob<T extends { experimentId: string; revision: number }>(queue: RenderQueue, render: (signal: AbortSignal) => Promise<T>): JobHooks {
  const controller = new AbortController()
  const done = async (): Promise<JobOutcome> => {
    try {
      const result = await queue.run(controller.signal, render)
      // A commit that beat cancellation is a real revision, even if kill raced delivery.
      return {
        status: 'completed',
        detail: `${result.experimentId} · 修订 ${result.revision}`,
        result: JSON.stringify({ ...result, visualReview: '后台任务仅返回数据和文件路径，未进行视觉复核。' }),
      }
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return { status: 'killed', detail: '已取消渲染' }
      }
      const detail = error instanceof HarnessError ? `${error.code}: ${error.message}` : '渲染失败，请检查本地运行环境。'
      return { status: 'failed', detail: detail.slice(0, 512) }
    }
  }
  return { cancel: reason => controller.abort(reason), done: done() }
}
