import { once } from 'node:events'
import { watch } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { run, workspace } from '../src/runtime/index.js'

// 真实 dsh 进程服务；用可执行的 Node 探针隔离 Python 安装和渲染依赖。
async function session() {
  const ctx = new Context()
  const processes = await ctx.plugin(LocalSubprocessRuntime)
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'kd1 runtime-')))
  onTestFinished(async () => {
    await processes.dispose()
    await rm(temp, { recursive: true, force: true })
  })
  const root = join(temp, 'workspace')
  const cwd = join(root, 'attempt')
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  const config = { python: join(temp, 'worker.cjs'), timeoutMs: 4000 }
  const state = {
    directory: root, remote: false, mode: 'danger-full-access' as SandboxMode,
  }
  const agent = { session: { id: 'test' } } as Agent
  const controller = new AbortController()
  ctx.provide('workingDirectory', {
    host: () => state.remote ? { id: 'ssh', cwd: root } : undefined,
    ensure: async () => state.directory,
  })
  ctx.provide('sandboxPolicy', {
    resolve: ({ session }: { session: Agent['session'] }) => ({
      workspaceRoot: state.directory,
      mode: session === agent.session ? state.mode : 'read-only',
    }),
  })
  return {
    ctx, temp, root, cwd, state, config, controller,
    workspace: () => workspace(ctx, agent, controller.signal),
    execute: (input = '{}', path = cwd) => run(ctx, agent, controller.signal, config, path, input),
    worker: (source: string) => writeFile(config.python, `#!${process.execPath}\n${source}\n`, { mode: 0o700 }),
  }
}

describe('本地会话权限', () => {
  it('拒绝同名远程目录、只读会话及缺少沙箱的受限会话', async () => {
    const s = await session()
    s.state.remote = true
    await expect(s.workspace()).rejects.toMatchObject({ code: 'remote_workspace' })
    s.state.remote = false
    s.state.mode = 'read-only'
    await expect(s.workspace()).rejects.toMatchObject({ code: 'read_only' })
    s.state.mode = 'workspace-write'
    await expect(s.workspace()).rejects.toMatchObject({ code: 'sandbox_unavailable' })
  })

  it('使用会话当前目录的物理路径，不在切换工作区或权限后复用旧授权', async () => {
    const s = await session()
    const alias = join(s.temp, 'alias')
    await symlink(s.root, alias)
    s.state.directory = alias
    await expect(s.workspace()).resolves.toBe(s.root)
    s.state.mode = 'read-only'
    await expect(s.execute()).rejects.toMatchObject({ code: 'read_only' })
    s.state.mode = 'danger-full-access'
    s.state.directory = join(s.temp, 'workspace-new')
    await mkdir(s.state.directory)
    await expect(s.workspace()).resolves.toBe(s.state.directory)
    await expect(s.execute()).rejects.toMatchObject({ code: 'permission_denied' })
  })

  it('不接受工作区自身、同前缀的外部目录或经符号链接到达的目录', async () => {
    const s = await session()
    const outside = `${s.root}-other`
    const link = join(s.root, 'link')
    await mkdir(outside)
    await symlink(outside, link)
    for (const path of [s.root, outside, link]) {
      await expect(s.execute('{}', path)).rejects.toMatchObject({ code: 'permission_denied' })
    }
  })

  it.each([
    ['runner failure: permission denied', 'sandbox_unavailable'],
    ['permission denied', 'permission_denied'],
  ])('按宿主规则识别 %s，不回退到未隔离的执行', async (diagnostic, code) => {
    const s = await session()
    s.state.mode = 'workspace-write'
    await s.worker('console.log("{}")')
    const sandbox = await s.ctx.plugin(LocalSandboxProvider, {
      runnerCommand: [process.execPath, '-e', `console.error(${JSON.stringify(diagnostic)}); process.exitCode = 1`, '--'],
      runnerFailureSignatures: ['runner failure:'],
    })
    try {
      await expect(s.execute()).rejects.toMatchObject({ code })
    } finally {
      await sandbox.dispose()
    }
  })
})

