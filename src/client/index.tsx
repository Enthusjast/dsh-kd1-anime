import { Component, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Lesson } from '../lesson.js'
import { verifiedFor } from './lab/state.js'
import { clearSessions, Language, request, useShelf, useText, type LessonAPI } from './api.js'
import { Player } from './player/index.js'
import { Lab } from './lab/index.js'
import { turnResults, type ResultRow } from './conversation.js'
import './base.css'

export const name = 'dsh-kd1-anime'
export const inject = ['slots', 'locale']
const kind = 'kd1-lessons'
interface Host {
  effect(callback: () => () => void): void
  on(event: 'connection/reset', listener: () => void): void
  inject(services: string[], callback: (scope: Host) => void): void
  locale: { getSnapshot(): {active: string}; subscribe(callback: () => void): () => void }
  slots: { inject(key: string, mount: () => () => void): () => void
    register<T>(options: {name: string; key?: string; id?: string}, component: (p: T) => ReactNode): () => void }
  uiConversation: { events: {register(definition: typeof turnResults): () => void} }
  sidebarRightTabs: { register(type: object): () => void }
  sidebarRight: { openTab(type: string): void }
}
interface Props {
  sessionId: string; callId: string; inspect?: () => void; phase: string
  block: { time: number; seq: number; isError?: boolean; content?: {type: string; text?: string}[];
    meta?: { jobId?: string; action?: string; batchId?: string }; call?: {argsRaw: string} }
}

class Boundary extends Component<{children: ReactNode; inspect?: () => void}, {failed: boolean}> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return <div role="alert">KD1 · 无法显示，请打开原始文件。 {this.props.inspect && <button onClick={this.props.inspect}>工具详情 / Details</button>}</div>
  }
}

function Source({ item, api }: {item: Lesson; api: LessonAPI}) {
  const t = useText()
  const [open, toggle] = useState(false)
  const [source, set] = useState<Awaited<ReturnType<LessonAPI['source']>>>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    const control = new AbortController()
    void api.source(item, control.signal).then(set, e => { if (!control.signal.aborted) setError(e.message) })
    return () => control.abort()
  }, [open, item, api])
  return <details onToggle={e => toggle(e.currentTarget.open)}>
    <summary>{t('来源与检查', 'Source & checks')} · {item.layout}</summary>
    {open && <><div>{t('检查批次', 'Inspection')} · {item.inspectionId}</div>
      <div>SHA-256 · {item.sha256}</div>
      {item.diagnostics.map((warning,i) => <div key={i}>{warning}</div>)}
      {error && <div role="alert">{error}</div>}
      {source && <><div>{t('工作副本', 'Working file')} · {source.path} · {source.changed ? t('已改变或不可读', 'Changed or unavailable') : t('与快照一致', 'Matches snapshot')}</div>
        <pre aria-label={t('只读源码快照', 'Read-only source snapshot')}>{source.code}</pre></>}
    </>}
  </details>
}

function Card({ item, api, auto }: {item: Lesson; api: LessonAPI; auto: boolean}) {
  const t = useText()
  const [confirmed, set] = useState<Lesson>()
  const [error, setError] = useState('')
  const [checking, check] = useState(false)
  useEffect(() => {
    if (!item.selectionPending || !checking) return
    const control = new AbortController()
    void api.selected(item, control.signal).then(value => {
      if (!control.signal.aborted) { set(value); setError('') }
    }, e => {
      if (!control.signal.aborted) { set(undefined); setError(e.message) }
    }).finally(() => { if (!control.signal.aborted) check(false) })
    return () => control.abort()
  }, [api, checking, item])
  const current = confirmed && verifiedFor(confirmed, item) ? confirmed : item
  const choice = current.selection
  return <article data-kd1-result={item.batchId} className="kd1-card">
    <header><strong>{choice?.question || item.sceneClass}</strong><span>R{item.revision} · {choice ? `${choice.step} · v${choice.version}` : t('可预览', 'Preview')}</span></header>
    {item.warning && <p role="alert">{item.warning}</p>}
    <Player item={current} api={api} auto={auto} />
    {choice && <p>{choice.observation} <small>{choice.reviewedAt} s · {choice.limitations}</small></p>}
    {(choice?.explanation || choice?.reasoning) && <details>
      <summary>{t('为什么', 'Why')}</summary>
      {choice.explanation && <p>{choice.explanation}</p>}
      {choice.reasoning && <p>{choice.reasoning}</p>}
    </details>}
    <footer>
      {Object.entries(item.parameters).map(([k,v]) => {const info = item.controls.find(c => c.name === k);return <span key={k}>{info?.label ?? k} {v} {info?.unit}</span>})}
      {api.openLab && <button type="button" onClick={() => api.openLab!(item)}>{t('打开实验室', 'Open lab')}</button>}
      {item.selectionPending && <button type="button" disabled={checking} onClick={() => check(true)}>{checking ? t('正在核验…', 'Checking…') :
        choice ? t('重新核验', 'Verify again') : t('核验选择', 'Verify selection')}</button>}
    </footer>
    {error && <div role="alert">{error}</div>}
    <Source item={item} api={api} />
    <details><summary>{t('本地文件', 'Local file')}</summary><code>{`kd1-experiments/${item.experimentId}/${item.revision}/results/${item.batchId}/${item.kind === 'video' ? 'video.mp4' : 'frame.png'}`}</code></details>
  </article>
}

