import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { Failure } from '../contracts.js'

class SceneError extends HarnessError {}

export function reportFailure(error: unknown, signal: AbortSignal): never {
  signal.throwIfAborted()
  if (!(error instanceof Failure)) throw error
  if (error.code === 'invalid_arguments') throw new ToolArgsError([error.message])
  throw new SceneError(error.message, error.code, { cause: error })
}
