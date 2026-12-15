import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { webVTT } from '../../chapters.js'
import type { Lesson } from '../../lesson.js'
import { useText, type LessonAPI } from '../api.js'
import { errorText } from '../lab/request.js'
import { canAutoplay, playbackSlot, seekTime } from './policy.js'

export interface PlayerProps {
  item: Lesson
  api: LessonAPI
  auto?: boolean
  position?: number
  onTime?: (t: number) => void
  compact?: boolean
}

const slot = playbackSlot()
type View = {
  status: 'poster' | 'loading' | 'seeking' | 'playing' | 'paused' | 'held'
  time: number
  requested?: number
  error?: string
}
type Movie = {
  video: HTMLVideoElement
  stop: (keep?: boolean) => void
  move: (to: number | undefined, play: boolean) => void
}
const poster: View = { status: 'poster', time: 0 }

export function useMovie({ item, api, auto, position, onTime, compact }: PlayerProps, visible: boolean) {
  const t = useText()
  const surface = useRef<HTMLDivElement>(null)
  const current = useRef<Movie>()
  const reported = useRef(onTime)
  useLayoutEffect(() => { reported.current = onTime }, [onTime])
  const [view, setView] = useState<View>(poster)
  const [speed, setSpeed] = useState(1)
  const element = current.current?.video
  useLayoutEffect(() => () => current.current?.stop(false), [])
  useLayoutEffect(() => { if (!visible) current.current?.stop() }, [visible])
  useLayoutEffect(() => { if (element) element.playbackRate = speed }, [element, speed])

  function open(to?: number, play = false, automatic = false) {
    if (current.current) {
      if (!automatic) current.current.move(to, play)
      return
    }
    if (!slot.claim(stop, item.createdAt, automatic)) return
    const host = surface.current!
    const video = document.createElement('video')
    const request = new AbortController()
    const { signal } = request
    let timeout: number | undefined
    let pending = true
    let loaded = false
    let wanted = to
    let resume = play
    let generation = 0
    let url: string | undefined
    current.current = { video, stop, move }
    host.replaceChildren()
    video.playsInline = true
    video.preload = 'auto'
    video.muted = automatic
    video.width = 1280
    video.height = 720
    video.setAttribute('aria-label', item.sceneClass)
    video.disablePictureInPicture = true

    function stop(keep = true) {
      if (signal.aborted) return
      slot.release(stop)
      current.current = undefined
      window.clearTimeout(timeout)
      request.abort()
      video.pause()
      host.replaceChildren()
      // Keep the last local picture in a comparison, not another MP4 or a
      // review artifact. Never capture a seek that has not actually settled.
      if (keep && compact && !pending && !video.seeking && video.readyState >= 2) {
        const still = document.createElement('canvas')
        still.width = video.videoWidth
        still.height = video.videoHeight
        still.setAttribute('role', 'img')
        still.setAttribute('aria-label', item.sceneClass)
        const context = still.getContext('2d')
        if (context) {
          context.drawImage(video, 0, 0)
          host.append(still)
          setView({ status: 'held', time: video.currentTime })
          reported.current?.(video.currentTime)
        }
      }
      if (!host.firstChild) setView(poster)
      video.removeAttribute('src')
      video.load()
      if (url) URL.revokeObjectURL(url)
    }
    function fail(error: string) {
      if (signal.aborted) return
      stop(false)
      setView({ ...poster, requested: wanted, error })
    }
    function watch() {
      window.clearTimeout(timeout)
      timeout = window.setTimeout(() => fail(t('视频载入或定位超时', 'Loading or seeking timed out')), 30_000)
    }
    function sample() {
      if (pending || video.seeking) return
      const time = video.currentTime
      setView({ status: video.paused ? 'paused' : 'playing', time, requested: wanted })
      if (video.paused) reported.current?.(time)
    }
    function settle() {
      if (!pending || video.seeking || video.readyState < 2) return
      window.clearTimeout(timeout)
      pending = false
      if (!resume) {
        sample()
        return
      }
      wanted = undefined
      const command = generation
      void video.play().catch(error => {
        if (signal.aborted || generation !== command || error.name === 'AbortError') return
        setView({ status: 'paused', time: video.currentTime,
          error: t('浏览器未能播放，请手动播放或下载。', 'Playback blocked. Try Play or download the file.') })
      })
    }
    function move(target: number | undefined, start: boolean) {
      generation++
      wanted = target
      resume = start
      pending = true
      watch()
      if (!loaded) {
        setView({ status: 'loading', time: 0, requested: target })
      } else if (target !== undefined) {
        video.pause()
        setView({ status: 'seeking', time: video.currentTime, requested: target })
        try {
          const at = seekTime(target, item.duration)
          if (video.currentTime === at && !video.seeking) settle()
          else video.currentTime = at
        } catch {
          fail(t('此浏览器无法定位视频。', 'This browser cannot seek in the video.'))
        }
      } else {
        settle()
      }
    }
    video.addEventListener('loadeddata', () => {
      loaded = true
      video.playbackRate = speed
      move(wanted, resume)
    }, { signal, once: true })
    video.addEventListener('seeked', settle, { signal })
    video.addEventListener('canplay', settle, { signal })
    video.addEventListener('timeupdate', () => { if (!video.paused) sample() }, { signal })
    video.addEventListener('play', sample, { signal })
    video.addEventListener('pause', sample, { signal })
    video.addEventListener('error', () => fail(t('视频解码失败，请下载后用本地播放器打开。',
      'Video decoding failed. Download and open in a local player.')), { signal })
    if (automatic) {
      const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
      motion.addEventListener('change', () => { if (motion.matches) stop() }, { signal })
    }
    move(to, play)
    void api.media(item, 'video', item.sha256, signal).then(blob => {
      if (signal.aborted) return
      url = URL.createObjectURL(blob)
      video.src = url
      host.append(video)
    }).catch(error => fail(errorText(error)))
  }

  // An explicit Lab seek is consumed once, even if a paused player is hidden
  // and shown again. Ordinary changes to labels or shelf metadata do not seek.
  const consumed = useRef<number>()
  useEffect(() => {
    if (item.kind !== 'video') return
    if (position === undefined) consumed.current = undefined
    if (!visible) return
    if (position !== undefined) {
      if (position !== consumed.current) {
        consumed.current = position
        open(position)
      }
    } else if (auto && typeof IntersectionObserver !== 'undefined' && typeof window.matchMedia === 'function' &&
        canAutoplay(item, auto, visible, window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      open(undefined, true, true)
    }
  }, [visible, position, auto])

  // Native cue changes supplement timeupdate during short cues and long holds.
  // Render the matching chapter as plain text below the picture, not over it.
  useEffect(() => {
    if (!element || !item.chapters.length) return
    const track = document.createElement('track')
    track.kind = 'captions'
    const src = URL.createObjectURL(new Blob([webVTT(item.chapters)], { type: 'text/vtt' }))
    track.src = src
    element.append(track)
    track.track.mode = 'hidden'
    track.oncuechange = () => {
      if (!element.seeking && !element.paused) setView(v => ({ ...v, time: element.currentTime }))
    }
    return () => {
      track.oncuechange = null
      track.remove()
      URL.revokeObjectURL(src)
    }
  }, [element, item.chapters])

  return { surface, element, view, speed, setSpeed, open, cancel: () => current.current?.stop(false) }
}
