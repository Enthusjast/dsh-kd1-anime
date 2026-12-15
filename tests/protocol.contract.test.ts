import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished, vi } from 'vitest'
import { config, root } from '../src/config.js'
import { digest } from '../src/results/media.js'
import { isolationAvailable } from '../src/runtime/capability.js'
import { scene } from '../src/scenes/index.js'
import { frameTime, parseCall, validateReport } from '../src/scenes/protocol.js'
import { declarations, instance } from '../src/scenes/parameters.js'

const python = join(root, 'python/.venv/bin/python')
const id = 'scene_' + 'a'.repeat(32)
const call = { action: 'measure', experimentId: id, revision: 1, at: 1 }
const speed = { unit: 'm/s', value: 3, error: '±0.01' }
const period = { unit: 's', reason: '无周期' }
const measurement = { physicalTime: 0.5, conditions: 't ≥ 0', method: '匀速', values: { speed, period } }
const report = { measurement, duration: 2, layout: 'unchecked', checkedAt: [], diagnostics: [], timeline: [] }

it('accepts only named quantities and bounded instants on an existing revision', () => {
  expect(parseCall(call)).toEqual(call)
  expect(parseCall({ ...call, quantities: ['speed', 'period'], at: 0 })).toMatchObject({ at: 0 })
  for (const patch of [
    { revision: 0 }, { revision: undefined }, { experimentId: undefined }, { source: 'test.py' }, { sceneClass: 'D' },
    { function: 'solve' }, { code: 'x' }, { expression: '1' }, { duration: 2 }, { times: [1] }, { preset: 'draft' },
    { background: false }, { at: 'end' }, { at: undefined }, { at: Infinity }, { at: NaN }, { at: -1 }, { at: 20.001 },
    { quantities: [] }, { quantities: ['a', 'a'] }, { quantities: ['a()'] }, { quantities: ['a'.repeat(65)] },
    { quantities: Array.from({ length: 17 }, (_, i) => `q${i}`) }, { action: 'frame', quantities: ['speed'] },
  ]) expect(() => parseCall({ ...call, ...patch })).toThrow()
})

it('bounds review requests, deduplicates logical ticks and rejects misattributed verification slots', () => {
  const render = { action: 'render', experimentId: id, revision: 1, reviewFrames: [0, 0, .01, 'end'] }
  expect(parseCall(render)).toEqual(render)
  for (const reviewFrames of [[], [0, 1, 2, 3, 4], [20], [-1], [NaN], [Infinity], ['0'], [null], [false], {}]) {
    expect(() => parseCall({ ...render, reviewFrames })).toThrow()
  }
  expect(() => parseCall({ ...call, reviewFrames: [0] })).toThrow()
  expect(() => parseCall({ ...render, action: 'frame', at: 0 })).toThrow()
  for (let tick = 1; tick < 600; tick++) {
    expect(frameTime(tick / 30, 20)).toBe(tick / 30)
    expect(frameTime(tick / 30 * (1 - Number.EPSILON), 20)).toBe((tick - 1) / 30)
  }
  const request = { action: 'verify' as const, reviewFrames: [0, .01, 'end' as const] }
  const movie = { layout: 'unchecked', timeline: [], checkedAt: [], diagnostics: [], fps: 30, duration: 1,
    actualTime: .5, width: 1280, height: 720, audio: false, reviewTimes: [0, 29 / 30] }
  expect(validateReport(movie, request)).toEqual(movie)
  expect(validateReport({ ...movie, reviewTimes: [null, 29 / 30] }, request).reviewTimes).toEqual([null, 29 / 30])
  for (const patch of [{ audio: 1 }, { audio: undefined }, { actualTime: 0 }, { reviewTimes: [0] },
    { reviewTimes: [0, 1] }, { reviewTimes: [0, 0, 29 / 30] }, { reviewTimes: [0, 'frame.png'] }]) {
    expect(() => validateReport({ ...movie, ...patch }, request)).toThrow()
  }
  expect(() => validateReport(movie, { action: 'render' })).toThrow()
  expect(() => validateReport(movie, { ...request, reviewFrames: [1] })).toThrow(/片长/)
})

