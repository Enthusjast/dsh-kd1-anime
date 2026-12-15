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
import { execute } from '../src/experiments/index.js'
import { config } from '../src/config.js'
import { isolationAvailable } from '../src/runtime/isolation.js'
import { digest } from '../src/results/media.js'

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

function obs(r: Record<string, any>, name: string) {
  return r.observations.find((o: { name: string }) => o.name === name)
}

it('keeps immutable versions across follow-ups, concurrent branches and plugin reload', async () => {
  const { invoke, ctx, agent, fiber, dir, root, loop } = await setup()
  expect((await ctx.skills.get('dsh-kd1-anime'))?.content).toContain('kd1_probe')
  const lesson = {
    topic: '音频采样与文件大小', parameters: { rate: 48, seconds: 2, channels: 1 },
    scene: {
      elements: [{ type: 'text', x: 6, y: 4, label: '{rate} kHz × {seconds} s' },
        { type: 'box', x: 6, y: 2, width: 'rate / 10', height: 1, label: '{channels} 声道' }],
      readings: [{ name: 'samples', expr: 'rate * 1000 * seconds * channels', unit: '个' },
        { name: 'interval', expr: '1 / rate', unit: 'ms' }],
    },
  }
  const first = await invoke('visualize', lesson)
  const { experimentId } = first
  expect(first.path).toMatch(new RegExp('^' + root + '/artifacts/[a-f0-9]{64}\\.png$'))
  expect(obs(first, 'samples').value).toBe(96000)
  expect(first.visualReview).toContain('未进行视觉复核')
  expect(await invoke('scene', { action: 'describe', experimentId })).toMatchObject({
    protocol: 'v2', revision: 1, parameters: lesson.parameters, readings: ['samples', 'interval'], axes: ['t', 'rate', 'seconds', 'channels'],
  })
  await expect(invoke('scene', { action: 'inspect', source: 'scene.py', sceneClass: 'Demo' })).rejects.toThrow(/execution_denied|原生场景执行未启用/)
  const repeat = await invoke('visualize', { ...lesson, parameters: { channels: 1, seconds: 2, rate: 48 } })
  expect(repeat).toMatchObject({ path: first.path, cached: true })
  const stereo = await invoke('compare', { experimentId, baseRevision: 1, changes: { channels: 2 } })
  expect(obs(stereo, 'samples').value).toBe(192000)
  const slower = await invoke('compare', { experimentId, baseRevision: 2, changes: { rate: 24 } })
  expect(obs(slower, 'samples').value).toBe(96000)
  expect(slower.fixed).toEqual({ seconds: 2, channels: 2 })
  const zero = await invoke('probe', { experimentId, revision: 3, axis: 'rate', at: 0, quantities: ['interval', 'samples'] })
  expect(zero.observations).toMatchObject([{ status: 'undefined' }, { value: 0 }])
  expect(zero.parameters.rate).toBe(24)
  expect(zero.effectiveParameters).toEqual({ rate: 0, channels: 2, seconds: 2 })
  expect(await invoke('probe', { experimentId, revision: 3, axis: 't', at: 0, output: 'data' }))
    .toMatchObject({ parameters: { rate: 24 }, effectiveParameters: { rate: 24 } })
  await fiber.dispose()
  expect(ctx.tools.get('kd1_visualize')).toBeUndefined()
  expect(await ctx.skills.get('dsh-kd1-anime')).toBeUndefined()
  await ctx.plugin(plugin, settings)
  const [longer, shorter] = await Promise.all([{ seconds: 3 }, { seconds: 1 }].map(changes =>
    execute(ctx, agent, AbortSignal.timeout(30000), settings, 'compare', { experimentId, baseRevision: 1, changes })))
  expect([longer.revision, shorter.revision].sort()).toEqual([4, 5])
  expect(obs(longer, 'samples').value).toBe(144000)
  expect(obs(shorter, 'samples').value).toBe(48000)
  const vision = await loop.create(randomUUID(), { provider: 'local', model: 'vision' }, { cwd: dir })
  const attached = await invoke('visualize', lesson, vision)
  expect(attached.image).toMatchObject({ mediaType: 'image/png', width: 1280, height: 720 })
  await writeFile(first.path, 'broken')
  expect(await invoke('visualize', lesson)).toMatchObject({ cached: false, sha256: first.sha256 })
  await rm(first.path)
  expect(await invoke('visualize', lesson)).toMatchObject({ cached: false })
  await rm(first.path)
  const target = join(dir, 'private')
  await writeFile(target, 'untouched')
  await symlink(target, first.path)
  await expect(invoke('visualize', lesson)).rejects.toThrow(/unsafe_path|链接/)
  expect(await readFile(target, 'utf8')).toBe('untouched')
})

