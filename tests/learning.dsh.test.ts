import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, watch, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachments from '@deepseek-ai/dsh-attachment-local'
import LocalJobs from '@deepseek-ai/dsh-jobs-local'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import Skills from '@deepseek-ai/dsh-skill'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.js'
import { config } from '../src/config.js'
import { isolationAvailable } from '../src/runtime/capability.js'
import { digest } from '../src/results/media.js'
import { batchKey, record, save, type Batch, type Source } from '../src/scenes/store.js'

// Only advertise modalities. No LLM session or model request is needed to exercise native dispatch.
class Catalog extends LlmAdapter {
  async resolveModel(provider: string, model: string) {
    return { provider, name: model, id: model, inputModalities: model === 'vision' ? ['text', 'image'] : ['text'] }
  }
  stream(): never { throw new Error('unexpected model request') }
}

const settings = config({ python: resolve('python/.venv/bin/python') })
async function setup(pythonScenes = false, sceneAssets: Record<string, string> = {}) {
  const ctx = new Context()
  const dir = await mkdtemp(join(tmpdir(), 'kd1-native-'))
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write' })
  await ctx.plugin(LocalSandbox)
  await ctx.plugin(Subprocess)
  await ctx.plugin(Skills)
  await ctx.plugin(LocalJobs)
  ctx.jobs.attachController('test')
  await ctx.plugin(LocalAttachments, { dshHome: join(dir, '.dsh') })
  ctx.llm.registerAdapter(['local'], new Catalog())
  const loop = await mountAgentLoopTestHarness(ctx)
  const agent = await loop.create(randomUUID(), { provider: 'local', model: 'text' }, { cwd: dir })
  const fiber = await ctx.plugin(plugin, { ...settings, pythonScenes, sceneAssets })
  async function invoke(name: string, args: object, caller = agent) {
    const result = await executeModelToolFixture(ctx, {
      name: 'kd1_' + name, callId: randomUUID(), agent: caller, arguments: args, signal: AbortSignal.timeout(30000),
    })
    if (result.isError) throw new Error(JSON.stringify(result))
    return result.value as Record<string, any>
  }
  return { ctx, agent, dir, loop, fiber, invoke, root: join(dir, 'kd1-experiments') }
}

it('registers only kd1_scene and permits history but never scene execution by default', async () => {
  const { ctx, invoke, fiber, root } = await setup()
  expect((await ctx.skills.get('dsh-kd1-anime'))?.content).toContain('kd1_scene')
  for (const name of ['kd1_visualize', 'kd1_compare', 'kd1_probe']) expect(ctx.tools.get(name)).toBeUndefined()
  expect(ctx.tools.get('kd1_scene')).toBeDefined()
  const experimentId = 'exp_7bd032e9-9ecc-4e24-854a-3a13aa94f7fc'
  await mkdir(join(root, experimentId), { recursive: true })
  const old = join(root, experimentId, '1')
  await symlink('/nonexistent', old)
  await expect(invoke('scene', { action: 'describe', experimentId })).rejects.toThrow(/legacy_experiment|旧版/)
  for (const args of [
    { action: 'inspect', source: 'lesson.py', sceneClass: 'Lesson' },
    { action: 'measure', experimentId: 'scene_' + 'a'.repeat(32), revision: 1, at: 0 },
  ]) await expect(invoke('scene', args)).rejects.toThrow(/execution_denied|未获授权/)
  expect(await readdir(root)).toEqual([experimentId])
  await fiber.dispose()
  expect(ctx.tools.get('kd1_scene')).toBeUndefined()
  expect(await ctx.skills.get('dsh-kd1-anime')).toBeUndefined()
})

const isolation = await isolationAvailable(settings.python)
const native = it.skipIf(!isolation && process.env.KD1_REQUIRE_ISOLATION !== '1')
if (!isolation) console.warn('未验收：原生 GX 需要完整 Linux 隔离。')