it('only accepts bounded chapter objects on a selection', () => {
  const batchId = '00000000-1111-2222-3333-444444444444'
  const chapter = { start: 0, end: 1, text: '同步释放' }
  const select = { action: 'select', experimentId: id, revision: 1, inspectionId: batchId, batchId, reviewedAt: 0,
    reviewedSha256: 'a'.repeat(64), step: 'start', expectedVersion: 0, question: '何时？', explanation: '同步。',
    reasoning: '同一时钟。', observation: '两球静止。', limitations: '首帧。', chapters: [chapter] }
  expect(parseCall(select)).toEqual(select)
  for (const chapters of [[], Array(13).fill(chapter), [{ ...chapter, path: 'x' }], [{ ...chapter, end: 21 }],
    [{ ...chapter, start: -1 }], [{ ...chapter, text: ' ' }], [{ ...chapter, text: '文'.repeat(141) }]]) {
    expect(() => parseCall({ ...select, chapters })).toThrow()
  }
  expect(() => parseCall({ ...call, chapters: [chapter] })).toThrow()
})

it('validates numerical evidence separately from visual reports, even if the worker forges output', () => {
  const control = { action: 'measure' as const, at: 1, duration: 2, quantities: ['speed', 'period'] }
  expect(validateReport(report, control).measurement).toEqual(measurement)
  expect(() => validateReport(report, { action: 'inspect' })).toThrow()
  expect(() => validateReport(report, { ...control, quantities: ['speed'] })).toThrow()
  expect(() => validateReport(report, { ...control, quantities: ['speed', 'constructor'] })).toThrow()
  for (const patch of [
    { duration: 1 }, { fps: 30 }, { actualTime: 1 }, { partial: true }, { timeline: [1] }, { checkedAt: [1] },
    { layout: 'passed' }, { diagnostics: [{ code: 'measurement_failed' }] }, { measurement: undefined },
  ]) expect(() => validateReport({ ...report, ...patch }, control)).toThrow()
  const invalid = [
    { method: '  ' }, { conditions: '\n' }, { method: 'x'.repeat(257) }, { physicalTime: Infinity }, { physicalTime: false },
    { extra: [] }, { values: {} }, { values: { 'bad.name': speed } }, { values: { speed: 3 } },
    { values: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`q${i}`, speed])) },
    ...[{}, { value: NaN }, { ...speed, value: Infinity }, { ...speed, unit: '' }, { ...speed, value: true },
      { ...speed, unit: 'm'.repeat(33) }, { ...speed, reason: '无定义' }, { ...speed, error: '' }, { ...period, error: 'x' },
      { ...period, reason: ' ' }, { ...period, formula: 'x' }].map(reading => ({ values: { speed: reading } })),
  ]
  for (const patch of invalid) {
    expect(() => validateReport({ ...report, measurement: { ...measurement, ...patch } },
      { ...control, quantities: undefined })).toThrow()
  }
})

