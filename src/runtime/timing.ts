import { channel } from 'node:diagnostics_channel'

const flow = channel('kd1.flow')
type Phase = 'queue' | 'setup' | 'isolate' | 'collect' | 'commit' | 'attachment' | 'tool'

// Only trusted, fixed action names and monotonic durations leave the host.
export function startTiming(action: string, phase: Phase) {
  if (!flow.hasSubscribers) return
  const start = performance.now()
  return () => flow.publish({ action, phase, ms: performance.now() - start })
}

export function timed<T>(action: string, phase: Phase, work: () => Promise<T>): Promise<T> {
  const stop = startTiming(action, phase)
  return stop ? work().finally(stop) : work()
}
