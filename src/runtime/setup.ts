import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { config, environment, root, version } from '../config.js'
import { Failure } from '../contracts.js'
import { provisionUv } from './uv.js'

const timeout = 10 * 60_000
const base = dirname(environment)
const project = join(root, 'python')
const python = config().python
const check = `import sys, importlib.metadata as md
assert sys.version_info[:2] == (3, 13) and md.version('dsh-kd1-anime') == '${version}'
from dsh_kd1_anime.doctor import check_installation
check_installation()
if sys.platform == 'win32':
    from pathlib import Path
    from dsh_kd1_anime import windows
    package = Path(windows.__file__).parent
    shipped = Path(sys.argv[1])
    for file in shipped.rglob('*.py'):
        assert (package / file.relative_to(shipped)).read_bytes() == file.read_bytes()`

// Installation is plugin maintenance, never a command supplied by a workspace or a model.
function installationEnv() {
  const env: NodeJS.ProcessEnv = {
    UV_PROJECT_ENVIRONMENT: environment, UV_PYTHON_INSTALL_DIR: join(base, 'python'),
    UV_PYTHON_BIN_DIR: join(base, 'bin'), UV_NO_PROGRESS: '1', UV_NO_MODIFY_PATH: '1',
    OPENBLAS_NUM_THREADS: '1',
  }
  for (const key of ['HOME', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'all_proxy',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'UV_CACHE_DIR']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

async function launch(file: string, args: string[], signal: AbortSignal) {
  signal.throwIfAborted()
  const child = spawn(file, args, {
    cwd: base, windowsHide: true, env: installationEnv(), stdio: ['ignore', 'ignore', 'pipe'],
  })
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', text => { diagnostic = (diagnostic + text).slice(-4096) })
  const stop = () => child.kill('SIGKILL')
  signal.addEventListener('abort', stop, { once: true })
  try {
    const [code] = await once(child, 'close')
    signal.throwIfAborted()
    if (code !== 0 && /No space left|disk full|os error (28|112)\b/i.test(diagnostic)) {
      throw new Failure('storage_full', '绘图环境安装失败，用户目录磁盘空间不足。')
    }
    return code === 0
  } finally { signal.removeEventListener('abort', stop) }
}

async function usable(signal: AbortSignal) {
  try {
    return await launch(python, ['-I', '-B', '-c', check, join(project, 'src', 'dsh_kd1_anime')], signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

// Distinct desktop and Web processes may share HOME. Publish readiness only after an import smoke test.
async function install(signal: AbortSignal) {
  await mkdir(base, { recursive: true, mode: 0o700 })
  const marker = join(environment, '.kd1-ready')
  const lock = environment + '.installing'
  for (;;) {
    signal.throwIfAborted()
    try {
      await mkdir(lock, { mode: 0o700 })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const info = await stat(lock).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err
      })
      if (info && Date.now() - info.mtimeMs > timeout + 30_000) {
        // Leave stale content untouched after a crash.
        await rename(lock, lock + '.abandoned-' + Date.now())
      } else await delay(500, undefined, { signal })
    }
  }
  try {
    const installed = await readFile(marker, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (installed === version && await usable(signal)) return
    await rm(marker, { force: true })
    const uv = await provisionUv(join(base, 'bootstrap'), lock, signal)
    const success = await launch(uv, ['sync', '--project', project, '--frozen', '--no-dev', '--no-editable',
      '--no-config', '--managed-python', '--python', '3.13', ...(installed ? ['--reinstall'] : [])], signal)
    if (!success) throw new Failure('python_setup_failed', '自动安装 Python 3.13 或绘图依赖失败。请检查 GitHub、PyPI 的连接和用户目录权限后重试。')
    if (!await usable(signal)) throw new Failure('python_setup_failed', '绘图环境已下载，但无法加载 Python 3.13 或 ManimGX 依赖。请检查系统架构及运行库。')
    await writeFile(marker, version, { signal })
  } finally { await rm(lock, { recursive: true, force: true }) }
}

export class PythonSetup {
  private readonly shutdown = new AbortController()
  private pending?: Promise<void>

  private async prepare() {
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(timeout)])
    try { await install(signal) }
    catch (error) {
      this.shutdown.signal.throwIfAborted()
      if (signal.aborted) throw new Failure('python_setup_timeout', '自动准备绘图环境超时，请检查网络后重试。')
      if (error instanceof Failure) throw error
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown'
      throw new Failure('python_setup_failed', `自动准备绘图环境失败（${code}），请检查用户目录权限和可用空间。`)
    }
  }

  start() {
    this.pending ??= this.prepare().catch(error => {
      this.pending = undefined
      throw error
    })
    return this.pending
  }

  async wait(signal: AbortSignal) {
    signal.throwIfAborted()
    // Cancelling a single tool stops its wait, not another caller's installation.
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    try { await Promise.race([this.start(), cancelled.promise]) }
    finally { signal.removeEventListener('abort', abort) }
  }

  async close() {
    this.shutdown.abort()
    await this.pending?.catch(() => undefined)
  }
}
