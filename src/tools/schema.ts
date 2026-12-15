import type { InferValue, ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { requestSchema, responseSchema, type Operation } from '../contracts.js'

const text = { type: 'string', required: true } as const
const numeric = { type: 'number' } as const
const string = { type: 'string' } as const
const expression = { oneOf: [numeric, string] } as const
const coordinate = { ...expression, required: true } as const
const shapes = requestSchema.definitions.element.properties
const element = {
  type: 'object', additionalProperties: false,
  properties: {
    type: { ...text, enum: shapes.type.enum, description: '中心 x,y；线和箭头另需 x2,y2；圆需 radius；框需 width,height；文字需 label。' },
    x: coordinate, y: coordinate, x2: expression, y2: expression,
    width: expression, height: expression, radius: expression,
    from: { ...numeric, description: '曲线的自变量 u 起点，默认 0。' },
    to: { ...numeric, description: '曲线的自变量 u 终点，默认 1。' },
    label: { ...string, description: '纯文本，支持 {参数名} 占位。' },
    color: { ...string, enum: shapes.color.enum },
    start: numeric, end: numeric, dashed: { type: 'boolean', description: '仅 line 和 curve 可设置虚线，其他图元请省略。' },
  },
} as const
const scene = {
  type: 'object', required: true, additionalProperties: false,
  description: '按顺序绘制 1–32 个图元。默认 x 从 0 到 12，y 从 0 到 6，左下为原点。坐标可用数字或参数算式，t 为秒，曲线另用 u。',
  properties: {
    elements: { type: 'array', required: true, items: element }, subtitle: string,
    duration: { ...numeric, description: '播放时长 0.1–10 秒，默认 3。' },
    time: { ...numeric, description: '静图和读数的时刻，默认 0。' },
    keyTimes: { type: 'array', items: numeric, description: '视频需重点检查布局的时刻（秒），最多 32 个，取最接近的实际帧。' },
    axes: { type: 'boolean' }, xMin: numeric, xMax: numeric, yMin: numeric, yMax: numeric,
    xLabel: string, yLabel: string, assumptions: { type: 'array', items: string },
    readings: {
      type: 'array', description: '按需给出最多 5 个数值读数。不需要计算的图解可省略。',
      items: { type: 'object', additionalProperties: false, properties: {
        name: { ...text, description: 'ASCII 字母开头的标识符，如 progress。中文使用 label。' },
        expr: coordinate, unit: { ...string, description: '无单位请省略或填 1，不要传空串。' }, label: string,
      } },
    },
  },
} as const
const experimentId = { type: 'string', required: true, description: '使用上一次成功结果的实验 ID。' } as const
const revision = { type: 'integer', required: true, description: '指定要读取的已保存修订号。' } as const
const graph = { type: 'string', const: 'graph' } as const
const options = {
  output: { type: 'string', enum: ['png', 'mp4'], description: '默认 png；需要连续演变或分步演示时按需导出 mp4。' },
  background: { type: 'boolean', description: '默认前台。后台返回 jobId，通过 job_output 取结果或 job_kill 停止。' },
} as const

export const inputs = {
  visualize: {
    topic: { ...text, description: '根据学习者的问题拟定简短标题，不限学科或题型。' },
    scene,
    parameters: {
      type: 'object', additionalProperties: true,
      description: '自定义参数，键为字母开头的 ASCII 标识符，值为数或短文本。t、u、pi、e 与函数名保留。',
    },
    view: graph, ...options,
  },
  compare: {
    experimentId, baseRevision: revision,
    atTime: { ...numeric, description: '两侧静图与读数共用的时刻（秒），默认继承基准修订。' },
    changes: {
      type: 'object', required: true, additionalProperties: true,
      description: '填写变化后的值；省略的参数继承基准修订，不恢复默认值。',
    },
    view: { type: 'string', const: 'side_by_side' }, ...options,
  },
  probe: {
    experimentId, revision,
    output: { type: 'string', enum: ['png', 'data'], description: '默认 png；仅追问数值时用 data，不绘图、不附图。' },
    axis: { ...text, description: 't（时间）或已声明的数值参数名。' },
    at: { ...numeric, required: true, description: '参数取值或从动画起点算起的秒数。' },
    quantities: {
      type: 'array', items: string,
      description: '选填场景中声明的读数名称；省略时返回全部，也可只看图。',
    },
    view: graph,
  },
} as const satisfies Record<Operation, ParameterSchemaSpec>

const integer = { type: 'integer', required: true } as const
const dimensions = { width: integer, height: integer }
const image = {
  type: 'object', additionalProperties: false,
  properties: {
    attachmentId: text, mediaType: text, bytes: integer, ...dimensions, name: { type: 'string' },
    originalDimensions: { type: 'object', additionalProperties: false, properties: dimensions },
  },
} as const
const statuses: string[] = responseSchema.oneOf[0].properties.observations.items.oneOf.flatMap(
  (branch: { properties: { status: { enum: string[] } } }) => branch.properties.status.enum,
)
const observations = {
  type: 'array', items: {
    type: 'object', additionalProperties: false,
    properties: {
      name: text, status: { ...text, enum: statuses }, value: { type: 'number' }, unit: { type: 'string' },
      method: { type: 'string' }, error: { type: 'string' }, reason: { type: 'string' },
    },
  },
} as const
const probe = { type: 'object', additionalProperties: false, properties: {
  axis: text, at: { type: 'number', required: true }, quantities: { type: 'array', items: string },
} } as const
const common = {
  kind: { ...text, const: 'foreground' }, experimentId: text, revision: integer, topic: text, time: { ...numeric, required: true },
  parameters: { type: 'object', additionalProperties: true, required: true },
  effectiveParameters: { type: 'object', additionalProperties: true, required: true },
  observations: { ...observations, required: true }, assumptions: { type: 'array', items: string, required: true },
  warnings: { type: 'array', items: string }, view: text, cached: { type: 'boolean', required: true }, visualReview: text,
} as const
const data = {
  type: 'object', additionalProperties: false,
  properties: { ...common, probe: { ...probe, required: true }, output: { ...text, const: 'data' } },
} as const
const foreground = {
  type: 'object', additionalProperties: false,
  properties: {
    ...common, probe, atTime: numeric,
    media: { type: 'object', additionalProperties: false, required: true, properties: {
      ...dimensions, layout: text, fps: numeric, duration: numeric, checkedAt: { type: 'array', items: numeric },
    } },
    baseRevision: { type: 'integer' }, baseObservations: observations,
    changes: { type: 'object', additionalProperties: true }, fixed: { type: 'object', additionalProperties: true },
    differences: { type: 'array', items: {
      type: 'object', additionalProperties: false,
      properties: { name: text, value: { type: 'number', required: true }, unit: text },
    } },
    path: text, output: { ...text, enum: options.output.enum }, bytes: integer, sha256: text,
    image,
  },
} as const
export const resultSchema = {
  oneOf: [foreground, data, {
    type: 'object', additionalProperties: false,
    properties: { kind: { ...text, const: 'background' }, jobId: text },
  }],
} as const
export type Foreground = InferValue<typeof foreground> | InferValue<typeof data>