it('compares the probed instant, keeps each revision’s time and caches data without images', async () => {
  const { loop, dir, invoke, root } = await setup()
  const vision = await loop.create(randomUUID(), { provider: 'local', model: 'vision' }, { cwd: dir })
  const first = await invoke('visualize', {
    topic: '网络延迟', parameters: { delay: 2 }, scene: {
      time: 0, keyTimes: [.3, 1], elements: [{ type: 'point', x: 't/delay', y: 3 }],
      readings: [{ name: 'progress', expr: '100*t/delay', unit: '%' }],
    },
  })
  const { experimentId } = first
  const probe = { experimentId, revision: 1, axis: 't', at: 1 }
  const data = await invoke('probe', { ...probe, output: 'data' }, vision)
  expect(data).toMatchObject({ output: 'data', time: 1, observations: [{ value: 50 }], cached: false })
  for (const key of ['path', 'bytes', 'media', 'sha256', 'image']) expect(data).not.toHaveProperty(key)
  expect(await invoke('probe', { ...probe, output: 'data' }, vision)).toMatchObject({ cached: true, observations: [{ value: 50 }] })
  expect(await invoke('probe', probe, vision)).toMatchObject({ cached: false, image: { mediaType: 'image/png' } })
  const compare = { experimentId, baseRevision: 1, changes: { delay: 4 } }
  const next = await invoke('compare', { ...compare, atTime: 1 })
  expect(next).toMatchObject({
    revision: 2, time: 1, atTime: 1, baseObservations: [{ value: 50 }], observations: [{ value: 25 }],
    differences: [{ value: -25 }], media: { checkedAt: [1] },
  })
  const saved = JSON.parse(await readFile(join(root, experimentId, '2', 'revision.json'), 'utf8'))
  expect(saved.input).toMatchObject({ atTime: 1, scene: { time: 1, keyTimes: [.3, 1] } })
  expect(await invoke('probe', { ...probe, revision: 2, axis: 'delay', at: 5, output: 'data' }))
    .toMatchObject({ time: 1, parameters: { delay: 4 }, effectiveParameters: { delay: 5 }, observations: [{ value: 20 }] })
  expect(await invoke('compare', compare)).toMatchObject({ time: 0, cached: false, baseObservations: [{ value: 0 }] })
  await expect(invoke('compare', { ...compare, atTime: 4 })).rejects.toThrow(/数值/)
})

