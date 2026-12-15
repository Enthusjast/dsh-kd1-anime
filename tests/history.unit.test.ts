import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, it, onTestFinished } from 'vitest'
import { digest } from '../src/results/media.js'
import { describe } from '../src/scenes/history.js'
import { saveLesson } from '../src/scenes/selection.js'
import { batchKey, commit, sceneId, type Batch, type Snapshot, type Source } from '../src/scenes/store.js'
import { parseCall, parseToolCall, type Selection } from '../src/scenes/protocol.js'

async function lesson() {
  const cwd = await mkdtemp(join(tmpdir(), 'kd1-lesson-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const code = Buffer.from('from manimgx import Scene\nclass Lesson(Scene): pass')
  const meta: Source = { protocol: 1, source: 'lesson.py', sceneClass: 'Lesson', environment: digest('gx'), sha256: digest(code) }
  const experimentId = sceneId(meta.source, meta.sceneClass)
  const dir = join(cwd, 'kd1-experiments', experimentId)
  await mkdir(dir, { recursive: true })
  const bytes = PNG.sync.write(new PNG({ width: 1, height: 1 }))
  const sha256 = digest(bytes)
  const check = async () => {}
  let snap: Snapshot | undefined
  const publish = async (createdAt: number, inspectionId?: string, legacy = false) => {
    const stage = await mkdtemp(join(cwd, 'stage-'))
    await mkdir(join(stage, 'publish'))
    const file = inspectionId ? 'frame.png' : 'sheet.png'
    await writeFile(join(stage, 'publish', file), bytes)
    const options: Batch['options'] = inspectionId ? { at: 1, inspectionId, preset: 'draft' } : {}
    const action = inspectionId ? 'frame' : 'inspect'
    const batch: Batch = {
      action, createdAt, id: randomUUID(), options, snapshot: digest(JSON.stringify(meta)), key: batchKey(meta, action, options),
      report: { duration: 2, timeline: [1], diagnostics: [], layout: inspectionId ? 'unchecked' : 'passed',
        checkedAt: inspectionId ? [] : [1], ...(inspectionId ? { actualTime: 1 } : { sampledAt: [1] }),
        ...(!inspectionId && !legacy && { temporalCoverage: { strategy: 'fast', checkedFrames: 1, maxGap: 1,
          budgetExhausted: false, reasons: ['sampled'], intervals: [] } }) },
      artifacts: [{ kind: inspectionId ? 'frame' : 'storyboard', file, bytes: bytes.length, width: 1, height: 1, sha256 }],
    }
    snap = await commit(dir, stage, code, meta, undefined, snap, batch, check)
    return batch.id
  }
  const inspectionId = await publish(0), batchId = await publish(1, inspectionId)
  const select: Selection = { action: 'select', experimentId, step: 'projection', revision: 1, expectedVersion: 0,
    inspectionId, batchId, reviewedAt: 1, reviewedSha256: sha256, question: '面积？', explanation: '面积是 1。',
    reasoning: '边长均为 1。', observation: '蓝色正方形。', limitations: '仅查看 1 秒。' }
  const query = { action: 'describe', experimentId } as const
  return { cwd, dir, query, select, check, publish, bytes }
}

it('pins exact batches and cursor order across equal timestamps, inserts and workspaces without reading media for lists', async () => {
  const { cwd, dir, select, query, publish, check } = await lesson()
  await saveLesson(cwd, select, check)
  const later = await Promise.all(Array.from({ length: 15 }, () => publish(1000, select.inspectionId)))
  const list = { ...query, operation: 'frame' as const, limit: 8, lightweight: true }
  const first = await describe(cwd, list)
  expect(first.mediaBytesRead).toBe(0)
  expect(first.results.every(b => b.media === 'unverified')).toBe(true)
  await publish(1001, select.inspectionId)
  const second = await describe(cwd, { ...list, cursor: first.nextCursor })
  expect([...first.results, ...second.results].map(b => b.id)).toEqual([...later.sort().reverse(), select.batchId])
  const other = await lesson()
  await expect(describe(other.cwd, { ...list, cursor: first.nextCursor })).rejects.toThrow(/游标/)
  await expect(describe(other.cwd, { ...query, batchId: select.batchId })).rejects.toMatchObject({ code: 'batch_missing' })
  await expect(describe(cwd, { ...query, step: 'missing' })).rejects.toMatchObject({ code: 'selection_missing' })
  const selected = await describe(cwd, { ...query, step: select.step })
  expect(selected.results).toMatchObject([{ id: select.batchId, media: 'verified', readiness: { selected: true } }])
  const legacy = await publish(1002, undefined, true)
  expect((await describe(cwd, { ...query, batchId: legacy })).results[0]!.temporalCoverage).toBe('unknown')
  const exact = { ...query, revision: 1, batchId: select.batchId }
  expect((await describe(cwd, exact)).mediaBytesRead).toBeGreaterThan(0)
  await writeFile(join(dir, '1/results', select.batchId, 'frame.png'), 'damaged')
  expect((await describe(cwd, exact)).results[0]).toMatchObject({ media: 'unavailable', readiness: { state: 'missing' } })
  await expect(describe(cwd, { ...query, step: select.step })).rejects.toThrow(/摘要/)
  await expect(describe(cwd, query, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})

it('rejects a discontinuous storyboard manifest even when its checksum is valid', async () => {
  const { cwd, dir, select, check } = await lesson()
  const path = join(dir, '1/results', select.inspectionId, 'batch.json')
  const { body } = JSON.parse(await readFile(path, 'utf8'))
  body.artifacts[0].file = 'sheet-2.png'
  await writeFile(path, JSON.stringify({ body, checksum: digest(JSON.stringify(body)) }))
  await expect(saveLesson(cwd, select, check)).rejects.toMatchObject({ code: 'invalid_revision' })
})

it('accepts full review objects without admitting alternative media identities or invented judgments', async () => {
  const { select } = await lesson()
  const { experimentId, revision, batchId, inspectionId, reviewedAt, reviewedSha256, ...judgment } = select
  const reviewTarget = { experimentId, revision, batchId, inspectionId, reviewedAt, reviewedSha256 }
  const videoTarget = { ...reviewTarget, batchId: randomUUID(), reviewFrameId: batchId, instanceId: digest('4m') }
  expect(parseToolCall({ ...judgment, reviewTarget })).toEqual(select)
  expect(parseToolCall({ ...judgment, videoTarget })).toEqual({ ...judgment, ...videoTarget })
  for (const patch of [{ reviewTarget }, { reviewedAt: 0 }, { instanceId: digest('9m') }, { batchId },
    { videoTarget: reviewTarget }, { videoTarget: { ...videoTarget, observation: 'untrusted' } },
    { videoTarget: { ...videoTarget, reviewedSha256: 'wrong' } }]) {
    expect(() => parseToolCall({ ...judgment, videoTarget, ...patch })).toThrow()
  }
  expect(() => parseToolCall({ ...judgment, reviewTarget, reviewFrameId: batchId })).toThrow()
  expect(() => parseToolCall({ action: 'select', videoTarget })).toThrow(/缺少/)
})

it('rejects stale, cancelled and mismatched handoffs; exports a new relative note without touching manual changes', async () => {
  const { cwd, select, query, publish, bytes, check } = await lesson()
  for (const patch of [{ reviewedAt: 0 }, { reviewedSha256: digest('other') }, { instanceId: digest('other') },
    { inspectionId: await publish(5) }, { reviewFrameId: select.batchId }, { measureId: select.batchId }]) {
    await expect(saveLesson(cwd, { ...select, ...patch }, check)).rejects.toThrow()
  }
  const { limitations, ...incomplete } = select
  expect(() => parseCall(incomplete)).toThrow(/缺少 limitations/)
  expect(() => parseCall({ ...select, reviewedSha256: 'short' })).toThrow(/reviewedSha256/)
  expect(() => parseCall({ ...select, proof: 'ok' })).toThrow(/不接受字段 proof/)
  expect(() => parseCall(Object.create(select))).toThrow(/action/)
  const writes = await Promise.allSettled([saveLesson(cwd, select, check), saveLesson(cwd, select, check)])
  expect(writes.filter(w => w.status === 'fulfilled')).toHaveLength(1)
  expect(writes.find(w => w.status === 'rejected')?.reason.code).toBe('selection_conflict')
  let count = 0
  await expect(saveLesson(cwd, { ...select, expectedVersion: 1 }, async () => {
    if (++count === 2) throw new Error('revoked')
  })).rejects.toThrow('revoked')
  expect((await describe(cwd, { ...query, step: select.step })).selection).toMatchObject({ version: 1 })
  const note = { action: 'notes' as const, experimentId: select.experimentId, step: select.step, expectedVersion: 1 }
  const first = await saveLesson(cwd, note, check)
  if (!first.path) throw Error('expected a note')
  const path = join(cwd, first.path)
  expect(await readFile(path, 'utf8')).toContain('](frame.png)')
  expect(await readFile(join(path, '../frame.png'))).toEqual(bytes)
  await writeFile(path, '手改')
  expect((await saveLesson(cwd, note, check)).path).not.toBe(first.path)
  expect(await readFile(path, 'utf8')).toBe('手改')
  await saveLesson(cwd, { ...select, expectedVersion: 1, explanation: 'file:///home/private' }, check)
  await expect(saveLesson(cwd, note, check)).rejects.toMatchObject({ code: 'selection_conflict' })
  await expect(saveLesson(cwd, { ...note, expectedVersion: 2 }, check)).rejects.toThrow(/公开教学/)
  for (const args of [{ ...select, step: '../escape' }, { ...select, reviewedSha256: 'wrong' }, { ...query, step: 'x', cursor: 'bad' },
    { ...query, limit: 25 }, { ...query, lightweight: true, batchId: select.batchId }]) expect(() => parseCall(args)).toThrow()
})
