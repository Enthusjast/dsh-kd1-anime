import { useId, useState } from 'react'
import { reference, type Lesson } from '../../lesson.js'
import { useText } from '../api.js'
import { adjustable, changes, type Draft } from './state.js'

interface ParametersProps {
  item: Lesson
  draft: Draft
  at?: number
  canExecute: boolean
  busy: boolean
  edit: (draft: Draft) => void
  preview: (values: Lesson['parameters'], at: number) => void
}

export function Parameters({ item, draft, at, canExecute, busy, edit, preview }: ParametersProps) {
  const t = useText()
  const id = useId()
  const [direct, setDirect] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [invalid, setInvalid] = useState(false)
  if (!adjustable(item)) return null
  const delta = changes(item, draft)
  const changed = !delta || Object.keys(delta).length > 0
  const execute = canExecute && direct
  function change(name: string, value: string) {
    setInvalid(false)
    setPrompt('')
    edit({ ...draft, [name]: value })
  }
  return <form className="kd1-lab-stack" aria-label={t('参数实验', 'Parameter experiment')} onSubmit={event => {
    event.preventDefault()
    if (!delta) return setInvalid(true)
    if (!changed || at === undefined) return
    if (execute) return preview(delta, at)
    setPrompt(`${t('请核对这个快照，仅改下列参数，保持其他参数不变，按场景时间预览静帧，不要覆盖已选步骤。', 'Check this snapshot, change only these parameters, and preview a still at the scene time without replacing the selected step.')}\n${JSON.stringify({ ...reference(item), at, parameters: delta })}`)
  }}>
    {item.controls.map(({ name, minimum, maximum, step, unit, label, default: initial }) => {
      const value = Object.hasOwn(draft, name) ? draft[name]! : String(item.parameters[name])
      const range = value && Number.isFinite(Number(value)) && Number(value) >= minimum && Number(value) <= maximum ? value : item.parameters[name]!
      const field = `${id}-${name}`
      return <div key={name} className="kd1-lab-field">
        <label id={`${field}-label`} htmlFor={field}>{label} · {unit}</label>
        <small id={`${field}-help`}>{minimum} – {maximum} · {t('步长', 'Step')} {step} · {t('默认', 'Default')} {initial}</small>
        <div className="kd1-lab-number">
          <input type="range" min={minimum} max={maximum} step={step} value={range} aria-valuetext={`${range} ${unit}`}
            aria-labelledby={`${field}-label`} aria-describedby={`${field}-help`} onChange={e => change(name, e.currentTarget.value)} />
          <input id={field} name={name} type="number" inputMode="decimal" required min={minimum} max={maximum} step={step}
            value={value} aria-describedby={`${field}-help`} onChange={e => change(name, e.currentTarget.value)} />
        </div>
      </div>
    })}
    {invalid && <div role="alert">{t('请输入范围内的有效步进值。', 'Enter values on the indicated grids.')}</div>}
    {canExecute && <label><input type="checkbox" checked={direct} disabled={busy}
      onChange={e => { setDirect(e.currentTarget.checked); setPrompt('') }} /> {t('直接预览（执行该快照的 Python）', 'Direct preview (run Python from this snapshot)')}</label>}
    <small>{at === undefined ? t('没有可用的场景时刻。', 'No scene time available.') :
      `${t('静帧请求', 'Still request')} · ${at} s · ${execute ? t('应用后执行', 'Runs on Apply') : t('只生成文字，不执行', 'Draft only, no execution')}`}</small>
    <div className="kd1-lab-line">
      <button type="submit" disabled={!changed || at === undefined || busy}>{execute ? t('应用并预览', 'Apply and preview') : t('生成改参请求', 'Draft change request')}</button>
      {changed && !busy && <button type="button" onClick={() => { setPrompt(''); setInvalid(false); edit({}) }}>{t('撤销修改', 'Discard edits')}</button>}
      {changed && <strong>{t('待应用', 'Pending')}</strong>}
    </div>
    {changed && prompt && <label>{t('可编辑，复制后自行发送', 'Edit, then copy and send manually')}
      <textarea rows={5} value={prompt} onChange={e => setPrompt(e.currentTarget.value)} onFocus={e => e.currentTarget.select()} />
    </label>}
  </form>
}
