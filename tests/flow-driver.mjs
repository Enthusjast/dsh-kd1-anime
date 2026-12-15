// Opt-in Web fixture. The runner owns the synthetic inputs; dsh owns the tool events and media.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { constants, existsSync, watch } from 'node:fs'
import { copyFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'

export const inject = ['agents', 'agentPresets', 'tools', 'skills', 'workspaceRegistry']
const clips = [
  ['pointwise_sum', 'PointwiseSum', [0, 2, 4, 6, 'end'], [0, 3, 6, 'end']],
  ['projection_inner_product', 'ProjectionInnerProduct', [0, 2, 5, 8, 10, 'end'], [0, 4, 8, 'end']],
  ['partial_sum_error', 'PartialSumError', [0, 2, 5, 8, 10, 'end'], [0, 5, 9, 'end']],
]

async function gate(cwd, index, signal) {
  const file = `next-${index}`
  signal.throwIfAborted()
  const gate = Promise.withResolvers()
  const check = () => { if (existsSync(join(cwd, file))) gate.resolve() }
  const watcher = watch(cwd, { signal }, check)
  const abort = () => gate.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  watcher.once('error', gate.reject)
  try {
    check()
    await gate.promise
  } finally {
    signal.removeEventListener('abort', abort)
    watcher.close()
  }
}

async function exercise(ctx, signal) {
  const cwd = await realpath(process.cwd())
  assert.equal(process.env.KD1_FLOW_LAB, cwd)
  const sessionId = randomUUID()
  const handle = await ctx.agents.create({ sessionId, meta: { cwd },
    setup: async scope => { await ctx.agentPresets.mount(scope, 'standard') } })
  const { agent } = handle
  const timing = channel('kd1.flow')
  const sample = entry => console.log('KD1_FLOW', JSON.stringify(entry))
  if (process.env.KD1_FLOW_BENCHMARK === '1') timing.subscribe(sample)
  try {
    const project = await ctx.workspaceRegistry.create(cwd, '分段讲解验收')
    await project.attachSession(sessionId)
    const skill = await ctx.skills.get('dsh-kd1-anime', { scope: agent })
    const turn = 1
    let step = 0
    agent.session.append('turn/start', { turn })
    agent.session.append('user/message', { id: randomUUID(), role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: '真实工具验收：波形相加、分解与误差' }] }, { surfaceOp: 'append' })
    async function call(args) {
      const log = { turn, step: ++step }
      const id = randomUUID(), time = Date.now(), name = 'kd1_scene'
      const block = { id, type: 'tool-call', name, arguments: JSON.stringify(args) }
      const chunk = chunk => ({ type: 'chunk', time, chunk })
      const stream = [chunk({ type: 'block-start', index: 0, blockType: 'tool-call' }),
        { type: 'tool-call-chunks', time0: time, index: 0, dt: [0], id, name, args: [block.arguments] },
        chunk({ type: 'block-end', index: 0, block }), chunk({ type: 'finish', reason: { kind: 'tool-calls' } })]
      agent.session.append('step/start', log)
      agent.session.append('assistant/message', { ...log, message: { role: 'assistant', id: randomUUID(),
        source: { kind: 'model', provider: 'offline-test-input', model: 'fixture' }, content: [block] }, stream }, { surfaceOp: 'append' })
      const { results } = await ctx.tools.execute({ agent, log, calls: [block], signal })
      agent.session.append('step/end', log)
      const { result } = results[0]
      assert.equal(result.isError, false, JSON.stringify(result.error))
      return result.value
    }
    for (const [index, [file, sceneClass, times, reviewFrames]] of clips.entries()) {
      console.log('KD1_GATE', index + 1)
      await gate(cwd, index + 1, signal)
      const start = Date.now(), source = `${file}.py`
      if (!existsSync(join(cwd, source))) {
        await copyFile(join(skill.resourceBase.path, 'scenes', source), join(cwd, source), constants.COPYFILE_EXCL)
      }
      const check = await call({ action: 'inspect', source, sceneClass, times })
      const sheet = Date.now()
      assert.equal(check.status, 'ok')
      const movie = await call({ action: 'render', experimentId: check.experimentId, revision: check.revision,
        inspectionId: check.batchId, reviewFrames })
      assert.equal(movie.reviewFrames.length, reviewFrames.length)
      assert.equal(movie.artifacts[0].kind, 'video')
      console.log('KD1_CLIP', JSON.stringify({ index, start, sheet, published: Date.now(), cached: movie.cached }))
    }
    agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
    console.log('KD1_FLOW_DONE')
  } finally {
    timing.unsubscribe(sample)
    await handle.dispose()
  }
}

export function apply(ctx) {
  const controller = new AbortController()
  ctx.effect(() => ctx.get('appReady').onReady(() => {
    void exercise(ctx, controller.signal).catch(error => {
      if (!controller.signal.aborted) console.error('KD1_FLOW_ERROR', error)
    })
  }))
  ctx.effect(() => () => controller.abort())
}
