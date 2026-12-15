import { readFileSync } from 'node:fs'
import { Ajv, type ValidateFunction } from 'ajv'
import { Failure, invalid } from '../contracts.js'
import type { Values } from './parameters.js'

export type Moment = number | 'end'
export type Preset = 'draft' | 'final'
export type Strategy = 'fast' | 'standard' | 'thorough'
type Target = { experimentId: string; revision: number; instanceId?: string; inspectionId?: string }
export type Selection = Target & {
  action: 'select'; step: string; expectedVersion: number; batchId: string; inspectionId: string; measureId?: string
  reviewFrameId?: string; reviewedSha256: string; reviewedAt: number; question: string; explanation: string
  reasoning: string; observation: string; limitations: string; warningReason?: string
  chapters?: { start: number; end: number; text: string }[]
}
export type Query = {
  action: 'describe'; experimentId: string; revision?: number; instanceId?: string; step?: string; batchId?: string
  operation?: 'inspect' | 'frame' | 'render' | 'measure'; limit?: number; cursor?: string; lightweight?: boolean
}
export type Execution =
  | { action: 'inspect'; source: string; sceneClass: string; times?: Moment[]; assets?: string[]; experimentId?: string;
      baseRevision?: number; baseInstanceId?: string; parameters?: Values; strategy?: Strategy }
  | Target & { action: 'frame'; at: Moment; preset?: Preset; videoSha256?: string }
  | Target & { action: 'render'; preset?: Preset; background?: boolean; strategy?: Strategy; reviewFrames?: Moment[] }
  | Target & { action: 'measure'; at: number; quantities?: string[] }
export type SceneCall = Execution | Selection | Query | { action: 'notes'; experimentId: string; step: string; expectedVersion: number }
export type SceneRequest = {
  parameters?: Values
  strategy?: Strategy
  action: 'inspect' | 'frame' | 'render' | 'measure' | 'verify' | 'decode' | 'png' | 'sheets'
  sampleCount?: number
  quantities?: string[]
  duration?: number
  sceneClass?: string
  assets?: string[]
  times?: Moment[]
  reviewFrames?: Moment[]
  at?: Moment
  preset?: Preset
}

export function sheetNames(sampleCount: number): string[] {
  if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > 36) invalidMedia()
  return Array.from({ length: Math.ceil(sampleCount / 6) }, (_, i) => i ? `sheet-${i + 1}.png` : 'sheet.png')
}

const hints = {
  syntax_error: '检查入口文件的 Python 语法和缩进。',
  unsupported_api: '核对 ManimGX 0.1.1 的类名和方法签名。',
  layout_overlap: '文字或图形重叠；调整相对位置、间距或出现时刻。',
  out_of_frame: '对象越出画面；缩小或重新取景。',
  small_text: '放大标签或减少同屏文字。',
  layout_issue: '检查分镜标号对应的对象和布局。',
  time_out_of_range: '请求时刻超出场景范围，请使用时间线内的秒数。',
  missing_measure: '该修订未定义模块级 measure(t) 函数。请补充函数后重新 inspect。',
  measurement_failed: '场景计算失败。请检查 measure(t) 的定义域、有限数值、单位和返回格式。',
  unknown_quantity: '该修订的 measure(t) 不返回所请求的量。请核对量名或省略 quantities。',
  dependency_missing: '当前隔离环境缺少依赖，请使用随包依赖或检查专用解释器。',
  runtime_error: '检查该步的构造、参数和更新器。',
  missing_scene: '入口必须是此文件中定义的 GX 场景类。',
  sample_limit: '请减少采样点或缩短分镜，最多 36 个时刻。',
  duration_limit: '请将演示拆成不超过 20 秒的短片。',
  invalid_media: '媒体无法安全解码，请重新导出。',
}
export type Diagnostic = { code: keyof typeof hints; time?: number; sourceLine?: number }
export type Report = {
  temporalCoverage?: {
    strategy: Strategy; checkedFrames: number; maxGap: number; budgetExhausted: boolean; reasons: string[]
    intervals: { code: string; kind: string; objects: number[]; first: number; last: number; representative: number
      hits: number; severity: string; boundary: boolean; intentional: boolean; focus: string }[]
  }
  measurement?: {
    physicalTime: number; method: string; conditions: string
    values: Record<string, { unit: string; value: number; error?: string } | { unit: string; reason: string }>
  }
  layout: 'passed' | 'issues' | 'skipped_3d' | 'unchecked'
  timeline: number[]; checkedAt: number[]; sampledAt?: number[]; diagnostics: Diagnostic[]
  partial?: boolean; duration?: number; actualTime?: number; width?: number; height?: number; fps?: number
  audio?: boolean; reviewTimes?: (number | null)[]
}

