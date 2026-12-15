import { describe, expect, it } from 'vitest'
import { receipts, modelContent } from '../src/media/events.js'
import { resolveItem } from '../src/media/shelf.js'
import { RenderQueue } from '../src/tools/queue.js'
import { pageReceipts } from '../src/media/routes.js'
import { turnResults } from '../src/client/conversation.js'
import { type Reference } from '../src/lesson.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'

const ref: Reference = { experimentId: 'scene_' + '9'.repeat(32), revision: 1, instanceId: '0'.repeat(64),
  inspectionId: 'inspection', batchId: 'video', sha256: 'a'.repeat(64), kind: 'video' }
function event(type: string, data: object) { return { type, data } as SessionEvent }
const call = (callId: string, name = 'kd1_scene') => event('tool/call', { callId, name })
const done = (callId: string, meta: object, isError = false) => event('tool/result', { message: { source: { callId }, isError }, meta })

describe('session-owned lesson receipts', () => {
  it('replays a delivery once per turn and never renders diagnostic or foreign results as media', () => {
    const head = { type: 'turn/start', seq: 0, time: 1, data: { turn: 1, callId: '' } }
    let state = turnResults.start()
    for (const [callId, action, name] of [['inspect', 'inspect', 'kd1_scene'], ['render', 'render', 'kd1_scene'],
      ['duplicate', 'render', 'kd1_scene'], ['alien', 'frame', 'write']] as const) {
      const data = { turn: 1, name, callId }
      const call = { ...head, type: 'tool/call', data }
      if (turnResults.match(call)) state = turnResults.update({ state }, {event: call})
      const result = { ...head, type: 'tool/result', data: { ...data, message: { source: {callId} }, meta: { action, batchId: 'batch' } } }
      for (let i = 0; i < 2; i++) state = turnResults.update({state}, { event: result })
    }
    expect(state.rows.map(r => r.callId)).toEqual(['render'])
  })
  it('publishes an open turn once, pins the first video and refreshes only for its own results', () => {
    let state = turnResults.start()
    const location = { kind: 'turn', turn: { turn: 2 } }
    const node = () => turnResults.buildViewNode({ key: 'clip', id: '2', start: { location }, matches: [], state })
    function append(seq: number, meta: object, isError = false) {
      const data = { callId: String(seq), turn: 2, name: 'kd1_scene' }
      const call = { data, type: 'tool/call', time: seq, seq: seq - 1 }
      state = turnResults.update({ state }, { event: call })
      const event = { ...call, seq, type: 'tool/result', data: { ...data, message: { source: data, isError }, meta } }
      expect(turnResults.publication({ event })).toBe('immediate')
      state = turnResults.update({ state }, { event })
    }
    append(2, { action: 'inspect' })
    expect(node()).toBeNull()
    append(4, { action: 'render', batchId: 'a' })
    const first = node()!
    expect(first).toMatchObject({ location, key: 'clip', groupTree: 'turn', anchorSeq: 4, data: { refreshSeq: 4 } })
    append(6, { action: 'render', batchId: 'b' }, true)
    append(8, { action: 'measure' })
    expect(node()!.data).toEqual({ rows: first.data.rows, refreshSeq: 8 })
    append(10, { jobId: 'job' })
    append(12, { action: 'render', batchId: 'c' })
    append(14, { action: 'select', batchId: 'c' })
    expect(node()).toMatchObject({ key: first.key, anchorSeq: 4, visibility: 'visible', data: { refreshSeq: 14 } })
    expect(node()!.data.rows.map(r => r.batchId || r.jobId)).toEqual(['a', 'job', 'c'])
    expect(first.data.rows.map(r => r.batchId)).toEqual(['a'])
  })
  it('pages session references across new deliveries without dropping the oldest selection', () => {
    const records = Array.from({length: 26}, (_, i) => ({...ref, workspaceId:'A', callId:`call${i}`, action:'render', batchId:String(i)}))
    const first = pageReceipts(records)
    records.push({...records[0]!, batchId:'new'})
    const last = pageReceipts(records, first.nextCursor)
    expect(last.rows.map(r => r.batchId)).toEqual(['0','1'])
    expect(first.rows[0]?.batchId).toBe('2')
    expect(last.nextCursor).toBeUndefined()
    expect(() => pageReceipts(records, 'not-in-this-session')).toThrow()
  })
  it('rejects unrelated note paths and deduplicates a real relative notes link', () => {
    const head = { type:'turn/start', seq:1, time:1, data:{turn:1,callId:'notes'} }
    let state = turnResults.start()
    state = turnResults.update({state},{event:{...head,type:'tool/call'}})
    for (const path of ['../../private', 'kd1-lessons/a/notes-v1-07f45709-4c4c-40cf-8441-c44a10618866/notes.md']) {
      state = turnResults.update({state},{event:{...head,type:'tool/result',data:{...head.data,meta:{action:'notes'},
        message:{source:{callId:'notes'},content:[{type:'text',text:JSON.stringify({path})}]}}}})
    }
    expect(state.rows.map(row=>row.note)).toEqual(['kd1-lessons/a/notes-v1-07f45709-4c4c-40cf-8441-c44a10618866/notes.md'])
  })
  it('ignores unpaired, foreign, cancelled and repeated results and never promotes a job id', () => {
    const meta = { ...ref, action: 'render', workspaceId: 'A' }
    const events = [done('unknown', meta), call('other', 'read'), done('other', meta), call('old'), done('old', meta, true),
      call('one'), done('one', meta), done('one', meta), call('two'), done('two', { jobId: 'kd1-unique' })]
    expect(receipts(events, 'B').records).toEqual([])
    const before = receipts(events, 'A')
    expect(before.records.map(r => r.callId)).toEqual(['one'])
    expect(before.jobs.get('two')).toBe('kd1-unique')
    events.push({ ...event('plugin:dsh-kd1-anime/result', { ...meta, callId: 'two', batchId: 'second' }), ignorable: true })
    expect(receipts(events, 'A').records.map(r => r.batchId)).toEqual(['video','second'])
  })
  it('requires a full immutable identity for authorization, not just an existing batch', () => {
    const entries = new Map([[ref.batchId, { item: ref }]]) as Parameters<typeof resolveItem>[0]
    for (const field of Object.keys(ref)) expect(() => resolveItem(entries, { ...ref, [field]: 'foreign' })).toThrow()
  })
  it('projects only necessary evidence without weakening the video target', () => {
    const videoTarget = { batchId: 'v', reviewFrameId: 'f', reviewedSha256: 'png', reviewedAt: 1 }
    const value = { action: 'render', workspaceId: 'local', snapshotPath: 'private', reviewFrames: [{ path: 'frame.png',
      videoTarget, reviewTarget: { batchId: 'f' } }], inspectionCoverage: { intervals: [1,2,3] } }
    const text = JSON.stringify(modelContent(value))
    expect(text).not.toContain('private')
    expect(JSON.parse(text).reviewFrames[0]).toEqual({ path: 'frame.png', videoTarget })
    expect(value.reviewFrames[0]?.reviewTarget).toMatchObject({ batchId: 'f' })
  })
  it('coalesces only replaceable previews, leaving the other lane and formal job intact', async () => {
    const queue = new RenderQueue(), signal = new AbortController().signal, start = Promise.withResolvers<void>()
    const seen: string[] = []
    const official = queue.run(signal, async () => { await start.promise; seen.push('official') })
    const request = (lane: string, value: string) => queue.preview(lane, signal, async () => seen.push(value))
    const a = request('s/experiment/right', '1m'), b = request('s/experiment/right', '4m')
    const other = request('s/experiment/left', 'control'), latest = request('s/experiment/right', '9m')
    start.resolve()
    expect((await Promise.allSettled([a, b, other, latest, official])).map(x => x.status)).toEqual(['rejected','rejected','fulfilled','fulfilled','fulfilled'])
    expect(seen).toEqual(['official', 'control', '9m'])
    await queue.close()
  })
})
