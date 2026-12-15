import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-llm'
import { Failure, type Result } from '../contracts.js'
import { hasCode, readImage } from '../results/media.js'

type Delivery = { visualReview: string; image?: ImageAttachmentRef }

export async function deliver(ctx: Context, agent: Agent, signal: AbortSignal, result: Result, nested: boolean): Promise<Delivery> {
  if (result.output === 'data') return { visualReview: '纯数据探查，未绘图。' }
  if (result.output === 'mp4') return { visualReview: '短片已保存，未逐帧视觉复核。' }
  if (nested) return { visualReview: '程序调用返回数据与文件路径，未进行视觉复核。' }
  const store = ctx.get('attachments')
  const llm = ctx.get('llm')
  if (!store || !llm) return { visualReview: '宿主未提供图片附件或模型能力查询，未进行视觉复核。' }
  const limits = store.imageLimits
  if (!limits.mediaTypes.includes('image/png') || limits.maxImagesPerMessage < 1 ||
      result.bytes > Math.min(limits.maxImageBytes, limits.maxMessageImageBytes)) {
    return { visualReview: '图片不符合宿主附件限制，未进行视觉复核。' }
  }
  const route = agent.session.requestHeader()?.config
  const provider = route?.provider ?? agent.options.provider
  const model = route?.model ?? agent.options.model
  try {
    if (!provider || !model || !(await llm.resolveModelInfo(provider, model, signal)).inputModalities?.includes('image')) {
      return { visualReview: '当前模型未声明图像输入能力；按结构化数据讲解，未进行视觉复核。' }
    }
    signal.throwIfAborted()
    const data = await readImage(result).catch(error => {
      if (!hasCode(error, 'ENOENT', 'EACCES', 'EPERM', 'ELOOP')) throw error
      throw new Failure('artifact_unavailable', `${result.experimentId} 修订 ${result.revision} 的图片已无法安全读取。`)
    })
    signal.throwIfAborted()
    const image = await store.saveImage({ data, mediaType: 'image/png', name: basename(result.path) })
    return { image, visualReview: '已附图片，请结合图像与计算结果核对。' }
  } catch (error) {
    signal.throwIfAborted()
    // A route or attachment policy failure must not hide the committed revision.
    if (!(error instanceof HarnessError)) throw error
    return { visualReview: `宿主无法附图（${error.code}），请打开已保存的文件；未进行视觉复核。` }
  }
}