const schema = JSON.parse(readFileSync(new URL('../../protocol/scenes/v1.json', import.meta.url), 'utf8'))
const validator = new Ajv({ strictTypes: false, ownProperties: true })
validator.addSchema(schema, 'native')
// Report errors from the requested operation only. A union error would also list
// all the unrelated fields required by the other six operations.
const actions = new Map<string, ValidateFunction<SceneCall>>()
for (const [index, branch] of schema.definitions.call.oneOf.entries()) {
  actions.set(branch.properties.action.const, validator.compile<SceneCall>({ $ref: `native#/definitions/call/oneOf/${index}` }))
}
const validReport = validator.compile<Report>({ $ref: 'native#/definitions/report' })

export function rejectLegacy(id: unknown) {
  if (typeof id === 'string' && id.startsWith('exp_')) {
    throw new Failure('legacy_experiment', '旧实验不再读取或执行。请根据原问题和已保存的图片重写 Python 场景，再用 inspect 创建 scene_ 实验。')
  }
}

// Tool shorthand only. Every stored or executed selection is the original flat
// protocol, with all identifiers validated again before evidence is resolved.
export function parseToolCall(input: unknown): SceneCall {
  if (!input || typeof input !== 'object' || !('action' in input) || input.action !== 'select' ||
      !('videoTarget' in input || 'reviewTarget' in input)) return parseCall(input)
  const { videoTarget, reviewTarget, ...args } = input as Record<string, unknown>
  if ('videoTarget' in input && 'reviewTarget' in input) invalid('一次只能选择一种复核目标。')
  const movie = 'videoTarget' in input
  const target = movie ? videoTarget : reviewTarget
  if (!target || typeof target !== 'object' || Array.isArray(target)) invalid('请原样传入完整的复核目标对象。')
  const required = ['experimentId', 'revision', 'batchId', 'inspectionId', 'reviewedSha256', 'reviewedAt']
  if (movie) required.push('reviewFrameId')
  if (required.some(k => !Object.hasOwn(target, k)) || Object.keys(target).some(k => k !== 'instanceId' && !required.includes(k)) ||
      (!movie && 'reviewFrameId' in args) || ('instanceId' in args && !Object.hasOwn(target, 'instanceId'))) {
    invalid('复核目标不完整或类型不符；静图用 reviewTarget，视频用 videoTarget。')
  }
  for (const [key, value] of Object.entries(target)) {
    if (Object.hasOwn(args, key) && args[key] !== value) invalid(`复核目标与外层 ${key} 不一致。`)
  }
  return parseCall({ ...args, ...target })
}

