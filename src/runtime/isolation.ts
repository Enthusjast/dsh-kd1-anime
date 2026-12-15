import { execFile } from 'node:child_process'
import { lstat, readdir, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { root } from '../config.js'
import { Failure, type Config } from '../contracts.js'
import { invalidMedia, type SceneRequest } from '../scenes/protocol.js'
import { workspace } from './index.js'

const launcher = join(root, 'python', 'src', 'dsh_kd1_anime', 'isolation.py')
const systemPython = '/usr/bin/python3'
const flags = ['-I', '-B', '-S', launcher]
const MiB = 1024 * 1024

export function isolationPlatform(): boolean {
  return process.platform === 'linux' && process.arch === 'x64' && (process.getuid?.() ?? 0) !== 0
}

function denied() {
  return new Failure('execution_denied', '无法建立原生场景隔离。请检查启用设置、Linux 用户命名空间、bubblewrap、seccomp 和专用 Python 环境。')
}

// Capability probe. It has no workspace, scene or request and still
// has to enter the namespaces and install the resource and syscall limits.
export async function isolationAvailable(python: string): Promise<boolean> {
  if (!isolationPlatform() || !isAbsolute(python)) return false
  const { promise, resolve } = Promise.withResolvers<boolean>()
  execFile(systemPython, [...flags, python, 'probe'], {
    cwd: '/', env: {}, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4096,
  }, (error, stdout) => resolve(!error && stdout === 'ready'))
  return promise
}

async function outputs(cwd: string, action: SceneRequest['action']) {
  const dir = join(cwd, 'out')
  if (await realpath(dir) !== dir) invalidMedia()
  const media = action === 'measure' ? undefined : action === 'inspect' ? /^sheet(?:-[2-6])?\.png$/ :
    action === 'render' ? /^video\.mp4$/ : action === 'verify' ? /^poster\.png$/ : /^frame\.png$/
  let report = false
  for (const name of await readdir(dir)) {
    const file = join(dir, name)
    const info = await lstat(file)
    const max = name === 'report.json' ? 64 * 1024 : name === 'video.mp4' ? 32 * MiB : 16 * MiB
    if ((name !== 'report.json' && !media?.test(name)) || !info.isFile() || info.nlink !== 1 || info.size > max) invalidMedia()
    if (!info.size) await unlink(file)
    else if (name === 'report.json') report = true
  }
  if (!report) invalidMedia()
}

export async function isolate(
  ctx: Context, agent: Agent, signal: AbortSignal, config: Config, cwd: string, request: SceneRequest,
): Promise<void> {
  signal.throwIfAborted()
  if (!('pythonScenes' in config) || config.pythonScenes !== true || !isolationPlatform() || !isAbsolute(config.python)) throw denied()
  const deadline = new AbortController()
  const control = AbortSignal.any([signal, deadline.signal])
  const timer = setTimeout(() => deadline.abort(new Failure('timeout', '场景处理超时，请缩短动画或减少采样。')), config.timeoutMs)
  try {
    const current = await workspace(ctx, agent, control)
    const attempts = join(current, 'kd1-experiments', 'attempts')
    if (!cwd.startsWith(attempts + '/') || await realpath(cwd) !== cwd) {
      throw new Failure('permission_denied', '场景只能在当前工作区的独立尝试目录中执行。')
    }
    // File policy is enforced by the tighter descriptor allowlist, even in
    // danger-full-access. Never use a provider fallback or grant the workspace.
    const { mode } = ctx.sandboxPolicy.resolve({ session: agent.session })
    if (mode !== 'danger-full-access' && mode !== 'workspace-write') throw denied()
    const env: NodeJS.ProcessEnv = Object.create(null)
    for (const key of Object.keys(scrubbedParentEnv())) env[key] = undefined
    control.throwIfAborted()
    const handle = ctx.subprocess.spawn({
      argv: [systemPython, ...flags, config.python, request.action, cwd, ...(request.assets ?? [])],
      cwd: '/', env, signal: control, graceMs: 250,
      stdio: { stdin: { data: JSON.stringify(request) }, stdout: { maxBytes: 16 }, stderr: { maxBytes: 1024 } },
    })
    let outcome
    try {
      outcome = await handle.done
    } finally {
      handle.terminate()
      await handle.waitForExit()
    }
    control.throwIfAborted()
    if (handle.collected.stdout!.readFrom(0).text !== 'ready') throw denied()
    if (outcome.exitCode !== 0 || outcome.signal !== null) {
      throw new Failure('worker_failed', '场景进程异常结束或超过资源限制。未采纳其输出。')
    }
    await outputs(cwd, request.action)
    control.throwIfAborted()
  } catch (error) {
    control.throwIfAborted()
    if (error instanceof Failure) throw error
    throw denied()
  } finally {
    clearTimeout(timer)
  }
}
