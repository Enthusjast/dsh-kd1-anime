import { readFileSync } from 'node:fs'

export type Operation = 'visualize' | 'compare' | 'probe'
export type Args = Record<string, unknown>
export type Parameters = Record<string, string | number>
export type Probe = { axis: string; at: number; quantities?: string[] }
export type Scene = {
  elements: Args[]
  readings?: { name: string; expr: string | number; label?: string; unit?: string }[]
  duration?: number
  time?: number
  keyTimes?: number[]
} & Args
export type Output = 'png' | 'mp4' | 'data'
export type Result = Args & { experimentId: string; revision: number } & (
  { output: 'data' } | { output: 'png' | 'mp4'; path: string; bytes: number; sha256: string }
)
export type Config = { python: string; timeoutMs: number }
export class Failure extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export function invalid(message: string): never {
  throw new Failure('invalid_arguments', message)
}

function schema(file: string) {
  return JSON.parse(readFileSync(new URL('../protocol/v2/' + file + '.json', import.meta.url), 'utf8'))
}
export const requestSchema = schema('request')
export const responseSchema = schema('response')
