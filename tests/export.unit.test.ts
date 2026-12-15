import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { unzipSync } from 'fflate'
import { expect, it, onTestFinished } from 'vitest'
import { validateChapters, webVTT } from '../src/chapters.js'
import type { Lesson } from '../src/lesson.js'
import { receipts, type Receipt } from '../src/media/events.js'
import { exportLessons } from '../src/media/export.js'
import { listPage } from '../src/media/routes.js'
import { confirmed } from '../src/media/shelf.js'
import { digest } from '../src/results/media.js'
import type { Selection } from '../src/scenes/protocol.js'
import { saveLesson } from '../src/scenes/selection.js'
import { batchKey, commit, sceneId, type Batch, type Snapshot, type Source } from '../src/scenes/store.js'

it('sorts adjacent cues without changing the input and preserves formulas and multiline text in WebVTT', () => {
  const text = '摆'.repeat(110) + '\n\nT/4 < 1 & 1 --> 2'
  const input = [{ start: 1.9999, end: 3, text: '结束' }, { start: 1 / 30, end: 1.9999, text }]
  const cues = validateChapters(input, 3)
  expect(cues).toEqual([input[1], input[0]])
  expect(webVTT(cues)).toBe(`WEBVTT\n\n00:00:00.033 --> 00:00:02.000\n${'摆'.repeat(110)}\n\u00a0\nT/4 &lt; 1 &amp; 1 --&gt; 2\n\n00:00:02.000 --> 00:00:03.000\n结束\n\n`)
  expect(validateChapters([], 1)).toEqual([])
})

it('rejects out-of-range, overlapping, unrepresentable and unsafe chapter data', () => {
  const cue = { start: 0, end: 1, text: '初始角' }
  for (const patch of [{ start: -1 }, { end: 1.001 }, { end: 0.0001 }, { start: NaN }, { start: Infinity },
    { start: 1 }, { end: '1' }, { path: 'extra' }, { text: '长'.repeat(141) }, { text: '\n ' }, { text: 'a\u0000' },
    { text: 'a\u202e' }, { text: '/home/user' }, { text: 'C:\\user' }, { text: '../foo' }, { text: '[link](a)' },
    { text: 'https://example.org' }]) {
    expect(() => validateChapters([{ ...cue, ...patch }], 1)).toThrow()
  }
  expect(() => validateChapters([{ ...cue, start: 0.99 }, cue], 1)).toThrow(/重叠/)
  expect(() => validateChapters([cue], NaN)).toThrow()
  expect(() => validateChapters(Array.from({ length: 13 }, (_, start) => ({ ...cue, start, end: start + 1 })), 13)).toThrow()
})

// A single black 2×2 PNG in an MP4 container at 30 fps. No runtime encoder dependency.
const movie = gunzipSync(Buffer.from(`
H4sIAAAAAAACA5VSzUojQRDumRiJwYhCENE9RFAQVg+KioKCPxEnICqyLgoeHNMzZnA603RXhugp
ePMVZC/7AouP4MFHEI+efYnVre5M1s6AgjVT/VVVV3dVVxUhpOTDJQ9kxAixiULkReQ5xudn0fbM
oigmhIQsrlHSRZkXDZb+38nq9krra+RTsvHPgnAvUD6BCx0z88ntX4trJ0ys34wGLgolRtPvWtHr
4YOGmRoNRWcnDqhnev5EPXLcOg095WPtsKDuo1CMmb7UTGGCtve+UeH5Ror9DRGWkjL2SzgLUb6X
IKnhc4fNiD8sgI2fg+h0PHI7blwt8fr5R6UaeXvDddqTVOpGtlqtMby4B7HAhrSpsKa4Fy2WKlje
D7xQhx7kruRJHoqLZyCAGGeUjwSQRjzUZdXQi6hfpXJCn2pk6FMs9pqqQSA0EiOmSasNCqqRC8zT
qGjcbBo2Wrich+ahXBBKlTTH6VbNGGR+zSz4EU6gsk9A2778Hth+TUboxGpbiuBTSGU1AqJRR8wm
55p2204ZdeFmf3e7kB/No16oOOWDzlzm1Pr38VZVro87x/L/i/cmH55QGKiU1380f1UpyQzn8Ool
0luuZfUwVbZ2y382Tq9R3GS+UIX4DohW99Ck0rRfLf0IfL7o1H7zH5dyUIcVBAAA`, 'base64'))
const frame = movie.subarray(movie.indexOf('mdat') + 4, movie.indexOf('mfra') - 4)
const duration = 1 / 30
const signal = new AbortController().signal
const basic = { video: false, source: false }

