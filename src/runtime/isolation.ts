import { lstat, mkdir, mkdtemp, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { bounded } from '../results/media.js'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { command, isolationPlatform, launcherEnv } from './capability.js'
import { Failure, type Config } from '../contracts.js'
import { invalidMedia, sheetNames, type SceneRequest } from '../scenes/protocol.js'
import { workspace } from './index.js'

const MiB = 1024 * 1024

function denied() {
  return new Failure('execution_denied', process.platform === 'win32' ?
    '无法建立 Windows AppContainer 隔离。请检查本机 Python 环境、临时目录权限及系统隔离策略。' :
    '无法建立原生场景隔离。请检查启用设置、Linux 用户命名空间、bubblewrap、seccomp 和专用 Python 环境。')
}

async function sheetInputs(cwd: string, request: SceneRequest) {
  if (Reflect.ownKeys(request).some(key => key !== 'action' && key !== 'sampleCount')) invalidMedia()
  const names = sheetNames(request.sampleCount ?? 0)
  const entries = await readdir(cwd)
  if (entries.length !== names.length || entries.some(name => !names.includes(name))) invalidMedia()
  for (const name of names) {
    const info = await lstat(join(cwd, name))
    if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > 16 * MiB) invalidMedia()
  }
  return names
}

async function outputs(cwd: string, action: SceneRequest['action'], sheets?: string[]) {
  const dir = join(cwd, 'out')
  if (await realpath(dir) !== dir) invalidMedia()
  const media = action === 'measure' ? undefined : action === 'inspect' || action === 'sheets' ? /^sheet(?:-[2-6])?\.png$/ :
    action === 'render' ? /^video\.mp4$/ : action === 'verify' ? /^(?:poster|review-[1-4])\.png$/ : /^frame\.png$/
  let report = false
  let mediaBytes = 0
  let pages = 0
  for (const name of await readdir(dir)) {
    const file = join(dir, name)
    const info = await lstat(file)
    const max = name === 'report.json' ? 64 * 1024 : name === 'video.mp4' ? 32 * MiB : 16 * MiB
    if ((name !== 'report.json' && !media?.test(name)) || !info.isFile() || info.nlink !== 1 || info.size > max) invalidMedia()
    if (!info.size) await unlink(file)
    else if (name === 'report.json') report = true
    else if (sheets) {
      if (!sheets.includes(name)) invalidMedia()
      pages++
    } else mediaBytes += info.size
  }
  if (!report || (sheets && pages !== sheets.length) || (action === 'verify' && mediaBytes > 32 * MiB)) invalidMedia()
}

export async function isolate(
  ctx: Context, agent: Agent, signal: AbortSignal, config: Config, cwd: string, request: SceneRequest,
): Promise<void> {
  signal.throwIfAborted()
  if (!('pythonScenes' in config) || config.pythonScenes !== true || !isolationPlatform() || !isAbsolute(config.python)) throw denied()
  let box: string | undefined
  const deadline = new AbortController()
  const control = AbortSignal.any([signal, deadline.signal])
  const timer = setTimeout(() => deadline.abort(new Failure('timeout', '场景处理超时，请缩短动画或减少采样。')), config.timeoutMs)
  try {
    const current = await workspace(ctx, agent, control)
    const attempts = join(current, 'kd1-experiments', 'attempts')
    if (!cwd.startsWith(attempts + sep) || await realpath(cwd) !== cwd) {
      throw new Failure('permission_denied', '场景只能在当前工作区的独立尝试目录中执行。')
    }
    // Never grant the workspace to the worker, even in danger-full-access.
    const { mode } = ctx.sandboxPolicy.resolve({ session: agent.session })
    if (mode !== 'danger-full-access' && mode !== 'workspace-write') throw denied()
    const sheets = request.action === 'sheets' ? await sheetInputs(cwd, request) : undefined
    const env: NodeJS.ProcessEnv = Object.create(null)
    for (const key of Object.keys(scrubbedParentEnv())) env[key] = undefined
    Object.assign(env, launcherEnv())
    if (process.platform === 'win32') {
      // ACLs apply only to fresh private copies, never the workspace or linked user files.
      box = await mkdtemp(join(await realpath(tmpdir()), 'kd1-scene-'))
      if (sheets) {
        for (const name of sheets) {
          control.throwIfAborted()
          await writeFile(join(box, name), await bounded(join(cwd, name), 16 * MiB), { flag: 'wx', signal: control })
        }
      } else {
        const input = request.action === 'png' ? 'input.png' : ['verify', 'decode'].includes(request.action) ? 'input.mp4' : 'scene.py'
        await writeFile(join(box, input), await bounded(join(cwd, input), input === 'scene.py' ? 128 * 1024 : 32 * MiB), { flag: 'wx', signal: control })
      }
      if (request.assets?.length) {
        await mkdir(join(box, 'assets'))
        for (const asset of request.assets) {
          if (!/^[A-Za-z0-9_-]{1,64}\.(png|jpg|csv|json)$/.test(asset)) throw denied()
          await writeFile(join(box, 'assets', asset), await bounded(join(cwd, asset), 4 * MiB), { flag: 'wx', signal: control })
        }
      }
    }
    const { argv, cleanup } = await command(config.python, request.action, box ?? cwd, request.assets, request.sampleCount)
    control.throwIfAborted()
    if (await workspace(ctx, agent, control) !== current || !config.pythonScenes) throw denied()
    const handle = ctx.subprocess.spawn({
      argv, cwd: box ?? '/', env, signal: control, graceMs: 250,
      stdio: { stdin: { data: JSON.stringify(request) }, stdout: { maxBytes: 16 }, stderr: { maxBytes: 1024 } },
    })
    let outcome
    let ready = false
    try {
      outcome = await handle.done
      ready = handle.collected.stdout!.readFrom(0).text === 'ready'
    } finally {
      handle.terminate()
      await handle.waitForExit()
      if (!ready || outcome?.exitCode !== 0 || outcome.signal !== null) await cleanup?.()
    }
    control.throwIfAborted()
    if (!ready) throw denied()
    if (outcome.exitCode !== 0 || outcome.signal !== null) {
      throw new Failure('worker_failed', '场景进程异常结束或超过资源限制。未采纳其输出。')
    }
    if (sheets && (await workspace(ctx, agent, control) !== current || !config.pythonScenes)) throw denied()
    await outputs(box ?? cwd, request.action, sheets)
    if (box) {
      const folder = join(cwd, 'out')
      await mkdir(folder)
      for (const name of await readdir(join(box, 'out'))) {
        control.throwIfAborted()
        const data = await bounded(join(box, 'out', name), name === 'report.json' ? 64 * 1024 : sheets ? 16 * MiB : 32 * MiB)
        await writeFile(join(folder, name), data, { flag: 'wx', signal: control })
      }
    }
    control.throwIfAborted()
  } catch (error) {
    control.throwIfAborted()
    if (error instanceof Failure) throw error
    throw denied()
  } finally {
    clearTimeout(timer)
    if (box) await rm(box, { recursive: true, force: true, maxRetries: 3 })
  }
}
