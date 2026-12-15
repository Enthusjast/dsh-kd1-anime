#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config, environment, root } from './config.js'

function invoke(file: string, args: string[], cwd: string) {
  const result = spawnSync(file, args, {
    stdio: 'inherit', cwd, timeout: 300000,
    env: { ...process.env, PYTHONHOME: undefined, PYTHONPATH: undefined, UV_PROJECT_ENVIRONMENT: environment },
  })
  if (result.error) console.error(result.error.message)
  return result.status === 0
}

const [, , command, target] = process.argv
if (command === 'setup') {
  if (!invoke('uv', ['sync', '--project', join(root, 'python'), '--frozen', '--no-dev',
    '--no-editable', '--reinstall-package', 'dsh-kd1-anime', '--python', '3.13'], root)) {
    console.error('请安装 uv 并检查 Python 3.13、PyPI 连接和目录权限。TokenWorks 0.3.2 自带的 Python 3.12 不满足 ManimGX 要求。')
    process.exitCode = 1
  } else console.log('已安装：' + config().python)
} else if (command === 'doctor') {
  const { python } = config({ python: target })
  const cwd = mkdtempSync(join(tmpdir(), 'kd1-doctor-'))
  try {
    const checks = [
      ['Python 3.13 / 3.14', ['-c', 'import sys; print(sys.version); sys.exit(sys.version_info[:2] not in [(3,13),(3,14)])']],
      ['工作进程及依赖', ['-c', 'import dsh_kd1_anime, manimgx, numpy, PIL, fastjsonschema, av']],
      ['中文与公式静图', ['-m', 'dsh_kd1_anime.doctor', 'png']],
      ['短视频编码', ['-m', 'dsh_kd1_anime.doctor', 'mp4']],
    ] as const
    for (const [label, args] of checks) {
      console.log(label, python)
      if (!invoke(python, ['-I', ...args], cwd)) {
        console.error(label + '失败；检查解释器路径，运行 kd1-env setup，并检查 Vulkan 或软件后端。')
        process.exitCode = 1
        break
      }
    }
    if (spawnSync('ffmpeg', ['-version']).status !== 0) console.log('未安装 FFmpeg CLI，仅扩展媒体功能不可用。')
  } finally { rmSync(cwd, { recursive: true, force: true }) }
} else if (command === 'clear-cache' && target) {
  const artifacts = join(realpathSync(target), 'kd1-experiments', 'artifacts')
  if (realpathSync(artifacts) !== artifacts) throw new Error('拒绝清理通过链接指向的产物目录。')
  let count = 0
  for (const entry of readdirSync(artifacts, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue
    unlinkSync(join(artifacts, entry.name))
    count++
  }
  console.log(`已清除 ${count} 条复用索引。修订和媒体文件已保留。`)
} else {
  console.error('kd1-env setup | doctor [绝对路径/python] | clear-cache 工作区')
  process.exitCode = 2
}