async function course() {
  const cwd = await mkdtemp(join(tmpdir(), 'kd1-course-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const code = Buffer.from('from manimgx import Scene\nclass Lesson(Scene): pass\n')
  const meta: Source = { protocol: 1, source: 'private/my_scene.py', sceneClass: 'Lesson', environment: digest('gx'), sha256: digest(code) }
  const experimentId = sceneId(meta.source, meta.sceneClass)
  const dir = join(cwd, 'kd1-experiments', experimentId)
  await mkdir(dir, { recursive: true })
  const check = async () => signal.throwIfAborted()
  let snap: Snapshot | undefined
  async function publish(action: Batch['action'], options: Batch['options'], kind: 'storyboard' | 'video' | 'frame', data: Buffer) {
    const stage = await mkdtemp(join(cwd, 'stage-'))
    await mkdir(join(stage, 'publish'))
    const file = kind === 'storyboard' ? 'sheet.png' : kind === 'video' ? 'video.mp4' : 'frame.png'
    await writeFile(join(stage, 'publish', file), data)
    const batch: Batch = {
      id: randomUUID(), createdAt: 1, action, options, key: batchKey(meta, action, options), snapshot: digest(JSON.stringify(meta)),
      report: { duration, timeline: [0], diagnostics: [], layout: kind === 'frame' ? 'unchecked' : 'passed',
        checkedAt: kind === 'frame' ? [] : [0], ...(kind === 'frame' ? { actualTime: 0 } : { sampledAt: [0],
          temporalCoverage: { strategy: 'fast' as const, checkedFrames: 1, maxGap: 0, budgetExhausted: false, reasons: [], intervals: [] } }) },
      artifacts: [{ kind, file, bytes: data.length, width: 2, height: 2, sha256: digest(data) }],
    }
    snap = await commit(dir, stage, code, meta, undefined, snap, batch, check)
    return batch.id
  }
  const inspectionId = await publish('inspect', {}, 'storyboard', frame)
  const options = { inspectionId, preset: 'draft' as const }
  const batchId = await publish('render', options, 'video', movie)
  const reviewFrameId = await publish('frame', { ...options, at: 0, video: digest(movie), videoBatchId: batchId }, 'frame', frame)
  const select: Selection = { action: 'select', experimentId, step: 'motion', revision: 1, expectedVersion: 0, inspectionId,
    batchId, reviewFrameId, reviewedAt: 0, reviewedSha256: digest(frame), question: '为何静止？', explanation: '保持初始角。',
    reasoning: '初速度为零。', observation: '摆球尚未运动。', limitations: '只看了第一帧。',
    chapters: [{ start: 0, end: duration, text: '保持\n初始角' }] }
  await saveLesson(cwd, select, check)
  const { reviewFrameId: _, chapters, ...still } = select
  await saveLesson(cwd, { ...still, step: 'angle', batchId: reviewFrameId, question: '初始角？' }, check)
  const claim = { step: select.step, version: 1, question: '草稿', observation: '草稿', limitations: '草稿', reviewedAt: 0, reviewedSha256: digest(frame) }
  const video: Lesson = { experimentId, revision: 1, inspectionId, batchId, kind: 'video', sha256: digest(movie),
    callId: 'private-call-id', sourceHash: meta.sha256, sceneClass: meta.sceneClass, createdAt: 1, duration, bytes: movie.length,
    parameters: {}, controls: [], readings: [], frames: [], selection: claim, chapters: [{ start: 0, end: duration, text: '草稿' }],
    layout: 'passed', diagnostics: ['private-diagnostics'] }
  const image: Lesson = { ...video, batchId: reviewFrameId, kind: 'frame', sha256: digest(frame), bytes: frame.length,
    actualTime: 0, selection: { ...claim, step: 'angle' } }
  return { cwd, dir, code, video, image, select, check, claim }
}

function receipt(item: Lesson, callId: string): Receipt {
  const { experimentId, revision, inspectionId, batchId, instanceId, sourceHash, sha256 } = item
  return { workspaceId: 'current', callId, experimentId, revision, inspectionId, batchId, instanceId, sourceHash,
    action: item.kind === 'video' ? 'render' : 'frame', mediaHash: sha256 }
}

it('maps all authorized cache hits but not stale aliases, other workspaces or merged child frames', async () => {
  const { cwd, video, image } = await course()
  const original = receipt(video, 'original')
  const child = { ...receipt(image, 'child'), videoBatchId: video.batchId }
  const stale = [
    { workspaceId: 'previous' }, { experimentId: sceneId('old.py', 'Lesson') }, { revision: 2 },
    { sourceHash: digest('old') }, { mediaHash: digest('other') }, { instanceId: digest('instance') },
    { inspectionId: image.batchId }, { action: 'frame' }, { posterHash: digest('wrong poster') },
    { action: 'measure' }, { videoBatchId: image.batchId },
  ].map((patch, i) => ({ ...original, callId: `stale-${i}`, ...patch }))
  const events = [original, ...stale, child, receipt(video, 'cached')].map(data =>
    ({ type: 'plugin:dsh-kd1-anime/result', data, ignorable: true } as SessionEvent))
  const { records, unavailable } = receipts(events, 'current')
  const page = await listPage(cwd, records, unavailable, signal)
  expect(page.callBatches).toEqual({ original: video.batchId, cached: video.batchId })
  expect(page.items).toMatchObject([{ callId: 'cached', batchId: video.batchId, frames: [{ batchId: image.batchId }] }])
  const chosen = { ...child, action: 'select', callId: 'choose', step: 'angle', version: 1 }
  const selected = await listPage(cwd, [...records, chosen, { ...original, callId: 'stale-last', mediaHash: digest('other') }], {}, signal)
  expect(selected.callBatches).toEqual({ ...page.callBatches, child: image.batchId })
  expect(selected.items.find(item => item.batchId === image.batchId)?.selectionPending).toEqual({ step: 'angle', version: 1 })
})

it('indexes a repeated batch only on its newest page, including hits older than the cursor', async () => {
  const { cwd, video } = await course()
  const original = receipt(video, 'first')
  const records = [original, ...Array.from({ length: 24 }, (_, i) => ({ ...original, callId: `missing-${i}`, batchId: randomUUID() })),
    receipt(video, 'again')]
  const page = await listPage(cwd, records, {}, signal)
  expect(page.callBatches).toEqual({ first: video.batchId, again: video.batchId })
  expect(page.nextCursor).toBe(records[2]!.batchId)
  const older = await listPage(cwd, records, {}, signal, page.nextCursor)
  expect(older.callBatches).toEqual({})
})

it('returns teaching text only after rechecking the selected version and its original evidence', async () => {
  const { cwd, video, select, check } = await course()
  const media = receipt(video, 'media')
  const choice = { ...media, action: 'select', callId: 'choose', step: select.step, version: 1 }
  const page = await listPage(cwd, [media, choice], {}, signal)
  const item = page.items[0]!
  expect(item.selectionPending).toEqual({ step: select.step, version: 1 })
  expect(page.callBatches).toEqual({ media: video.batchId })
  expect(JSON.stringify(page)).not.toMatch(/explanation|reasoning|保持初始角|初速度为零/)
  const verified = await confirmed(cwd, item)
  expect(verified.selection).toMatchObject({ explanation: select.explanation, reasoning: select.reasoning })
  expect(verified.chapters).toEqual(select.chapters)
  expect(item.selection).toBeUndefined()
  await expect(confirmed(cwd, { ...item, sourceHash: digest('stale') })).rejects.toMatchObject({ code: 'unavailable' })
  await saveLesson(cwd, { ...select, expectedVersion: 1, reasoning: '更新的推导。' }, check)
  await expect(confirmed(cwd, item)).rejects.toMatchObject({ code: 'unavailable' })
})

it('packages only verified annotations and relative files in chosen order, with media and snapshot opt-ins', async () => {
  const { cwd, code, video, image } = await course()
  const before = await readdir(cwd)
  const archive = await exportLessons(cwd, [video, image], basic, signal)
  const files = unzipSync(archive)
  expect(Object.keys(files).sort()).toEqual(['01/frame.png', '01/video.vtt', '02/frame.png', 'README.md', 'manifest.json'])
  expect(Buffer.from(files['01/frame.png']!)).toEqual(frame)
  const notes = Buffer.from(files['README.md']!).toString()
  expect(notes).toContain('## 1. 为何静止？')
  expect(notes).toContain('## 2. 初始角？')
  expect(notes).toContain('初速度为零。')
  expect(notes).toContain('保持  \n  初始角')
  expect(notes).toContain('](01/frame.png)')
  expect(notes).toContain('](02/frame.png)')
  expect(notes).toContain('](01/video.vtt)')
  expect(Buffer.from(files['01/video.vtt']!).toString()).toContain('00:00:00.000 --> 00:00:00.033\n保持\n初始角')
  expect(archive.toString()).not.toMatch(/草稿|private|my_scene|manimgx/)
  const sourceOnly = unzipSync(await exportLessons(cwd, [video], { ...basic, source: true }, signal))
  expect(Buffer.from(sourceOnly['01/scene.py']!)).toEqual(code)
  expect(sourceOnly['01/video.mp4']).toBeUndefined()
  const withVideo = unzipSync(await exportLessons(cwd, [image, video], { ...basic, video: true }, signal))
  expect(withVideo['01/video.mp4']).toBeUndefined()
  expect(withVideo['02/scene.py']).toBeUndefined()
  expect(Buffer.from(withVideo['02/video.mp4']!)).toEqual(movie)
  expect(JSON.parse(Buffer.from(withVideo['manifest.json']!).toString()).lessons).toMatchObject([
    { step: 'angle', batchId: image.batchId, frame: '01/frame.png' },
    { step: 'motion', version: 1, batchId: video.batchId, sha256: digest(movie), sourceHash: digest(code), video: '02/video.mp4',
      subtitles: '02/video.vtt', reviewFrameId: image.batchId, reviewedSha256: digest(frame), reviewedAt: 0 },
  ])
  expect(await readdir(cwd)).toEqual(before)
})

it('rejects path injection, unrelated identities, drafts, stale versions, duplicate steps and cancellation', async () => {
  const { cwd, video, image, select, claim, check } = await course()
  for (const patch of [{ experimentId: '../bad' }, { selection: { ...claim, step: '../motion' } }, { selection: undefined }]) {
    await expect(exportLessons(cwd, [{ ...video, ...patch }], basic, signal)).rejects.toMatchObject({ code: 'invalid_arguments' })
  }
  const other = { ...video, experimentId: sceneId('other.py', 'Lesson') }
  await expect(exportLessons(cwd, [other], basic, signal)).rejects.toThrow()
  for (const patch of [{ revision: 2 }, { instanceId: digest('other') }, { inspectionId: image.batchId },
    { batchId: image.batchId }, { kind: 'frame' as const }, { sha256: digest('other') }, { sourceHash: digest('other') },
    { selection: { ...claim, step: 'angle' } }, { selection: { ...claim, reviewedAt: 1 } },
    { selection: { ...claim, reviewedSha256: digest('other') } }]) {
    await expect(exportLessons(cwd, [{ ...video, ...patch }], basic, signal)).rejects.toMatchObject({ code: 'selection_conflict' })
  }
  const unsafe = { ...basic, path: '../scene.py' }
  await expect(exportLessons(cwd, [video], unsafe, signal)).rejects.toMatchObject({ code: 'invalid_arguments' })
  await expect(exportLessons(cwd, [video, video], basic, signal)).rejects.toThrow(/重复/)
  await expect(exportLessons(cwd, Array(13).fill(video), basic, signal)).rejects.toThrow(/12/)
  await expect(exportLessons(cwd, [video], basic, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  await saveLesson(cwd, { ...select, expectedVersion: 1, explanation: '修订后的讲解。' }, check)
  await expect(exportLessons(cwd, [video], basic, signal)).rejects.toMatchObject({ code: 'selection_conflict' })
  const updated = { ...video, selection: { ...claim, version: 2 } }
  const revised = unzipSync(await exportLessons(cwd, [updated, image], basic, signal))
  expect(Buffer.from(revised['README.md']!).toString()).toContain('修订后的讲解。')
  expect(Buffer.from(revised['02/frame.png']!)).toEqual(frame)
})

it('rejects sensitive stored text, damaged and oversized evidence even when video is excluded', async () => {
  const { cwd, dir, video, select, check, claim } = await course()
  await saveLesson(cwd, { ...select, expectedVersion: 1, reasoning: 'password=private' }, check)
  const updated = { ...video, selection: { ...claim, version: 2 } }
  await expect(exportLessons(cwd, [updated], basic, signal)).rejects.toThrow(/公开教学/)
  const path = join(dir, '1/results', video.batchId, 'video.mp4')
  await writeFile(path, 'damaged')
  await expect(exportLessons(cwd, [updated], basic, signal)).rejects.toMatchObject({ code: 'invalid_media' })
  await truncate(path, 32 * 1024 ** 2 + 1)
  await expect(exportLessons(cwd, [updated], basic, signal)).rejects.toMatchObject({ code: 'invalid_file' })
})