native('changes only the requested source and measures the same instant without drawing', async () => {
  const { dir, invoke } = await setup(true)
  const source = 'delay.py'
  const code = await readFile('skills/dsh-kd1-anime/scenes/' + source, 'utf8')
  const path = join(dir, source)
  await writeFile(path, code)
  const inspect = { action: 'inspect', sceneClass: 'Delay', source, times: [1, 'end'] }
  const first = await invoke('scene', inspect)
  expect(first.status).toBe('ok')
  const atOne = { action: 'measure', experimentId: first.experimentId, revision: 1, at: 1, quantities: ['progress'] }
  const measured = await invoke('scene', atOne)
  expect(measured).toMatchObject({ provenance: 'scene_calculation', measurement: { values: { progress: { value: 50, unit: '%' } } }, artifacts: [] })
  expect(measured.image).toBeUndefined()
  expect(measured.path).toBeUndefined()
  await writeFile(path, code.replace('delay = 2.0', 'delay = 4.0'))
  const second = await invoke('scene', { ...inspect, baseRevision: 1 })
  expect(second).toMatchObject({ experimentId: first.experimentId, revision: 2, baseRevision: 1 })
  const slower = await invoke('scene', { ...atOne, revision: 2 })
  expect(slower.measurement.values.progress.value).toBe(25)
  expect(await invoke('scene', atOne)).toMatchObject({ cached: true, batchId: measured.batchId })
  const other = await readFile('skills/dsh-kd1-anime/scenes/measurement.py', 'utf8')
  await writeFile(join(dir, 'measurement.py'), other)
  const sample = await invoke('scene', { action: 'inspect', source: 'measurement.py', sceneClass: 'Measurement' })
  const zero = await invoke('scene', { action: 'measure', experimentId: sample.experimentId, revision: 1, at: 0 })
  expect(zero.measurement.values.speed.reason).toBeTruthy()
  expect(zero.measurement.values.speed.value).toBeUndefined()
  const values = await invoke('scene', { action: 'measure', experimentId: sample.experimentId, revision: 1, at: 2 })
  expect(values.measurement.values).toMatchObject({ speed: { value: 2, unit: 'm/s' }, distance: { value: 4, unit: 'm' } })
})

native('keeps the 3D handoff and its selected batch intact when only the 2D author revises', async () => {
  const { dir, invoke, root } = await setup(true)
  const sources = resolve('skills/dsh-kd1-anime/scenes')
  await Promise.all(['flatten.py', 'projection.py'].map(async file => {
    await writeFile(join(dir, file), await readFile(join(sources, file)))
  }))
  const flat = { action: 'inspect', source: 'flatten.py', sceneClass: 'FlattenMap', times: [3, 'end'] }
  const side = { action: 'inspect', source: 'projection.py', sceneClass: 'SideProjection', times: [2, 'end'] }
  const [a, b] = await Promise.all([invoke('scene', flat), invoke('scene', side)])
  expect(a.experimentId).not.toBe(b.experimentId)
  expect(b.layout.status).toBe('skipped_3d')
  const delivery = { action: 'frame', experimentId: b.experimentId, revision: 1, at: 2 }
  const selected = await invoke('scene', delivery)
  expect(selected.readiness.state).toBe('missing')
  expect(selected.reviewTarget).toEqual({ experimentId: b.experimentId, revision: 1, inspectionId: b.batchId,
    batchId: selected.batchId, reviewedSha256: selected.artifacts[0].sha256, reviewedAt: 2 })
  expect(selected.videoTarget).toBeUndefined()
  const choose = { action: 'select', step: 'side', expectedVersion: 0, experimentId: b.experimentId, revision: 1,
    inspectionId: b.batchId, batchId: selected.batchId, reviewedAt: 2, reviewedSha256: selected.artifacts[0].sha256,
    question: '纸张变形了吗？', explanation: '只旋转镜头。', reasoning: '顶点固定，边长一，面积为一。',
    observation: '侧视投影为线段。', limitations: '只复核 2 秒侧视，三维未自动检查。' }
  await expect(invoke('scene', { ...choose, inspectionId: a.batchId })).rejects.toThrow(/批次/)
  const called = await invoke('scene', { action: 'describe', experimentId: b.experimentId, batchId: b.batchId })
  expect(called.results[0].readiness.missing).toContain('3d_view_check')
  expect(await invoke('scene', choose)).toMatchObject({ version: 1, batchId: selected.batchId })
  const saved = { action: 'describe', experimentId: b.experimentId, step: 'side' }
  const firstSelection = await invoke('scene', saved)
  const original = await readFile(join(dir, 'projection.py'))
  const before = await invoke('scene', { action: 'describe', experimentId: b.experimentId })
  const file = join(dir, 'flatten.py')
  const text = await readFile(file, 'utf8')
  await writeFile(file, text.replace('default=0.0', 'default=0.5'))
  await expect(invoke('scene', { ...flat, experimentId: b.experimentId, baseRevision: 1 })).rejects.toThrow(/匹配/)
  const half = await invoke('scene', { ...flat, parameters: { d: 0.5 } })
  expect(half).toMatchObject({ revision: 2, parameters: { d: 0.5 } })
  const revised = await invoke('scene', { ...flat, experimentId: a.experimentId, baseRevision: 1 })
  expect(revised).toMatchObject({ revision: 2, baseRevision: 1, experimentId: a.experimentId })
  expect(revised.batchId).not.toBe(a.batchId)
  const reading = await invoke('scene', { action: 'measure', experimentId: a.experimentId, revision: 2, instanceId: half.instanceId, at: 3 })
  expect(reading.measurement.values).toMatchObject({ determinant: { value: 0.5 }, area_ratio: { value: 0.5 } })
  const oldReview = await invoke('scene', { action: 'describe', experimentId: a.experimentId, revision: 1 })
  expect(oldReview.results.map((item: {id: string}) => item.id)).toEqual([a.batchId])
  const duplicate = await invoke('scene', delivery)
  expect(duplicate).toMatchObject({ cached: true, revision: 1, batchId: selected.batchId, artifacts: selected.artifacts })
  expect(await invoke('scene', { action: 'describe', experimentId: b.experimentId })).toEqual(before)
  expect(await invoke('scene', saved)).toEqual(firstSelection)
  expect((await readdir(join(root, b.experimentId))).sort()).toEqual(['1', 'selections'])
  expect(await readFile(join(dir, 'projection.py'))).toEqual(original)
})

