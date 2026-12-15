// Installed into the isolated Web fixture only, never into the extension.
import { strict as assert } from 'node:assert'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, watch, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const inject = ['agents', 'agentPresets', 'tools', 'skills', 'jobs']
const stage = process.env.KD1_STAGE
const prefix = 'kd1-lessons/demo'
const source = `${prefix}/delay.py`
const inspect = { action: 'inspect', source, sceneClass: 'Delay', times: [1, 'end'] }

async function exercise(ctx) {
  const handle = await ctx.agents.create({
    sessionId: randomUUID(), meta: { cwd: process.cwd() },
    setup: async scope => { await ctx.agentPresets.mount(scope, 'standard') },
  })
  try {
    const { agent } = handle
    const skill = await ctx.skills.get('dsh-kd1-anime', { scope: agent })
    for (const name of ['kd1_visualize', 'kd1_compare', 'kd1_probe']) assert.equal(ctx.tools.get(name, agent), undefined)
    if (stage === 'removed') {
      assert.equal(ctx.tools.get('kd1_scene', agent), undefined)
      assert.equal(skill, undefined)
      return
    }
    assert.ok(ctx.tools.get('kd1_scene', agent))
    assert.match(skill.content, /kd1_scene/)
    assert.doesNotMatch(skill.content, /kd1_(visualize|compare|probe)|scene\.elements/)
    const resources = skill.resourceBase.path
    if (process.env.KD1_FULL_PACKAGE === '1') {
      for (const page of ['index', 'layout', 'math', 'motion', 'plots', 'rendering']) {
        const text = await readFile(join(resources, 'references/manimgx', page + '.md'), 'utf8')
        assert.match(text, /gxVersion: 0\.1\.1/)
        assert.match(text, /license: MIT/)
      }
      for (const page of ['team', 'roles', 'authoring', 'design', 'review', 'troubleshooting', 'pedagogy']) {
        const text = await readFile(join(resources, 'references', page + '.md'), 'utf8')
        assert.ok(text.length > 100)
        assert.doesNotMatch(text, /kd1_(visualize|compare|probe)|scene\.elements/)
      }
    }
    async function call(args, failure) {
      const batch = await ctx.tools.execute({
        agent, signal: AbortSignal.timeout(650000),
        calls: [{ type: 'tool-call', id: randomUUID(), name: 'kd1_scene', arguments: JSON.stringify(args) }],
      })
      const { result } = batch.results[0]
      if (failure) {
        assert.equal(result.error?.info?.code, failure, JSON.stringify(result.error))
        return
      }
      assert.equal(result.isError, false, JSON.stringify(result.error))
      const r = result.value
      console.log(stage, 'kd1_scene', args.action, r.cached ? 'cache' : 'fresh', r.batchId ?? r.jobId ?? r.revision)
      for (const entry of r.artifacts ?? []) {
        assert.equal(createHash('sha256').update(await readFile(entry.path)).digest('hex'), entry.sha256)
      }
      return r
    }
    const { legacyId, experimentId: prior } = JSON.parse(await readFile('legacy.json', 'utf8'))
    await call({ action: 'describe', experimentId: legacyId }, 'legacy_experiment')
    if (prior) {
      const old = await call({ action: 'describe', experimentId: prior })
      assert.equal(old.revision, 1)
      assert.ok(old.results.some(batch => batch.artifacts.some(file => file.unavailable)))
      const broken = await call({ action: 'describe', experimentId: prior, revision: 2 })
      assert.equal(broken.results[0].layout, 'issues')
    }
    if (stage === 'disabled') {
      await mkdir(prefix, { recursive: true })
      await writeFile(source, await readFile(join(resources, 'scenes/delay.py')), { flag: 'wx' })
      await call(inspect, 'execution_denied')
      return
    }
    if (stage === 'unsupported') {
      await call(inspect, 'execution_denied')
      return
    }
    if (stage === 'restart') {
      const { experimentId, revision, batchId, video } = JSON.parse(await readFile('baseline.json', 'utf8'))
      const saved = await call({ action: 'describe', experimentId, revision })
      assert.ok(saved.results.some(batch => batch.id === batchId))
      const cached = await call(inspect)
      assert.equal(cached.batchId, batchId)
      assert.equal(cached.cached, true)
      const decoded = await call({ action: 'frame', experimentId, revision, at: 1 })
      assert.equal(decoded.video, video)
      assert.equal(decoded.provenance, 'decoded_video')
      return
    }
    const pendulum = `${prefix}/pendulum_compare.py`
    await writeFile(pendulum, await readFile(join(resources, 'scenes/pendulum_compare.py')), { flag: 'wx' })
    const trial = await call({ action: 'inspect', source: pendulum, sceneClass: 'PendulumCompare', parameters: { length_m: 9 }, strategy: 'standard' })
    assert.equal(trial.parameters.length_m, 9)
    assert.equal(trial.temporalCoverage.strategy, 'standard')
    const numeric = await call({ action: 'measure', experimentId: trial.experimentId, revision: trial.revision, instanceId: trial.instanceId, at: 1 })
    assert.ok(Math.abs(numeric.measurement.values.period_2.value / numeric.measurement.values.period_1.value - 3) < 1e-9)
    const checked = await call(inspect)
    assert.equal(checked.status, 'ok')
    assert.equal(checked.artifacts[0].kind, 'storyboard')
    const { experimentId, revision, batchId } = checked
    const target = { experimentId, revision }
    const measure = { action: 'measure', ...target, at: 1, quantities: ['progress'] }
    const reading = await call(measure)
    assert.equal(reading.measurement.values.progress.value, 50)
    assert.equal(reading.provenance, 'scene_calculation')
    assert.deepEqual(reading.artifacts, [])
    assert.equal((await call(measure)).cached, true)
    const still = await call({ action: 'frame', ...target, at: 1 })
    assert.equal(still.actualTime, 1)
    assert.equal(still.provenance, 'source_snapshot')
    const render = { action: 'render', ...target, preset: 'draft', background: true }
    const attempts = 'kd1-experiments/attempts'
    const events = watch(attempts, { recursive: true, signal: AbortSignal.timeout(40000) })
    const started = (async () => {
      for await (const event of events) if (event.filename?.endsWith('/out/video.mp4')) return
      throw new Error('Isolated video job did not begin')
    })()
    const job = await call(render)
    await started
    assert.equal(ctx.jobs.kill(job.jobId, agent.id), 'requested')
    assert.equal((await ctx.jobs.wait(job.jobId, 10000, agent.id)).status, 'killed')
    assert.deepEqual(await readdir(attempts), [])
    const { jobId } = await call(render)
    assert.equal((await ctx.jobs.wait(jobId, 120000, agent.id)).status, 'completed')
    const movie = JSON.parse(ctx.jobs.read(jobId, agent.id).result)
    assert.equal(movie.sha256, checked.sha256)
    assert.equal(movie.artifacts[0].kind, 'video')
    await writeFile('baseline.json', JSON.stringify({ ...target, batchId, video: movie.artifacts[0].sha256 }))
  } finally { await handle.dispose() }
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  ctx.effect(() => ctx.get('appReady').onReady(() => {
    void exercise(ctx).then(() => { console.log('KD1_PROFILE_OK', stage); exit(0) }, error => {
      console.error(error)
      exit(1)
    })
  }))
}
