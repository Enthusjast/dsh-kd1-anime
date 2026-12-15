import { useCallback, useMemo, useState } from 'react'
import { sameRef, type Lesson } from '../../lesson.js'
import { useText, type LessonAPI } from '../api.js'
import { Player } from '../player/index.js'
import { frameTime } from '../player/policy.js'
import { Chapters } from './chapters.js'
import { Course, verify } from './course.js'
import { Parameters } from './parameters.js'
import { errorText, useRequest } from './request.js'
import { claim, conditions, courseItems, lane, matchesPreview, readingAt, settle, targetTime, verifiedFor, type Draft, type Lane } from './state.js'
import './lab.css'

interface LabProps {
  api: LessonAPI
  items: Lesson[]
  initial?: string
}

interface Side extends Lane {
  at?: number
  show: (item: Lesson) => void
  edit: (draft: Draft) => void
  observe: (time: number) => void
  seekTo: (time: number) => void
  patch: (updated: Lesson) => void
  open: (item: Lesson) => Promise<void>
  preview: (delta: Lesson['parameters'], time: number) => Promise<void>
}

function useLane(api: LessonAPI, initial: Lesson, slot: 'left' | 'right', course: Lesson[]): Side {
  const t = useText()
  const operation = useRequest()
  const [state, set] = useState(() => lane(initial))
  const { observed } = state
  // A newer choice may supersede the course step without replacing a pinned view.
  const current = state.current.selection && !course.some(i => verifiedFor(state.current, i))
    ? { ...state.current, selection: undefined, selectionPending: undefined } : state.current
  const at = current.kind === 'frame' ? current.actualTime : observed === undefined ? undefined : frameTime(observed, current.duration)
  const observe = useCallback((time: number) => {
    set(s => sameRef(s.current, current) ? { ...s, observed: time, seek: undefined } : s)
  }, [current])
  function show(item: Lesson) {
    operation.cancel()
    set(s => {
      const next = lane(item)
      if (sameRef(s.current, item)) next.observed = s.observed
      else if (sameRef(s.baseline, item)) next.seek = s.baselinePosition
      return next
    })
  }
  function edit(draft: Draft) {
    operation.cancel()
    set(s => ({ ...s, draft, request: undefined, error: undefined }))
  }
  async function run(kind: NonNullable<Lane['request']>['kind'], load: (signal: AbortSignal) => Promise<Lesson>) {
    const signal = operation.begin()
    set(s => ({ ...s, request: { kind, signal, observed }, error: undefined }))
    try {
      const item = await load(signal)
      set(s => settle(s, signal, item))
      if (!signal.aborted && kind === 'preview') api.refresh()
    } catch (error) {
      set(s => settle(s, signal, errorText(error)))
    }
  }
  return {
    ...state, current, at, show, edit, observe,
    seekTo: (seek: number) => set(s => ({ ...s, seek })),
    patch: (updated: Lesson) => set(s => {
      const patch = (item: Lesson) => sameRef(item, updated) ? { ...item, chapters: updated.chapters } : item
      return { ...s, current: patch(s.current), baseline: patch(s.baseline) }
    }),
    open: (item: Lesson) => run('selected', signal => verify(api, item, signal, t('已选证据不符，请刷新。', 'Selection mismatch. Refresh to continue.'))),
    preview: (delta: Lesson['parameters'], time: number) => run('preview', async signal => {
      const result = await api.preview(current, delta, time, slot, signal)
      if (!matchesPreview(result, current, delta)) throw new Error(t('预览与请求的快照或参数不符。', 'The preview does not match the requested snapshot or parameters.'))
      return result
    }),
  }
}

