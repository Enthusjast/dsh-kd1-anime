import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { reference, type Chapter, type Lesson, type Shelf } from '../lesson.js'

const translate = (zh: string, _en: string) => zh
export const Language = createContext(translate)
export const useText = () => useContext(Language)

export interface LessonAPI {
  sessionId: string
  canExecute: boolean
  canWrite: boolean
  refresh(): void
  openLab?: (item: Lesson) => void
  media(item: Lesson, kind: 'video' | 'poster' | 'frame', sha256: string, signal: AbortSignal): Promise<Blob>
  preview(item: Lesson, values: Record<string, number>, at: number, slot: 'left' | 'right', signal: AbortSignal): Promise<Lesson>
  selected(item: Lesson, signal: AbortSignal): Promise<Lesson>
  measure(item: Lesson, at: number, signal: AbortSignal): Promise<Lesson['readings'][number]>
  source(item: Lesson, signal: AbortSignal): Promise<{ code: string; path: string; changed: boolean }>
  chapters(item: Lesson, chapters: Chapter[], signal: AbortSignal): Promise<Lesson>
  voice(item: Lesson, signal: AbortSignal): Promise<Blob>
  export(items: Lesson[], options: { video: boolean; source: boolean }, signal: AbortSignal): Promise<Blob>
}

export async function request<T>(args: object, signal: AbortSignal, mime?: string): Promise<T> {
  const response = await fetch('api/kd1/lesson', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
    signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) })
  if (!response.ok) {
    const data = await response.json().catch(() => undefined)
    throw new Error(data?.error || `KD1 · HTTP ${response.status}`)
  }
  if (!response.headers.get('content-type')?.startsWith(mime ?? 'application/json')) throw new Error('KD1 · Invalid media type')
  const data = await (mime ? response.blob() : response.json())
  signal.throwIfAborted()
  return data
}

interface State { shelf?: Shelf; error?: string; initial?: string; nonce: number }
type Access = Pick<Shelf, 'workspaceId' | 'canExecute' | 'canWrite'>
const stores = new Map<string, SessionView>()
const accessChanged = '会话权限已变化 / Access changed'
const sameAccess = (a: Access, b: Access) => a.workspaceId === b.workspaceId && a.canExecute === b.canExecute && a.canWrite === b.canWrite

// Call IDs are opaque, including names such as __proto__ and constructor.
function calls(first: Record<string, string>, second?: Record<string, string>): Record<string, string> {
  return Object.assign(Object.create(null), first, second)
}

// Keep an older, open player mounted only until its page has been checked again.
function partial(shelf: Shelf, previous: Shelf | undefined, loaded: Set<string>): Shelf {
  if (!previous) return shelf
  const older = previous.items.filter(item => !loaded.has(item.batchId) && !shelf.unavailable[item.callId])
  if (!older.length) return shelf
  const retained = new Set(older.map(item => item.batchId))
  const callBatches = calls(shelf.callBatches)
  for (const [id, batch] of Object.entries(previous.callBatches)) {
    if (retained.has(batch) && !shelf.unavailable[id]) callBatches[id] ??= batch
  }
  return { ...shelf, items: older.concat(shelf.items), callBatches }
}