native('inspects, corrects and branches the same lesson without overwriting old evidence', async () => {
  const { dir, invoke, fiber, ctx, loop } = await setup(true)
  const source = 'kd1-lessons/square/scene.py'
  const file = join(dir, source)
  await mkdir(join(dir, 'kd1-lessons/square'), { recursive: true })
  const original = await readFile('skills/dsh-kd1-anime/scenes/complete_square.py', 'utf8')
  const inspect = { action: 'inspect', source, sceneClass: 'CompleteSquare' }
  await writeFile(file, original + '\n        self.add(m.Text("ABC"), m.Text("XYZ"))\n        self.wait(.1)\n')
  const damaged = await invoke('scene', inspect)
  const { experimentId } = damaged
  expect(damaged).toMatchObject({ status: 'needs_revision', layout: { status: 'issues' }, revision: 1 })
  expect(damaged.diagnostics.some((d: { code: string }) => d.code === 'layout_overlap')).toBe(true)
  expect(damaged.artifacts.map((a: {index: number}) => a.index)).toEqual([1, 2])
  expect(damaged.visualReview).toContain('未进行视觉复核')
  const vision = await loop.create(randomUUID(), { provider: 'local', model: 'vision' }, { cwd: dir })
  await writeFile(file, original)
  const corrected = await invoke('scene', { ...inspect, experimentId, baseRevision: 1, times: [1.5, 3, 'end'] }, vision)
  expect(corrected).toMatchObject({ revision: 2, baseRevision: 1, status: 'ok', image: { mediaType: 'image/png' } })
  const partial = await invoke('scene', { ...inspect, times: [1.5] })
  expect(partial).toMatchObject({ partial: true, revision: 2, layout: { checkedAt: [1.5] } })
  expect(partial.batchId).not.toBe(corrected.batchId)
  expect(await invoke('scene', { ...inspect, times: [1.5] })).toMatchObject({ cached: true, batchId: partial.batchId })
  const next = original.replace('coefficient = 6', 'coefficient = 8')
  await writeFile(file, next)
  const frame = { action: 'frame', experimentId, revision: 2, at: 3 }
  const clean = await invoke('scene', frame)
  const local = await invoke('scene', { ...frame, inspectionId: partial.batchId })
  expect(local.readiness.state).toBe('preview')
  expect(local.reviewTarget).toBeUndefined()
  await expect(invoke('scene', { action: 'select', experimentId, revision: 2, step: 'square', expectedVersion: 0,
    batchId: local.batchId, inspectionId: partial.batchId, reviewedSha256: local.artifacts[0].sha256, reviewedAt: 3,
    question: '怎样补齐？', explanation: '补一个角。', reasoning: '长宽相等。', observation: '方形。', limitations: '一帧。' })).rejects.toThrow(/局部预览/)
  expect(clean).toMatchObject({ provenance: 'source_snapshot', actualTime: 3, width: 1280, height: 720, sha256: corrected.sha256 })
  const edited = await invoke('scene', { ...inspect, baseRevision: 2, times: [3, 'end'] })
  expect(edited).toMatchObject({ baseRevision: 2, revision: 3, status: 'ok' })
  expect((await invoke('scene', { ...frame, revision: 3 })).artifacts[0].sha256).not.toBe(clean.artifacts[0].sha256)
  expect(await readFile(join(dir, clean.snapshotPath), 'utf8')).toBe(original)
  expect(await readFile(file, 'utf8')).toBe(next)
  await writeFile(file, 'class Broken(\n')
  const syntax = await invoke('scene', { ...inspect, baseRevision: 1 })
  expect(syntax).toMatchObject({ status: 'needs_revision', baseRevision: 1, revision: 4, artifacts: [], diagnostics: [{ code: 'syntax_error' }] })
  await expect(invoke('scene', { ...frame, revision: 4 })).rejects.toThrow(/分镜/)
  await fiber.dispose()
  await ctx.plugin(plugin, { python: '/nonexistent/python' })
  expect(await invoke('scene', { action: 'describe', experimentId })).toMatchObject({ revision: 3 })
  const saved = await invoke('scene', { action: 'describe', experimentId, revision: 2 })
  expect(saved).toMatchObject({ revision: 2, revisions: [4, 3, 2, 1], sha256: corrected.sha256,
    latestRevision: 4, editingSource: { matchesSnapshot: false, sha256: syntax.sha256 } })
  expect(saved.results.map((b: {id: string}) => b.id)).toEqual(expect.arrayContaining([local.batchId, clean.batchId, partial.batchId, corrected.batchId]))
  expect(await readFile(join(dir, saved.snapshotPath), 'utf8')).toBe(original)
  await expect(invoke('scene', frame)).rejects.toThrow(/execution_denied|未获授权/)
}, 120000)

