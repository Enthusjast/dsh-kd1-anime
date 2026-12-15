type Event = { type: string; seq: number; time: number; data: {
  name?: string; callId: string; turn: number; message?: {source: {callId: string}; isError?: boolean; content?: {type: string; text?: string}[]};
  meta?: { action?: string; jobId?: string; batchId?: string; videoBatchId?: string }
} }
type Match = { event: Event }
export type ResultRow = { callId: string; seq: number; time: number; jobId?: string; batchId?: string; note?: string }
interface State { turn: number; calls: Set<string>; rows: ResultRow[] }

// The normal Tool tree collapses on turn/end. Publish only the relevant call ids
// to the turn's always-visible delivery area. Payloads are resolved by the host.
export const turnResults = {
  kind: 'kd1-lessons',
  match(event: Event) {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'tool/call' && event.data.name === 'kd1_scene' || event.type === 'tool/result') {
      return { id: String(event.data.turn), role: 'update' }
    }
    return null
  },
  start(_: unknown, { event }: Match): State { return { turn: event.data.turn, calls: new Set(), rows: [] } },
  update({ state }: {state: State}, {event}: Match): State {
    if (event.type === 'tool/call') return { ...state, calls: new Set(state.calls).add(event.data.callId) }
    const { message, meta } = event.data
    if (!message || message.isError || !state.calls.has(message.source.callId) || !meta ||
        (!meta.jobId && meta.action !== 'render' && meta.action !== 'frame' && meta.action !== 'notes')) return state
    const callId = message.source.callId
    if (state.rows.some(r => r.callId === callId || r.batchId && r.batchId === meta.batchId)) return state
    let note: string | undefined
    if (meta.action === 'notes') {
      const text = message.content?.find(c => c.type === 'text')?.text
      if (!text) return state
      try {
        const path = JSON.parse(text)?.path
        if (typeof path !== 'string') return state
        note = path.replaceAll('\\', '/')
        if (!/^kd1-lessons\/[a-z][a-z0-9-]{0,63}\/notes-v[0-9]+-[a-f0-9-]{36}\/notes\.md$/.test(note)) return state
      } catch { return state }
    }
    return { ...state, rows: [...state.rows, {callId, seq: event.seq, time: event.time, batchId: meta.batchId, jobId: meta.jobId, note}] }
  },
  buildLocationData({state}: {state?: State}, scope: string) {
    return scope === 'turn' && state?.rows.length ? { kind: 'turn', turn: state.turn, key: 'kd1-lessons', value: state.rows } : null
  },
}
