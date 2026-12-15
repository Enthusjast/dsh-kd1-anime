import { HarnessError } from '@deepseek-ai/dsh-error'
import { describe, expect, it } from 'vitest'
import { renderJob } from '../src/tools/jobs.js'
import { RenderQueue } from '../src/tools/queue.js'

describe('数理实验队列', () => {
  it('排队中的取消立即返回原始原因，不占用下一次渲染，也不打断当前任务', async () => {
    const queue = new RenderQueue()
    const release = Promise.withResolvers<void>()
    const caller = new AbortController()
    const stopped = new AbortController()
    const history: string[] = []
    const active = queue.run(caller.signal, async () => {
      history.push('开始')
      await release.promise
      history.push('释放')
    })
    const cancelled = queue.run(stopped.signal, async () => history.push('不应启动'))
    const next = queue.run(caller.signal, async () => history.push('下一次'))
    const reason = new Error('不再需要')
    stopped.abort(reason)
    await expect(cancelled).rejects.toBe(reason)
    expect(history).toEqual(['开始'])
    release.resolve()
    await Promise.all([active, next])
    expect(history).toEqual(['开始', '释放', '下一次'])
  })

  it('卸载取消前后台任务，等正在运行的生产者释放资源后才结束', async () => {
    const queue = new RenderQueue()
    const cleanup = Promise.withResolvers<void>()
    const aborted = Promise.withResolvers<void>()
    const job = renderJob(queue, async signal => {
      signal.addEventListener('abort', () => aborted.resolve(), { once: true })
      await cleanup.promise
      throw signal.reason
    })
    const pending = queue.run(new AbortController().signal, async () => '不应启动')
    let closed = false
    const shutdown = queue.close().then(() => { closed = true })
    await aborted.promise
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(closed).toBe(false)
    cleanup.resolve()
    await expect(job.done).resolves.toMatchObject({ status: 'killed' })
    await shutdown
    await expect(queue.run(new AbortController().signal, async () => '不应启动')).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('后台失败保留稳定错误码，随后仍可提交；迟到的取消不会抹去已提交的版本', async () => {
    const queue = new RenderQueue()
    const failed = renderJob(queue, async () => { throw new HarnessError('缺少本地依赖', 'missing_dependency') })
    await expect(failed.done).resolves.toEqual({ status: 'failed', detail: 'missing_dependency: 缺少本地依赖' })
    const job = renderJob(queue, async () => ({
      experimentId: 'scene_one', revision: 3, path: '/tmp/result.mp4', output: 'mp4', bytes: 123, sha256: 'a'.repeat(64),
    }))
    job.cancel('提交后取消')
    const outcome = await job.done
    expect(outcome.status).toBe('completed')
    expect(JSON.parse(outcome.result!)).toMatchObject({ experimentId: 'scene_one', revision: 3, path: '/tmp/result.mp4' })
  })
})