function Comparison({ left, right }: { left: Side; right: Side }) {
  const t = useText()
  const rows = conditions(left.current, right.current)
  const a = readingAt(left.current, left.at)
  const b = readingAt(right.current, right.at)
  const jump = (from: Side, to: Side, label: string) => {
    const sameVideo = to.current.kind === 'video' && sameRef(from.current, to.current)
    const at = sameVideo ? from.at : targetTime(from.current, from.at, to.current)
    if (at === undefined || at === to.at || frameTime(at, to.current.duration) !== at) return null
    const action = sameVideo ? `${to === left ? 'A' : 'B'} · ${t('定位到同片刻度', 'Seek to same video tick')}` : label
    return <button type="button" onClick={() => to.seekTo(at)}>{action} · {at} s</button>
  }
  return <div className="kd1-lab-stack kd1-lab-compare">
    {rows.length > 0 && <table>
      <caption>{t('画面生效参数', 'Applied parameters')}</caption>
      <thead><tr><th scope="col">{t('参数', 'Parameter')}</th><th scope="col">A</th><th scope="col">B</th><th scope="col">{t('对照', 'Comparison')}</th></tr></thead>
      <tbody>{rows.map(({ name, a, b, fixed }) => <tr key={name}>
        <th scope="row">{name}</th>
        <td>{left.current.parameters[name] ?? '—'} {a}</td>
        <td>{right.current.parameters[name] ?? '—'} {b}</td>
        <td>{fixed === undefined ? t('不可比', 'N/A') : fixed ? t('固定', 'Fixed') : t('变化', 'Changed')}</td>
      </tr>)}</tbody>
    </table>}
    {left.current.sourceHash !== right.current.sourceHash && <strong>{t('源码不同，不同步时钟。', 'Different sources; clocks are not linked.')}</strong>}
    <small>{t('静帧或上次暂停的场景时刻', 'Still or last paused scene time')} · A {left.at ?? '—'} s / B {right.at ?? '—'} s</small>
    <div>{t('物理时间读数', 'Measured physical time')} · A {a?.physicalTime ?? '—'} s / B {b?.physicalTime ?? '—'} s</div>
    {a && <small>A · {a.method} · {a.conditions}</small>}
    {b && <small>B · {b.method} · {b.conditions}</small>}
    <small>{t('只按精确读数定位；相同的播放秒数不代表相同物理时间。', 'Only exact readings can be linked. Equal playback times do not establish equal physical times.')}</small>
    <div className="kd1-lab-line">
      {jump(left, right, t('将 B 定位到 A 的物理时刻', 'Seek B to A’s physical time'))}
      {jump(right, left, t('将 A 定位到 B 的物理时刻', 'Seek A to B’s physical time'))}
    </div>
  </div>
}

function Snapshot({ item, api }: { item: Lesson; api: LessonAPI }) {
  const t = useText()
  const request = useRequest()
  const [status, setStatus] = useState('')
  async function check() {
    const signal = request.begin()
    setStatus(t('正在比对…', 'Comparing…'))
    try {
      const { changed } = await api.source(item, signal)
      if (!signal.aborted) setStatus(changed ? t('工作副本与快照不同', 'Working copy differs') : t('工作副本与快照相同', 'Working copy matches'))
    } catch (error) {
      if (!signal.aborted) setStatus(errorText(error))
    }
  }
  return <details>
    <summary>{t('快照来源', 'Snapshot')} · r{item.revision} · {item.sourceHash.slice(0, 10)}</summary>
    <div className="kd1-lab-stack">
      <code>{item.experimentId} / r{item.revision} / {item.instanceId || '—'} / {item.inspectionId} / {item.batchId}</code>
      <div><button type="button" onClick={check}>{t('比对工作副本', 'Compare working copy')}</button></div>
      <div role="status">{status}</div>
    </div>
  </details>
}

interface PanelProps {
  api: LessonAPI
  side: Side
  label: string
  history: Lesson[]
  selected: Lesson[]
  saved: (item: Lesson) => void
}

function Panel({ api, side, label, history, selected, saved }: PanelProps) {
  const t = useText()
  const { current: item, baseline, at, error, request } = side
  const known = history.some(i => sameRef(i, item))
  const otherChapters = !item.chapters.length && history.some(i => i.chapters.length && !sameRef(i, item))
  return <section className="kd1-lab-stack kd1-lab-panel">
    <h3>{label} · {item.sceneClass}</h3>
    <label className="kd1-lab-pick">{t('历史版本', 'History')}
      <select value={item.batchId} onChange={e => side.show(history.find(i => i.batchId === e.currentTarget.value)!)}>
        {!known && <option value={item.batchId}>{t('当前预览', 'Current preview')} · {item.batchId.slice(0, 8)}</option>}
        {history.map((i, index) => <option key={i.batchId} value={i.batchId}>
          {index === 0 ? t('最新 · ', 'Latest · ') : ''}r{i.revision} · {i.kind === 'video' ? t('视频', 'Video') : `${i.actualTime ?? '—'} s`} · {i.batchId.slice(0, 8)}
          {i.selection ? ` · ${t('已选', 'Selected')} ${i.selection.step}` : i.selectionPending ? ` · ${t('待核验', 'Unverified')} ${i.selectionPending.step}` : ''}
        </option>)}
      </select>
    </label>
    {item.selection && <div><strong>{item.selection.step} · v{item.selection.version} · {t('已选', 'Selected')}</strong> {item.selection.question}</div>}
    {!item.selection && item.selectionPending && <small>{item.selectionPending.step} · v{item.selectionPending.version} · {t('选择待核验', 'Selection unverified')}</small>}
    <Player key={'media:' + item.batchId} item={item} api={api} compact onTime={side.observe} position={side.seek} />
    {!!Object.keys(item.parameters).length && <div className="kd1-lab-values">
      <strong>{t('当前生效', 'Applied')}</strong>
      {Object.entries(item.parameters).map(([name, value]) => <span key={name}>{name} = {value} {item.controls.find(c => c.name === name)?.unit}</span>)}
    </div>}
    {item.selection && <small>{item.selection.observation} · {item.selection.limitations}</small>}
    <div role="status">{error ? `${t('未切换画面：', 'View unchanged: ')}${error}` : request && (request.kind === 'preview' ? t('正在生成静帧…', 'Generating still…') : t('正在核验已选版本…', 'Verifying selection…'))}</div>
    <div className="kd1-lab-line">
      {request && <button type="button" onClick={() => side.edit({})}>{t('取消', 'Cancel')}</button>}
      <button type="button" onClick={() => side.show(baseline)}>{t('恢复基准', 'Restore baseline')}</button>
      {selected.length === 1 && <button type="button" onClick={() => side.open(selected[0]!)}>{t('恢复上次已选', 'Restore selection')} · {claim(selected[0]!)!.step}</button>}
      {selected.length > 1 && <label className="kd1-lab-pick">{t('恢复上次已选', 'Restore selection')}
        <select value="" onChange={e => side.open(selected[Number(e.currentTarget.value)]!)}>
          <option disabled value="">{t('选择步骤', 'Choose step')}</option>
          {selected.map((i, n) => <option key={n} value={n}>{claim(i)!.step} · v{claim(i)!.version}</option>)}
        </select>
      </label>}
    </div>
    <Parameters key={'controls:' + item.batchId} item={item} draft={side.draft} edit={side.edit} busy={!!request} canExecute={api.canExecute}
      at={item.kind === 'video' ? at ?? 0 : at} preview={side.preview} />
    {item.kind === 'video' && otherChapters && <small>{t('其他版本的章节需重新复核，未沿用时间。', 'Other versions’ chapters require review. Times were not copied.')}</small>}
    {item.kind === 'video' && api.canWrite && <Chapters key={'chapters:' + item.batchId} api={api} item={item} at={at} saved={saved} seek={side.seekTo} />}
    <Snapshot key={'source:' + item.batchId} item={item} api={api} />
  </section>
}

