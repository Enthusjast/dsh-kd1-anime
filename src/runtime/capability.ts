import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { workerIdentity } from './identity.js'
import { root } from '../config.js'
import { invalidMedia, sheetNames } from '../scenes/protocol.js'

const windows = process.platform === 'win32'
const launcher = join(root, 'python/src/dsh_kd1_anime', windows ? 'windows.py' : 'isolation.py')

export function launcherEnv(): NodeJS.ProcessEnv {
  const { SystemRoot, LOCALAPPDATA, USERPROFILE, APPDATA } = process.env
  return windows ? { SystemRoot, LOCALAPPDATA, USERPROFILE, APPDATA } : {}
}

const execute = promisify(execFile)

export async function command(python: string, action: string, dir: string, assets: string[] = [], sampleCount?: number) {
  const flags = ['-I', '-B', '-S', launcher]
  if (action === 'sheets' ? assets.length : sampleCount !== undefined) invalidMedia()
  if (!windows) {
    const inputs = action === 'sheets' ? [String(sheetNames(sampleCount ?? 0).length)] : assets
    return { argv: ['/usr/bin/python3', ...flags, python, action, ...(action === 'probe' ? [] : [dir, ...inputs])] }
  }
  const profile = 'KD1.' + randomUUID().replaceAll('-', '')
  return {
    argv: [python, ...flags, python, await workerIdentity(python), action, dir, profile],
    // A terminated launcher cannot run its finally block. This cleanup must outlive
    // the cancelled request and must never take a profile name from the workspace.
    async cleanup() {
      try {
        await execute(python, [...flags, '--cleanup', profile], {
          cwd: dirname(python), env: launcherEnv(), windowsHide: true, timeout: 10000, maxBuffer: 4096,
        })
      } catch {
        console.warn(`[dsh-kd1-anime] 无法回收 Windows 隔离配置 ${profile}。`)
      }
    },
  }
}

export function isolationPlatform(): boolean {
  return process.arch === 'x64' && (windows || process.platform === 'linux' && (process.getuid?.() ?? 0) !== 0)
}

// Exercise the actual platform launcher without a workspace or user code.
export async function isolationAvailable(python: string): Promise<boolean> {
  if (!isolationPlatform() || !isAbsolute(python)) return false
  const box = windows ? await mkdtemp(join(tmpdir(), 'kd1-probe-')) : '/'
  try {
    const { argv: [file, ...argv], cleanup } = await command(python, 'probe', box)
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const child = execFile(file!, argv, {
      cwd: box, env: launcherEnv(), windowsHide: true, timeout: windows ? 90000 : 5000, killSignal: 'SIGKILL', maxBuffer: 4096,
    }, (error, stdout) => resolve(!error && stdout === 'ready'))
    child.stdin?.end()
    const ready = await promise
    if (!ready) await cleanup?.()
    return ready
  } catch (error) {
    if (windows && error instanceof Error && 'code' in error && error.code === 'python_unavailable') return false
    throw error
  } finally {
    if (windows) await rm(box, { force: true, recursive: true, maxRetries: 3 })
  }
}