native('never promotes video frames from a partial inspection after a full reinspection', async () => {
  const { dir, invoke, root } = await setup(true)
  const inspect = { action: 'inspect', source: 'hold.py', sceneClass: 'Hold' }
  await writeFile(join(dir, inspect.source), `import manimgx as m
class Hold(m.Scene):
    def construct(self):
        self.add(m.Dot())
        self.wait(.2)
`)
  const partial = await invoke('scene', { ...inspect, times: [0] })
  expect(partial.partial).toBe(true)
  const { experimentId, revision } = partial
  const movie = await invoke('scene', { action: 'render', experimentId, revision, reviewFrames: [0, 'end'] })
  expect(movie.inspectionId).toBe(partial.batchId)
  expect(movie.reviewFrames).toHaveLength(2)
  expect(movie.reviewFrames[0].reviewTarget).toBeUndefined()
  expect(movie.reviewFrames[0].videoTarget).toBeUndefined()
  const full = await invoke('scene', inspect)
  expect(full).toMatchObject({ revision, partial: false })
  const frame = { action: 'frame', experimentId, revision, at: 0 }
  const fresh = await invoke('scene', frame)
  expect(fresh).toMatchObject({ inspectionId: full.batchId, provenance: 'source_snapshot' })
  expect(fresh.videoBatchId).toBeUndefined()
  const pinned = { ...frame, videoSha256: movie.artifacts[0].sha256 }
  await expect(invoke('scene', pinned)).rejects.toThrow(/检查批次/)
  const preview = await invoke('scene', { ...pinned, inspectionId: partial.batchId })
  expect(preview).toMatchObject({ provenance: 'decoded_video', videoBatchId: movie.batchId, readiness: { state: 'preview' } })
  expect(preview).toMatchObject({ cached: true, batchId: movie.reviewFrames[0].batchId })
  expect(preview.videoTarget).toBeUndefined()

  // Recreate a previously published cross-inspection record with valid checksums and real decoded bytes.
  const folder = join(root, experimentId, String(revision))
  const meta = await record<Source>(join(folder, 'source.json'))
  const stale = await record<Batch>(join(folder, 'results', preview.batchId, 'batch.json'))
  stale.id = randomUUID()
  stale.options.inspectionId = full.batchId
  stale.key = batchKey(meta, stale.action, stale.options)
  const output = join(folder, 'results', stale.id)
  await mkdir(output)
  await writeFile(join(output, 'frame.png'), await readFile(join(dir, preview.artifacts[0].path)))
  await save(join(output, 'batch.json'), stale)
  const choose = { action: 'select', step: 'hold', expectedVersion: 0, ...fresh.reviewTarget,
    question: '点动了吗？', explanation: '保持静止。', reasoning: '位置恒定。', observation: '点在中心。', limitations: '只看首帧。' }
  await expect(invoke('scene', { ...choose, batchId: stale.id, reviewedSha256: preview.artifacts[0].sha256 })).rejects.toThrow(/检查批次/)
  expect(await invoke('scene', choose)).toMatchObject({ version: 1, batchId: fresh.batchId })
})

