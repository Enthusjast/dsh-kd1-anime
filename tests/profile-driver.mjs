// Loaded only by the isolated release test, never included in the bundle.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

export const inject = ['agents', 'agentPresets', 'tools', 'skills']

async function exercise(ctx) {
  const handle = await ctx.agents.create({
    sessionId: randomUUID(), meta: { cwd: process.cwd() },
    setup: scope => ctx.agentPresets.mount(scope, 'standard').then(() => undefined),
  })
  try {
    const { agent } = handle
    const skill = await ctx.skills.get('kd1-learning', { scope: agent })
    assert.match(skill.content, /kd1_compare/)
    async function call(name, args) {
      const start = performance.now()
      const batch = await ctx.tools.execute({
        agent, signal: AbortSignal.timeout(30000),
        calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
      })
      const { result } = batch.results[0]
      assert.equal(result.isError, false, JSON.stringify(result.error))
      const r = result.value
      console.log(name, r.model, r.cached ? 'cache' : 'render', Math.round(performance.now() - start), 'ms', r.path)
      assert.ok((await readFile(r.path)).length === r.bytes)
      return r
    }
    if (process.env.KD1_RESTART) {
      const { experimentId, revision } = JSON.parse(await readFile('baseline.json', 'utf8'))
      const result = await call('kd1_probe', { experimentId, revision, axis: 'h', at: 0, quantities: ['secantSlope', 'derivative'] })
      assert.equal(result.observations[0].status, 'undefined')
      assert.equal(result.observations[1].value, 2)
      assert.equal(result.parameters.h, -0.1)
      const video = await call('kd1_visualize', { model: 'mechanics.pendulum', parameters: { duration: .2 }, output: 'mp4' })
      assert.equal(video.media.fps, 30)
    } else {
      const { experimentId } = await call('kd1_visualize', { model: 'calculus.secant' })
      const again = await call('kd1_visualize', { model: 'calculus.secant' })
      assert.equal(again.cached, true)
      const left = await call('kd1_compare', { experimentId, baseRevision: 1, changes: { h: -.1 } })
      assert.equal(left.observations.find(o => o.name === 'secantSlope').value, 1.9)
      await writeFile('baseline.json', JSON.stringify(left))
      const pendulum = await call('kd1_visualize', { model: 'mechanics.pendulum' })
      const heavy = await call('kd1_compare', { experimentId: pendulum.experimentId, baseRevision: 1, changes: { mass: 2 } })
      assert.equal(heavy.differences.find(o => o.name === 'period').value, 0)
      const map = await call('kd1_visualize', { model: 'linear.map2d', parameters: { a: -2, y: 0 } })
      assert.equal(map.observations.find(o => o.name === 'eigenvalue').value, -2)
    }
  } finally { await handle.dispose() }
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  ctx.effect(() => ctx.get('appReady').onReady(() => {
    void exercise(ctx).then(() => { console.log('KD1_PROFILE_OK'); exit(0) }, error => {
      console.error(error)
      exit(1)
    })
  }))
}
