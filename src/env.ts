#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from './config.js'
import { PythonSetup } from './runtime/setup.js'
import { workerIdentity } from './runtime/identity.js'
import { isolationAvailable, isolationPlatform } from './runtime/capability.js'

function invoke(file: string, args: string[], cwd: string) {
  const result = spawnSync(file, args, {
    stdio: 'inherit', cwd, timeout: 300000,
    env: { ...process.env, PYTHONHOME: undefined, PYTHONPATH: undefined },
  })
  if (result.error) console.error(result.error.message)
  return result.status === 0
}

const [, , command, target] = process.argv
if (command === 'setup' && !isolationPlatform()) {
  console.error('此平台不支持原生场景隔离，未安装绘图环境。仍可直接讲解、编写源码和查询历史。')
  process.exitCode = 1
} else if (command === 'setup') {
  try {
    await new PythonSetup().start()
    console.log('绘图环境已就绪：' + config().python)
  } catch (error) {
    console.error((error as Error).message)
    process.exitCode = 1
  }
} else if (command === 'doctor') {
  const { python } = config({ python: target })
  const cwd = mkdtempSync(join(tmpdir(), 'kd1-doctor-'))
  try {
    const checks = [
      ['Python 3.13 / 3.14', ['-c', 'import sys; print(sys.version); sys.exit(sys.version_info[:2] not in [(3,13),(3,14)])']],
      ['工作进程及依赖', ['-m', 'dsh_kd1_anime.doctor', 'install']],
      ['中文与公式静图', ['-m', 'dsh_kd1_anime.doctor', 'png']],
      ['短视频编码', ['-m', 'dsh_kd1_anime.doctor', 'mp4']],
    ] as const
    for (const [label, args] of checks) {
      console.log(label, python)
      if (!invoke(python, ['-I', '-B', ...args], cwd)) {
        console.error(label + '失败；检查解释器路径，运行 kd1-env setup，并检查 Vulkan 或软件后端。')
        process.exitCode = 1
        break
      }
    }
    const ready = await isolationAvailable(python)
    console.log('用户场景隔离：' + (ready ? '可用，仍需 profile 显式启用 pythonScenes 和本地写入授权。' : '不可用，禁止执行用户源码。'))
    if (!ready) process.exitCode = 1
    else {
      console.log('环境指纹：', await workerIdentity(python))
      console.log('kd1_scene: inspect (parameters, fast/standard/thorough), frame, render, measure, describe, select, notes')
    }
  } finally { rmSync(cwd, { recursive: true, force: true }) }
} else {
  console.error('kd1-env setup | doctor [绝对路径/python]')
  process.exitCode = 2
}
