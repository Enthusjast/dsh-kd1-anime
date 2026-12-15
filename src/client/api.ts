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
const stores = new Map<string, SessionView>()

// One subscriber per mounted card, one network request and permission lease per session.
export class SessionView {
  private state: State = { nonce: 0 }
  private version = 0
  private controller = new AbortController()
  private listeners = new Set<() => void>()
  private poll?: number
  private pending = false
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
    if (!shelf || document.hidden || this.pending) return
    if (Object.values(shelf.jobs).some(s => s === 'running' || s === 'stopping')) return this.refresh()
    const { signal } = this.controller
    void request<Pick<Shelf, 'workspaceId' | 'canExecute' | 'canWrite'>>({ sessionId: this.id, op: 'permission' }, signal)
      .then(info => {
        if (signal.aborted || shelf !== this.state.shelf) return
        if (info.workspaceId !== shelf.workspaceId || info.canExecute !== shelf.canExecute || info.canWrite !== shelf.canWrite) {
          this.clear(); this.refresh()
        }
      }).catch(() => { if (!signal.aborted) this.clear('会话连接或访问权限已失效 / Session unavailable') })
  }
  result(seq: number) {
    if (this.seen.has(seq)) return
    this.seen.add(seq)
    if (this.state.shelf) this.refresh()
  }
  refresh = () => {
    if (this.pending) { this.dirty = true; return }
    this.pending = true
    const { signal } = this.controller
    void this.pages(signal).then(shelf => {
      if (signal.aborted) return
      const old = this.state.shelf
      if (old && (old.workspaceId !== shelf.workspaceId || old.canExecute !== shelf.canExecute || old.canWrite !== shelf.canWrite)) this.clear()
      this.update({ ...this.state, shelf, error: undefined })
    }).catch(error => { if (!signal.aborted) this.clear(error.message) }).finally(() => {
      if (signal.aborted) return
      this.pending = false
      if (this.dirty) { this.dirty = false; this.refresh() }
    })
  }
  private async pages(signal: AbortSignal) {
    const shelf = await request<Shelf>({ op: 'list', sessionId: this.id }, signal)
    let cursor = shelf.nextCursor
    while (cursor) {
      const page = await request<Shelf>({op:'list', sessionId:this.id, workspaceId:shelf.workspaceId, cursor}, signal)
      if (page.canWrite !== shelf.canWrite || page.canExecute !== shelf.canExecute || page.workspaceId !== shelf.workspaceId) {
        throw new Error('会话权限已变化 / Access changed')
      }
      shelf.items.unshift(...page.items)
      Object.assign(shelf.unavailable, page.unavailable)
      cursor = page.nextCursor
    }
    return shelf
  }
  clear(error?: string) {
    this.controller.abort()
    this.controller = new AbortController()
    this.pending = this.dirty = false
    this.update({ nonce: ++this.version, error })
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
      sessionId: this.id, canExecute: shelf.canExecute, canWrite: shelf.canWrite, refresh: this.refresh, openLab,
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