export function parseCall(value: unknown): SceneCall {
  if (value && typeof value === 'object') {
    if ('experimentId' in value) rejectLegacy(value.experimentId)
    if ('action' in value && value.action === 'measure' && 'at' in value && typeof value.at === 'number' && (value.at < 0 || value.at > 20)) {
      throw new Failure('time_out_of_range', hints.time_out_of_range)
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'action') ||
      !('action' in value) || typeof value.action !== 'string') invalid('请指定场景操作 action。')
  const action = value.action
  const validate = actions.get(action)
  if (!validate) invalid('未知场景操作。请选择 inspect、frame、render、measure、describe、select 或 notes。')
  if (!validate(value)) {
    const issue = validate.errors?.[0]
    const detail = issue?.keyword === 'required' ? `缺少 ${issue.params.missingProperty}` :
      issue?.keyword === 'additionalProperties' ? `不接受字段 ${String(issue.params.additionalProperty).slice(0, 64)}` :
        `${issue?.instancePath || '参数'} ${issue?.message ?? '无效'}`
    if (action === 'select') invalid(`select：${detail}。静图用 reviewTarget，视频用 videoTarget，另填 step、expectedVersion、question、explanation、reasoning、observation、limitations。不猜摘要，不重复提交相同失败请求。`)
    invalid(`${action}：${detail}。请核对该操作的字段、类型和取值范围。`)
  }
  if (value.action === 'describe' && (value.step && Object.keys(value).some(k => !['action', 'experimentId', 'step'].includes(k)) ||
      value.batchId && (value.cursor || value.lightweight || value.limit))) invalid('步骤和精确批次查询不能使用轻量分页。')
  if (value.action === 'inspect' && value.source.split('/').some(part => !part || part === '.' || part === '..' ||
      process.platform === 'win32' && (/[. ]$/.test(part) || /^(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) {
    invalid('source 必须是工作区内相对 .py 路径。')
  }
  return value
}

export function invalidMedia(): never {
  throw new Failure('invalid_media', '场景产物缺失、损坏或不符合请求。没有发布本次输出。')
}

// Compare seconds as Python's bisect does. Multiplying by 30 and simply
// flooring rounds some exact boundaries down, and near-boundaries up.
export function frameTime(at: Moment, duration: number) {
  if (at === 'end') return (Math.round(duration * 30) - 1) / 30
  const tick = Math.round(at * 30)
  return (tick / 30 > at ? tick - 1 : tick) / 30
}

export function reviewTimes(times: Moment[], duration: number) {
  if (times.some(at => at !== 'end' && at >= duration)) {
    throw new Failure('time_out_of_range', `reviewFrames 数值须小于片长 ${duration} 秒，末帧请用 end。`)
  }
  return [...new Set(times.map(at => frameTime(at, duration)))]
}

export function validateReport(value: unknown, request?: SceneRequest): Report {
  if (!validReport(value) || (value.layout === 'skipped_3d' && value.checkedAt.length) ||
      (value.layout === 'passed' && (!value.checkedAt.length || value.diagnostics.length)) ||
      (value.layout === 'issues' && !value.diagnostics.length) || (value.partial && value.duration !== undefined)) invalidMedia()
  if (request?.action === 'verify' && !value.diagnostics.length) {
    const { duration, audio, reviewTimes: slots } = value
    if (!duration || Math.round(duration * 30) / 30 !== duration || typeof audio !== 'boolean' || value.fps !== 30 ||
        value.actualTime !== Math.floor(Math.round(duration * 30) / 2) / 30 || value.layout !== 'unchecked') invalidMedia()
    const times = request.reviewFrames ? reviewTimes(request.reviewFrames, duration) : []
    if ((slots?.length ?? 0) !== times.length || slots?.some((at, i) => at !== null && at !== times[i])) invalidMedia()
  } else if (value.reviewTimes !== undefined || (value.audio !== undefined && request?.action !== 'render')) invalidMedia()
  const coverage = value.temporalCoverage
  if (coverage) {
    const skipped = value.layout === 'skipped_3d'
    const frames = value.duration === undefined ? undefined : Math.round(value.duration * 30)
    const gap = Math.round(coverage.maxGap * 30)
    if (value.layout === 'unchecked' || request && coverage.strategy !== (request.strategy ?? 'fast') ||
        (request && request.action !== 'inspect' && request.action !== 'render') ||
        skipped !== coverage.reasons.includes('skipped_3d') || Boolean(value.partial) !== coverage.reasons.includes('partial') ||
        coverage.budgetExhausted !== coverage.reasons.includes('budget') ||
        (skipped ? coverage.checkedFrames || coverage.intervals.length : !coverage.checkedFrames && coverage.strategy !== 'fast') ||
        (coverage.intervals.length && value.layout !== 'issues') ||
        coverage.reasons.includes('sampled') !== (!skipped && gap > 0) || Math.abs(gap / 30 - coverage.maxGap) > 1e-9 ||
        (frames !== undefined && (coverage.checkedFrames + gap > frames || frames - coverage.checkedFrames > gap * (coverage.checkedFrames + 1))) ||
        coverage.intervals.some(i => i.first > i.representative || i.representative > i.last ||
          i.last >= (value.duration ?? 20) || i.hits > coverage.checkedFrames ||
          Math.abs((i.last - i.first) * 30 - i.hits + 1) > 1e-7 ||
          i.severity !== (i.hits === 1 ? 'single' : i.hits < 15 ? 'transient' : 'persistent'))) invalidMedia()
  } else if (request?.strategy && value.layout !== 'unchecked') invalidMedia()
  if (request?.action === 'measure') {
    const { measurement, diagnostics } = value
    if (!measurement) {
      const code = diagnostics[0]?.code
      if (diagnostics.length === 1 && (code === 'missing_measure' || code === 'measurement_failed' ||
          code === 'unknown_quantity' || code === 'time_out_of_range' || code === 'dependency_missing')) {
        throw new Failure(code, hints[code])
      }
      invalidMedia()
    }
    const { quantities, at, duration } = request
    if (typeof at !== 'number' || !duration || at > duration || value.duration !== duration ||
        (quantities && (Object.keys(measurement.values).length !== quantities.length ||
          quantities.some(name => !Object.hasOwn(measurement.values, name))))) invalidMedia()
  } else if (value.measurement) invalidMedia()
  for (const instants of [value.timeline, value.checkedAt, value.sampledAt ?? []]) {
    if (instants.some((t, i) => t > (value.duration ?? 20) || (i && t < instants[i - 1]!))) invalidMedia()
  }
  return value
}

export function evidence(report: Report) {
  const { layout, checkedAt, diagnostics, ...details } = report
  return {
    ...details, temporalCoverage: report.temporalCoverage ?? 'unknown', layout: { status: layout, checkedAt },
    diagnostics: diagnostics.map(item => ({ ...item, hint: hints[item.code] })),
    status: diagnostics.length || layout === 'issues' ? 'needs_revision' : 'ok',
  }
}
