import { watch } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { PNG } from 'pngjs'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { root } from '../src/config.js'
import { isolate } from '../src/runtime/isolation.js'
import { isolationAvailable } from '../src/runtime/capability.js'
import type { SceneRequest } from '../src/scenes/protocol.js'

const environment = join(root, 'python', '.venv')
const python = join(environment, 'bin', 'python')
const available = await isolationAvailable(python)
const strict = process.env.KD1_REQUIRE_ISOLATION === '1'
const inspect = { action: 'inspect', sceneClass: 'Demo' } as const
const example = `from manimgx import *
class Demo(Scene):
    def construct(self):
        self.add(Text("测试"))
        self.wait(0.1)
`

async function session() {
  const ctx = new Context()
  const processes = await ctx.plugin(LocalSubprocessRuntime)
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'kd1 isolated-')))
  onTestFinished(async () => {
    await processes.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const attempts = join(dir, 'kd1-experiments', 'attempts')
  await mkdir(attempts, { recursive: true, mode: 0o700 })
  const state = { mode: 'danger-full-access' as SandboxMode, remote: false }
  ctx.provide('workingDirectory', {
    host: () => state.remote ? { id: 'ssh', cwd: dir } : undefined,
    ensure: async () => dir,
  })
  ctx.provide('sandboxPolicy', { resolve: () => ({ workspaceRoot: dir, mode: state.mode }) })
  const agent = { session: { id: 'test' } } as Agent
  const config = { python, timeoutMs: 15000, pythonScenes: true }
  const controller = new AbortController()
  const run = async (cwd: string, request: SceneRequest = inspect) => {
    await isolate(ctx, agent, controller.signal, config, cwd, request)
    return join(cwd, 'out')
  }
  const stage = async (data?: Buffer | string, name = 'scene.py') => {
    const cwd = await mkdtemp(join(attempts, 'scene-'))
    if (data !== undefined) await writeFile(join(cwd, name), data, { flag: 'wx', mode: 0o400 })
    return cwd
  }
  return { ctx, dir, state, config, controller, run, stage }
}

it('缺少专用解释器时不降级到系统 Python；未显式启用时不启动', async () => {
  const s = await session()
  const cwd = await s.stage(example)
  s.config.python = join(s.dir, 'missing', 'bin', 'python')
  expect(await isolationAvailable(s.config.python)).toBe(false)
  await expect(s.run(cwd)).rejects.toMatchObject({ code: 'execution_denied' })
  s.config.python = python
  s.config.pythonScenes = false
  await expect(s.run(cwd)).rejects.toMatchObject({ code: 'execution_denied' })
  expect(await readdir(cwd)).toEqual(['scene.py'])
})

if (!available && !strict) console.warn('未验收：此主机缺少原生场景 Linux 隔离环境。')
describe.skipIf(!available && !strict)('真实 Linux 隔离（严格模式不可跳过）', () => {
  it('数值操作也隔离顶层代码，仅挂载报告，求值异常不泄露内容', async () => {
    const s = await session()
    const request = { action: 'measure', sceneClass: 'Demo', at: 1, duration: 2 } as const
    const source = `import os, resource, socket
assert os.getpid() == 1 and set(os.listdir('out')) == {'report.json'}
assert resource.getrlimit(resource.RLIMIT_FSIZE) == (65536, 65536)
try: socket.socket()
except OSError: pass
else: raise AssertionError
${example}
def measure(t):
    if t == 0:
        raise RuntimeError('private')
    return {'physicalTime': t, 'conditions': 't > 0', 'method': 'identity', 'values': {'t': {'unit': 's', 'value': t}}}
`
    const cwd = await s.stage(source)
    s.state.mode = 'read-only'
    await expect(s.run(cwd, request)).rejects.toMatchObject({ code: 'read_only' })
    s.state.mode = 'danger-full-access'
    const out = await s.run(cwd, request)
    expect(await readdir(out)).toEqual(['report.json'])
    expect(JSON.parse(await readFile(join(out, 'report.json'), 'utf8')).measurement.values.t).toEqual({ unit: 's', value: 1 })
    const failed = await s.run(await s.stage(source), { ...request, at: 0 })
    const report = await readFile(join(failed, 'report.json'), 'utf8')
    expect(JSON.parse(report).diagnostics).toEqual([{ code: 'measurement_failed' }])
    expect(report).not.toContain('private')
  }, 15000)

  it('支持显式选择的绝对 venv 路径', async () => {
    const s = await session()
    await symlink(environment, join(s.dir, 'custom venv'))
    s.config.python = join(s.dir, 'custom venv', 'bin', 'python')
    expect(await isolationAvailable(s.config.python)).toBe(true)
    const out = await s.run(await s.stage('class Demo('))
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'))
    expect(report.diagnostics).toEqual([{ code: 'syntax_error', sourceLine: 1 }])
    expect(await readdir(out)).toEqual(['report.json'])
  }, 15000)

  it('不继承远程、只读、缺失沙箱或工作区外权限，不跟随链接', async () => {
    const s = await session()
    const cwd = await s.stage()
    const input = join(s.dir, 'source.py')
    await writeFile(input, example)
    s.state.remote = true
    await expect(s.run(cwd)).rejects.toMatchObject({ code: 'remote_workspace' })
    s.state.remote = false
    s.state.mode = 'read-only'
    await expect(s.run(cwd)).rejects.toMatchObject({ code: 'read_only' })
    s.state.mode = 'workspace-write'
    await expect(s.run(cwd)).rejects.toMatchObject({ code: 'sandbox_unavailable' })
    s.state.mode = 'danger-full-access'
    await expect(s.run(s.dir)).rejects.toMatchObject({ code: 'permission_denied' })
    await symlink(input, join(cwd, 'scene.py'))
    await expect(s.run(cwd)).rejects.toMatchObject({ code: 'execution_denied' })
    const linked = await s.stage()
    await link(input, join(linked, 'scene.py'))
    await expect(s.run(linked)).rejects.toMatchObject({ code: 'execution_denied' })
    const redirect = await s.stage(example)
    await symlink(s.dir, join(redirect, 'out'))
    await expect(s.run(redirect)).rejects.toMatchObject({ code: 'execution_denied' })
    expect(await readFile(input, 'utf8')).toBe(example)
  }, 15000)

  it('完整权限下的顶层导入也不能联网、派生进程、读取邻居或越界写入', async () => {
    const s = await session()
    vi.stubEnv('KD1_CANARY', 'private')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const secret = join(s.dir, 'private')
    await writeFile(secret, 'sensitive')
    const source = `import os, resource, socket
from pathlib import Path
assert os.getpid() == 1 and 'KD1_CANARY' not in os.environ
assert set(os.listdir('.')) == {'scene.py', 'out'}
assert not any(Path(name).exists() for name in ('/proc', '/run', '/home', '/etc/passwd', '/dev/dri', '/bin/sh', ${JSON.stringify(secret)}))
assert os.statvfs('/tmp').f_blocks * os.statvfs('/tmp').f_bsize <= 192 * 1024**2
for limit in ('AS', 'CPU', 'FSIZE', 'NPROC'):
    soft, hard = resource.getrlimit(getattr(resource, 'RLIMIT_' + limit))
    assert 0 < soft == hard
for operation in (os.fork, socket.socket, lambda: open('scene.py','w'), lambda: open('out/new','w'),
                  lambda: open('/deps/manimgx/__init__.py','a'), lambda: open('/outside','w'),
                  lambda: os.symlink('/tmp/fake','out/sheet.png'), lambda: os.unlink('out/report.json')):
    try: operation()
    except OSError: continue
    raise AssertionError
print('untrusted output' * 4000)
${example}`
    const cwd = await s.stage(source)
    await writeFile(join(cwd, 'neighbor'), 'secret')
    const out = await s.run(cwd)
    expect((await readdir(out)).sort()).toEqual(['report.json', 'sheet.png'])
    expect(JSON.parse(await readFile(join(out, 'report.json'), 'utf8'))).toMatchObject({ layout: 'passed', diagnostics: [] })
    expect(PNG.sync.read(await readFile(join(out, 'sheet.png'))).width).toBeGreaterThan(100)
    expect(await readFile(join(cwd, 'scene.py'), 'utf8')).toBe(source)
    expect(await readFile(secret, 'utf8')).toBe('sensitive')
  }, 20000)

  it('分镜校验只接受完整、非链接且无额外素材的固定页集', async () => {
    const s = await session()
    const request = { action: 'sheets', sampleCount: 7 } as const
    const page = PNG.sync.write(new PNG({ width: 960, height: 568 }))
    const full = PNG.sync.write(new PNG({ width: 1928, height: 1720 }))
    const external = join(s.dir, 'valid.png')
    await writeFile(external, page)
    for (const kind of ['missing', 'extra', 'symlink', 'link', 'assets', 'revoked']) {
      const cwd = await s.stage(full, 'sheet.png')
      const second = join(cwd, 'sheet-2.png')
      if (kind === 'symlink') await symlink(external, second)
      else if (kind === 'link') await link(external, second)
      else if (kind !== 'missing') await writeFile(second, page)
      if (kind === 'extra') await writeFile(join(cwd, 'sheet-3.png'), page)
      if (kind === 'revoked') s.state.mode = 'read-only'
      const call = s.run(cwd, kind === 'assets' ? { ...request, assets: ['valid.png'] } : request)
      await expect(call).rejects.toMatchObject({ code: kind === 'revoked' ? 'read_only' : 'invalid_media' })
    }
    expect(await readFile(external)).toEqual(page)
  })

  it('取消正在校验的分镜批次，不能返回部分结果', async () => {
    const s = await session()
    const full = PNG.sync.write(new PNG({ width: 1928, height: 1720 }))
    const cwd = await s.stage(full, 'sheet.png')
    for (let i = 2; i <= 6; i++) await writeFile(join(cwd, `sheet-${i}.png`), full)
    const observer = watch(cwd, (_, name) => { if (name === 'out') s.controller.abort(new Error('停止整批校验')) })
    onTestFinished(() => observer.close())
    await expect(s.run(cwd, { action: 'sheets', sampleCount: 36 })).rejects.toThrow('停止整批校验')
  }, 15000)

  it('受限工作区真实渲染，独立验证、解码和清洗画面', async () => {
    const s = await session()
    const sandbox = await s.ctx.plugin(LocalSandboxProvider)
    onTestFinished(() => sandbox.dispose())
    s.state.mode = 'workspace-write'
    const direct = await s.run(await s.stage(example), { ...inspect, action: 'frame', at: 'end' })
    const picture = PNG.sync.read(await readFile(join(direct, 'frame.png')))
    expect([picture.width, picture.height]).toEqual([1280, 720])
    const rendered = await s.run(await s.stage(example), { ...inspect, action: 'render', preset: 'draft' })
    const video = await readFile(join(rendered, 'video.mp4'))
    const verification = await s.stage(video, 'input.mp4')
    await writeFile(join(verification, 'scene.py'), 'raise RuntimeError("not an input")')
    const checked = await s.run(verification, { action: 'verify', preset: 'draft' })
    expect(JSON.parse(await readFile(join(checked, 'report.json'), 'utf8'))).toMatchObject({ width: 1280, height: 720, fps: 30, diagnostics: [] })
    const decoded = await s.run(await s.stage(video, 'input.mp4'), { action: 'decode', preset: 'draft', at: 'end' })
    const frame = await readFile(join(decoded, 'frame.png'))
    const png = await s.run(await s.stage(frame, 'input.png'), { action: 'png' })
    const image = PNG.sync.read(await readFile(join(png, 'frame.png')))
    expect([image.width, image.height]).toEqual([1280, 720])
    // The independently decoded static frame should still show the same bright strokes.
    let foreground = 0
    for (let offset = 0; offset < picture.data.length; offset += 4) {
      if (picture.data[offset]! > 180 && image.data[offset]! > 160) foreground++
    }
    expect(foreground).toBeGreaterThan(50)
  }, 30000)

  it('拒绝超限的场景报告和伪造后异常退出的场景', async () => {
    const s = await session()
    const oversized = await s.stage(`import os
with open('out/report.json', 'wb') as report: report.truncate(65537)
os._exit(0)`)
    await expect(s.run(oversized)).rejects.toMatchObject({ code: 'invalid_media' })
    const failed = await s.stage(`import os
open('out/report.json', 'w').write('{}')
os._exit(8)`)
    await expect(s.run(failed)).rejects.toMatchObject({ code: 'worker_failed' })
  }, 15000)

  it('墙钟超时和执行中撤销均不采纳提前写出的报告', async () => {
    const s = await session()
    const source = `import time
open('out/report.json', 'w').write('{}')
time.sleep(30)`
    s.config.timeoutMs = 200
    await expect(s.run(await s.stage(source))).rejects.toMatchObject({ code: 'timeout' })
    s.config.timeoutMs = 10000
    const cwd = await s.stage(source)
    const reason = new Error('撤销场景执行')
    const watcher = watch(cwd, { recursive: true }, (event, name) => {
      if (event === 'change' && name === 'out/report.json') s.controller.abort(reason)
    })
    try {
      await expect(s.run(cwd)).rejects.toBe(reason)
    } finally {
      watcher.close()
    }
  }, 15000)
})
