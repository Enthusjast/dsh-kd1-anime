import { useEffect, useMemo, useRef, useState } from 'react'
import { reference, sameRef, type Lesson } from '../../lesson.js'
import { useText, type LessonAPI } from '../api.js'
import { errorText, useRequest } from './request.js'
import { claim, verifiedFor } from './state.js'

export async function verify(api: LessonAPI, item: Lesson, signal: AbortSignal, mismatch: string) {
  const checked = item.selection ? item : await api.selected(item, signal)
  signal.throwIfAborted()
  if (!verifiedFor(checked, item)) throw new Error(mismatch)
  return checked
}

interface CourseProps {
  api: LessonAPI
  items: Lesson[]
  current: Lesson
  open: (item: Lesson) => void
}

export function Course({ api, items, current, open }: CourseProps) {
  const t = useText()
  const index = items.findIndex(i => sameRef(i, current) && (!claim(current) || claim(current)?.step === claim(i)?.step))
  const active = items[index]
  const next = items[index + 1]
  const previous = items[index - 1]
  const key = useMemo(() => JSON.stringify(items.map(i => [reference(i), i.sourceHash, claim(i)!.step, claim(i)!.version])), [items])
  if (!items.length) return null
  return <nav className="kd1-lab-stack" aria-label={t('课程', 'Course')}>
    <div className="kd1-lab-line">
      <label className="kd1-lab-pick">{t('课程 · 按步骤编号', 'Course · by step ID')}
        <select value={index} onChange={e => open(items[Number(e.currentTarget.value)]!)}>
          {index < 0 && <option disabled value={-1}>{t('跳到步骤', 'Jump to a step')}</option>}
          {items.map((i, n) => <option key={n} value={n}>{n + 1}. {claim(i)!.step} · v{claim(i)!.version} · {i.sceneClass} · {i.experimentId.slice(-6)} · {i.selection || verifiedFor(current, i) ? t('已核验', 'Verified') : t('待核验', 'Unverified')}</option>)}
        </select>
      </label>
      <button type="button" disabled={!previous} onClick={() => previous && open(previous)}>{t('上一步', 'Previous')}</button>
      <button type="button" disabled={!next} onClick={() => next && open(next)}>{index < 0 ? t('开始', 'Start') : t('跳到下一步', 'Skip to next')}</button>
    </div>
    {active && !verifiedFor(current, active) && <div><button type="button" onClick={() => open(active)}>{t('核验当前步骤', 'Verify current step')}</button></div>}
    <Export key={key} api={api} items={items} />
  </nav>
}

function Export({ api, items }: Pick<CourseProps, 'api' | 'items'>) {
  const t = useText()
  const [include, setInclude] = useState(() => items.map(() => items.length <= 12))
  const [source, setSource] = useState(false)
  const [video, setVideo] = useState(false)
  const [result, setResult] = useState<{ url: string; size: number }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRequest()
  const download = useRef<string>()
  function release() {
    if (download.current) URL.revokeObjectURL(download.current)
    download.current = undefined
  }
  useEffect(() => release, [])
  function clear() {
    request.cancel()
    release()
    setBusy(false)
    setResult(undefined)
    setError('')
  }
  const count = include.filter(Boolean).length
  async function prepare() {
    clear()
    const signal = request.begin()
    setBusy(true)
    let step = ''
    try {
      const group: Lesson[] = []
      for (const [index, item] of items.entries()) {
        if (!include[index]) continue
        step = `${index + 1}. ${claim(item)!.step}: `
        group.push(await verify(api, item, signal, t('已选版本有变化，请刷新。', 'Selection changed. Refresh the course.')))
      }
      step = ''
      const blob = await api.export(group, { video, source }, signal)
      if (signal.aborted) return
      download.current = URL.createObjectURL(blob)
      setResult({ url: download.current, size: blob.size })
    } catch (e) {
      if (!signal.aborted) setError(step + errorText(e))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  return <details onToggle={e => { if (!e.currentTarget.open) clear() }}>
    <summary>{t('导出课程', 'Export course')} · {count}/{items.length}</summary>
    <div className="kd1-lab-stack">
      <small>{t('按课程顺序打包 1–12 步，最多 64 MiB。仅含已选章节，不含草稿。', 'Choose 1–12 steps in course order, up to 64 MiB. Only selected chapters, not drafts.')}</small>
      <div className="kd1-lab-checks">{items.map((item, index) => <label key={index}>
        <input type="checkbox" checked={include[index]} onChange={() => {
          clear()
          setInclude(include.map((v, i) => i === index ? !v : v))
        }} /> {index + 1}. {claim(item)!.step} · v{claim(item)!.version} · {item.sceneClass} · {item.experimentId.slice(-6)}
      </label>)}</div>
      <div className="kd1-lab-line">
        <label><input type="checkbox" checked={video} onChange={e => { clear(); setVideo(e.currentTarget.checked) }} /> {t('包含视频', 'Include videos')}</label>
        <label><input type="checkbox" checked={source} onChange={e => { clear(); setSource(e.currentTarget.checked) }} /> {t('包含源码', 'Include source code')}</label>
      </div>
      <div className="kd1-lab-line">
        {busy ? <button type="button" onClick={clear}>{t('取消打包', 'Cancel export')}</button> :
          <button type="button" disabled={!count || count > 12} onClick={prepare}>{t('核验并预览大小', 'Verify and preview size')}</button>}
        {result && <a href={result.url} download="kd1-course.zip">{t('下载课程', 'Download course')} · {result.size.toLocaleString()} B</a>}
      </div>
      <div role="status">{error || (busy && t('正在核验已选证据…', 'Verifying selected evidence…'))}</div>
    </div>
  </details>
}
