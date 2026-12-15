import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearSessions, SessionView } from '../src/client/api.js'
import type { Lesson, Shelf } from '../src/lesson.js'

const access = { workspaceId: 'A', canExecute: true, canWrite: true }
function page(batches: string[], fields: Partial<Shelf> = {}): Shelf {
  const items: Lesson[] = batches.map(batchId => ({ batchId, callId: `call-${batchId}`, kind: 'video',
    experimentId: 'lesson', revision: 1, inspectionId: 'inspection', sha256: `video-${batchId}`, sceneClass: 'Demo',
    sourceHash: 'source', createdAt: 1, duration: 8, bytes: 123, parameters: {}, controls: [], frames: [], readings: [],
    chapters: [], layout: 'passed', diagnostics: [] }))
  return { ...access, items, jobs: {}, unavailable: {}, ...fields,
    callBatches: { ...Object.fromEntries(items.map(item => [item.callId, item.batchId])), ...fields.callBatches } }
}

function mount() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval, clearInterval }))
  vi.stubGlobal('document', new EventTarget())
  const requests: { body: { op: string; sessionId: string; cursor?: string; workspaceId?: string }; signal: AbortSignal
    reply(data: object, status?: number): void }[] = []
  // Ignore cancellation at the transport boundary to exercise late response handling.
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    const { promise, resolve } = Promise.withResolvers<Response>()
    requests.push({ body: JSON.parse(init.body as string), signal: init.signal!,
      reply(data, status = 200) { resolve(data instanceof Response ? data : Response.json(data, { status })) } })
    return promise
  })
  const view = new SessionView('session')
  const unmount = view.subscribe(vi.fn())
  function take(op: string) {
    const next = requests.shift()
    expect(next?.body).toMatchObject({ op, sessionId: 'session' })
    return next!
  }
  function video() {
    const shelf = view.snapshot().shelf!, item = shelf.items.at(-1)!
    const api = view.api(shelf)
    const result = api.media(item, 'video', item.sha256, new AbortController().signal)
    const request = take('media')
    return { signal: request.signal, api, async finish() {
      request.reply(new Response('movie', { headers: { 'content-type': 'video/mp4' } }))
      return (await result).text()
    } }
  }
  return { view, requests, take, unmount, video, ids: () => view.snapshot().shelf?.items.map(item => item.batchId) }
}