// One subscriber per mounted card, one list chain and permission lease per session.
export class SessionView {
  private state: State = { nonce: 0 }
  private controller = new AbortController()
  private listeners = new Set<() => void>()
  private poll?: number
  private checking = false
  private pending?: AbortController
  private dirty = false
  readonly seen = new Set<number>()
  constructor(readonly id: string) {}
  snapshot = () => this.state
  subscribe = (change: () => void) => {
    if (!this.listeners.size) {
      stores.set(this.id, this)
      this.poll = window.setInterval(this.verify, 5000)
      window.addEventListener('focus', this.verify)
      document.addEventListener('visibilitychange', this.verify)
      this.refresh()
    }
    this.listeners.add(change)
    return () => {
      this.listeners.delete(change)
      if (!this.listeners.size) this.stop()
    }
  }
  private update(state: State) {
    this.state = state
    for (const listener of this.listeners) listener()
  }
  open = (item: Lesson) => this.update({ ...this.state, initial: item.batchId })
  private verify = () => {
    const { shelf } = this.state
    if (!shelf || document.hidden || this.checking) return
    if (!this.pending && Object.values(shelf.jobs).some(s => s === 'running' || s === 'stopping')) return this.refresh()
    // A slow history page must not suspend permission checks on already visible media.
    const { signal } = this.controller
    this.checking = true
    void request<Access>({ sessionId: this.id, op: 'permission' }, signal).then(info => {
      if (!signal.aborted && !sameAccess(info, shelf)) { this.clear(); this.refresh() }
    }).catch(() => {
      if (!signal.aborted) this.clear('会话连接或访问权限已失效 / Session unavailable')
    }).finally(() => { if (!signal.aborted) this.checking = false })
  }
  result(seq: number) {
    if (this.seen.has(seq)) return
    this.seen.add(seq)
    this.refresh()
  }
  refresh = () => {
    if (this.pending) { this.dirty = true; return }
    this.pending = new AbortController()
    const { signal } = this.pending
    // The first subscription and the history effects in the same commit share one read.
    queueMicrotask(() => {
      if (signal.aborted) return
      this.dirty = false
      void this.pages(signal).catch(error => {
        if (!signal.aborted) this.clear(error.message)
      }).finally(() => {
        if (signal.aborted) return
        this.pending = undefined
        if (this.dirty) this.refresh()
      })
    })
  }
  private async pages(signal: AbortSignal) {
    const first = await request<Shelf>({ op: 'list', sessionId: this.id }, signal)
    if (signal.aborted) return
    const prior = this.state.shelf
    const previous = prior && sameAccess(prior, first) ? prior : undefined
    // A new lease invalidates media, not the authorized list request that returned it.
    if (prior && !previous) this.state = this.release()
    let shelf: Shelf = { ...first, jobs: calls(first.jobs), unavailable: calls(first.unavailable), callBatches: calls(first.callBatches) }
    const loaded = shelf.nextCursor && new Set(shelf.items.map(item => item.batchId))
    while (loaded && shelf.nextCursor) {
      this.update({ ...this.state, shelf: partial(shelf, previous, loaded), error: undefined })
      if (signal.aborted) return
      let page: Shelf
      try {
        page = await request<Shelf>({ op: 'list', sessionId: this.id, workspaceId: shelf.workspaceId, cursor: shelf.nextCursor }, signal)
      } catch (error) {
        if (signal.aborted) return
        const info = await request<Access>({ sessionId: this.id, op: 'permission' }, signal)
        if (signal.aborted) return
        if (!sameAccess(info, shelf)) throw new Error(accessChanged)
        // Drop anything borrowed from the old snapshot, even when the lease is still valid.
        this.update({ ...this.state, shelf, error: (error as Error).message })
        return
      }
      if (signal.aborted) return
      if (!sameAccess(page, shelf)) throw new Error(accessChanged)
      const older = page.items.filter(item => !loaded.has(item.batchId))
      for (const item of older) loaded.add(item.batchId)
      shelf = { ...page, items: older.concat(shelf.items), callBatches: calls(page.callBatches, shelf.callBatches),
        jobs: calls(shelf.jobs, page.jobs), unavailable: calls(shelf.unavailable, page.unavailable) }
    }
    // The job can finish between the server's receipt snapshot and its status lookup.
    if (Object.entries(shelf.jobs).some(([id, status]) => status === 'completed' && previous?.jobs[id] !== status &&
      !shelf.callBatches[id] && !shelf.unavailable[id])) this.dirty = true
    this.update({ ...this.state, shelf, error: undefined })
  }
  private release() {
    this.controller.abort()
    this.controller = new AbortController()
    this.checking = false
    return { nonce: this.state.nonce + 1 }
  }
  clear(error?: string) {
    this.pending?.abort()
    this.pending = undefined
    this.dirty = false
    this.update({ ...this.release(), error })
  }
  stop() {
    if (stores.get(this.id) === this) stores.delete(this.id)
    window.clearInterval(this.poll)
    window.removeEventListener('focus', this.verify)
    document.removeEventListener('visibilitychange', this.verify)
    this.clear()
  }
  api(shelf: Shelf, openLab?: LessonAPI['openLab']): LessonAPI {
    const lifetime = this.controller.signal
    const send = <T>(op: string, signal: AbortSignal, fields: object, mime?: string) =>
      request<T>({ op, sessionId: this.id, workspaceId: shelf.workspaceId, ...fields }, AbortSignal.any([signal, lifetime]), mime)
    return {
      sessionId: this.id, canExecute: shelf.canExecute, canWrite: shelf.canWrite, openLab,
      refresh: () => { if (!lifetime.aborted) this.refresh() },
      media: (item, kind, sha256, signal) => send('media', signal, { ref: reference(item), kind, sha256 }, kind === 'video' ? 'video/mp4' : 'image/png'),
      preview: (item, values, at, slot, signal) => send('preview', signal, { ref: reference(item), values, at, slot }),
      selected: (item, signal) => send('selected', signal, { ref: reference(item) }),
      measure: (item, at, signal) => send('measure', signal, {ref: reference(item), at}),
      source: (item, signal) => send('source', signal, { ref: reference(item) }),
      chapters: (item, chapters, signal) => send('chapters', signal, { ref: reference(item), chapters }),
      voice: (item, signal) => send('voice', signal, { ref: reference(item) }, 'video/mp4'),
      export: (items, options, signal) => send('export', signal, { options, items: items.map(i => ({ ...reference(i),
        ...i.selectionPending, reviewedAt: i.selection?.reviewedAt, reviewedSha256: i.selection?.reviewedSha256 })) }, 'application/zip'),
    }
  }
}

export function clearSessions(dispose = false) {
  for (const view of stores.values()) {
    if (dispose) view.stop()
    else view.clear('连接已重置，请刷新 / Connection reset')
  }
}
export function useShelf(sessionId: string, seq?: number) {
  const view = useMemo(() => {
    const instance = stores.get(sessionId) ?? new SessionView(sessionId)
    stores.set(sessionId, instance)
    return instance
  }, [sessionId])
  const state = useSyncExternalStore(view.subscribe, view.snapshot)
  useEffect(() => { if (seq !== undefined) view.result(seq) }, [view, seq])
  return { ...state, view }
}
