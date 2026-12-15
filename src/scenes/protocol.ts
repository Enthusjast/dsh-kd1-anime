import { readFileSync } from 'node:fs'
import { Ajv } from 'ajv'
import { Failure, invalid } from '../contracts.js'

export type Moment = number | 'end'
export type Preset = 'draft' | 'final'
export type SceneCall =
  | { action: 'inspect'; source: string; sceneClass: string; times?: Moment[]; assets?: string[]; experimentId?: string; baseRevision?: number }
  | { action: 'frame'; experimentId: string; revision: number; at: Moment; preset?: Preset }
  | { action: 'render'; experimentId: string; revision: number; preset?: Preset; background?: boolean }
  | { action: 'describe'; experimentId: string; revision?: number }
  | { action: 'measure'; experimentId: string; revision: number; at: number; quantities?: string[] }
export type SceneRequest = {
  action: 'inspect' | 'frame' | 'render' | 'measure' | 'verify' | 'decode' | 'png'
  quantities?: string[]
  duration?: number
  sceneClass?: string
  assets?: string[]
  times?: Moment[]
  at?: Moment
  preset?: Preset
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
  measurement?: {
    physicalTime: number; method: string; conditions: string
    values: Record<string, { unit: string; value: number; error?: string } | { unit: string; reason: string }>
  }
  layout: 'passed' | 'issues' | 'skipped_3d' | 'unchecked'
  timeline: number[]; checkedAt: number[]; sampledAt?: number[]; diagnostics: Diagnostic[]
  partial?: boolean; duration?: number; actualTime?: number; width?: number; height?: number; fps?: number
}

const schema = JSON.parse(readFileSync(new URL('../../protocol/scenes/v1.json', import.meta.url), 'utf8'))
const validator = new Ajv({ strictTypes: false, ownProperties: true })
validator.addSchema(schema, 'native')
const validCall = validator.compile<SceneCall>({ $ref: 'native#/definitions/call' })
const validReport = validator.compile<Report>({ $ref: 'native#/definitions/report' })

export function rejectLegacy(id: unknown) {
  if (typeof id === 'string' && id.startsWith('exp_')) {
    throw new Failure('legacy_experiment', '旧实验不再读取或执行。请根据原问题和已保存的图片重写 Python 场景，再用 inspect 创建 scene_ 实验。')
  }
}

export function parseCall(value: unknown): SceneCall {
  if (value && typeof value === 'object') {
    if ('experimentId' in value) rejectLegacy(value.experimentId)
    if ('action' in value && value.action === 'measure' && 'at' in value && typeof value.at === 'number' && (value.at < 0 || value.at > 20)) {
      throw new Failure('time_out_of_range', hints.time_out_of_range)
    }
  }
  if (!validCall(value)) invalid('场景操作或字段无效。inspect 需要源码与入口；frame、render、measure 需要实验 ID 和修订号，measure 的 at 必须是秒数。')
  if (value.action === 'inspect' && value.source.split('/').some(part => !part || part === '.' || part === '..')) {
    invalid('source 必须是工作区内相对 .py 路径。')
  }
  return value
}

export function invalidMedia(): never {
  throw new Failure('invalid_media', '场景产物缺失、损坏或不符合请求。没有发布本次输出。')
}

export function validateReport(value: unknown, request?: SceneRequest): Report {
  if (!validReport(value) || (value.layout === 'skipped_3d' && value.checkedAt.length) ||
      (value.layout === 'passed' && (!value.checkedAt.length || value.diagnostics.length)) ||
      (value.layout === 'issues' && !value.diagnostics.length) || (value.partial && value.duration !== undefined)) invalidMedia()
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
    ...details, layout: { status: layout, checkedAt },
    diagnostics: diagnostics.map(item => ({ ...item, hint: hints[item.code] })),
    status: diagnostics.length || layout === 'issues' ? 'needs_revision' : 'ok',
  }
}