afterEach(() => {
  clearSessions(true)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('session shelf publication', () => {
  it('serves the latest 24 while history is pending and coalesces incoming results into a single follow-up', async () => {
    const { view, take, video, requests, ids } = mount()
    for (let seq = 1; seq <= 25; seq++) view.result(seq)
    await setImmediate()
    const first = take('list')
    view.result(26)
    view.result(27)
    const latest = Array.from({ length: 24 }, (_, i) => String(i + 1))
    first.reply(page(latest, { nextCursor: '1', callBatches: { cached: '24' } }))
    await setImmediate()
    const older = take('list')
    expect(older.body).toMatchObject({ workspaceId: 'A', cursor: '1' })
    const snapshot = view.snapshot()
    expect(ids()).toEqual(latest)
    expect(snapshot.shelf?.callBatches.cached).toBe('24')
    await expect(video().finish()).resolves.toBe('movie')
    expect(requests).toEqual([])
    older.reply(page(['0'], { callBatches: { original: '0' } }))
    await setImmediate()
    expect(ids()).toEqual(['0', ...latest])
    expect(view.snapshot().shelf?.callBatches).toMatchObject({ cached: '24', original: '0' })
    expect(snapshot.shelf?.items.map(item => item.batchId)).toEqual(latest)
    expect(snapshot.shelf?.callBatches.original).toBeUndefined()
    const refresh = take('list')
    expect(refresh.body.cursor).toBeUndefined()
    refresh.reply(page(['26', '27']))
    await setImmediate()
    view.result(27)
    await setImmediate()
    expect(ids()).toEqual(['26', '27'])
    expect(requests).toEqual([])
  })

  it('prepends distinct batches page by page and treats prototype names as opaque receipt IDs', async () => {
    const { view, take, ids } = mount()
    await setImmediate()
    take('list').reply(page(['latest'], { nextCursor: 'latest', callBatches: { ['__proto__']: 'latest' } }))
    await setImmediate()
    const first = view.snapshot().shelf!
    expect(first.callBatches['__proto__']).toBe('latest')
    expect(first.jobs['toString']).toBeUndefined()
    expect(first.unavailable['constructor']).toBeUndefined()
    take('list').reply(page(['middle', 'latest'], { nextCursor: 'middle', callBatches: { constructor: 'middle', alias: 'latest' },
      unavailable: { ['__proto__']: 'not accessible' } }))
    await setImmediate()
    expect(ids()).toEqual(['middle', 'latest'])
    expect(view.snapshot().shelf?.callBatches.alias).toBe('latest')
    take('list').reply(page(['old'], { jobs: { toString: 'failed' } }))
    await setImmediate()
    const merged = view.snapshot().shelf!
    expect(ids()).toEqual(['old', 'middle', 'latest'])
    expect(merged.callBatches['constructor']).toBe('middle')
    expect(merged.callBatches['__proto__']).toBe('latest')
    expect(merged.unavailable['__proto__']).toBe('not accessible')
    expect(merged.jobs['toString']).toBe('failed')
    expect(merged.callBatches['valueOf']).toBeUndefined()
  })

  it('keeps an open older card during refresh, but retains only rechecked pages on failure and allows retry', async () => {
    const { view, take, ids, video } = mount()
    await setImmediate()
    take('list').reply(page(['old'], { callBatches: { cached: 'old' } }))
    await setImmediate()
    view.open(view.snapshot().shelf!.items[0]!)
    view.refresh()
    await setImmediate()
    take('list').reply(page(['new'], { nextCursor: 'new' }))
    await setImmediate()
    expect(ids()).toEqual(['old', 'new'])
    expect(view.snapshot().shelf?.callBatches.cached).toBe('old')
    const older = take('list'), playing = video()
    older.reply({ error: 'history unavailable' }, 503)
    await setImmediate()
    take('permission').reply(access)
    await setImmediate()
    expect(view.snapshot().error).toBe('history unavailable')
    expect(ids()).toEqual(['new'])
    expect(view.snapshot().shelf?.callBatches.cached).toBeUndefined()
    view.refresh()
    await setImmediate()
    take('list').reply(page(['recovered', 'new']))
    await setImmediate()
    expect(view.snapshot().error).toBeUndefined()
    expect(ids()).toEqual(['recovered', 'new'])
    await expect(playing.finish()).resolves.toBe('movie')
  })

  it('refreshes a running job even when the status becomes completed before its receipt is listed', async () => {
    const { take, requests, ids } = mount()
    await setImmediate()
    take('list').reply(page([], { jobs: { 'call-ready': 'running' } }))
    await setImmediate()
    window.dispatchEvent(new Event('focus'))
    await setImmediate()
    const jobs = { 'call-ready': 'completed' }
    take('list').reply(page([], { jobs }))
    await setImmediate()
    take('list').reply(page(['ready'], { jobs }))
    await setImmediate()
    expect(ids()).toEqual(['ready'])
    expect(requests).toEqual([])
  })
})

describe('session access boundaries', () => {
  it.each([{ workspaceId: 'B' }, { canExecute: false }, { canWrite: false }, { error: 'revoked' }])(
    'discards every page if permission revalidation fails: %o', async change => {
      const { view, take, video } = mount()
      await setImmediate()
      take('list').reply(page(['sensitive'], { nextCursor: 'sensitive' }))
      await setImmediate()
      const older = take('list'), playing = video()
      older.reply({ error: 'cursor invalid' }, 400)
      await setImmediate()
      take('permission').reply({ ...access, ...change }, 'error' in change ? 403 : 200)
      await setImmediate()
      expect(view.snapshot().shelf).toBeUndefined()
      expect(view.snapshot().error).toBeTruthy()
      expect(playing.signal.aborted).toBe(true)
      await expect(playing.finish()).rejects.toMatchObject({ name: 'AbortError' })
    })

  it('does not mix an authorized first page with an older page from a different permission set', async () => {
    const { view, take, requests } = mount()
    await setImmediate()
    take('list').reply(page(['new'], { nextCursor: 'new' }))
    await setImmediate()
    take('list').reply(page(['old'], { canExecute: false }))
    await setImmediate()
    expect(view.snapshot().shelf).toBeUndefined()
    expect(view.snapshot().error).toMatch(/Access changed/)
    expect(requests).toEqual([])
  })

  it('invalidates old media on a workspace switch while continuing the newly authorized list', async () => {
    const { view, take, ids, video } = mount()
    await setImmediate()
    take('list').reply(page(['old']))
    await setImmediate()
    const before = view.snapshot(), playing = video()
    view.open(before.shelf!.items[0]!)
    view.refresh()
    await setImmediate()
    take('list').reply(page(['new'], { workspaceId: 'B', nextCursor: 'new' }))
    await setImmediate()
    expect(ids()).toEqual(['new'])
    expect(view.snapshot().initial).toBeUndefined()
    expect(view.snapshot().nonce).not.toBe(before.nonce)
    expect(playing.signal.aborted).toBe(true)
    const older = take('list')
    expect(older.body.workspaceId).toBe('B')
    older.reply(page(['more'], { workspaceId: 'B' }))
    await expect(playing.finish()).rejects.toMatchObject({ name: 'AbortError' })
    await setImmediate()
    expect(ids()).toEqual(['more', 'new'])
  })

  it('checks access while a page is stalled and prevents late pages or queued results restoring revoked data', async () => {
    const { view, take, requests } = mount()
    await setImmediate()
    take('list').reply(page(['private'], { nextCursor: 'private' }))
    await setImmediate()
    const older = take('list')
    view.result(32)
    window.dispatchEvent(new Event('focus'))
    take('permission').reply({ error: 'denied' }, 403)
    await setImmediate()
    expect(older.signal.aborted).toBe(true)
    older.reply(page(['late']))
    await setImmediate()
    expect(view.snapshot().shelf).toBeUndefined()
    expect(requests).toEqual([])
  })

  it('ignores a pre-reset permission response after reconnect, and cancels media and list on last unmount', async () => {
    const { view, take, unmount, video, requests, ids } = mount()
    await setImmediate()
    take('list').reply(page(['old'], { nextCursor: 'old' }))
    await setImmediate()
    take('list').reply({ error: 'offline' }, 503)
    await setImmediate()
    const permission = take('permission')
    clearSessions()
    expect(permission.signal.aborted).toBe(true)
    expect(ids()).toBeUndefined()
    view.refresh()
    await setImmediate()
    take('list').reply(page(['fresh'], { nextCursor: 'fresh' }))
    await setImmediate()
    const older = take('list'), playing = video()
    permission.reply(access)
    await setImmediate()
    expect(ids()).toEqual(['fresh'])
    expect(view.snapshot().error).toBeUndefined()
    unmount()
    expect(older.signal.aborted).toBe(true)
    expect(playing.signal.aborted).toBe(true)
    older.reply(page(['late']))
    playing.api.refresh()
    await expect(playing.finish()).rejects.toMatchObject({ name: 'AbortError' })
    await setImmediate()
    expect(ids()).toBeUndefined()
    expect(requests).toEqual([])
  })
})