it('extracts only top-level literal controls and rejects undeclared, nonfinite or off-grid overrides', () => {
  const head = 'from dsh_kd1_anime.teaching import parameter\n'
  const control = `length = parameter('length', default=1, minimum=0.25, maximum=9,\n    label='摆长', step=0.25, unit='m')`
  const controls = (input: string) => declarations(Buffer.from(head + input))
  const schema = controls(control)
  expect(instance(schema, { length: 4 })).toMatchObject({ changed: ['length'], parameters: { length: 4 } })
  expect(instance(schema).instanceId).not.toBe(instance(controls(control.replace("'m'", "'cm'"))).instanceId)
  for (const code of [`# ${control.replace('\n', ' ')}`, `'''\n${control}\n'''`, 'def lesson():\n    ' + control,
    control.replace('default=1', 'default=f()'), control.replace('unit=', 'missing=')]) expect(controls(code)).toEqual([])
  expect(() => controls(control + '\n' + control)).toThrow(/重复/)
  const invalidValues: Record<string, number>[] = [{ other: 1 }, { length: 4.01 }, { length: 10 }, { length: 0 }, { length: NaN }]
  for (const values of invalidValues) {
    expect(() => instance(schema, values)).toThrow()
  }
  const inspect = { action: 'inspect', source: 'x.py', sceneClass: 'X' }
  for (const parameters of [{ length: NaN }, { length: Infinity }, { length: '2+3' }, { 'x()': 2 }, {}, { length: true }]) {
    expect(() => parseCall({ ...inspect, parameters })).toThrow()
  }
  for (const extra of [{ strategy: 'all' }, { baseInstanceId: 'f'.repeat(64) }]) expect(() => parseCall({ ...inspect, ...extra })).toThrow()
  expect(() => parseCall({ ...call, parameters: { length: 4 } })).toThrow()
})

it('does not attribute motion checks to old or partial evidence, numerical reads or other strategies', () => {
  const request = { action: 'inspect' as const, strategy: 'thorough' as const }
  const coverage = { strategy: 'thorough', maxGap: 0, checkedFrames: 30, budgetExhausted: false, intervals: [], reasons: [] }
  const sheet = { duration: 1, timeline: [0], layout: 'passed', diagnostics: [], checkedAt: [0], sampledAt: [0] }
  expect(validateReport({ ...sheet, temporalCoverage: coverage }, request).temporalCoverage?.checkedFrames).toBe(30)
  expect(() => validateReport(sheet, request)).toThrow()
  expect(() => validateReport({ ...report, temporalCoverage: coverage }, { action: 'measure', at: 1, duration: 2 })).toThrow()
  for (const extra of [{ strategy: 'fast' }, { checkedFrames: 31 }, { checkedFrames: 5 }, { maxGap: 0.45 }, { budgetExhausted: true }, { reasons: ['partial'] },
    { reasons: ['skipped_3d'] }, { intervals: [{ first: 2, last: 1 }] }]) {
    expect(() => validateReport({ ...sheet, temporalCoverage: { ...coverage, ...extra } }, request)).toThrow()
  }
})