native('decodes the matching video and keeps old frames after edits and background cancellation', async () => {
  const { dir, root, agent, ctx, invoke } = await setup(true)
  const source = 'movement.py'
  const code = `import manimgx as m
class Travel(m.Scene):
    def construct(self):
        point = m.Dot().shift(2*m.LEFT)
        self.add(point)
        self.play(point.animate.shift(4*m.RIGHT), run_time=.3)
        self.wait(.1)
`
  await writeFile(join(dir, source), code)
  const inspect = { action: 'inspect', source, sceneClass: 'Travel' }
  const { experimentId } = await invoke('scene', inspect)
  const render = { action: 'render', experimentId, revision: 1, preset: 'draft', background: true, reviewFrames: [0, .119, .2, 'end'] }
  const job = await invoke('scene', render)
  const completed = await ctx.jobs.wait(job.jobId, 30000, agent.id)
  expect(completed.status).toBe('completed')
  const movie = JSON.parse(ctx.jobs.read(job.jobId, agent.id).result!)
  expect(movie.artifacts.map((a: {kind: string}) => a.kind)).toEqual(['video', 'poster'])
  expect(movie.audio).toBe(false)
  expect(movie.reviewFrames.map((f: {requestedAt: number | string}) => f.requestedAt)).toEqual(render.reviewFrames)
  expect(movie.reviewFrames.map((f: {actualTime: number}) => f.actualTime)).toEqual([0, .1, .2, .4])
  for (const still of movie.reviewFrames) {
    expect(digest(await readFile(join(dir, still.path)))).toBe(still.sha256)
    expect(still.reviewTarget).toEqual({ experimentId, revision: 1, inspectionId: movie.inspectionId,
      batchId: still.batchId, reviewedAt: still.actualTime, reviewedSha256: still.sha256 })
    expect(still.videoTarget).toEqual({ ...still.reviewTarget, batchId: movie.batchId, reviewFrameId: still.batchId })
  }
  const frame = { action: 'frame', experimentId, revision: 1, at: .119 }
  const decoded = await invoke('scene', frame)
  expect(decoded).toMatchObject({ provenance: 'decoded_video', actualTime: .1, video: movie.artifacts[0].sha256, videoBatchId: movie.batchId })
  expect(decoded).toMatchObject({ cached: true, at: .119, batchId: movie.reviewFrames[1].batchId,
    reviewTarget: movie.reviewFrames[1].reviewTarget, videoTarget: movie.reviewFrames[1].videoTarget })
  const duplicate = await invoke('scene', { ...render, background: false, reviewFrames: [.1, .119, .1, 'end'] })
  expect(duplicate).toMatchObject({ cached: true, batchId: movie.batchId })
  expect(duplicate.reviewFrames.map((f: {batchId: string}) => f.batchId)).toEqual([
    decoded.batchId, decoded.batchId, decoded.batchId, movie.reviewFrames[3].batchId,
  ])
  const extra = await invoke('scene', { ...render, background: false, reviewFrames: [0, .15, .3] })
  expect(extra).toMatchObject({ cached: true, batchId: movie.batchId, reviewFrames: [movie.reviewFrames[0],
    { actualTime: 4 / 30 }, { actualTime: .3 }] })
  expect(await invoke('scene', { ...frame, at: .15 })).toMatchObject({ cached: true, batchId: extra.reviewFrames[1].batchId })
  const plain = await invoke('scene', { ...render, background: false, reviewFrames: undefined })
  expect(plain).toMatchObject({ cached: true, batchId: movie.batchId })
  expect(plain.reviewFrames).toBeUndefined()
  await expect(invoke('scene', { ...render, background: false, reviewFrames: [movie.duration] })).rejects.toThrow(/片长|time_out_of_range/)
  const pinned = { ...frame, videoSha256: movie.artifacts[0].sha256 }
  expect((await invoke('scene', pinned)).batchId).toBe(decoded.batchId)
  await expect(invoke('scene', { ...pinned, videoSha256: digest('reencoded') })).rejects.toThrow(/摘要/)
  await expect(invoke('scene', { ...pinned, preset: 'final' })).rejects.toThrow(/清晰度/)
  const select = { action: 'select', experimentId, revision: 1, step: 'movement', expectedVersion: 0,
    batchId: movie.batchId, inspectionId: movie.inspectionId, reviewFrameId: decoded.batchId, reviewedSha256: decoded.artifacts[0].sha256,
    reviewedAt: .1, question: '在哪里？', explanation: '仍在左边。', reasoning: '尚未经过中点。', observation: '点在左侧。', limitations: '一帧。' }
  expect(decoded.videoTarget).toEqual({ experimentId, revision: 1, batchId: select.batchId, inspectionId: select.inspectionId,
    reviewFrameId: select.reviewFrameId, reviewedSha256: select.reviewedSha256, reviewedAt: select.reviewedAt })
  for (const patch of [{ reviewedAt: .2 }, { reviewedSha256: movie.artifacts[0].sha256 },
    { reviewFrameId: movie.reviewFrames[0].batchId }, { batchId: decoded.batchId }]) {
    await expect(invoke('scene', { ...select, ...patch })).rejects.toThrow(/复核/)
  }
  expect(await invoke('scene', { ...select, ...decoded.videoTarget })).toMatchObject({ version: 1, batchId: movie.batchId })
  await expect(invoke('scene', select)).rejects.toThrow(/选择已变化|selection_conflict/)
  const note = await invoke('scene', { action: 'notes', experimentId, step: 'movement', expectedVersion: 1 })
  expect(digest(await readFile(join(dir, note.path, '../frame.png')))).toBe(decoded.videoTarget.reviewedSha256)
  expect(await invoke('scene', { ...frame, at: 1 })).toMatchObject({ status: 'needs_revision', diagnostics: [{ code: 'time_out_of_range' }] })
  await writeFile(join(dir, source), code.replace('4*m.RIGHT', '3*m.RIGHT').replace('run_time=.3', 'run_time=8'))
  const revised = await invoke('scene', { ...inspect, times: [0] })
  expect(revised.revision).toBe(2)
  const attempts = join(root, 'attempts')
  const events = watch(attempts, { recursive: true, signal: AbortSignal.timeout(20000) })
  const started = (async () => {
    for await (const event of events) if (event.filename?.endsWith('/out/video.mp4')) return
    throw new Error('Missing isolated encoder output')
  })()
  const active = await invoke('scene', { ...render, revision: 2 })
  await started
  expect(ctx.jobs.kill(active.jobId, agent.id)).toBe('requested')
  expect((await ctx.jobs.wait(active.jobId, 10000, agent.id)).status).toBe('killed')
  const recover = { action: 'describe', step: select.step, experimentId }
  expect((await invoke('scene', recover)).selection).toMatchObject({ version: 1, batchId: movie.batchId })
  expect((await invoke('scene', recover)).results).toMatchObject([{ action: 'render', id: movie.batchId, audio: false }])
  expect((await invoke('scene', { action: 'describe', experimentId, revision: 2, operation: 'frame' })).results).toEqual([])
  expect(await readdir(attempts)).toEqual([])
  expect(await invoke('scene', { ...frame, revision: 2, at: 0 })).toMatchObject({ provenance: 'source_snapshot' })
  expect(await invoke('scene', frame)).toMatchObject({ cached: true, batchId: decoded.batchId })
  await writeFile(join(dir, movie.artifacts[0].path), 'truncated')
  await expect(invoke('scene', frame)).rejects.toThrow(/摘要/)
  await expect(invoke('scene', recover)).rejects.toThrow(/摘要/)
}, 120000)