it('animates a user-authored narrative, kills during encoding and probes the intact base', async () => {
  const { invoke, ctx, agent, root } = await setup()
  const lesson = {
    topic: '英语句子中的主谓宾', parameters: { subject: 'They' },
    scene: {
      duration: 10,
      elements: [
        { type: 'box', x: 2, y: 4, width: 3, height: 1, label: '{subject}' },
        { type: 'box', x: 6, y: 4, width: 3, height: 1, color: 'gold', label: 'read' },
        { type: 'box', x: 10, y: 4, width: 3, height: 1, label: 'books' },
        { type: 'point', x: '2 + 0.8*t', y: 3, color: 'red' },
        { type: 'text', x: 6, y: 1, label: '谁读？读什么？', start: 1 },
      ],
    },
  }
  const first = await invoke('visualize', lesson)
  expect(first.observations).toEqual([])
  const { experimentId } = first
  const compare = (changes: object) => invoke('compare', { experimentId, baseRevision: 1, changes })
  const changed = await compare({ subject: 'We' })
  expect(changed.changes.subject).toEqual({ from: 'They', to: 'We' })
  await expect(compare({ unrelated: 1 })).rejects.toThrow(/unrelated/)
  await expect(compare({ subject: 0 })).rejects.toThrow(/类型/)
  const attempts = join(root, 'attempts')
  const events = watch(attempts, { recursive: true, signal: AbortSignal.timeout(30000) })
  const encoding = (async () => {
    for await (const event of events) if (event.filename?.endsWith('/.encoding')) return
    throw new Error('No frame reached the encoder')
  })()
  const bg = await invoke('compare', { experimentId, baseRevision: 1, changes: { subject: 'You' }, output: 'mp4', background: true })
  await encoding
  expect(ctx.jobs.kill(bg.jobId, agent.id)).toBe('requested')
  expect((await ctx.jobs.wait(bg.jobId, 5000, agent.id)).status).toBe('killed')
  expect(await readdir(attempts)).toEqual([])
  expect((await readdir(join(root, experimentId))).sort()).toEqual(['1', '2'])
  const probe = await invoke('probe', { experimentId, revision: 1, axis: 't', at: 1.25 })
  expect(probe).toMatchObject({ time: 1.25, parameters: { subject: 'They' }, observations: [] })
  const video = await invoke('visualize', { ...lesson, scene: { duration: .2, elements: [
    { type: 'text', x: '3 + t * 30', y: 3, label: '{subject}' },
  ] }, output: 'mp4' })
  expect(video.media).toMatchObject({ duration: 0.2, fps: 30 })
  expect(video.path).toMatch(/\.mp4$/)
})

const isolation = await isolationAvailable(settings.python)
const native = it.skipIf(!isolation && process.env.KD1_REQUIRE_ISOLATION !== '1')
if (!isolation) console.warn('未验收：原生 GX 需要完整 Linux 隔离。')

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
  expect(saved).toMatchObject({ revision: 2, revisions: [4, 3, 2, 1], sha256: corrected.sha256 })
  expect(saved.results).toHaveLength(3)
  expect(await readFile(join(dir, saved.snapshotPath), 'utf8')).toBe(original)
  await expect(invoke('scene', frame)).rejects.toThrow(/execution_denied|原生场景执行未启用/)
}, 120000)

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
  const render = { action: 'render', experimentId, revision: 1, preset: 'draft', background: true }
  const job = await invoke('scene', render)
  const completed = await ctx.jobs.wait(job.jobId, 30000, agent.id)
  expect(completed.status).toBe('completed')
  const movie = JSON.parse(ctx.jobs.read(job.jobId, agent.id).result!)
  expect(movie.artifacts.map((a: {kind: string}) => a.kind)).toEqual(['video', 'poster'])
  const frame = { action: 'frame', experimentId, revision: 1, at: .119 }
  const decoded = await invoke('scene', frame)
  expect(decoded).toMatchObject({ provenance: 'decoded_video', actualTime: .1, video: movie.artifacts[0].sha256 })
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
  expect(await readdir(attempts)).toEqual([])
  expect(await invoke('scene', { ...frame, revision: 2, at: 0 })).toMatchObject({ provenance: 'source_snapshot' })
  expect(await invoke('scene', frame)).toMatchObject({ cached: true, batchId: decoded.batchId })
  await writeFile(join(dir, movie.artifacts[0].path), 'truncated')
  await expect(invoke('scene', frame)).rejects.toThrow(/摘要/)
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