const available = await isolationAvailable(python)
if (!available && process.env.KD1_REQUIRE_ISOLATION !== '1') console.warn('未验收：此主机缺少原生场景 Linux 隔离环境。')
it.skipIf(!available && process.env.KD1_REQUIRE_ISOLATION !== '1')('batches four review frames and repairs only missing ticks without re-encoding', async () => {
  const ctx = new Context()
  const processes = await ctx.plugin(LocalSubprocessRuntime)
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'kd1-reviews-')))
  ctx.provide('workingDirectory', { host: () => undefined, ensure: async () => cwd })
  ctx.provide('sandboxPolicy', { resolve: () => ({ workspaceRoot: cwd, mode: 'danger-full-access' }) })
  const agent = { session: { id: 'reviews' }, ctx } as Agent
  const settings = config({ python, pythonScenes: true })
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  onTestFinished(async () => {
    spawn.mockRestore()
    await processes.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  const run = (input: unknown) => scene(ctx, agent, settings, parseCall(input), new AbortController().signal)
  await writeFile(join(cwd, 'clock.py'), `from manimgx import Scene, Dot, LEFT, RIGHT
class Clock(Scene):
    def construct(self):
        dot = Dot().shift(LEFT)
        self.add(dot)
        self.play(dot.animate.shift(2 * RIGHT), run_time=.3)
        self.wait(1)
`)
  const { experimentId, revision } = await run({ action: 'inspect', source: 'clock.py', sceneClass: 'Clock' })
  const render = { action: 'render', experimentId, revision, reviewFrames: [0, .119, .2, 'end'] }
  const operations = () => spawn.mock.calls.map(([request]) => {
    const stdin = request.stdio?.stdin
    if (typeof stdin !== 'object' || !('data' in stdin)) throw Error('missing sandbox request')
    return JSON.parse(String(stdin.data))
  })
  expect(operations().map(op => op.action)).toEqual(['inspect', 'sheets'])
  spawn.mockClear()
  const movie = await run(render)
  if (movie.action !== 'render' || !movie.reviewFrames) throw Error('missing verified review frames')
  expect(operations().map(op => op.action)).toEqual(['render', 'verify'])
  expect(movie.reviewFrames.map(f => f.actualTime)).toEqual([0, .1, .2, 1.3])
  const { batchId, reviewFrames } = movie
  const expected = reviewFrames.map(f => f.sha256)
  // Force four independent decodes of these exact same MP4 bytes and ticks.
  for (const frame of reviewFrames) await rm(join(cwd, frame.path))
  spawn.mockClear()
  const start = performance.now()
  const singles = []
  for (const at of render.reviewFrames) {
    const frame = await run({ action: 'frame', experimentId, revision, at })
    if (frame.action !== 'frame') throw Error('missing decoded frame')
    singles.push(frame.artifacts[0]!)
  }
  const singleMs = performance.now() - start
  expect(operations().map(op => op.action)).toEqual(['decode', 'decode', 'decode', 'decode'])
  expect(singles.map(f => f.sha256)).toEqual(expected)
  for (const frame of singles) await rm(join(cwd, frame.path))
  spawn.mockClear()
  const batchStart = performance.now()
  const repaired = await run(render)
  const batchMs = performance.now() - batchStart
  if (repaired.action !== 'render' || !repaired.reviewFrames) throw Error('missing repaired frames')
  expect(repaired).toMatchObject({ batchId, cached: true })
  expect(operations().map(op => op.action)).toEqual(['verify'])
  expect(repaired.reviewFrames.map(f => f.sha256)).toEqual(expected)
  spawn.mockClear()
  const cacheStart = performance.now()
  const cached = await run(render)
  const cachedMs = performance.now() - cacheStart
  expect(cached).toMatchObject({ batchId, cached: true, reviewFrames: repaired.reviewFrames })
  expect(operations()).toEqual([])
  if (process.env.KD1_REVIEW_BENCHMARK) console.info({ singleMs, batchMs, cachedMs })
  await rm(join(cwd, repaired.reviewFrames[1]!.path))
  const partial = await run(render)
  expect(partial).toMatchObject({ batchId, cached: true, reviewFrames: [repaired.reviewFrames[0],
    { actualTime: .1, sha256: expected[1] }, repaired.reviewFrames[2], repaired.reviewFrames[3]] })
  expect(operations()).toMatchObject([{ action: 'verify', reviewFrames: [.1] }])
}, 30000)