native('repeats the pendulum experiment without editing source or mixing clocks, movies or reads', async () => {
  const { dir, invoke, fiber, ctx, agent } = await setup(true)
  const source = 'pendulum_compare.py'
  const code = await readFile('skills/dsh-kd1-anime/scenes/' + source)
  await writeFile(join(dir, source), code)
  const inspect = { action: 'inspect', source, sceneClass: 'PendulumCompare', times: [1, 'end'] }
  const experiments = []
  for (const length_m of [1, 4, 9]) {
    const checked = await invoke('scene', { ...inspect, parameters: { length_m } })
    expect(checked).toMatchObject({ revision: 1, parameters: { length_m, gravity: 9.81 }, temporalCoverage: { strategy: 'fast' } })
    const { experimentId, revision, instanceId } = checked
    const target = { experimentId, revision, instanceId }
    const read = await invoke('scene', { ...target, action: 'measure', at: 1 })
    const { period_2, angle_2 } = read.measurement.values
    expect(period_2.value).toBeCloseTo(2 * Math.PI * Math.sqrt(length_m / 9.81), 9)
    expect(angle_2.value).toBeCloseTo(Math.PI / 15 * Math.cos(Math.sqrt(9.81 / length_m)), 9)
    const image = await invoke('scene', { ...target, action: 'frame', at: 1 })
    expect(image).toMatchObject({ revision: 1, actualTime: 1, instanceId, inspectionId: checked.batchId })
    expect(image.visualReview).toContain('未进行视觉复核')
    experiments.push({ ...target, image, checked, read })
  }
  expect(new Set(experiments.map(e => e.image.artifacts[0].sha256)).size).toBe(3)
  const [one, four, nine] = experiments
  const { experimentId, revision } = four!
  const frame = { action: 'frame', at: 1, experimentId, revision }
  await expect(invoke('scene', frame)).rejects.toThrow(/instanceId/)
  const again = await invoke('scene', { ...inspect, parameters: { gravity: 9.81, length_m: 4 } })
  expect(again).toMatchObject({ cached: true, batchId: four!.checked.batchId })
  const altered = await invoke('scene', { ...inspect, baseRevision: 1, baseInstanceId: nine!.instanceId, parameters: { gravity: 3.71 } })
  expect(altered).toMatchObject({ parameters: { gravity: 3.71, length_m: 9 }, changed: ['gravity'], fixed: ['length_m'] })
  const thorough = await invoke('scene', { ...inspect, strategy: 'thorough' })
  expect(thorough).toMatchObject({ revision, cached: false, temporalCoverage: { strategy: 'thorough' } })
  const movie = await invoke('scene', { action: 'render', experimentId, revision, instanceId: nine!.instanceId, reviewFrames: [1] })
  expect(movie.reviewFrames[0].videoTarget).toMatchObject({ instanceId: nine!.instanceId, inspectionId: nine!.checked.batchId })
  expect(await invoke('scene', { ...frame, instanceId: nine!.instanceId })).toMatchObject({ cached: true, batchId: movie.reviewFrames[0].batchId })
  await expect(invoke('scene', { action: 'render', experimentId, revision, reviewFrames: [1] })).rejects.toThrow(/instanceId/)
  await expect(invoke('scene', { ...frame, instanceId: four!.instanceId, videoSha256: movie.artifacts[0].sha256 })).rejects.toThrow(/摘要/)
  const restored = await invoke('scene', { ...frame, instanceId: one!.instanceId })
  expect(restored).toMatchObject({ cached: true, batchId: one!.image.batchId, provenance: 'source_snapshot' })
  expect(await readFile(join(dir, source))).toEqual(code)
  const selection = { action: 'select', experimentId, revision, instanceId: one!.instanceId, batchId: restored.batchId,
    inspectionId: one!.checked.batchId, step: 'pendulum', expectedVersion: 0, reviewedAt: 1,
    reviewedSha256: restored.artifacts[0].sha256, question: '摆长相同呢？', reasoning: '小角近似周期正比于摆长的平方根。',
    explanation: '等长时周期相等。', observation: '两摆相位相同。', limitations: '仅一秒。' }
  await expect(invoke('scene', { ...selection, measureId: four!.read.batchId })).rejects.toThrow(/批次/)
  await fiber.dispose()
  await ctx.plugin(plugin, { python: '/nonexistent/python' })
  expect(await invoke('scene', { ...selection, measureId: one!.read.batchId })).toMatchObject({ version: 1 })
  const note = { action: 'notes', experimentId, step: selection.step, expectedVersion: 1 }
  expect((await invoke('scene', note)).path).toMatch(/notes\.md$/)
  setSandboxMode(agent.session, 'read-only')
  await expect(invoke('scene', note)).rejects.toThrow(/只读/)
  await expect(invoke('scene', { ...selection, expectedVersion: 1 })).rejects.toThrow(/只读/)
  expect((await invoke('scene', { action: 'describe', experimentId, step: 'pendulum' })).selection.version).toBe(1)
}, 120000)

