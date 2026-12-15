import { useRef, useState } from 'react'
import type { Lesson } from '../../lesson.js'
import { useText, type LessonAPI } from '../api.js'
import { errorText, useRequest } from '../lab/request.js'
import { readingAt } from '../lab/state.js'
import { questionContext } from './policy.js'

export function Question({ api, item, at, playbackTime }: { api: LessonAPI; item: Lesson; at?: number; playbackTime?: number }) {
  const t = useText()
  const [draft, setDraft] = useState<string>()
  const [status, setStatus] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const request = useRequest()
  const [measured, update] = useState<Lesson['readings'][number]>()
  const [busy, wait] = useState(false)
  const [issue, report] = useState('')
  const reading = readingAt(item, at) ?? (measured?.at === at ? measured : undefined)
  async function measure() {
    if (at === undefined) return
    const signal = request.begin()
    wait(true)
    report('')
    try {
      const result = await api.measure(item, at, signal)
      if (!signal.aborted && result.at === at) { update(result); api.refresh() }
    } catch (error) { if (!signal.aborted) report(errorText(error)) }
    finally { if (!signal.aborted) wait(false) }
  }
  function freeze() {
    if (at === undefined) return
    const question = t('请解释这一刻的画面。请按相同条件核对实际帧时刻的 measure(t)，缺少读数时请说明。',
      'Please explain this picture. Check measure(t) at the exact frame time under the same conditions and note any missing readings.')
    setDraft(`${question}\n${questionContext(reading ? { ...item, readings: [reading] } : item, at, playbackTime)}`)
    setStatus('')
  }
  async function copy() {
    const field = input.current!
    const text = field.value
    try {
      await navigator.clipboard.writeText(text)
      if (field === input.current && text === field.value) setStatus(t('已复制，请手动粘贴到对话。', 'Copied. Paste into the chat.'))
    } catch {
      if (field !== input.current || text !== field.value) return
      field.select()
      setStatus(t('剪贴板不可用，请手动复制所选文字。', 'Clipboard unavailable. Copy the selected text manually.'))
    }
  }
  return <>
    {api.canExecute && at !== undefined && !reading && <div className="kd1-player-row">
      <button type="button" disabled={busy} onClick={measure}>{busy ? t('正在测量…','Measuring…') : t('执行同刻测量','Measure this tick')}</button>
      {issue && <span role="alert">{issue}</span>}
    </div>}
    {at !== undefined && <div className="kd1-player-row">
      <button type="button" onClick={freeze}>{draft === undefined ? t('问这一刻', 'Ask about this moment') : t('用此刻重新生成', 'Replace with this moment')}</button>
      <span>{t('实际帧刻度', 'Frame tick')} <b title={String(at)}>{at.toFixed(6)} s</b></span>
      {!reading && <small>{t('无同刻读数，无法据此确定物理时间。', 'No exact reading; physical time unknown.')}</small>}
    </div>}
    {reading && <details className="kd1-reading">
      <summary>{t('同刻读数', 'Exact reading')} · {t('物理时间', 'Physical time')} {reading.physicalTime} s</summary>
      <dl>{Object.entries(reading.values).map(([name, value]) => <div key={name}>
        <dt>{name}</dt><dd>{value.value ?? value.reason} {value.unit}{value.error && ` · ${value.error}`}</dd>
      </div>)}</dl>
      <div>measure({reading.at}) · {reading.method}</div>
      <div>{t('条件', 'Conditions')} · {reading.conditions}</div>
    </details>}
    {draft !== undefined && <div className="kd1-question">
      <label>{t('已固定时刻，编辑后手动发送', 'Moment frozen. Edit, copy and send manually.')}
        <textarea rows={5} value={draft} ref={input} onChange={event => { setDraft(event.currentTarget.value); setStatus('') }} />
      </label>
      <div className="kd1-player-row">
        <button type="button" onClick={copy} disabled={!draft.trim()}>{t('复制追问', 'Copy question')}</button>
        <button type="button" onClick={() => setDraft(undefined)}>{t('关闭', 'Close')}</button>
        <span role="status">{status}</span>
      </div>
    </div>}
  </>
}
