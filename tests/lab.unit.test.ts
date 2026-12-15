import { describe, expect, it } from 'vitest'
import { adjustable, changes, conditions, courseItems, lane, matchesPreview, readingAt, settle, targetTime, verifiedFor } from '../src/client/lab/state.js'
import type { Lesson, Reading } from '../src/lesson.js'

function lesson(length: number, options: Partial<Lesson> = {}): Lesson {
  return {
    experimentId: 'pendulum', revision: 2, instanceId: `length-${length}`, inspectionId: `check-${length}`,
    batchId: `frame-${length}`, sha256: `hash-${length}`, kind: 'frame', sceneClass: 'Pendulum', sourceHash: 'source',
    parameters: { L: length, g: 9.81 }, controls: [
      { name: 'L', label: 'Length', unit: 'm', minimum: 0, maximum: 10, step: 0.1, default: 4 },
      { name: 'g', label: 'Gravity', unit: 'm/s²', minimum: 9, maximum: 10, step: 0.01, default: 9.81 },
    ],
    callId: 'call', createdAt: 1, duration: 4, actualTime: 1, bytes: 500, frames: [], chapters: [], readings: [],
    layout: 'ok', diagnostics: [], ...options,
  }
}

function reading(at: number, physicalTime: number): Reading {
  return { at, physicalTime, method: 'measure', conditions: 'small angle', values: {} }
}

describe('lab controls', () => {
  it('requires a complete grid and sends only valid changes relative to the displayed instance', () => {
    const item = lesson(4)
    expect(adjustable(item)).toBe(true)
    expect(adjustable({ ...item, controls: item.controls.slice(1) })).toBe(false)
    expect(adjustable({ ...item, instanceId: undefined })).toBe(false)
    expect(changes(item, { L: '0.3', g: '9.810' })).toEqual({ L: 0.3 })
    expect(changes(item, { L: '0' })).toEqual({ L: 0 })
    for (const L of ['', ' ', '1.01', '-1', '10.1', 'NaN', '1e500']) expect(changes(item, { L })).toBeUndefined()
  })

  it('distinguishes a fixed parameter from a matching numeral in a different unit', () => {
    const a = lesson(4), b = lesson(9)
    expect(conditions(a, b).map(c => c.fixed)).toEqual([false, true])
    b.controls[1]!.unit = 'cm/s²'
    expect(conditions(a, b)[1]!.fixed).toBeUndefined()
    expect(matchesPreview(b, a, { L: 9 })).toBe(false)
    expect(matchesPreview(lesson(9, { sourceHash: 'edited' }), a, { L: 9 })).toBe(false)
    expect(matchesPreview(lesson(9, { parameters: { L: 9, g: 10 } }), a, { L: 9 })).toBe(false)
    expect(matchesPreview(lesson(9), a, { L: 9 })).toBe(true)
  })

  it('retains the original paused video position through repeated previews, not a later scrub', () => {
    const base = lesson(4, { kind: 'video', actualTime: undefined })
    const first = { kind: 'preview' as const, signal: new AbortController().signal, observed: 1.006 }
    const preview = settle({ ...lane(base), request: first, observed: 2 }, first.signal, lesson(1))
    const next = { kind: 'preview' as const, signal: new AbortController().signal }
    const latest = settle({ ...preview, request: next }, next.signal, lesson(9))
    expect(latest.baseline).toBe(base)
    expect(latest.baselinePosition).toBe(1.006)
    expect(latest.observed).toBeUndefined()
  })

  it('keeps the baseline during rapid replacements and rolls back only the failing lane', () => {
    const base = lesson(4), slow = lesson(1), latest = lesson(9)
    const old = new AbortController(), replacement = new AbortController(), other = new AbortController()
    const a = { ...lane(base), draft: { L: '9' }, request: { kind: 'preview' as const, signal: replacement.signal } }
    const b = { ...lane(slow), draft: { L: '4' }, request: { kind: 'preview' as const, signal: other.signal } }
    expect(settle(a, old.signal, slow)).toBe(a)
    expect(settle(b, replacement.signal, latest)).toBe(b)
    const updated = settle(a, replacement.signal, latest)
    expect(updated.current.parameters.L).toBe(9)
    expect(updated.baseline).toBe(base)
    expect(settle(updated, old.signal, 'late failure')).toBe(updated)
    const failed = settle(b, other.signal, 'source changed')
    expect(failed.error).toBe('source changed')
    expect(failed.current).toBe(slow)
    expect(failed.draft).toEqual({})
    other.abort()
    expect(settle(b, other.signal, base)).toBe(b)
  })
})

describe('lab evidence', () => {
  it('links only unique exact physical readings, never matching scene seconds or rounded values', () => {
    const a = lesson(4, { readings: [reading(1, 0)] })
    const b = lesson(9, { kind: 'video', readings: [reading(1, 1e-10), reading(2, 0)] })
    expect(targetTime(a, 1, b)).toBe(2)
    expect(targetTime(a, undefined, b)).toBeUndefined()
    expect(targetTime(a, 1.0000001, b)).toBeUndefined()
    expect(targetTime(a, 1, { ...b, sourceHash: 'other' })).toBeUndefined()
    expect(targetTime(a, 1, { ...b, readings: [reading(4, 0)] })).toBeUndefined()
    expect(targetTime(a, 1, { ...b, readings: [reading(2, 0), reading(3, 0)] })).toBeUndefined()
    expect(readingAt({ ...b, readings: [reading(2, 0), reading(2, 1)] }, 2)).toBeUndefined()
  })

  it('uses numeric course order and does not replace a newer pending claim with an older verified selection', () => {
    const selection = { step: 'step-10', version: 1, question: 'Why?', observation: 'Old', limitations: 'Test', reviewedAt: 1, reviewedSha256: 'old' }
    const old = lesson(4, { selection })
    const current = lesson(9, { selectionPending: { step: selection.step, version: 2 } })
    const sibling = lesson(1, { selectionPending: { step: 'step-2', version: 1 } })
    const unrelated = { ...old, experimentId: 'second', createdAt: 2 }
    const course = courseItems([current, sibling, old, unrelated, lesson(3)])
    expect(course).toEqual([sibling, current, unrelated])
    const verified = { ...current, selection: { ...selection, version: 2, reviewedSha256: current.sha256 } }
    expect(verifiedFor(old, current)).toBe(false)
    expect(verifiedFor(current, current)).toBe(false)
    expect(verifiedFor({ ...verified, sha256: 'other' }, current)).toBe(false)
    expect(verifiedFor({ ...verified, inspectionId: 'other' }, current)).toBe(false)
    expect(verifiedFor({ ...verified, selection }, current)).toBe(false)
    expect(verifiedFor(verified, current)).toBe(true)
    expect(courseItems([current, verified])).toEqual([verified])
  })
})
