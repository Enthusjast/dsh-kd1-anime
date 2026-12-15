import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Config } from './contracts.js'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
// This migration retains the package version but must not replace a running pre-migration worker.
export const environment = join(homedir(), '.local', 'share', 'dsh-kd1-anime', `${version}-native`)

export type PluginConfig = Config & { pythonScenes: boolean; sceneAssets: Record<string, string> }

export function config(raw: unknown = {}): PluginConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.keys(raw).some(k => !['python', 'timeoutMs', 'pythonScenes', 'sceneAssets'].includes(k))) {
    throw new Error('kd1: 配置只能包含 python、timeoutMs、pythonScenes 和 sceneAssets')
  }
  const executable = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
  const { python = join(environment, executable), timeoutMs = 120000, pythonScenes = false } = raw as Partial<PluginConfig>
  if (typeof pythonScenes !== 'boolean') throw new Error('kd1: pythonScenes 必须为布尔值')
  if (typeof python !== 'string' || !isAbsolute(python) || python.includes('\0')) {
    throw new Error('kd1: python 必须是专用解释器绝对路径')
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 600000) {
    throw new Error('kd1: timeoutMs 必须为 100 至 600000 之间的整数')
  }
  const { sceneAssets = {} } = raw as Partial<PluginConfig>
  if (!sceneAssets || typeof sceneAssets !== 'object' || Array.isArray(sceneAssets) ||
      Object.values(sceneAssets).some(hash => typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))) {
    throw new Error('kd1: sceneAssets 必须是素材相对路径到 SHA-256 的映射')
  }
  return { python, timeoutMs, pythonScenes, sceneAssets }
}
