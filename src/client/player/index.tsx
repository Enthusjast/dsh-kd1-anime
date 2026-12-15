import { useEffect, useMemo, useRef, useState } from 'react'
import { reference } from '../../lesson.js'
import { useText } from '../api.js'
import { Files } from './files.js'
import { type PlayerProps, useMovie } from './movie.js'
import { type Pictures, Picture, useVisible } from './pictures.js'
import { frameTime } from './policy.js'
import { Question } from './question.js'
import './player.css'

export function Player(props: PlayerProps) {
  const key = JSON.stringify([props.api.sessionId, reference(props.item)])
  return <Result key={key} {...props} />
}

function Result(props: PlayerProps) {
  const { api, item, compact } = props
  const t = useText()
  const root = useRef<HTMLDivElement>(null)
  const visible = useVisible(root)
  const { surface, element, view, speed, setSpeed, open, cancel } = useMovie(props, visible)
  const [pictures] = useState<Pictures>(() => new Map())
  const [picture, setPicture] = useState<{ hash: string; url: string | null }>()
  const chapterKey = useMemo(() => JSON.stringify(item.chapters), [item.chapters])
  const [captions, setCaptions] = useState(true)
  const [fullscreen, setFullscreen] = useState(false)
  const [fullError, setFullError] = useState(false)
  const video = item.kind === 'video'
  const { status, time, requested, error } = view
  const paused = status === 'paused' || status === 'held'
  const playing = status === 'playing'
  const busy = status === 'loading' || status === 'seeking'
  const trackTime = busy && requested !== undefined ? requested : time
  const fallback = error && status === 'poster' && requested !== undefined
    ? item.frames.find(frame => frame.actualTime === requested) : undefined
  const still = fallback ?? (item.selection && { sha256: item.selection.reviewedSha256, actualTime: item.selection.reviewedAt })
  const hash = video ? still?.sha256 ?? item.poster : item.sha256
  const ready = picture && picture.hash === hash ? picture.url : undefined
  const pictureTime = video ? still?.actualTime : item.actualTime
  const active = playing || paused
  const at = active ? frameTime(time, item.duration) : !busy && ready ? pictureTime : undefined
  const cue = active && captions ? item.chapters.find(c =>
    Math.round(c.start * 1000) <= time * 1000 && time * 1000 < Math.round(c.end * 1000)) : undefined
  const posterLabel = (!video || fallback ? t('静帧', 'Still frame') : still ? t('复核帧', 'Review frame') : t('验片海报', 'Video poster')) +
    (pictureTime === undefined ? '' : ` · ${pictureTime.toFixed(3)} s`)

  useEffect(() => {
    const panel = root.current!
    const update = () => setFullscreen(document.fullscreenElement === panel)
    panel.addEventListener('fullscreenchange', update)
    return () => panel.removeEventListener('fullscreenchange', update)
  }, [])
  async function toggleFullscreen() {
    setFullError(false)
    try {
      if (fullscreen) await document.exitFullscreen()
      else await root.current!.requestFullscreen()
    } catch {
      setFullError(true)
    }
  }

  return <div ref={root} className={`kd1-player${compact ? ' kd1-player-compact' : ''}`}>
    <div className="kd1-screen">
      <div className="kd1-backdrop" aria-hidden={active}>
        {hash ? <Picture key={hash} item={item} api={api} pictures={pictures} hash={hash}
          kind={video && !still ? 'poster' : 'frame'} alt={`${item.sceneClass} · ${posterLabel}`}
          onReady={url => setPicture(url === undefined ? undefined : { hash, url })} />
          : <span>{t('没有海报，请手动播放。', 'No poster. Press Play to view.')}</span>}
      </div>
      <div ref={surface} className="kd1-surface" />
    </div>
    {captions && video && item.chapters.length > 0 && active &&
      <div className="kd1-subtitle" aria-label={t('字幕', 'Captions')}>{cue?.text}</div>}
    {video && <div className="kd1-player-row kd1-scrub">
      <input type="range" aria-label={t('视频进度', 'Video position')} min={0} max={item.duration} step="any"
        value={trackTime} aria-valuetext={`${trackTime.toFixed(3)} s`} onChange={event => open(event.currentTarget.valueAsNumber)} />
      <span>{active || busy ? trackTime.toFixed(3) : '—'} / {item.duration.toFixed(3)} s</span>
    </div>}
    <div className="kd1-player-row">
      {video && <>
        {busy ? <button type="button" onClick={cancel}>{t('取消', 'Cancel')}</button> :
          <button type="button" className="kd1-play" onClick={() => {
            if (playing) element?.pause()
            else open(status === 'held' ? time : undefined, true)
          }}>{playing ? t('暂停', 'Pause') : t('播放', 'Play')}</button>}
        <button type="button" disabled={busy} onClick={() => open(0, true)}>{t('从头重播', 'Replay')}</button>
        <select value={speed} disabled={busy} aria-label={t('播放速度', 'Playback speed')}
          onChange={event => setSpeed(Number(event.currentTarget.value))}>
          {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
        {item.chapters.length > 0 && <button type="button" aria-pressed={captions} onClick={() => setCaptions(!captions)}>
          {captions ? t('关闭字幕', 'Hide captions') : t('显示字幕', 'Show captions')}
        </button>}
      </>}
      <button type="button" onClick={toggleFullscreen}>{fullscreen ? t('退出全屏', 'Exit fullscreen') : t('全屏', 'Fullscreen')}</button>
      {visible && <Files key={chapterKey} api={api} item={item} loading={busy || (!video && ready === undefined)} />}
    </div>
    {fullError && <span role="alert">{t('当前窗口不支持全屏。', 'Fullscreen unavailable in this window.')}</span>}
    {busy && <span role="status">{status === 'loading' ? t('正在读取并核验视频…', 'Loading and verifying video…') : t('正在定位…', 'Seeking…')}
      {requested !== undefined && ` ${requested.toFixed(6)} s`}</span>}
    {error && <div role="alert" className="kd1-player-row">{error}
      {status === 'poster' && requested !== undefined && <>
        {t('未完成定位。', 'Seek not completed.')}
        <button type="button" onClick={() => open(requested)}>{t('重试定位', 'Retry seek')} · {requested.toFixed(3)} s</button>
      </>}
    </div>}
    {status === 'poster' && ready && video && <small>{posterLabel}</small>}
    {playing && <small>{t('暂停后可查看同刻读数并追问。', 'Pause to check readings or ask about this moment.')}</small>}
    {paused && <div className="kd1-player-row kd1-location">
      <span>{status === 'held' ? t('暂停截屏', 'Paused snapshot') : t('实际播放位置', 'Actual position')} · {time.toFixed(6)} s</span>
      {requested !== undefined && <span>{t('定位偏差', 'Seek difference')} {((time - requested) * 1000).toFixed(3)} ms</span>}
    </div>}
    <Question api={api} item={item} at={playing ? undefined : at} playbackTime={paused ? time : undefined} />
    {video && <Timeline item={item} api={api} pictures={pictures} at={at} seek={open} />}
  </div>
}

function Timeline({ item, api, pictures, at, seek }: Pick<PlayerProps, 'item' | 'api'> & {
  pictures: Pictures; at?: number; seek: (at: number) => void
}) {
  const t = useText()
  const frames = useMemo(() => item.frames.toSorted((a, b) => a.actualTime - b.actualTime), [item.frames])
  return <>
    {frames.length > 0 && <div className="kd1-strip" role="group" aria-label={t('关键帧', 'Keyframes')}>
      {frames.map(frame => {
        const { actualTime, sha256 } = frame
        const label = item.chapters.find(c => c.start <= actualTime && actualTime < c.end)?.text ??
          (item.selection?.reviewedAt === actualTime ? item.selection.step : undefined)
        return <button type="button" key={frame.batchId} aria-current={actualTime === at ? 'time' : undefined}
          onClick={() => seek(actualTime)} title={label}>
          <Picture item={item} api={api} pictures={pictures} kind="frame" hash={sha256} alt="" />
          <span>{actualTime.toFixed(3)} s</span>
          {label && <span className="kd1-frame-label">{label}</span>}
        </button>
      })}
    </div>}
    {item.chapters.length > 0 && <details>
      <summary>{t('章节和字幕', 'Chapters and captions')} · {item.chapters.length}</summary>
      <div className="kd1-cues">{item.chapters.map(c => <button type="button" key={c.start} onClick={() => seek(c.start)}>
        <span>{c.start.toFixed(3)} s</span><span>{c.text}</span>
      </button>)}</div>
    </details>}
  </>
}
