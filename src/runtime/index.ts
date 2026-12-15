import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  classifyRunnerFailure, isRunnerSpawnFailure, matchesSignature,
  SandboxPreparationError, SandboxUnavailableError, type ConfinedArgv,
} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import {
  scrubbedParentEnv, SubprocessError, SubprocessExecutableNotFoundError,
  type SubprocessHandle,
} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-working-directory'
import { Failure, type Config } from '../contracts.js'

const requestLimit = 64 * 1024
const responseLimit = 256 * 1024
const diagnosticLimit = 16 * 1024

function sandboxUnavailable() {
  return new Failure('sandbox_unavailable', process.platform === 'win32'
    ? '当前 Windows 文件沙箱不提供完整约束。插件未执行绘图，可直接讲解或交付未运行的源码。'
    : '本机沙箱无法完整执行文件权限策略。请检查 dsh 沙箱配置，并确认解释器和依赖不在被隔离的 /tmp 下。')
}

function requireLocal(ctx: Context, agent: Agent) {
  if (ctx.workingDirectory.host(agent.session) !== undefined) {
    throw new Failure('remote_workspace', '只支持本地工作区。请先切换到本机目录。')
  }
}

function permissions(ctx: Context, agent: Agent) {
  requireLocal(ctx, agent)
  const { mode, workspaceRoot, sessionId } = ctx.sandboxPolicy.resolve({ session: agent.session })
  if (mode === 'read-only') throw new Failure('read_only', '当前会话只读，无法保存实验和图像。')
  if (mode === 'danger-full-access') return { workspaceRoot }
  const sandbox = ctx.get('sandbox')
  if (!sandbox) throw sandboxUnavailable()
  return { workspaceRoot, sandbox, sessionId }
}

async function physical(path: string) {
  if (!isAbsolute(path)) throw new Failure('workspace_unavailable', '工作目录必须是本机绝对路径。')
  try {
    return await realpath(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EACCES') {
      throw new Failure('permission_denied', '没有访问实验目录的权限。')
    }
    throw new Failure('workspace_unavailable', '工作目录不存在或无法解析。请重新选择工作区。')
  }
}

export async function workspace(ctx: Context, agent: Agent, signal: AbortSignal, readOnly = false): Promise<string> {
  signal.throwIfAborted()
  requireLocal(ctx, agent)
  // ensure 可以恢复已消失的工作目录；写入权限必须针对恢复后的目录判断。
  const directory = await ctx.workingDirectory.ensure(agent, signal)
  signal.throwIfAborted()
  const policy = readOnly ? ctx.sandboxPolicy.resolve({ session: agent.session }) : permissions(ctx, agent)
  if (policy.workspaceRoot !== directory) {
    throw new Failure('permission_denied', '工作区已切换，请在当前工作区重试。')
  }
  const root = await physical(directory)
  signal.throwIfAborted()
  return root
}

