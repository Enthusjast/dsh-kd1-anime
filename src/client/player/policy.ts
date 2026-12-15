import { reference, type Lesson } from '../../lesson.js'
import { readingAt } from '../lab/state.js'

// Match the native 30 Hz timestamp comparison, including exact k/30 boundaries.
// A media element, unlike a frame request, can also be parked at EOF.
export function frameTime(t: number, duration: number): number {
  const last = Math.round(duration * 30) - 1
  const nearest = Math.round(t * 30)
  const tick = nearest / 30 > t ? nearest - 1 : nearest
  return Math.max(0, Math.min(last, tick)) / 30
}

// Some media elements truncate currentTime to microseconds. A timestamp such
// as 1/30 must not be sent to the previous tick by that conversion.
export function seekTime(t: number, duration: number) {
  if (t === frameTime(t, duration)) {
    const us = Math.round(t * 1e6)
    return (us / 1e6 < t ? us + 1 : us) / 1e6
  }
  return Math.min(duration, Math.max(0, t))
}

export function questionContext(item: Lesson, at: number, playbackTime?: number) {
  const reading = readingAt(item, at)
  const frame = item.frames.find(frame => frame.actualTime === at)
  return JSON.stringify({
    ...reference(item), sceneClass: item.sceneClass, parameters: item.parameters,
    playbackTime, actualTime: at, physicalTime: reading?.physicalTime,
    ...(item.kind === 'video' && frame && { frameBatchId: frame.batchId, frameSha256: frame.sha256 }),
  })
}

export function canAutoplay(item: Pick<Lesson, 'kind' | 'audio'>, fresh: boolean, visible: boolean, reducedMotion: boolean) {
  return fresh && visible && !reducedMotion && item.kind === 'video' && item.audio === false
}

// Reserve before reading, not after play() resolves: two racing requests must
// never both own bytes. A single watermark consumes auto attempts on rejection,
// explicit pause and remount, without retaining a history of session identities.
export function playbackSlot() {
  let owner: (() => void) | undefined
  let newest = -Infinity
  return {
    claim(stop: () => void, createdAt: number, automatic: boolean) {
      const seen = createdAt <= newest
      newest = Math.max(newest, createdAt)
      if (automatic && (owner || seen)) return false
      const previous = owner
      owner = stop
      previous?.()
      return true
    },
    release(stop: () => void) {
      if (owner === stop) owner = undefined
    },
  }
}
