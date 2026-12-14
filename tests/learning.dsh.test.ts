import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachments from '@deepseek-ai/dsh-attachment-local'
import LocalJobs from '@deepseek-ai/dsh-jobs-local'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import Skills from '@deepseek-ai/dsh-skill'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.js'
import { execute } from '../src/experiments/index.js'
import { config } from '../src/config.js'

// Only advertise modalities. No LLM session or model request is needed to exercise native dispatch.
class Catalog extends LlmAdapter {
  async resolveModel(provider: string, model: string) {
    return { provider, name: model, id: model, inputModalities: model === 'vision' ? ['text', 'image'] : ['text'] }
  }
  stream(): never { throw new Error('unexpected model request') }
}

const settings = config({ python: resolve('python/.venv/bin/python') })
async function setup() {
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
  const fiber = await ctx.plugin(plugin, settings)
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
  expect((await ctx.skills.get('kd1-learning'))?.content).toContain('kd1_probe')
  const model = 'calculus.secant'
  const start = performance.now()
  const first = await invoke('visualize', { model })
  const rendered = performance.now()
  const { experimentId } = first
  expect(first.path).toMatch(new RegExp('^' + root + '/artifacts/[a-f0-9]{64}\\.png$'))
  expect(obs(first, 'secantSlope').value).toBe(3)
  expect(first.visualReview).toContain('未进行视觉复核')
  const repeat = await invoke('visualize', { model, parameters: { h: 1, x0: 1 } })
  console.info('native PNG ms: first/cache', Math.round(rendered - start), Math.round(performance.now() - rendered))
  expect(repeat).toMatchObject({ path: first.path, cached: true })
  const right = await invoke('compare', { experimentId, baseRevision: 1, changes: { h: 0.1 } })
  expect(obs(right, 'secantSlope').value).toBe(2.1)
  const left = await invoke('compare', { experimentId, baseRevision: 2, changes: { h: -0.1 } })
  expect(obs(left, 'secantSlope').value).toBe(1.9)
  expect(left.fixed).toEqual({ x0: 1, function: 'square' })
  const zero = await invoke('probe', { experimentId, revision: 3, axis: 'h', at: 0, quantities: ['secantSlope', 'derivative'] })
  expect(zero.observations).toMatchObject([{ status: 'undefined' }, { value: 2 }])
  expect(zero.parameters.h).toBe(-0.1)
  await fiber.dispose()
  expect(ctx.tools.get('kd1_visualize')).toBeUndefined()
  expect(await ctx.skills.get('kd1-learning')).toBeUndefined()
  await ctx.plugin(plugin, settings)
  const [moved, cusp] = await Promise.all([{ x0: 2 }, { function: 'abs', x0: 0 }].map(changes =>
    execute(ctx, agent, AbortSignal.timeout(30000), settings, 'compare', { experimentId, baseRevision: 1, changes })))
  expect([moved.revision, cusp.revision].sort()).toEqual([4, 5])
  expect(obs(moved, 'derivative').value).toBe(4)
  expect(obs(cusp, 'derivative').status).toBe('undefined')
  const vision = await loop.create(randomUUID(), { provider: 'local', model: 'vision' }, { cwd: dir })
  const attached = await invoke('visualize', { model }, vision)
  expect(attached.image).toMatchObject({ mediaType: 'image/png', width: 1280, height: 720 })
  await writeFile(first.path, 'broken')
  expect(await invoke('visualize', { model })).toMatchObject({ cached: false, sha256: first.sha256 })
  await rm(first.path)
  expect(await invoke('visualize', { model })).toMatchObject({ cached: false })
  await rm(first.path)
  const target = join(dir, 'private')
  await writeFile(target, 'untouched')
  await symlink(target, first.path)
  await expect(invoke('visualize', { model })).rejects.toThrow(/unsafe_path|链接/)
  expect(await readFile(target, 'utf8')).toBe('untouched')
})

it('compares mass, length, amplitude and physical time; cancelling a movie retains the base', async () => {
  const { invoke, ctx, agent, root } = await setup()
  const model = 'mechanics.pendulum'
  const first = await invoke('visualize', { model })
  const { experimentId } = first
  const compare = (changes: object) => invoke('compare', { experimentId, baseRevision: 1, changes })
  const heavy = await compare({ mass: 2 })
  expect(obs(heavy, 'angle')).toEqual(obs(first, 'angle'))
  const longer = await compare({ length: 4 })
  expect(obs(longer, 'period').value).toBeCloseTo(2 * obs(first, 'period').value, 6)
  const large = await compare({ angleDeg: 60 })
  expect(obs(large, 'period').value).toBeGreaterThan(obs(large, 'smallAnglePeriod').value)
  const bg = await invoke('compare', { experimentId, baseRevision: 1, changes: { length: 4 }, output: 'mp4', background: true })
  expect(ctx.jobs.kill(bg.jobId, agent.id)).toBe('requested')
  expect((await ctx.jobs.wait(bg.jobId, 5000, agent.id)).status).toBe('killed')
  expect(await readdir(join(root, 'attempts'))).toEqual([])
  expect((await readdir(join(root, experimentId))).sort()).toEqual(['1', '2', '3', '4'])
  const probe = await invoke('probe', { experimentId, revision: large.revision, axis: 'time', at: 1.25, quantities: ['angle','angularVelocity','energyChange'] })
  expect(probe.observations.map((o: { unit: string }) => o.unit)).toEqual(['rad', 'rad/s', 'J'])
  const video = await invoke('visualize', { model, parameters: { duration: 0.2 }, output: 'mp4' })
  expect(video.media).toMatchObject({ duration: 0.2, fps: 30 })
  expect(video.path).toMatch(/\.mp4$/)
  await expect(compare({ length: -1 })).rejects.toThrow(/length/)
})
