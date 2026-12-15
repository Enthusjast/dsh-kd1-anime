import { useState } from 'react'
import { validateChapters } from '../../chapters.js'
import { sameRef, type Lesson } from '../../lesson.js'
import { useText, type LessonAPI } from '../api.js'
import { errorText, useRequest } from './request.js'

interface ChaptersProps {
  item: Lesson
  api: LessonAPI
  at?: number
  saved: (item: Lesson) => void
  seek: (time: number) => void
}

type Row = { start: string; end: string; text: string }

export function Chapters({ item, api, at, saved, seek }: ChaptersProps) {
  const t = useText()
  const request = useRequest()
  const [draft, setRows] = useState<Row[]>()
  const rows = draft ?? item.chapters.map(({ start, end, text }) => ({ start: String(start), end: String(end), text }))
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  async function save() {
    const signal = request.begin()
    setStatus('')
    try {
      const chapters = validateChapters(rows.map(r => ({ start: parseFloat(r.start), end: parseFloat(r.end), text: r.text })), item.duration)
      setBusy(true)
      const updated = await api.chapters(item, chapters, signal)
      if (signal.aborted) return
      if (!sameRef(updated, item)) throw new Error(t('视频已切换，请刷新。', 'Video changed. Refresh to continue.'))
      saved(updated)
      setRows(undefined)
      setStatus(t('已保存到这个视频的注释。', 'Saved to this video’s annotations.'))
    } catch (error) {
      if (!signal.aborted) setStatus(errorText(error))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  const start = at ?? Number(rows.at(-1)?.end ?? 0)
  return <details>
    <summary>{t('编辑章节和字幕', 'Edit chapters and captions')} · {item.chapters.length}</summary>
    <form className="kd1-lab-stack" aria-label={t('视频注释', 'Video annotations')} onSubmit={e => { e.preventDefault(); void save() }}>
      <small>{t('只修改本片注释，不会更改已选章节。最多 12 段，按秒计，不可重叠。', 'Edits affect this video only, not selected chapters. Up to 12 non-overlapping intervals in seconds.')}</small>
      {rows.map((row, i) => {
        const update = (patch: Partial<typeof row>) => {
          setStatus('')
          setRows(rows.map((r, j) => i === j ? { ...r, ...patch } : r))
        }
        return <fieldset key={i} disabled={busy}>
          <legend>{t('章节', 'Chapter')} {i + 1}</legend>
          <div className="kd1-lab-times">
            <label>{t('开始', 'Start')}<input type="number" step="any" min={0} max={item.duration} required value={row.start} onChange={e => update({ start: e.currentTarget.value })} /></label>
            <label>{t('结束', 'End')}<input type="number" step="any" min={0} max={item.duration} required value={row.end} onChange={e => update({ end: e.currentTarget.value })} /></label>
          </div>
          <label>{t('标题 / 字幕', 'Title / caption')}<textarea required rows={2} maxLength={140} value={row.text} onChange={e => update({ text: e.currentTarget.value })} /></label>
          <div className="kd1-lab-line">
            <button type="button" disabled={!row.start || !(Number(row.start) >= 0 && Number(row.start) < item.duration)} onClick={() => seek(Number(row.start))}>{t('定位', 'Seek')}</button>
            <button type="button" onClick={() => { setStatus(''); setRows(rows.filter(r => r !== row)) }}>{t('移除', 'Remove')}</button>
          </div>
        </fieldset>
      })}
      <div className="kd1-lab-line">
        <button type="button" disabled={busy || rows.length >= 12} onClick={() => {
          setStatus('')
          setRows([...rows, { start: String(start), end: String(Math.min(item.duration, start + 1)), text: '' }])
        }}>{t('添加章节', 'Add chapter')}</button>
        <button type="submit" disabled={busy}>{busy ? t('保存中…', 'Saving…') : t('保存注释', 'Save annotations')}</button>
        <button type="button" disabled={busy} onClick={() => { setStatus(''); setRows(undefined) }}>{t('重置', 'Reset')}</button>
      </div>
      <div role="status">{status}</div>
    </form>
  </details>
}
