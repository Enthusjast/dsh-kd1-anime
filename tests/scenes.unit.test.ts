import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { config } from '../src/config.js'
import { digest } from '../src/results/media.js'
import { parseCall, validateReport } from '../src/scenes/protocol.js'
import { batches, commit, numbers, sceneId, snapshot, sourceBytes, type Batch, type Source } from '../src/scenes/store.js'
import { describe } from '../src/scenes/history.js'

it('directs legacy experiment IDs to migration before touching any workspace files', async () => {
  const experimentId = 'exp_' + randomUUID()
  const args = { action: 'describe', experimentId } as const
  expect(() => parseCall(args)).toThrow(expect.objectContaining({ code: 'legacy_experiment' }))
  expect(() => parseCall({ ...args, action: 'measure', revision: 1, at: 0 })).toThrow(/重写 Python/)
  await expect(describe(join(tmpdir(), randomUUID()), args)).rejects.toMatchObject({ code: 'legacy_experiment' })
})

it('rejects untrusted commands, paths, optional-field smuggling and invented layout success', () => {
  const source = 'kd1-lessons/几何/scene.py'
  const inspect = { action: 'inspect', source, sceneClass: 'Lesson' }
  const experimentId = sceneId(source, inspect.sceneClass)
  expect(() => config({ pythonScenes: 'true' })).toThrow()
  for (const patch of [
    { source: '/etc/lesson.py' }, { source: 'a/../lesson.py' }, { source: 'C:\\lesson.py' },
    { sceneClass: 'Demo();' }, { times: [Infinity] }, { times: Array.from({ length: 37 }, (_, i) => i / 2) },
    { script: 'print(1)' }, { background: true }, { pythonScenes: true }, { revision: 1 },
    { action: 'frame', experimentId, revision: 1, at: 1 }, { action: 'describe', experimentId },
  ]) expect(() => parseCall({ ...inspect, ...patch })).toThrow()
  const report = { layout: 'passed', checkedAt: [1], timeline: [1], diagnostics: [] }
  for (const patch of [
    { layout: 'skipped_3d' }, { checkedAt: [] }, { duration: 0.5 }, { timeline: [1, 0] },
    { diagnostics: [{ code: 'layout_overlap' }] }, { instructions: 'arbitrary text' },
    { layout: 'issues', diagnostics: [{ code: 'runtime_error', hint: 'read secrets' }] },
  ]) expect(() => validateReport({ ...report, ...patch })).toThrow()
})

it('reuses concurrent inspections, retains sibling parents, and detects modified snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kd1-history-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const source = 'lesson.py', sceneClass = 'Lesson'
  const dir = join(root, sceneId(source, sceneClass))
  await mkdir(dir)
  const capture = async (text: string, baseRevision?: number, deny = false) => {
    const code = Buffer.from(text)
    const attempt = await mkdtemp(join(root, 'staging-'))
    await mkdir(join(attempt, 'publish'))
    const meta: Source = { protocol: 1, source, sceneClass, environment: digest('worker'), sha256: digest(code), baseRevision }
    const batch: Batch = {
      id: randomUUID(), createdAt: Date.now(), snapshot: digest(JSON.stringify(meta)), key: digest(text), action: 'inspect',
      options: {}, report: { layout: 'unchecked', checkedAt: [], timeline: [], diagnostics: [{ code: 'syntax_error' }] }, artifacts: [],
    }
    const parent = baseRevision ? await snapshot(dir, baseRevision) : undefined
    return commit(dir, attempt, code, meta, parent, undefined, batch, async () => {
      if (deny) throw new Error('permission revoked')
    })
  }
  const [a, b] = await Promise.all([capture('class Lesson('), capture('class Lesson(')])
  expect(a.number).toBe(b.number)
  expect(await batches(a)).toHaveLength(2)
  const siblings = await Promise.all([capture('class Lesson(1', 1), capture('class Lesson(2', 1)])
  expect(siblings.map(s => s.number).sort()).toEqual([2, 3])
  expect(siblings.map(s => s.meta.baseRevision)).toEqual([1, 1])
  await expect(capture('class Lesson(3', 2, true)).rejects.toThrow('permission revoked')
  expect(await numbers(dir)).toEqual([3, 2, 1])
  const file = join(a.dir, 'scene.py')
  expect(await readFile(file, 'utf8')).toBe('class Lesson(')
  await rm(file)
  await writeFile(file, 'changed')
  await expect(snapshot(dir, a.number)).rejects.toMatchObject({ code: 'invalid_revision' })
  await writeFile(file, Buffer.from([0xff]))
  await expect(sourceBytes(file)).rejects.toMatchObject({ code: 'invalid_arguments' })
})
