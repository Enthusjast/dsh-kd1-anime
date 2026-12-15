export type Preview = {
  experimentId: string; revision: number; path: string; bytes: number; sha256: string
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

