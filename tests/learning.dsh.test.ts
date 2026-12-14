import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, symlink, watch, writeFile } from 'node:fs/promises'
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
