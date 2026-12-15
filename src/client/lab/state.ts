import { sameRef, type Lesson, type Reading } from '../../lesson.js'

type Control = Lesson['controls'][number]
export type Draft = Record<string, string>

function onGrid({ minimum, maximum, step }: Control, value: number) {
  const ticks = (value - minimum) / step
  return Number.isFinite(value) && value >= minimum && value <= maximum && Number.isFinite(ticks) &&
    Math.abs(ticks - Math.round(ticks)) <= 1e-8
}

export function adjustable(item: Lesson) {
  return !!item.instanceId && !!item.controls.length && item.controls.length === Object.keys(item.parameters).length &&
    new Set(item.controls.map(c => c.name)).size === item.controls.length && item.controls.every(c =>
      Number.isFinite(c.maximum) && Number.isFinite(c.step) && c.step > 0 && c.minimum < c.maximum &&
      onGrid(c, c.default) && onGrid(c, item.parameters[c.name]!))
}

// Empty numeric fields are edits, not zero. Send only changes relative to this exact instance.
export function changes(item: Lesson, draft: Draft) {
  const result: Record<string, number> = {}
  for (const control of item.controls) {
    const { name } = control
    if (!Object.hasOwn(draft, name)) continue
    const raw = draft[name]!
    const value = Number(raw)
    if (!raw.trim() || !onGrid(control, value)) return
    if (item.parameters[name] !== value) result[name] = value
  }
  return result
}

export function matchesPreview(item: Lesson, base: Lesson, delta: Lesson['parameters']) {
  return item.kind === 'frame' && Number.isFinite(item.actualTime) && !!item.instanceId &&
    item.sourceHash === base.sourceHash && item.experimentId === base.experimentId && item.revision === base.revision &&
    Object.keys(item.parameters).length === base.controls.length && base.controls.every(({ name, unit }) =>
      item.parameters[name] === (Object.hasOwn(delta, name) ? delta[name] : base.parameters[name]) &&
      item.controls.some(c => c.name === name && c.unit === unit))
}

export function conditions(left: Lesson, right: Lesson) {
  const names = new Set([...Object.keys(left.parameters), ...Object.keys(right.parameters)])
  return Array.from(names, name => {
    const a = left.controls.find(c => c.name === name)?.unit
    const b = right.controls.find(c => c.name === name)?.unit
    const comparable = a && a === b && Number.isFinite(left.parameters[name]) && Number.isFinite(right.parameters[name])
    return { name, a, b, fixed: comparable ? left.parameters[name] === right.parameters[name] : undefined }
  })
}

export function readingAt(item: Lesson, at: number | undefined) {
  if (at == null || !Number.isFinite(at)) return
  let match: Reading | undefined
  for (const r of item.readings) {
    if (r.at !== at) continue
    if (!Number.isFinite(r.physicalTime) || (match && match.physicalTime !== r.physicalTime)) return
    match = r
  }
  return match
}

// No interpolation, nearest-neighbour lookup, or assumption that two scene clocks run together.
export function targetTime(from: Lesson, at: number | undefined, to: Lesson) {
  if (from.experimentId !== to.experimentId || from.sourceHash !== to.sourceHash || to.kind !== 'video') return
  const source = readingAt(from, at)
  if (!source) return
  let target: number | undefined
  for (const r of to.readings) {
    if (r.physicalTime !== source.physicalTime || !(r.at >= 0 && r.at < to.duration)) continue
    if (target !== undefined && target !== r.at) return
    target = r.at
  }
  if (readingAt(to, target)) return target
}

export function claim(item: Lesson) {
  return item.selection ?? item.selectionPending
}

export function verifiedFor(item: Lesson, expected: Lesson) {
  const selected = item.selection
  const pending = claim(expected)
  return !!selected && !!pending && sameRef(item, expected) && item.sourceHash === expected.sourceHash &&
    selected.step === pending.step && selected.version === pending.version
}

const order = new Intl.Collator('en', { numeric: true })

export function courseItems(items: Lesson[]) {
  const steps = new Map<string, Lesson>()
  for (const item of items) {
    const selection = claim(item)
    if (!selection) continue
    const key = `${item.experimentId}:${selection.step}`
    const previous = steps.get(key)
    if (!previous || claim(previous)!.version < selection.version || (item.selection && verifiedFor(item, previous))) {
      steps.set(key, item)
    }
  }
  return [...steps.values()].sort((a, b) => order.compare(claim(a)!.step, claim(b)!.step) ||
    a.createdAt - b.createdAt || a.experimentId.localeCompare(b.experimentId))
}

export interface Lane {
  baseline: Lesson
  baselinePosition?: number
  current: Lesson
  draft: Draft
  observed?: number
  seek?: number
  request?: { signal: AbortSignal; kind: 'preview' | 'selected'; observed?: number }
  error?: string
}

export function lane(current: Lesson, baseline = current): Lane {
  return { current, baseline, draft: {} }
}

// An abort is advisory at the transport. The current ticket also gates reducer updates.
export function settle(state: Lane, signal: AbortSignal, result: Lesson | string): Lane {
  if (signal.aborted || state.request?.signal !== signal) return state
  if (typeof result === 'string') return { ...state, draft: {}, request: undefined, error: result }
  if (state.request.kind === 'selected') {
    return sameRef(result, state.current) ? { ...lane(result), observed: state.observed } : lane(result)
  }
  const next = lane(result, state.baseline)
  next.baselinePosition = sameRef(state.current, state.baseline) ? state.request.observed : state.baselinePosition
  return next
}
