import { Ajv } from 'ajv'
import { Failure, invalid, requestSchema, responseSchema } from './contracts.js'
import type { Operation, Output, Parameters, Probe, Scene } from './contracts.js'

export type Request = {
  protocolVersion: 2; requestId: string; operation: Operation; topic: string; scene: Scene
  parameters: Parameters; base?: Parameters; atTime?: number; probe?: Probe; output: Output
}
export type Media = {
  path: string; width: number; height: number; fps?: number; duration?: number; layout: string
  sha256: string; bytes: number; checkedAt?: number[]
}
type Observation = { name: string; status: string; value?: number; unit?: string }
export type Response = {
  status: 'ok'; requestId: string; observations: Observation[]; assumptions: string[]
  baseObservations?: Observation[]; differences?: {name: string; value: number; unit: string}[]
  effectiveParameters?: Parameters; warnings?: string[]; output?: Output; artifacts: [] | [Media]
}
const ajv = new Ajv({ strictTypes: false, ownProperties: true })
const validInput = ajv.compile<Request>(requestSchema)
const validOutput = ajv.compile<Response | {status: 'error'; requestId: string; code: string; message: string}>(responseSchema)

export function request(input: unknown): Request {
  if (!validInput(input)) {
    const errors = validInput.errors ?? []
    const detail = errors.find(e => e.keyword === 'minimum' || e.keyword === 'maximum' || e.keyword === 'additionalProperties') ?? errors[0]
    invalid('主题、场景或参数不合法：' + (detail?.instancePath ?? '') + ' ' + (detail?.message ?? ''))
  }
  return input
}

function sameNames(actual: Observation[], expected: string[]) {
  const names = new Set(actual.map(o => o.name))
  return names.size === actual.length && actual.length === expected.length && expected.every(n => names.has(n))
}

export function response(raw: string, input: Request): Response {
  const bad = new Failure('invalid_response', '工作进程返回的版本、请求标识、观测量或媒体清单不符。')
  let body: unknown
  try { body = JSON.parse(raw) } catch { throw bad }
  if (!validOutput(body) || body.requestId !== input.requestId) throw bad
  if (body.status === 'error') throw new Failure(body.code, body.message)
  const names = input.scene.readings?.map(r => r.name) ?? []
  const probe = input.probe
  const expected = probe && probe.axis !== 't' ? { ...input.parameters, [probe.axis]: probe.at } : input.parameters
  const effective = body.effectiveParameters
  if (effective && (Object.keys(effective).length !== Object.keys(expected).length ||
      Object.keys(expected).some(name => effective[name] !== expected[name]))) throw bad
  if (!sameNames(body.observations, input.probe?.quantities ?? names) ||
      Boolean(body.baseObservations) !== Boolean(input.base) ||
      Boolean(body.differences) !== Boolean(input.base) ||
      (body.baseObservations && !sameNames(body.baseObservations, names)) ||
      body.differences?.some(d => !names.includes(d.name)) ||
      (body.output !== undefined && body.output !== input.output)) throw bad
  const media = body.artifacts[0]
  if (input.output === 'data') {
    if (media) throw bad
  } else {
    if (!media || media.path !== `result.${input.output}` ||
        (input.output === 'mp4' ? !media.fps || !media.duration : media.fps !== undefined || media.duration !== undefined)) throw bad
    if (media.checkedAt) {
      const times = media.checkedAt
      const time = probe?.axis === 't' ? probe.at : input.atTime ?? input.scene.time ?? 0
      if (media.duration ? times.some((t, i) => t >= media.duration! || (i > 0 && times[i - 1]! >= t))
        : times.length !== 1 || times[0] !== time) throw bad
    }
  }
  // Previously published v2 responses did not carry the resolved parameter set.
  body.effectiveParameters ??= expected
  return body
}