function Tool({block, callId, phase, inspect}: Props) {
  const t = useText()
  const message = block.content?.find(c => c.type === 'text')?.text ?? ''
  const action = block.meta?.action || (block.meta?.jobId ? 'render' : 'kd1_scene')
  return <div className="kd1" data-kd1-call={callId}>
    <details className="kd1-receipt">
      <summary>{action} · {block.isError ? t('失败或中断', 'Failed or interrupted') : phase !== 'result' ? t('进行中', 'In progress') : t('工具回执', 'Tool receipt')}</summary>
      {message && <pre>{message}</pre>}
      {inspect && <button type="button" onClick={inspect}>{t('查看轨迹', 'Open trajectory')}</button>}
    </details>
  </div>
}

interface DeliveryProps {
  sessionId: string
  openFile: (path: string) => void
  node: { anchorSeq: number; data: { rows: ResultRow[]; refreshSeq: number } }
}
function Result({item, shelf, api, auto}: {item: Lesson; shelf: Lesson[]; api: LessonAPI; auto: boolean}) {
  const t = useText()
  const [expanded, expand] = useState<boolean>()
  const newer = !item.selectionPending && shelf.some(i => i.experimentId === item.experimentId && i.kind === item.kind &&
    i.revision > item.revision && JSON.stringify(i.parameters) === JSON.stringify(item.parameters))
  // Never replace a visible or manually opened result when a late render arrives.
  const [initiallyOpen] = useState(!newer)
  const show = expanded ?? (initiallyOpen || !newer)
  return <>
    {newer && <button type="button" aria-expanded={show} onClick={() => expand(!show)}>{item.sceneClass} · R{item.revision} · {t('已有更新', 'Newer version available')}</button>}
    {show && <Card item={item} api={api} auto={auto} />}
  </>
}

const mounted = Date.now()
function Delivery({sessionId, node, openFile, lab}: DeliveryProps & { lab?: () => void }) {
  const t = useText()
  const { rows, refreshSeq } = node.data
  const { shelf, view, error, nonce } = useShelf(sessionId, refreshSeq)
  const api = useMemo(() => shelf && view.api(shelf, lab && (item => { view.open(item); lab() })), [shelf, view, lab])
  const primary = rows.find(row => row.video)
  if (!shelf || !api) return <div className="kd1" role="status">{error || t('正在读取作品…','Loading results…')}
    {error && <button type="button" onClick={view.refresh}>{t('重新读取','Reload')}</button>}</div>
  const rendered = new Set<string>()
  return <div className="kd1" data-kd1-turn={node.anchorSeq}>
    {error && <div role="alert">{error} <button type="button" onClick={view.refresh}>{t('重试', 'Retry')}</button></div>}
    {rows.map(row => {
      const {callId} = row
      const batch = shelf.callBatches[callId]
      const item = batch && (row.jobId || row.batchId === batch) ? shelf.items.find(i => i.batchId === batch) : undefined
      const state = shelf.jobs[callId]
      if (row.note) return <button key={callId} type="button" onClick={() => openFile(row.note!)}>{t('打开学习笔记','Open notes')}</button>
      if (item) {
        if (rendered.has(item.batchId)) return null
        rendered.add(item.batchId)
        return <Result key={`${nonce}:${item.batchId}`} item={item} api={api} shelf={shelf.items}
          auto={primary === row && !row.cached && row.time >= mounted && item.createdAt >= (row.jobId ? row.time : mounted)} />
      }
      const failure = shelf.unavailable[callId]
      if (!failure && !row.jobId) return null
      return <div key={callId} role="status">{failure || (state === 'killed' ? t('已取消', 'Cancelled') : state === 'failed' ? t('渲染失败', 'Render failed') :
        t('等待对应成片，可由主讲查询 job_output。', 'Waiting for this job. Check job_output.'))}
        <button type="button" onClick={view.refresh}>{t('刷新', 'Refresh')}</button></div>
    })}
  </div>
}

