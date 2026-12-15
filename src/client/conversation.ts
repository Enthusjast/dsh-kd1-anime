type Event = { type: string; seq: number; time: number; data: {
  name?: string; callId: string; turn: number; message?: {source: {callId: string}; isError?: boolean; content?: {type: string; text?: string}[]};
  meta?: { cached?: number; action?: string; jobId?: string; batchId?: string; videoBatchId?: string }
} }
type Match = { event: Event }
export type ResultRow = { callId: string; seq: number; time: number; video: boolean; cached?: boolean; jobId?: string; batchId?: string; note?: string }
interface State { calls: Set<string>; rows: ResultRow[]; refreshSeq: number }
interface NodeContext {
  key: string; id: string; state?: State; start?: { location: unknown }; matches: readonly { location: unknown }[]
}

// Anchor once at the first result. The same node survives subsequent steps and turn collapse.
export const turnResults = {
  kind: 'kd1-lessons',
  target: 'chat',
  publication({ event }: Match) { return event.type === 'tool/result' ? 'immediate' : 'none' },
  match(event: Event) {
    if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
    if (event.type === 'tool/call' && event.data.name === 'kd1_scene' || event.type === 'tool/result') {
      return { id: String(event.data.turn), role: 'update' }
    }
    return null
  },
  start(): State { return { calls: new Set(), rows: [], refreshSeq: 0 } },
  update({ state }: {state: State}, {event}: Match): State {
    if (event.type === 'tool/call') return { ...state, calls: new Set(state.calls).add(event.data.callId) }
    const { message, meta } = event.data
    if (!message || message.isError || !state.calls.has(message.source.callId) || !meta) return state
    if (meta.action === 'select' || meta.action === 'measure') return { ...state, refreshSeq: event.seq }
    if (!meta.jobId && meta.action !== 'render' && meta.action !== 'frame' && meta.action !== 'notes') return state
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
    const row = { callId, seq: event.seq, time: event.time, batchId: meta.batchId, jobId: meta.jobId,
      video: !!meta.jobId || meta.action === 'render', cached: meta.cached === 1, note }
    return { ...state, refreshSeq: event.seq, rows: [...state.rows, row] }
  },
  buildViewNode({ key, id, state, start, matches }: NodeContext) {
    if (!state?.rows.length) return null
    const { rows, refreshSeq } = state
    return { key, id, kind: 'kd1-lessons', target: 'chat', anchorSeq: rows[0]!.seq,
      location: start?.location ?? matches[0]?.location ?? { kind: 'unresolved' },
      visibility: 'visible', groupTree: 'turn', data: { rows, refreshSeq } }
  },
}
