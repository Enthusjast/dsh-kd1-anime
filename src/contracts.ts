import { readFileSync } from 'node:fs'

export type Operation = 'visualize' | 'compare' | 'probe'
export type Args = Record<string, unknown>
export type Parameters = Record<string, string | number>
export type Probe = { axis: string; at: number; quantities: string[] }
export type Output = 'png' | 'mp4'
export type Result = Args & {
  experimentId: string; revision: number; path: string; output: Output; bytes: number; sha256: string
}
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
  return JSON.parse(readFileSync(new URL('../protocol/v1/' + file + '.json', import.meta.url), 'utf8'))
}
export const requestSchema = schema('request')
export const responseSchema = schema('response')
type Topic = { defaults: Parameters; axes: string[]; quantities: string[] }
export const models: Record<string, Topic> = Object.fromEntries(
  requestSchema.allOf[0].oneOf.map(({ properties }: {properties: {
    model: {const: string}; probe: {properties: {axis: {enum: string[]}; quantities: {items: {enum: string[]}}}}
  }}) => {
    const model = properties.model.const
    const fields: Record<string, {default: string | number}> = requestSchema.definitions[model].properties
    const probe = properties.probe.properties
    return [model, {
      defaults: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default])),
      axes: probe.axis.enum, quantities: probe.quantities.items.enum,
    }]
  }),
)
