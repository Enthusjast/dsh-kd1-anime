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
export type SceneRequest = {
  action: 'inspect' | 'frame' | 'render' | 'verify' | 'decode' | 'png'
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
  time_out_of_range: '请求时刻超出场景范围，改用时间线内的秒数或 end。',
  dependency_missing: '当前隔离环境缺少依赖，请使用随包依赖或检查专用解释器。',
  runtime_error: '检查该步的构造、参数和更新器。',
  missing_scene: '入口必须是此文件中定义的 GX 场景类。',
  sample_limit: '请减少采样点或缩短分镜，最多 36 个时刻。',
  duration_limit: '请将演示拆成不超过 20 秒的短片。',
  invalid_media: '媒体无法安全解码，请重新导出。',
}
export type Diagnostic = { code: keyof typeof hints; time?: number; sourceLine?: number }
export type Report = {
  layout: 'passed' | 'issues' | 'skipped_3d' | 'unchecked'
  timeline: number[]; checkedAt: number[]; sampledAt?: number[]; diagnostics: Diagnostic[]
  partial?: boolean; duration?: number; actualTime?: number; width?: number; height?: number; fps?: number
}

const schema = JSON.parse(readFileSync(new URL('../../protocol/scenes/v1.json', import.meta.url), 'utf8'))
const validator = new Ajv({ strictTypes: false, ownProperties: true })
validator.addSchema(schema, 'native')
const validCall = validator.compile<SceneCall>({ $ref: 'native#/definitions/call' })
const validReport = validator.compile<Report>({ $ref: 'native#/definitions/report' })

export function parseCall(value: unknown): SceneCall {
  if (!validCall(value)) invalid('场景操作或字段无效。inspect 需要源码与入口；frame、render 需要明确的实验 ID 和修订号。')
  if (value.action === 'inspect' && value.source.split('/').some(part => !part || part === '.' || part === '..')) {
    invalid('source 必须是工作区内相对 .py 路径。')
  }
  return value
}

export function invalidMedia(): never {
  throw new Failure('invalid_media', '场景产物缺失、损坏或不符合请求。没有发布本次输出。')
}

export function validateReport(value: unknown): Report {
  if (!validReport(value) || (value.layout === 'skipped_3d' && value.checkedAt.length) ||
      (value.layout === 'passed' && (!value.checkedAt.length || value.diagnostics.length)) ||
      (value.layout === 'issues' && !value.diagnostics.length) || (value.partial && value.duration !== undefined)) invalidMedia()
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