native('does not import linked files or report layout success in three dimensions', async () => {
  const { invoke, dir, agent, root } = await setup(true)
  const code = 'import manimgx as m\nclass Space(m.ThreeDScene):\n    def construct(self):\n        self.add(m.Dot())\n'
  const inspect = { action: 'inspect', source: 'space.py', sceneClass: 'Space' }
  await writeFile(join(dir, 'space.py'), code)
  await symlink(join(dir, 'space.py'), join(dir, 'linked.py'))
  await expect(invoke('scene', { ...inspect, source: 'linked.py' })).rejects.toThrow(/链接/)
  await expect(invoke('scene', { ...inspect, source: '../space.py' })).rejects.toThrow(/相对/)
  const first = await invoke('scene', inspect)
  expect(first).toMatchObject({ layout: { status: 'skipped_3d', checkedAt: [] } })
  const events = watch(join(root, 'attempts'), { recursive: true, signal: AbortSignal.timeout(15000) })
  const revoke = (async () => {
    for await (const event of events) if (event.eventType === 'change' && event.filename?.endsWith('/out/report.json')) {
      setSandboxMode(agent.session, 'read-only')
      return
    }
  })()
  // Opening the preallocated file is not evidence that the worker got as far as importing the scene.
  await writeFile(join(dir, 'space.py'), code + '\nimport time\nwith open("out/report.json", "w") as f: f.write("running")\ntime.sleep(30)\n')
  await Promise.all([revoke, expect(invoke('scene', inspect)).rejects.toThrow(/只读|授权已撤销/)])
  expect(await readdir(join(root, 'attempts'))).toEqual([])
  expect(await invoke('scene', { action: 'describe', experimentId: first.experimentId })).toMatchObject({ revisions: [1] })
  await expect(invoke('scene', inspect)).rejects.toThrow(/只读/)
})

