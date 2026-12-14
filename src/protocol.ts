import { Ajv } from 'ajv'
import { Failure, invalid, requestSchema, responseSchema } from './contracts.js'
import type { Operation, Output, Parameters, Probe, Scene } from './contracts.js'

export type Request = {
  protocolVersion: 2; requestId: string; operation: Operation; topic: string; scene: Scene
  parameters: Parameters; base?: Parameters; probe?: Probe; output: Output
}
export type Media = {
  path: string; width: number; height: number; fps?: number; duration?: number; layout: string
  sha256: string; bytes: number
}
type Observation = { name: string; status: string; value?: number; unit?: string }
export type Response = {
  status: 'ok'; requestId: string; observations: Observation[]; assumptions: string[]
  baseObservations?: Observation[]; differences?: {name: string; value: number; unit: string}[]
  artifacts: [Media]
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
  const media = body.artifacts[0]
  if (!sameNames(body.observations, input.probe?.quantities ?? names) ||
      Boolean(body.baseObservations) !== Boolean(input.base) ||
      Boolean(body.differences) !== Boolean(input.base) ||
      (body.baseObservations && !sameNames(body.baseObservations, names)) ||
      body.differences?.some(d => !names.includes(d.name)) ||
      media.path !== `result.${input.output}` ||
      (input.output === 'mp4' ? !media.fps || !media.duration : media.fps !== undefined || media.duration !== undefined)) throw bad
  return body
}