function Sidebar({sessionId}: {sessionId: string}) {
  const { view, shelf, initial, nonce, error } = useShelf(sessionId)
  const t = useText()
  const api = useMemo(() => shelf && view.api(shelf), [view, shelf])
  return <div className="kd1 kd1-pane">
    {error && <button type="button" onClick={view.refresh}>{t('刷新', 'Refresh')}</button>}
    {error && <div role="alert">{error}</div>}
    {shelf && api && <Lab key={`${sessionId}:${nonce}`} initial={initial} api={api} items={shelf.items} />}
  </div>
}

interface Status { platform: string; enabled: boolean; supported: boolean; version: string; node: string; checks: Record<string,boolean> }
function Settings() {
  const t = useText()
  const [facts, set] = useState<Status>()
  const [active, run] = useState(0)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    const control = new AbortController()
    wait(true)
    request<Status>({op: active ? 'doctor' : 'status'}, control.signal).then(value => {set(value);fail('')}, e => {
      if (!control.signal.aborted) fail(e.message)
    }).finally(() => { if (!control.signal.aborted) wait(false) })
    return () => control.abort()
  }, [active])
  return <section className="kd1 kd1-card"><header><strong>KD1 · {t('运行环境', 'Runtime')}</strong><span>{facts?.platform} · Node {facts?.node}</span></header>
    {error && <div role="alert">{error}</div>}
    {facts && <>
      <p>{!facts.supported ? t('平台不支持本地执行','Unsupported platform') : facts.enabled ? t('已授权本地隔离执行','Local isolation authorized') : t('未获授权，仍可回放','Playback only · no execution grant')}</p>
      {Object.entries({install:'Python · ManimGX',isolation:t('隔离','Isolation'),png:t('中文、公式与静帧','Fonts and PNG'),mp4:t('短片编码与解码','Video'),voice:t('本地旁白','Offline voice')}).map(([k,v]) =>
        <div className="kd1-check" key={k}><span>{v}</span><span>{facts.checks[k] === undefined ? t('未知','Unknown') : facts.checks[k] ? t('可用','Available') : t('检测失败','Failed')}</span></div>)}
      <button type="button" disabled={!facts.supported || !facts.enabled || busy} onClick={() => run(v => v + 1)}>{busy ? t('检测中…','Checking…') : active ? t('重新自检','Check again') : t('用随包样例自检','Check bundled samples')}</button>
      <p>{t('仅在可信本机配置中开启 pythonScenes。可运行 kd1-env doctor 排查解释器、字体和平台隔离。','Enable pythonScenes only in trusted local settings. Run kd1-env doctor to diagnose Python, fonts and isolation.')}</p>
    </>}
  </section>
}

export function apply(ctx: Host) {
  const locale = ctx.locale
  const subscribe = locale.subscribe.bind(locale), read = locale.getSnapshot.bind(locale)
  const zh = (s: string) => s, en = (_: string, s: string) => s
  const title = () => read().active.startsWith('zh') ? '学习实验室' : 'Learning lab'
  function Shell({children, inspect}: {children: ReactNode; inspect?: () => void}) {
    const language = useSyncExternalStore(subscribe, read)
    return <Language.Provider value={language.active.startsWith('zh') ? zh : en}><Boundary inspect={inspect}>{children}</Boundary></Language.Provider>
  }
  let open: (() => void) | undefined
  ctx.on('connection/reset', () => clearSessions())
  ctx.effect(() => () => clearSessions(true))
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({name: 'tool.call.toolview', key: 'kd1_scene'},
    (p: Props) => <Shell inspect={p.inspect}><Tool {...p} /></Shell>)))
  ctx.inject(['uiConversation'], scope => {
    scope.effect(() => scope.uiConversation.events.register(turnResults))
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => scope.slots.register({name: 'conversation.chat.node', key: kind},
      (p: DeliveryProps) => <Shell><Delivery {...p} lab={open} /></Shell>)))
  })
  ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({name: 'plugins.bundle.config', key: name},
    () => <Shell><Settings /></Shell>)))
  ctx.inject(['sidebarRightTabs', 'sidebarRight'], scope => {
    scope.effect(() => scope.sidebarRightTabs.register({id: name, kind, title, guide: [{id:name, order:60, title}]}))
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({name:'sidebar.right.pane.tab',key:name},
      (p: {sessionId: string}) => <Shell><Sidebar sessionId={p.sessionId} /></Shell>)))
    scope.effect(() => { open = () => scope.sidebarRight.openTab(kind); return () => { open = undefined } })
  })
}
