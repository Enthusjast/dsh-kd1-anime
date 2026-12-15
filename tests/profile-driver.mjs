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
    const skill = await ctx.skills.get('dsh-kd1-anime', { scope: agent })
    assert.match(skill.content, /kd1_compare/)
    async function call(name, args) {
      const start = performance.now()
      const batch = await ctx.tools.execute({
        agent, signal: AbortSignal.timeout(650000),
        calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
      })
      const { result } = batch.results[0]
      assert.equal(result.isError, false, JSON.stringify(result.error))
      const r = result.value
      console.log(name, r.topic, r.cached ? 'cache' : 'render', Math.round(performance.now() - start), 'ms', r.path)
      assert.ok((await readFile(r.path)).length === r.bytes)
      return r
    }
    if (process.env.KD1_RESTART) {
      const { experimentId, revision } = JSON.parse(await readFile('baseline.json', 'utf8'))
      const result = await call('kd1_probe', { experimentId, revision, axis: 't', at: 2, quantities: ['distance'] })
      assert.equal(result.observations[0].value, 4)
      assert.equal(result.parameters.speed, 2)
      const video = await call('kd1_visualize', {
        topic: '数据在两个节点间传送', output: 'mp4',
        scene: { duration: .2, elements: [
          { type: 'box', x: 1.5, y: 3, width: 2, height: 1, label: '发送端' },
          { type: 'box', x: 10.5, y: 3, width: 2, height: 1, label: '接收端' },
          { type: 'point', x: '3 + 30*t', y: 3, color: 'gold' },
        ] },
      })
      assert.equal(video.media.fps, 30)
    } else {
      const lesson = {
        topic: '读懂匀速行走的距离图', parameters: { speed: 1 },
        scene: {
          axes: true, xMax: 4, yMax: 9, time: 1, xLabel: '秒', yLabel: '米',
          elements: [{ type: 'curve', from: 0, to: 4, x: 'u', y: 'speed * u' },
            { type: 'point', x: 't', y: 'speed * t', color: 'gold' }],
          readings: [{ name: 'distance', expr: 'speed * t', unit: 'm', label: '距离' }],
        },
      }
      const { experimentId } = await call('kd1_visualize', lesson)
      assert.equal((await call('kd1_visualize', lesson)).cached, true)
      const faster = await call('kd1_compare', { experimentId, baseRevision: 1, changes: { speed: 2 } })
      assert.equal(faster.differences[0].value, 1)
      await writeFile('baseline.json', JSON.stringify(faster))
      const reading = await call('kd1_visualize', {
        topic: '叙事视角', scene: { elements: [
          { type: 'text', x: 3, y: 4, label: '第一人称：我' },
          { type: 'text', x: 9, y: 4, label: '第三人称：他或她' },
          { type: 'arrow', x: 4.5, y: 3, x2: 7.5, y2: 3 },
          { type: 'text', x: 6, y: 2, label: '换个视角重新讲述' },
        ] },
      })
      assert.deepEqual(reading.observations, [])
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
