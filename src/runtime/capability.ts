import { execFile } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { root } from '../config.js'

export const systemPython = '/usr/bin/python3'
export const flags = ['-I', '-B', '-S', join(root, 'python/src/dsh_kd1_anime/isolation.py')]

export function isolationPlatform(): boolean {
  return process.platform === 'linux' && process.arch === 'x64' && (process.getuid?.() ?? 0) !== 0
}

// Probe enters the same namespaces and installs the same limits, without any workspace or user code.
export async function isolationAvailable(python: string): Promise<boolean> {
  if (!isolationPlatform() || !isAbsolute(python)) return false
  const { promise, resolve } = Promise.withResolvers<boolean>()
  execFile(systemPython, [...flags, python, 'probe'], {
    cwd: '/', env: {}, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4096,
  }, (error, stdout) => resolve(!error && stdout === 'ready'))
  return promise
}
