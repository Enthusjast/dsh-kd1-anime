// Opt-in dsh Web integration fixture, not a plugin dependency. Uses the test
// profile's real model route. Run only in a disposable, explicitly authorized workspace.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const inject = ['agents', 'agentPresets', 'tools', 'skills', 'agentTeams', 'subagents']
const available = ['skill', 'read', 'write', 'edit', 'read_image', 'kd1_scene', 'subagent', 'subagent_fork',
  'list_agents', 'wait_agent', 'send_message', 'interrupt_agent', 'team_task_list', 'team_task_update']

async function run(ctx) {
  assert.equal(process.env.KD1_TEAM_LAB, process.cwd())
  const signal = AbortSignal.timeout(270000)
  const handle = await ctx.agents.create({
    sessionId: randomUUID(), meta: { cwd: process.cwd() },
    agentOptions: { provider: process.env.KD1_PROVIDER, model: process.env.KD1_MODEL },
    setup: async scope => { await ctx.agentPresets.mount(scope, 'standard') },
  })
  const lead = handle.agent
  const call = async (agent, name, args, failure) => {
    const batch = await ctx.tools.execute({ agent, signal,
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }] })
    const { result } = batch.results[0]
    if (failure) {
      assert.equal(result.error?.info?.code, failure, JSON.stringify(result.error))
      return
    }
    assert.equal(result.isError, false, JSON.stringify(result.error))
    return result.value
  }
  const update = (who, task, action, extra) => call(who, 'team_task_update', {
    task_id: task.id, expected_revision: task.revision, action, ...extra,
  })
  const roster = agent => available.filter(n => ctx.tools.get(n, agent))
  try {
    assert.equal(ctx.agentTeams.isEnabled(lead), false)
    assert.ok(!roster(lead).includes('team_task_list'))
    console.log('Team off', roster(lead))
    // The fixture, not the plugin, acts as the user changing this disposable root's mode.
    await ctx.agentTeams.setEnabled(lead, true, signal)
    assert.ok(roster(lead).includes('team_task_list'))
    await mkdir('kd1-lessons', { recursive: true })
    const task = await call(lead, 'team_task_create', { subject: '作者', description: '只写分配文件。', write_scopes: ['kd1-lessons/check.py'] })
    const review = await call(lead, 'team_task_create', { subject: '审查', description: '核对给定批次。', blocked_by: [task.id] })
    assert.equal(review.ready, false)
    const waiting = call(lead, 'wait_agent', { timeout_ms: 10000 })
    const changed = await update(lead, task, 'edit', { subject: '指定来源' })
    await call(lead, 'team_task_update', { action: 'claim', task_id: task.id, expected_revision: task.revision }, 'TEAM_TASK_STALE_REVISION')
    assert.equal((await waiting).timedOut, true, 'task updates are not inbox messages')
    console.log('No wake on task update; stale update rejected', task.id, review.id)
    const started = await call(lead, 'subagent', { name: 'author-a', description: '检查单个教学场景',
      prompt: '这是授权的协作测试。只读，先等主讲给出证据；仅调用 wait_agent 等待30秒。不要编辑、启动成员或使用其他工具。' })
    const childId = await ctx.subagents.resolveName(lead, started.name, signal)
    const author = ctx.agents.get(childId)
    assert.ok(author)
    console.log('Team on', started.name, roster(author))
    const claimed = await update(author, changed, 'claim')
    assert.equal(claimed.owner, started.name)
    const skill = await call(author, 'skill', { name: 'dsh-kd1-anime' })
    const source = 'kd1-lessons/check.py'
    const code = await readFile(join(skill.resourceBase.path, 'scenes/velocity_components.py'), 'utf8')
    await call(author, 'write', { file_path: source, content: code })
    const first = await call(lead, 'kd1_scene', { action: 'inspect', source, sceneClass: 'VelocityComponents' })
    const target = { experimentId: first.experimentId, revision: first.revision }
    const frame = await call(author, 'kd1_scene', { action: 'frame', ...target, at: 0 })
    const image = await call(author, 'read_image', { file_path: frame.artifacts[0].path })
    assert.equal(image.image.mediaType, 'image/png')
    console.log('Child opened frame', target, frame.batchId, image.image.width)
    const pending = call(author, 'wait_agent', { timeout_ms: 30000 })
    const change = await update(lead, claimed, 'edit', { description: '停止写入，检查指定版本。' })
    const message = { agent: started.name, message: `停止写入。版本 ${target.experimentId} / ${target.revision} / ${frame.batchId}。重复通知只需处理一次，回复已收到即可。` }
    const receipt = await call(lead, 'send_message', message)
    assert.equal((await pending).timedOut, false)
    const duplicate = await call(lead, 'send_message', message)
    assert.notEqual(receipt.messageId, duplicate.messageId)
    const latest = await call(lead, 'team_task_get', { task_id: change.id })
    assert.equal(latest.revision, change.revision)
    // Interrupted agents can stay resident with queued messages. A parked
    // inbox is not disposal and does not imply a subagent/end notification.
    const stops = []
    const detach = author.ctx.on('session/event', (session, event) => {
      if (session === author.session && event.type === 'turn/end') stops.push(event.data.reason.kind)
    })
    try {
      assert.notEqual(author.status, 'idle')
      ctx.subagents.interrupt(childId, { kind: 'ancestor', agent: lead })
      await author.whenIdle()
      assert.equal(author.status, 'idle')
      assert.ok(stops.length && !stops.includes('completed'), JSON.stringify(stops))
    } finally { detach() }
    const stillOwned = await call(lead, 'team_task_get', { task_id: task.id })
    assert.equal(stillOwned.owner, started.name)
    const replacement = await update(lead, stillOwned, 'reassign', { owner: 'lead' })
    const active = replacement.status === 'pending' ? await update(lead, replacement, 'claim') : replacement
    const completed = await update(lead, active, 'complete')
    assert.equal(completed.status, 'completed')
    await call(lead, 'team_task_update', { task_id: completed.id, expected_revision: active.revision, action: 'complete' }, 'TEAM_TASK_STALE_REVISION')
    assert.equal((await call(lead, 'team_task_get', { task_id: review.id })).ready, true)
    const history = await call(lead, 'kd1_scene', { action: 'describe', ...target })
    assert.equal(history.total, 1)
    assert.equal(history.totalResults, 2)
    assert.equal(await readFile(source, 'utf8'), code)
    console.log('Team accepted explicit message; duplicate, handoff and interruption preserved', completed.id, completed.revision, stops)
  } finally {
    await handle.dispose()
  }
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  ctx.effect(() => ctx.get('appReady').onReady(() => {
    void run(ctx).then(() => { console.log('KD1_TEAM_OK'); exit(0) }, error => {
      console.error(error.message, error.stack?.split('\n').find(line => line.includes('team-driver.mjs')))
      exit(1)
    })
  }))
}
