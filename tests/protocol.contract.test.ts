import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { expect, it, onTestFinished } from 'vitest'
import { config, root } from '../src/config.js'
import { isolationAvailable } from '../src/runtime/capability.js'
import { scene } from '../src/scenes/index.js'
import { parseCall, validateReport } from '../src/scenes/protocol.js'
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
  for (const values of [{ other: 1 }, { length: 4.01 }, { length: 10 }, { length: 0 }, { length: NaN }]) {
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