native('freezes only explicitly approved assets and checks permission again on cache hits', async () => {
  const approved = '{"value": 42}'
  const { dir, invoke, ctx, fiber } = await setup(true, { 'lab/values.json': digest(approved) })
  await mkdir(join(dir, 'lab'))
  const source = 'lab/data.py'
  await writeFile(join(dir, source), `import json, manimgx as m
from pathlib import Path
class Data(m.Scene):
    def construct(self):
        data = Path('assets/values.json')
        assert json.loads(data.read_text())['value'] == 42
        try: data.write_text('changed')
        except OSError: pass
        else: raise AssertionError
        self.add(m.Text('42'))
`)
  const inspect = { action: 'inspect', source, sceneClass: 'Data', assets: ['values.json'] }
  const values = join(dir, 'lab/values.json')
  await writeFile(values, approved)
  await expect(invoke('scene', { ...inspect, assets: ['other.json'] })).rejects.toThrow(/授权/)
  const checked = await invoke('scene', inspect)
  expect(checked).toMatchObject({ status: 'ok', assets: { 'values.json': digest(approved) } })
  await writeFile(values, '{"value": 0}')
  await expect(invoke('scene', inspect)).rejects.toThrow(/摘要/)
  const frame = { action: 'frame', experimentId: checked.experimentId, revision: 1, at: 'end' }
  expect(await invoke('scene', frame)).toMatchObject({ status: 'ok', actualTime: 0 })
  await fiber.dispose()
  await ctx.plugin(plugin, { ...settings, pythonScenes: true })
  await expect(invoke('scene', frame)).rejects.toThrow(/授权/)
})
