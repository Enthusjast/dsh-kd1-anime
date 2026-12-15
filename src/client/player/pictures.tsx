import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Lesson } from '../../lesson.js'
import { useText, type LessonAPI } from '../api.js'
import { errorText } from '../lab/request.js'

export function useVisible(element: RefObject<Element>) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    let intersecting = typeof IntersectionObserver === 'undefined'
    const update = () => setVisible(intersecting && !document.hidden)
    const observer = intersecting ? undefined : new IntersectionObserver(entries => {
      intersecting = entries.some(entry => entry.isIntersecting)
      update()
    })
    observer?.observe(element.current!)
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [element])
  return visible
}

// Private to one mounted result. A review image can be both the poster and a
// thumbnail; the last visible consumer releases the shared request and URL.
export type Pictures = Map<string, {
  users: number
  request: AbortController
  ready: Promise<string>
  url?: string
}>

export function Picture({ item, api, pictures, kind, hash, alt, onReady }: {
  item: Lesson; api: LessonAPI; pictures: Pictures; kind: 'poster' | 'frame'; hash: string
  alt: string; onReady?: (url: string | null | undefined) => void
}) {
  const t = useText()
  const ref = useRef<HTMLSpanElement>(null)
  const visible = useVisible(ref)
  const [url, setUrl] = useState<string>()
  const [error, setError] = useState<string>()
  const key = `${kind}:${hash}`
  useEffect(() => {
    if (!visible) return
    let entry = pictures.get(key)
    if (!entry) {
      const request = new AbortController()
      const ready = api.media(item, kind, hash, request.signal).then(blob => {
        request.signal.throwIfAborted()
        return entry!.url = URL.createObjectURL(blob)
      })
      entry = { users: 0, request, ready }
      pictures.set(key, entry)
    }
    let mounted = true
    entry.users++
    setError(undefined)
    entry.ready.then(value => { if (mounted) setUrl(value) }, err => {
      if (mounted) {
        setError(errorText(err))
        onReady?.(null)
      }
    })
    return () => {
      mounted = false
      setUrl(undefined)
      onReady?.(undefined)
      if (!--entry.users) {
        pictures.delete(key)
        entry.request.abort()
        if (entry.url) URL.revokeObjectURL(entry.url)
      }
    }
    // Player is keyed by authority and immutable result, not the shelf object.
  }, [visible, pictures, key])
  return <span className="kd1-picture" ref={ref}>
    {error ? <span title={error}>{t('图片不可用', 'Image unavailable')}{onReady && ` · ${error}`}</span>
      : url ? <img src={url} alt={alt} width={1280} height={720} decoding="async"
        onLoad={() => onReady?.(url)} onError={() => {
          setError(t('无法解码 PNG', 'Cannot decode PNG'))
          onReady?.(null)
        }} />
        : <span>{t('载入图片…', 'Loading image…')}</span>}
  </span>
}
