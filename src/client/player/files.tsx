import { useEffect, useRef, useState } from 'react'
import { webVTT } from '../../chapters.js'
import type { Lesson } from '../../lesson.js'
import { type LessonAPI, useText } from '../api.js'
import { errorText, useRequest } from '../lab/request.js'

export function Files({ item, api, loading }: { item: Lesson; api: LessonAPI; loading: boolean }) {
  const t = useText()
  const request = useRequest()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const revoke = useRef<() => void>()
  useEffect(() => () => revoke.current?.(), [])
  const movie = item.kind === 'video'
  const extension = movie ? 'mp4' : 'png'
  async function download(kind: 'original' | 'captions' | 'voice') {
    setError('')
    setPending(true)
    const signal = request.begin()
    try {
      const anchor = document.createElement('a')
      const suffix = kind === 'original' ? `.${extension}` : kind === 'voice' ? '-voice.mp4' : '.vtt'
      anchor.download = `kd1-${item.batchId}${suffix}`
      const blob = kind === 'captions' ? new Blob([webVTT(item.chapters)], { type: 'text/vtt' }) :
        kind === 'voice' ? await api.voice(item, signal) : await api.media(item, item.kind, item.sha256, signal)
      if (signal.aborted) return
      revoke.current?.()
      anchor.href = URL.createObjectURL(blob)
      const release = () => {
        window.clearTimeout(timer)
        URL.revokeObjectURL(anchor.href)
        revoke.current = undefined
      }
      const timer = window.setTimeout(release, 1000)
      revoke.current = release
      anchor.click()
    } catch (err) {
      if (!signal.aborted) setError(errorText(err))
    } finally {
      if (!signal.aborted) setPending(false)
    }
  }
  return <>
    <button type="button" disabled={pending || loading} onClick={() => download('original')}>{t('下载', 'Download')} {extension.toUpperCase()}</button>
    {movie && item.chapters.length > 0 && <>
      <button type="button" disabled={pending} onClick={() => download('captions')}>{t('下载字幕', 'Download captions')} · VTT</button>
      {item.audio === false && <button type="button" disabled={pending || !api.canExecute}
        title={!api.canExecute ? t('执行未获授权', 'Execution not authorized') : undefined}
        onClick={() => download('voice')}>{t('生成并下载本地旁白版', 'Generate & download offline narration')}</button>}
    </>}
    {pending && <button type="button" onClick={() => { request.cancel(); setPending(false) }}>{t('准备中 · 取消', 'Preparing · Cancel')}</button>}
    {error && <span role="alert">{error}</span>}
  </>
}
