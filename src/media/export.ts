import { join } from 'node:path'
import { zipSync } from 'fflate'
import { validateChapters, webVTT } from '../chapters.js'
import { Failure, invalid } from '../contracts.js'
import { sameRef, type Lesson, type Reference } from '../lesson.js'
import { directory } from '../results/media.js'
import { parseCall } from '../scenes/protocol.js'
import { publicText, selected } from '../scenes/selection.js'
import { numbers } from '../scenes/store.js'

function changed(): never {
  throw new Failure('selection_conflict', '课程中的已选版本或复核帧已变化，请刷新课程后重试。')
}

type ExportClaim = Reference & Pick<Lesson, 'sourceHash'> & {
  selection?: Pick<NonNullable<Lesson['selection']>, 'step' | 'version' | 'reviewedAt' | 'reviewedSha256'>
}

export async function exportLessons(cwd: string, items: ExportClaim[], options: { video: boolean; source: boolean },
  signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted()
  if (!Array.isArray(items) || !items.length || items.length > 12) invalid('每次可导出 1 至 12 个已选步骤。')
  if (typeof options?.video !== 'boolean' || typeof options.source !== 'boolean' || !Object.hasOwn(options, 'video') ||
      !Object.hasOwn(options, 'source') || Object.keys(options).length !== 2) {
    invalid('请明确选择是否导出视频和源码。')
  }
  const files: Record<string, Buffer> = {}
  // Stored ZIP: end record, then local + central headers and two copies of each ASCII name.
  let size = 22
  function add(name: string, data: Buffer) {
    size += 76 + 2 * name.length + data.length
    if (size > 64 * 1024 ** 2) throw new Failure('export_too_large', '学习包超过 64 MiB，请减少步骤或取消导出视频。')
    files[name] = data
    return name
  }

  const versions = new Map<string, number>()
  const lessons = []
  const notes = ['# 学习笔记', '[来源清单](manifest.json)']
  for (const [index, item] of items.entries()) {
    signal.throwIfAborted()
    if (!item?.selection) invalid('仅可导出已复核并选定的步骤。')
    const { experimentId, selection: claim } = item
    const { step, version } = claim
    parseCall({ action: 'notes', experimentId, step, expectedVersion: version })
    const dir = await directory(join(cwd, 'kd1-experiments', experimentId))
    const folder = join(dir, 'selections', step)
    if (versions.has(folder)) invalid('同一学习步骤不能重复导出。')
    versions.set(folder, version)
    const { snap, selection, result, bytes, videoBytes } = await selected(dir, experimentId, step, true)
    signal.throwIfAborted()
    const kind = result.action === 'render' ? 'video' : 'frame'
    const media = result.artifacts.find(a => a.kind === kind)
    if (!media || !bytes || selection.version !== version || selection.reviewedAt !== claim.reviewedAt ||
        selection.reviewedSha256 !== claim.reviewedSha256 || item.sourceHash !== snap.meta.sha256) changed()
    const ref: Reference = { experimentId, revision: snap.number, instanceId: selection.instanceId,
      inspectionId: selection.inspectionId, batchId: result.id, kind, sha256: media.sha256 }
    if (!sameRef(ref, item)) changed()

    // Filenames and order come from the course position, never a source path or lesson title.
    const prefix = String(index + 1).padStart(2, '0')
    const frame = add(`${prefix}/frame.png`, bytes)
    const { question, explanation, observation, reasoning, limitations, warningReason, reviewedAt, reviewedSha256 } = selection
    notes.push(`## ${index + 1}. ${publicText(question)}`, publicText(explanation),
      `![${reviewedAt} 秒复核帧](${frame})`, publicText(observation), '### 推导与条件', publicText(reasoning),
      '### 复核范围', publicText(limitations))
    if (warningReason) notes.push(publicText(warningReason))
    let video, subtitles, source
    if (options.video && kind === 'video') {
      if (!videoBytes) changed()
      video = add(`${prefix}/video.mp4`, videoBytes)
      notes.push(`[视频](${video})`)
    }
    if (selection.chapters) {
      const cues = validateChapters(selection.chapters, result.report.duration!)
      notes.push('### 章节', cues.map(cue =>
        `- ${cue.start}–${cue.end} 秒：${publicText(cue.text).replaceAll('\n', '  \n  ')}`).join('\n'))
      subtitles = add(`${prefix}/video.vtt`, Buffer.from(webVTT(cues)))
      notes.push(`[字幕](${subtitles})`)
    }
    if (options.source) {
      // Check for private content without rewriting the bytes covered by sourceHash.
      publicText(snap.code.toString('utf8').replaceAll('\r\n', '\n').replaceAll('\t', ' '))
      source = add(`${prefix}/scene.py`, snap.code)
      notes.push(`[源码](${source})`)
    }
    lessons.push({ ...ref, step, version, sourceHash: snap.meta.sha256, sceneClass: snap.meta.sceneClass,
      parameters: result.options.parameters, reviewFrameId: selection.reviewFrameId ?? result.id, reviewedAt, reviewedSha256,
      frame, video, subtitles, source })
  }
  add('README.md', Buffer.from(notes.join('\n\n') + '\n'))
  add('manifest.json', Buffer.from(JSON.stringify({ lessons }, null, 2) + '\n'))

  // Earlier steps may have been replaced while we were verifying the rest of the course.
  for (const [folder, version] of versions) {
    signal.throwIfAborted()
    if ((await numbers(folder))[0] !== version) changed()
  }
  signal.throwIfAborted()
  const archive = zipSync(files, { level: 0 })
  return Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)
}
