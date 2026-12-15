import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { version, type PluginConfig } from '../config.js'
import { isolationAvailable, isolationPlatform, launcherEnv } from '../runtime/capability.js'
import { narrationAvailable } from './narration.js'

export async function diagnose(settings: PluginConfig, active: boolean, signal: AbortSignal) {
  const supported = isolationPlatform()
  const facts = { version, platform: `${process.platform} ${process.arch}`, node: process.versions.node,
    enabled: settings.pythonScenes, supported, checks: {} as Record<string, boolean> }
  if (!active || !facts.enabled || !supported) return facts
  const cwd = await mkdtemp(join(tmpdir(), 'kd1-doctor-'))
  try {
    facts.checks.isolation = await isolationAvailable(settings.python)
    for (const name of ['install', 'png', 'mp4']) {
      signal.throwIfAborted()
      try {
        await promisify(execFile)(settings.python, ['-I', '-B', '-m', 'dsh_kd1_anime.doctor', name], {
          cwd, env: { ...launcherEnv(), OPENBLAS_NUM_THREADS: '1', TEMP: cwd, TMP: cwd, HOME: cwd },
          windowsHide: true, signal, timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 65536,
        })
        facts.checks[name] = true
      } catch {
        facts.checks[name] = false
        if (name === 'install') break
      }
    }
    facts.checks.voice = await narrationAvailable(signal)
    return facts
  } finally { await rm(cwd, { force: true, recursive: true, maxRetries: 3 }) }
}