function environment(cwd: string): NodeJS.ProcessEnv {
  // dsh 合并而非替换 env；包括代理在内的宿主默认项都需要显式删除。
  const env: NodeJS.ProcessEnv = Object.create(null)
  for (const key of Object.keys(scrubbedParentEnv())) env[key] = undefined
  return Object.assign(env, {
    HOME: cwd, TMPDIR: cwd, XDG_RUNTIME_DIR: cwd, XDG_CACHE_HOME: cwd,
    ...(process.platform === 'win32' ? {
      SystemRoot: process.env.SystemRoot, USERPROFILE: cwd, TEMP: cwd, TMP: cwd,
      LOCALAPPDATA: cwd, APPDATA: cwd, PATH: `${process.env.SystemRoot}\\System32`,
    } : { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' }),
    OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', LP_NUM_THREADS: '2',
  })
}

async function collect(handle: SubprocessHandle, confined?: ConfinedArgv): Promise<string> {
  let outcome
  try {
    outcome = await handle.done
  } finally {
    // 主进程退出并不代表它启动的进程都已释放文件。这里不能用已取消的信号等待。
    handle.terminate()
    await handle.waitForExit()
  }
  const { exitCode, signal } = outcome
  if (exitCode !== 0 || signal !== null) {
    const stderr = handle.collected.stderr!.readFrom(0).text
    if (confined) {
      if (classifyRunnerFailure(exitCode, stderr, confined.runnerFailureRules)) throw sandboxUnavailable()
      if (matchesSignature(exitCode, stderr, confined.denialSignatures)) {
        throw new Failure('permission_denied', '文件操作被本机会话的沙箱拒绝。')
      }
    }
    if (stderr.includes('No module named') || stderr.includes('ModuleNotFoundError:')) {
      throw new Failure('python_unavailable', 'Python 环境缺少绘图模块，请用 kd1-env doctor 检查依赖。')
    }
    throw new Failure('worker_failed', `绘图进程异常退出（${signal ?? `退出码 ${exitCode}`}）。请用 kd1-env doctor 检查环境。`)
  }
  const stdout = handle.collected.stdout!.readFrom(0)
  if (stdout.lossy) throw new Failure('response_too_large', '绘图进程响应超过大小限制。')
  if (!stdout.text.trim()) throw new Failure('invalid_response', '绘图进程没有返回结果。')
  return stdout.text
}

export async function run(
  ctx: Context, agent: Agent, signal: AbortSignal, config: Config, cwd: string, input: string,
): Promise<string> {
  signal.throwIfAborted()
  if (Buffer.byteLength(input) > requestLimit) throw new Failure('invalid_arguments', '实验请求超过大小限制。')
  const deadline = new AbortController()
  const control = AbortSignal.any([signal, deadline.signal])
  const timer = setTimeout(() => deadline.abort(new Failure('timeout', '绘图超时，请缩短动画或改用静图。')), config.timeoutMs)
  let confined: ConfinedArgv | undefined
  try {
    const { workspaceRoot, sandbox, sessionId } = permissions(ctx, agent)
    const root = await physical(workspaceRoot)
    const child = relative(root, cwd)
    if (!child || isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`) || await physical(cwd) !== cwd) {
      throw new Failure('permission_denied', '渲染目录必须在当前工作区内，且不能经过符号链接。')
    }
    const python = await ctx.subprocess.resolveExecutable(config.python, undefined, control)
    // -B suppresses writes but still reads old bytecode. Use the fresh attempt as its cache root.
    const argv = [python, '-I', '-B', '-X', `pycache_prefix=${cwd}`, '-m', 'dsh_kd1_anime']
    if (sandbox) {
      // 只授予本次尝试目录；无需写入基准修订、其他实验或会话的额外授权目录。
      confined = await sandbox.confine(argv, { mode: 'workspace-write', workspaceRoot: cwd, sessionId }, control)
      if (confined.enforcement !== 'full') throw sandboxUnavailable()
    }
    control.throwIfAborted()
    const handle = ctx.subprocess.spawn({
      argv: confined ? confined.argv : argv,
      cwd, env: environment(cwd), signal: control, graceMs: 500,
      stdio: {
        stdin: { data: input },
        stdout: { maxBytes: responseLimit },
        stderr: { maxBytes: diagnosticLimit },
      },
    })
    const response = await collect(handle, confined)
    control.throwIfAborted()
    return response
  } catch (error) {
    control.throwIfAborted()
    if (error instanceof Failure) throw error
    if (error instanceof SandboxUnavailableError || error instanceof SandboxPreparationError ||
        (confined && isRunnerSpawnFailure(error, confined.argv[0], cwd))) throw sandboxUnavailable()
    if (error instanceof SubprocessExecutableNotFoundError) {
      throw new Failure('python_unavailable', '找不到可执行的 Python，请检查解释器路径或运行 kd1-env setup。')
    }
    if (error instanceof SubprocessError || (error as NodeJS.ErrnoException)?.syscall?.startsWith('spawn ')) {
      throw new Failure('worker_failed', '无法启动或管理绘图进程，请检查执行权限和本地运行环境。')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
