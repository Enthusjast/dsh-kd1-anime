import { randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { Failure, invalid } from '../contracts.js'
import { unsafeText, validateChapters, webVTT } from '../chapters.js'
import { bounded, digest, directory, hasCode } from '../results/media.js'
import { parseCall, type SceneCall, type Selection } from './protocol.js'
import { batches, fullInspection, mediaBytes, numbers, record, save, snapshot, type Batch, type Snapshot } from './store.js'

type Saved = { version: number; reference: Selection; evidence: string }
type Check = () => Promise<void>

function stale(): never {
  throw new Failure('selection_conflict', '步骤选择已变化，请先用 describe 和 step 重新读取，不能覆盖他人的选择。')
}

async function evidenceFor(snap: Snapshot, history: Batch[], ref: Selection, image = false) {
  const pick = (id: string) => {
    const item = history.find(b => b.id === id)
    if (!item || item.options.instanceId !== ref.instanceId ||
        (item.action !== 'inspect' && item.options.inspectionId !== ref.inspectionId)) {
      invalid('批次与选定的源码修订、参数实例或检查不一致。')
    }
    return item
  }
  const inspection = pick(ref.inspectionId)
  const result = pick(ref.batchId)
  if (!fullInspection(inspection) || !inspection.report.temporalCoverage ||
      !['frame', 'render'].includes(result.action) || !result.artifacts.length || result.report.duration !== inspection.report.duration) {
    invalid('需要完整检查及同一时间轴的有效帧或视频；局部预览不能选作教学版本。')
  }
  const review = ref.reviewFrameId ? pick(ref.reviewFrameId) : result
  if (result.action === 'render') {
    const video = result.artifacts.find(a => a.kind === 'video')
    if (!video || review.options.video !== video.sha256 || review.options.preset !== result.options.preset ||
        (review.options.videoBatchId && review.options.videoBatchId !== result.id)) {
      invalid('请从该视频按摘要解码并实际复核关键帧。')
    }
  } else if (ref.reviewFrameId) invalid('静帧须直接复核该批次。')
  const still = review.artifacts.find(a => a.kind === 'frame')
  if (review.action !== 'frame' || !still || still.sha256 !== ref.reviewedSha256 || review.report.actualTime !== ref.reviewedAt ||
      review.report.duration !== inspection.report.duration) invalid('复核帧、实际时间或摘要不符。')
  const linked = new Set([inspection, result, review])
  if (review.options.video) {
    const movies = history.filter(b => b.action === 'render' && (!review.options.videoBatchId || b.id === review.options.videoBatchId) &&
      b.options.instanceId === ref.instanceId && b.options.inspectionId === ref.inspectionId &&
      b.options.preset === review.options.preset && b.artifacts.some(a => a.kind === 'video' && a.sha256 === review.options.video))
    if (movies.length !== 1) invalid('解码来源视频已丢失、不唯一或与所选检查批次不符。')
    linked.add(movies[0]!)
  }
  if (ref.measureId) {
    const measurement = pick(ref.measureId)
    if (measurement.action !== 'measure' || measurement.options.at !== ref.reviewedAt ||
        measurement.report.duration !== inspection.report.duration) invalid('读数必须来自同一实例和所看帧的实际秒数。')
    linked.add(measurement)
  }
  if (ref.chapters) {
    if (result.action !== 'render') invalid('字幕和章节只属于确切成片，不能关联静图。')
    try { validateChapters(ref.chapters, result.report.duration!) }
    catch { invalid('请检查章节标题、时长和重叠区间。') }
  }
  let bytes: Buffer | undefined, videoBytes: Buffer | undefined
  for (const item of linked) {
    const coverage = item.report.temporalCoverage
    if (coverage && (coverage.budgetExhausted || coverage.reasons.includes('truncated') ||
        (!coverage.checkedFrames && item.report.layout !== 'skipped_3d') ||
        coverage.intervals.some(i => i.kind === 'disappeared' || i.focus !== 'other' && i.kind === 'covered'))) {
      invalid('运动证据不足或重要内容不可见，请补查或改稿。')
    }
    if (item.report.diagnostics.length && (item.report.layout !== 'issues' || !ref.warningReason ||
        item.report.diagnostics.some(d => d.code !== 'layout_overlap' && d.code !== 'layout_issue'))) {
      invalid('请先修正诊断，只有不影响教学的过渡重叠可以附理由保留。')
    }
    for (const file of item.artifacts) {
      const data = await mediaBytes(snap, item, file)
      if (image && file === still) bytes = data
      if (image && item === result && file.kind === 'video') videoBytes = data
    }
  }
  for (const [name, sha] of Object.entries(snap.meta.assets ?? {})) {
    if (digest(await bounded(join(snap.dir, 'assets', name), 4 * 1024 ** 2)) !== sha) invalid('素材摘要不符。')
  }
  return { evidence: digest(JSON.stringify([...linked])), result, bytes, videoBytes }
}

async function stepFolder(dir: string, step: string, create = false) {
  const root = await directory(join(dir, 'selections'), create)
  return directory(join(root, step), create)
}

export async function selected(dir: string, experimentId: string, step: string, image = false) {
  try {
    const folder = await stepFolder(dir, step)
    const version = (await numbers(folder))[0]
    if (!version) throw new Failure('selection_missing', '该步骤尚无已选版本。')
    const saved = await record<Saved>(join(folder, String(version), 'selection.json'))
    const ref = parseCall(saved.reference)
    if (ref.action !== 'select' || ref.step !== step || ref.experimentId !== experimentId ||
        saved.version !== version || ref.expectedVersion + 1 !== version) invalid('已选引用与步骤不符。')
    const snap = await snapshot(dir, ref.revision)
    const history = await batches(snap)
    const verified = await evidenceFor(snap, history, ref, image)
    if (saved.evidence !== verified.evidence) invalid('已选批次的证据已更改。')
    return { snap, history, ...verified, selection: { ...ref, version } }
  } catch (error) {
    if (hasCode(error, 'ENOENT')) throw new Failure('selection_missing', '找不到步骤选择或其原始证据，不代用其他版本。')
    throw error
  }
}

// A nonempty directory is the compare-and-swap slot. Concurrent publishers cannot replace it.
async function publish(folder: string, name: string, check: Check, stage: (path: string) => Promise<void>) {
  const temp = await mkdtemp(join(folder, '.pending-'))
  try {
    await stage(temp)
    await check()
    try { await rename(temp, join(folder, name)) }
    catch (error) {
      if (hasCode(error, 'EEXIST', 'ENOTEMPTY')) stale()
      throw error
    }
  } finally { await rm(temp, { recursive: true, force: true }) }
}

export function publicText(text: string) {
  if (unsafeText(text)) invalid('笔记只接受公开教学内容，不得包含路径、链接或控制字符。')
  if (/[\u0000-\u0008\u000b-\u001f]|(?:[a-z]:[\\/]|\\\\|(?:^|[^\w])\/(?:[^\s/]+\/)+)|(?:https?|file|data):|(?:token|password|api[_-]?key|secret)\s*[:=]|\b(?:sk-|ghp_)[\w-]{12,}|-----BEGIN |\btask-\d+|Traceback \(/iu.test(text)) {
    invalid('笔记只接受公开教学内容，不得包含路径、链接、密钥或任务日志。')
  }
  return text.replace(/[&<>\[\]]/g, c => `&#${c.charCodeAt(0)};`)
}

export async function saveLesson(cwd: string, args: Extract<SceneCall, { action: 'select' | 'notes' }>, check: Check) {
  const { experimentId, step, expectedVersion } = args
  const dir = await directory(join(cwd, 'kd1-experiments', experimentId))
  if (args.action === 'select') {
    const snap = await snapshot(dir, args.revision)
    const { evidence } = await evidenceFor(snap, await batches(snap), args)
    const version = expectedVersion + 1
    await check()
    const folder = await stepFolder(dir, step, true)
    if (((await numbers(folder))[0] ?? 0) !== expectedVersion) stale()
    await publish(folder, String(version), check, path => save(join(path, 'selection.json'), { reference: args, version, evidence }))
    return { action: args.action, experimentId, revision: snap.number, step, version, batchId: args.batchId, reviewedBy: 'lead' }
  }
  const { selection, bytes, snap, result } = await selected(dir, experimentId, step, true)
  if (selection.version !== expectedVersion) stale()
  const { question, explanation, reasoning, observation, limitations, warningReason, reviewedAt } = selection
  const cues = selection.chapters ? validateChapters(selection.chapters, result.report.duration!) : []
  const note = [`# ${publicText(question)}`, publicText(explanation), `![${reviewedAt} 秒](frame.png)`, publicText(observation),
    ...(cues.length ? ['## 章节', ...cues.map(c => `${c.start}–${c.end} 秒：${publicText(c.text)}`), '[字幕](video.vtt)'] : []),
    '## 推导与条件', publicText(reasoning), '## 复核范围', publicText(limitations), ...(warningReason ? [publicText(warningReason)] : [])].join('\n\n') + '\n'
  await check()
  const lessons = await directory(join(cwd, 'kd1-lessons'), true)
  const folder = await directory(join(lessons, step), true)
  const name = `notes-v${expectedVersion}-${randomUUID()}`
  await publish(folder, name, check, async path => {
    await writeFile(join(path, 'frame.png'), bytes!, { flag: 'wx', mode: 0o600 })
    await writeFile(join(path, 'notes.md'), note, { flag: 'wx', mode: 0o600 })
    if (cues.length) await writeFile(join(path, 'video.vtt'), webVTT(cues), { flag: 'wx', mode: 0o600 })
    if (digest(await bounded(join(path, 'frame.png'), 16 * 1024 ** 2)) !== selection.reviewedSha256) invalid('笔记图片校验失败。')
    if ((await numbers(await stepFolder(dir, step)))[0] !== expectedVersion) stale()
  })
  return { action: args.action, experimentId, revision: snap.number, step, version: expectedVersion,
    path: relative(cwd, join(folder, name, 'notes.md')), imageSha256: selection.reviewedSha256 }
}
