import { describe, expect, it } from 'vitest'
import { canAutoplay, frameTime, playbackSlot, questionContext, seekTime } from '../src/client/player/policy.js'
import type { Lesson } from '../src/lesson.js'
import { frameTime as nativeTime } from '../src/scenes/protocol.js'

const silent = { kind: 'video', audio: false } as const

describe('player timestamps', () => {
  it('compares like the native decoder on and immediately before every 30 Hz boundary', () => {
    for (let k = 1; k < 600; k++) {
      const at = k / 30
      const before = at - Number.EPSILON * at
      expect(frameTime(before, 20)).toBe(nativeTime(before, 20))
      expect(frameTime(at, 20)).toBe(at)
      const microseconds = seekTime(at, 20)
      expect(frameTime(microseconds, 20)).toBe(at)
      expect(microseconds - at).toBeLessThanOrEqual(0.000001)
    }
  })

  it('allows a final, single or held tick, never a frame beyond the end', () => {
    expect(frameTime(0, 1 / 30)).toBe(0)
    expect(frameTime(1 / 30, 1 / 30)).toBe(0)
    expect(frameTime(1.999, 91 / 30)).toBe(59 / 30)
    expect(frameTime(91 / 30, 91 / 30)).toBe(nativeTime('end', 91 / 30))
    expect(frameTime(3.034, 91 / 30)).toBe(3)
    expect(seekTime(0.99999999, 2)).toBe(0.99999999)
    expect(seekTime(1 / 30, 2)).toBe(0.033334)
  })

  it('freezes exact references and never substitutes a nearby value or a frame with identical pixels', () => {
    const item: Lesson = {
      ...silent, batchId: 'movie', experimentId: 'pendulum', revision: 2, instanceId: 'length-4', inspectionId: 'i',
      sha256: 'video', parameters: { length: 4 }, controls: [], callId: 'call', sceneClass: 'Compare', sourceHash: 'hash',
      createdAt: 1, duration: 2, bytes: 123, layout: 'passed', diagnostics: [], chapters: [],
      frames: [{ actualTime: 29 / 30, sha256: 'hold', batchId: 'first' }, { actualTime: 1, sha256: 'hold', batchId: 'second' }],
      readings: [{ at: 1, physicalTime: 0.75, method: 'measured', conditions: 'release after intro', values: {} }],
    }
    const frozen = questionContext(item, frameTime(1.01, 2), 1.01)
    expect(JSON.parse(questionContext(item, 29 / 30, 0.99))).not.toHaveProperty('physicalTime')
    item.parameters.length = 9
    item.readings.push({ ...item.readings[0]!, physicalTime: 1 })
    expect(JSON.parse(questionContext(item, 1, 1))).not.toHaveProperty('physicalTime')
    expect(JSON.parse(frozen)).toMatchObject({ playbackTime: 1.01, actualTime: 1, physicalTime: 0.75, batchId: 'movie',
      inspectionId: 'i', revision: 2, instanceId: 'length-4', parameters: { length: 4 }, frameBatchId: 'second' })
  })
})

describe('playback policy', () => {
  it('requires explicit freshness, visibility, known silence and permitted motion', () => {
    expect(canAutoplay(silent, true, true, false)).toBe(true)
    expect(canAutoplay(silent, false, true, false)).toBe(false)
    expect(canAutoplay(silent, true, false, false)).toBe(false)
    expect(canAutoplay(silent, true, true, true)).toBe(false)
    expect(canAutoplay({ kind: 'video' }, true, true, false)).toBe(false)
    expect(canAutoplay({ kind: 'video', audio: true }, true, true, false)).toBe(false)
    expect(canAutoplay({ kind: 'frame', audio: false }, true, true, false)).toBe(false)
  })

  it('preempts pending playback only on manual input and ignores old teardown callbacks', () => {
    const slot = playbackSlot()
    const stopped: string[] = []
    const left = () => { stopped.push('left'); slot.release(left) }
    const right = () => { stopped.push('right'); slot.release(right) }
    expect(slot.claim(left, 1, false)).toBe(true)
    expect(slot.claim(right, 2, true)).toBe(false)
    expect(slot.claim(right, 2, false)).toBe(true)
    slot.release(left)
    expect(slot.claim(left, 3, true)).toBe(false)
    expect(stopped).toEqual(['left'])
    slot.release(right)
    expect(slot.claim(left, 3, true)).toBe(false)
    expect(slot.claim(left, 4, true)).toBe(true)
    slot.release(left)
    expect(slot.claim(right, 4, true)).toBe(false)
    expect(slot.claim(right, 1, false)).toBe(true)
  })
})