function Bench({ api, items, initial }: Omit<LabProps, 'initial'> & { initial: Lesson }) {
  const t = useText()
  const course = useMemo(() => courseItems(items), [items])
  const left = useLane(api, initial, 'left', course)
  const right = useLane(api, initial, 'right', course)
  const [compare, setCompare] = useState(false)
  const experiment = left.current.experimentId
  const comparing = compare && right.current.experimentId === experiment
  const experiments = useMemo(() => {
    const groups = new Map<string, Lesson[]>()
    for (const item of items) {
      const group = groups.get(item.experimentId)
      if (group) group.push(item)
      else groups.set(item.experimentId, [item])
    }
    return groups
  }, [items])
  const history = experiments.get(experiment)
  const selected = course.filter(item => item.experimentId === experiment)
  function saved(item: Lesson) {
    left.patch(item)
    right.patch(item)
    api.refresh()
  }
  return <div className="kd1-lab-stack">
    <div className="kd1-lab-line">
      <label className="kd1-lab-pick">{t('本会话实验', 'Session experiment')}
        <select value={history ? experiment : ''} onChange={e => {
          const first = experiments.get(e.currentTarget.value)![0]!
          left.show(first)
          right.show(first)
          setCompare(false)
        }}>
          {!history && <option value="" disabled>{t('实验不可用', 'Unavailable experiment')}</option>}
          {[...experiments].map(([id, list]) => <option key={id} value={id}>{list[0]!.sceneClass} · {id.slice(-8)} ({list.length})</option>)}
        </select>
      </label>
      <button type="button" aria-pressed={comparing} onClick={() => {
        right.show(left.current)
        setCompare(!comparing)
      }}>{t('对照 A / B', 'Compare A / B')}</button>
      <button type="button" onClick={() => api.refresh()}>{t('刷新', 'Refresh')}</button>
    </div>
    <Course api={api} items={course} current={left.current} open={item => {
      if (item.experimentId !== experiment) {
        right.edit({})
        setCompare(false)
      }
      void left.open(item)
    }} />
    {history && <>
      {comparing && <Comparison left={left} right={right} />}
      <div className="kd1-lab-panels">
        <Panel label="A" api={api} side={left} history={history} selected={selected} saved={saved} />
        {comparing && <Panel label="B" api={api} side={right} history={history} selected={selected} saved={saved} />}
      </div>
    </>}
  </div>
}

export function Lab({ api, items, initial }: LabProps) {
  const t = useText()
  const ordered = useMemo(() => [...items].sort((a, b) => b.createdAt - a.createdAt), [items])
  const first = initial ? ordered.find(i => i.batchId === initial) : ordered[0]
  return <div className="kd1 kd1-lab">
    <h2>{t('学习实验室', 'Learning lab')}</h2>
    {first ? <Bench key={`${api.sessionId}:${initial ?? ''}`} api={api} items={ordered} initial={first} /> :
      <div role="status">{initial ? t('指定版本不可用。', 'Requested version unavailable.') : t('本会话尚无可用结果。', 'No results in this session.')}
        <button type="button" onClick={() => api.refresh()}>{t('刷新', 'Refresh')}</button>
      </div>}
  </div>
}