it.skipIf(!available && process.env.KD1_REQUIRE_ISOLATION !== '1')('validates all storyboard pages at once and discards a damaged cache hit', async () => {
  const ctx = new Context()
  const processes = await ctx.plugin(LocalSubprocessRuntime)
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'kd1-pages-')))
  ctx.provide('workingDirectory', { host: () => undefined, ensure: async () => cwd })
  ctx.provide('sandboxPolicy', { resolve: () => ({ workspaceRoot: cwd, mode: 'danger-full-access' }) })
  const agent = { session: { id: 'sheets' }, ctx } as Agent
  const settings = config({ python, pythonScenes: true })
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  onTestFinished(async () => {
    spawn.mockRestore()
    await processes.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  const source = 'still.py'
  await writeFile(join(cwd, source), `from manimgx import Scene, Dot
class Still(Scene):
    def construct(self):
        self.add(Dot())
        self.wait(2)
`)
  const run = (n: number) => scene(ctx, agent, settings, { action: 'inspect', source, sceneClass: 'Still',
    times: [...Array.from({ length: n - 1 }, (_, i) => i / 30), 'end'] }, new AbortController().signal)
  const operations = () => spawn.mock.calls.map(([request]) => {
    const stdin = request.stdio?.stdin
    if (typeof stdin !== 'object' || !('data' in stdin)) throw Error('missing sandbox request')
    return JSON.parse(String(stdin.data))
  })
  for (const n of [7, 14, 20, 21, 36]) {
    spawn.mockClear()
    const start = performance.now()
    const result = await run(n)
    if (result.action !== 'inspect') throw Error('missing inspection')
    expect(operations()).toEqual([expect.objectContaining({ action: 'inspect' }), { action: 'sheets', sampleCount: n }])
    expect(result.artifacts.map(a => a.path.split('/').pop())).toEqual(
      ['sheet.png', 'sheet-2.png', 'sheet-3.png', 'sheet-4.png', 'sheet-5.png', 'sheet-6.png'].slice(0, Math.ceil(n / 6)))
    if (process.env.KD1_FLOW_BENCHMARK) console.info({ samples: n, ms: performance.now() - start })
    spawn.mockClear()
    expect(await run(n)).toMatchObject({ cached: true, batchId: result.batchId })
    expect(operations()).toEqual([])
    if (n === 7) {
      await rm(join(cwd, result.artifacts[1]!.path))
      const repaired = await run(n)
      expect(repaired).toMatchObject({ cached: false, artifacts: result.artifacts.map(({ sha256 }) => ({ sha256 })) })
      expect(repaired.batchId).not.toEqual(result.batchId)
    }
  }
  // The scene can forge a success report and even the first page, but not the independent verifier.
  await writeFile(join(cwd, source), `from PIL import Image
import os, json
Image.new('RGB',(1928,1720)).save('out/sheet.png')
open('out/sheet-2.png','wb').write(b'broken')
t = [i/30 for i in range(6)] + [2]
with open('out/report.json','w') as f:
    coverage = dict(strategy='fast',checkedFrames=7,maxGap=54/30,budgetExhausted=False,reasons=['sampled'],intervals=[])
    json.dump(dict(layout='passed',checkedAt=t,sampledAt=t,timeline=[],duration=61/30,fps=30,diagnostics=[],temporalCoverage=coverage),f)
os._exit(0)`)
  spawn.mockClear()
  await expect(run(7)).rejects.toMatchObject({ code: 'invalid_media' })
  expect(operations().at(-1)).toEqual({ action: 'sheets', sampleCount: 7 })
  expect(await readdir(join(cwd, 'kd1-experiments/attempts'))).toEqual([])
  const dirs = await readdir(join(cwd, 'kd1-experiments'))
  const id = dirs.find(d => d.startsWith('scene_'))!
  expect(await readdir(join(cwd, 'kd1-experiments', id))).toEqual(['1'])
}, 90000)

