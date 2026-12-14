import type { InferValue, ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { models, requestSchema, responseSchema, type Operation } from '../contracts.js'

// The host DSL has no numeric bounds. Advertise them here; protocol validation
// checks the effective (inherited + changed) parameters for the selected model.
const fields: ParameterSchemaSpec = {}
for (const [model, { defaults }] of Object.entries(models)) {
  for (const [key, value] of Object.entries(defaults)) {
    const spec = requestSchema.definitions[model].properties[key]
    const range = spec.minimum === undefined ? '' : `，范围 ${spec.minimum} 至 ${spec.maximum}`
    const description = `${model}，初始默认值 ${value}${range}`
    fields[key] = typeof value === 'string'
      ? { type: 'string', description, enum: spec.enum }
      : { type: 'number', description, ...(spec.enum && { enum: spec.enum }) }
  }
}
const modelNames = Object.keys(models)
const topics = Object.values(models)
const axes = [...new Set(topics.flatMap(topic => topic.axes))]
const quantities = [...new Set(topics.flatMap(topic => topic.quantities))]
const experimentId = { type: 'string', required: true, description: '使用上一次成功结果的实验 ID。' } as const
const revision = { type: 'integer', required: true, description: '指定要读取的已保存修订号。' } as const
const graph = { type: 'string', const: 'graph' } as const
const options = {
  output: { type: 'string', enum: ['png', 'mp4'], description: '默认 png；只有理想单摆可按需导出 mp4。' },
  background: { type: 'boolean', description: '默认前台。后台返回 jobId，通过 job_output 取结果或 job_kill 停止。' },
} as const

export const inputs = {
  visualize: {
    model: { type: 'string', required: true, enum: modelNames },
    parameters: {
      type: 'object', additionalProperties: false, properties: fields,
      description: '只填所选模型的参数。单摆按 SI 单位，angleDeg 用度，omega 用 rad/s，duration 和 step 用秒。',
    },
    view: graph, ...options,
  },
  compare: {
    experimentId, baseRevision: revision,
    changes: {
      type: 'object', required: true, additionalProperties: false, properties: fields,
      description: '填写变化后的值；省略的参数继承基准修订，不恢复默认值。',
    },
    view: { type: 'string', const: 'side_by_side' }, ...options,
  },
  probe: {
    experimentId, revision,
    axis: { type: 'string', enum: axes, required: true },
    at: { type: 'number', required: true, description: '指定轴上的位置；time 是从实验起点算起的物理秒数。' },
    quantities: {
      type: 'array', required: true, items: { type: 'string', enum: quantities },
      description: Object.entries(models).map(([id, topic]) => `${id} (${topic.axes.join('/')}): ${topic.quantities.join(', ')}`).join('；'),
    },
    view: graph,
  },
} as const satisfies Record<Operation, ParameterSchemaSpec>

const text = { type: 'string', required: true } as const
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
const foreground = {
  type: 'object', additionalProperties: true,
  properties: {
    kind: { ...text, const: 'foreground' }, experimentId: text, revision: integer, model: { ...text, enum: modelNames },
    parameters: { type: 'object', additionalProperties: true, required: true },
    observations: { ...observations, required: true }, assumptions: { type: 'array', items: { type: 'string' }, required: true },
    view: text, media: { type: 'object', additionalProperties: true, required: true },
    probe: { type: 'object', additionalProperties: false, properties: {
      axis: text, at: { type: 'number', required: true }, quantities: { type: 'array', required: true, items: { type: 'string' } },
    } },
    baseRevision: { type: 'integer' }, baseObservations: observations,
    changes: { type: 'object', additionalProperties: true }, fixed: { type: 'object', additionalProperties: true },
    differences: { type: 'array', items: {
      type: 'object', additionalProperties: false,
      properties: { name: text, value: { type: 'number', required: true }, unit: text },
    } },
    path: text, output: { ...text, enum: options.output.enum }, bytes: integer, sha256: text,
    cached: { type: 'boolean', required: true }, visualReview: text, image,
  },
} as const
export const resultSchema = {
  oneOf: [foreground, {
    type: 'object', additionalProperties: false,
    properties: { kind: { ...text, const: 'background' }, jobId: text },
  }],
} as const
export type Foreground = InferValue<typeof foreground>