describe('绘图进程', () => {
  it('固定隔离模块入口，只从 stdin 接收 UTF-8 数据，不泄露父环境', async () => {
    const s = await session()
    const names = ['SSH_AUTH_SOCK', 'HTTP_PROXY', 'PYTHONPATH', 'DEEPSEEK_API_KEY', 'DSH_SESSION']
    for (const name of names) vi.stubEnv(name, 'private')
    onTestFinished(() => { vi.unstubAllEnvs() })
    await s.worker(`
      const input = require('node:fs').readFileSync(0, 'utf8')
      console.log(JSON.stringify({
        argv: process.argv.slice(2), input, cwd: process.cwd(),
        home: process.env.HOME, tmp: process.env.TMPDIR,
        inherited: ${JSON.stringify(names)}.filter(k => k in process.env),
      }))
    `)
    const input = JSON.stringify({ text: '中文；$(pwd) "$HOME"' })
    expect(JSON.parse(await s.execute(input))).toEqual({
      argv: ['-I', '-B', '-X', `pycache_prefix=${s.cwd}`, '-m', 'dsh_kd1_anime'], input, cwd: s.cwd,
      home: s.cwd, tmp: s.cwd, inherited: [],
    })
  })

  it('在启动前拒绝超出字节上限的请求，拒绝被截断但仍可解析的响应', async () => {
    const s = await session()
    await expect(s.execute(JSON.stringify('数'.repeat(22000)))).rejects.toMatchObject({ code: 'invalid_arguments' })
    await s.worker('process.stdout.write(" ".repeat(300 * 1024) + "{}")')
    await expect(s.execute()).rejects.toMatchObject({ code: 'response_too_large' })
  })

  it('报告解释器缺失和正常退出但无响应', async () => {
    const s = await session()
    await expect(s.execute()).rejects.toMatchObject({ code: 'python_unavailable' })
    await s.worker('console.log("  ")')
    await expect(s.execute()).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it.each([
    ['process.exitCode = 9', '退出码 9'],
    ['process.kill(process.pid, "SIGTERM")', 'SIGTERM'],
  ])('有输出但异常退出仍失败：%s', async (exit, detail) => {
    const s = await session()
    await s.worker(`console.log('{}'); console.error('private'.repeat(8000)); ${exit}`)
    const result = s.execute()
    await expect(result).rejects.toMatchObject({ code: 'worker_failed', message: expect.stringContaining(detail) })
    await expect(result).rejects.not.toThrow('private')
  })

  it('超时终止无响应的进程，不采纳提前写出的结果', async () => {
    const s = await session()
    // 需要 dsh 在真实进程组上从 SIGTERM 升级到 SIGKILL，不能替换宿主定时器。
    s.config.timeoutMs = 200
    await s.worker('console.log("{}"); process.on("SIGTERM", () => {}); require("node:fs").watch(".", () => {})')
    await expect(s.execute()).rejects.toMatchObject({ code: 'timeout' })
  })

  it('保留预取消的原始原因，不尝试解析解释器', async () => {
    const s = await session()
    const reason = new Error('卸载')
    s.controller.abort(reason)
    await expect(s.workspace()).rejects.toBe(reason)
    await expect(s.execute()).rejects.toBe(reason)
  })

  it('运行中取消会等待仍持有文件的子进程完成清理', async () => {
    const s = await session()
    const child = `
      const fs = require('node:fs')
      const fd = fs.openSync('output', 'w')
      process.on('SIGTERM', () => {
        fs.write(fd, 'closed', () => fs.close(fd, () => process.exit(0)))
      })
      fs.watch('.', () => {})
      fs.writeFileSync('ready', 'started')
    `
    await s.worker(`require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'ignore' })`)
    const marker = join(s.cwd, 'ready')
    await writeFile(marker, '')
    const watcher = watch(marker)
    const ready = once(watcher, 'change')
    const result = s.execute()
    try {
      await Promise.race([ready, result])
      const reason = new Error('用户取消')
      s.controller.abort(reason)
      await expect(result).rejects.toBe(reason)
      expect(await readFile(join(s.cwd, 'output'), 'utf8')).toBe('closed')
    } finally {
      watcher.close()
    }
  })
})
