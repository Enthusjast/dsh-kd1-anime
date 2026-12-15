import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Config } from './contracts.js'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
export const environment = join(homedir(), '.local', 'share', 'dsh-kd1-anime', version)

export function config(raw: unknown = {}): Config {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).some(k => !['python', 'timeoutMs'].includes(k))) {
    throw new Error('kd1: 配置只能包含 python 与 timeoutMs')
  }
  const executable = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
  const { python = join(environment, executable), timeoutMs = 120000 } = raw as Partial<Config>
  if (typeof python !== 'string' || !isAbsolute(python) || python.includes('\0')) {
    throw new Error('kd1: python 必须是专用解释器绝对路径')
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 600000) {
    throw new Error('kd1: timeoutMs 必须为 100 至 600000 之间的整数')
  }
  return { python, timeoutMs }
}