it.skipIf(!available && process.env.KD1_REQUIRE_ISOLATION !== '1')('measures only a fully inspected immutable snapshot, without instantiating or rendering it', async () => {
  const ctx = new Context()
  const processes = await ctx.plugin(LocalSubprocessRuntime)
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'kd1-contract-')))
  onTestFinished(async () => {
    await processes.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  let mode: SandboxMode = 'danger-full-access'
  ctx.provide('workingDirectory', { host: () => undefined, ensure: async () => cwd })
  ctx.provide('sandboxPolicy', { resolve: () => ({ workspaceRoot: cwd, mode }) })
  const agent = { session: { id: 'contract' }, ctx } as Agent
  const settings = config({ python, pythonScenes: true })
  const run = (input: unknown) => scene(ctx, agent, settings, parseCall(input), new AbortController().signal)
  const inspect = { action: 'inspect', source: 'lesson.py', sceneClass: 'Demo' }
  const source = join(cwd, inspect.source)
  const code = `from manimgx import Scene, Dot
from pathlib import Path
class Demo(Scene):
    def __init__(self):
        assert Path('out/sheet.png').exists()
        super().__init__()
    def construct(self):
        self.add(Dot())
        self.wait(2)
`
  await writeFile(source, code + `
def measure(t):
    assert {p.name for p in Path('out').iterdir()} == {'report.json'}
    return {'physicalTime': t / 2, 'conditions': 't ≥ 0', 'method': '匀速', 'values': {
        'speed': {'value': 3 * t, 'unit': 'm/s', 'error': '±0.01'},
        'period': {'reason': '无周期', 'unit': 's'}}}
`)
  const guarded = (sha256: string, assets: Record<string, string>) => scene(ctx, agent, settings, parseCall(inspect),
    new AbortController().signal, { sha256, assets })
  await expect(guarded('0'.repeat(64), {})).rejects.toMatchObject({ code: 'source_changed' })
  await expect(guarded(digest(await readFile(source)), { 'extra.json': 'a'.repeat(64) })).rejects.toMatchObject({ code: 'source_changed' })
  const partial = await run({ ...inspect, times: [0] })
  const { experimentId, revision } = partial
  const measure = { ...call, experimentId, revision }
  await expect(run(measure)).rejects.toMatchObject({ code: 'inspection_required' })
  const complete = await run({ ...inspect, times: [0, 'end'] })
  expect(complete).toMatchObject({ revision, partial: false, status: 'ok' })
  await writeFile(source, code)
  await expect(run({ ...measure, at: 3 })).rejects.toMatchObject({ code: 'time_out_of_range' })
  await expect(run({ ...measure, quantities: ['unknown'] })).rejects.toMatchObject({ code: 'unknown_quantity' })
  const first = await run(measure)
  expect(first).toMatchObject({ action: 'measure', revision, at: 1, cached: false, provenance: 'scene_calculation', measurement, artifacts: [] })
  if (first.action !== 'measure') throw new Error('expected a numerical batch')
  const folder = join(cwd, 'kd1-experiments', experimentId, String(revision), 'results', first.batchId)
  expect(await readdir(folder)).toEqual(['batch.json'])
  expect(await run(measure)).toMatchObject({ cached: true, batchId: first.batchId, measurement })
  const selected = await run({ ...measure, quantities: ['period'] })
  if (selected.action !== 'measure') throw new Error('expected a selected numerical batch')
  expect(selected.measurement?.values).toEqual({ period })
  expect(await run({ ...measure, at: 0.015 })).toMatchObject({ cached: false, measurement: { physicalTime: 0.0075 } })
  const revised = await run({ ...inspect, baseRevision: revision })
  expect(revised).toMatchObject({ experimentId, revision: revision + 1, baseRevision: revision })
  await expect(run({ ...measure, revision: revised.revision })).rejects.toMatchObject({ code: 'missing_measure' })
  expect(await run(measure)).toMatchObject({ revision, cached: true, measurement })
  mode = 'read-only'
  await expect(run(measure)).rejects.toMatchObject({ code: 'read_only' })
  settings.pythonScenes = false
  await expect(run(measure)).rejects.toMatchObject({ code: 'execution_denied' })
  const history = await run({ action: 'describe', experimentId, revision })
  expect(history).toMatchObject({ totalResults: 5, results: expect.arrayContaining([
    expect.objectContaining({ id: first.batchId, measurement, provenance: 'scene_calculation' }),
  ]) })
  expect(await readFile(source, 'utf8')).toBe(code)
  mode = 'danger-full-access'
  settings.pythonScenes = true
  const saved = join(cwd, first.snapshotPath)
  await rm(saved)
  await writeFile(saved, code)
  await expect(run(measure)).rejects.toMatchObject({ code: 'invalid_revision' })
}, 30000)
