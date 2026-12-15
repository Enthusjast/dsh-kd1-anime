// One lane for native calls, nested calls and detached jobs in this plugin instance.
export class RenderQueue {
  private readonly shutdown = new AbortController()
  private readonly waiting = new Set<PromiseWithResolvers<void>>()
  private idle?: PromiseWithResolvers<void>
  private readonly previews = new Map<string, AbortController>()

  // A new preview can only supersede another request in its own lane, never a render.
  async preview<T>(key: string, caller: AbortSignal, task: (signal: AbortSignal) => Promise<T>) {
    this.previews.get(key)?.abort()
    const current = new AbortController()
    this.previews.set(key, current)
    try {
      return await this.run(AbortSignal.any([caller, current.signal]), task)
    } finally {
      if (this.previews.get(key) === current) this.previews.delete(key)
    }
  }

  async run<T>(caller: AbortSignal, render: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.any([caller, this.shutdown.signal])
    signal.throwIfAborted()
    if (this.idle) {
      const gate = Promise.withResolvers<void>()
      const cancel = () => {
        if (this.waiting.delete(gate)) gate.reject(signal.reason)
      }
      this.waiting.add(gate)
      signal.addEventListener('abort', cancel, { once: true })
      try {
        await gate.promise
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    } else {
      this.idle = Promise.withResolvers<void>()
    }

    try {
      // The caller may have cancelled between handoff and resuming this task.
      signal.throwIfAborted()
      return await render(signal)
    } finally {
      const next = this.waiting.values().next().value
      if (next) {
        this.waiting.delete(next)
        next.resolve()
      } else {
        this.idle.resolve()
        this.idle = undefined
      }
    }
  }

  async close(): Promise<void> {
    this.shutdown.abort()
    await this.idle?.promise
  }
}
