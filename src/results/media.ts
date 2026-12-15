import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { Failure, type Preview } from '../contracts.js'

export function digest(data: string | Buffer) {
  return createHash('sha256').update(data).digest('hex')
}

export function hasCode(error: unknown, ...codes: string[]) {
  return error instanceof Error && 'code' in error && codes.includes(String(error.code))
}

function unsafe(): never {
  throw new Failure('unsafe_path', '实验路径包含链接、非普通文件或越界目录。')
}

// Call in component order, starting at the canonical host workspace. Never mkdir -p across user entries.
export async function directory(path: string, create = false) {
  if (create) {
    try { await mkdir(path, { mode: 0o700 }) }
    catch (error) { if (!hasCode(error, 'EEXIST')) throw error }
  }
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) unsafe()
  return path
}

export async function bounded(path: string, max: number) {
  if (await realpath(path) !== path) unsafe()
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1) unsafe()
    if (process.platform === 'linux') {
      if (await realpath(`/proc/self/fd/${handle.fd}`) !== path) unsafe()
    } else {
      // Desktop platforms without procfs: compare the opened handle to the canonical directory entry.
      const entry = await lstat(path, { bigint: true })
      const opened = await handle.stat({ bigint: true })
      if (!entry.isFile() || !entry.ino || entry.ino !== opened.ino || entry.dev !== opened.dev ||
          await realpath(path) !== path) unsafe()
    }
    if (info.size <= 0 || info.size > max) throw new Failure('invalid_file', '文件为空或超过大小上限。')
    const bytes = Buffer.allocUnsafe(info.size)
    let n = 0
    while (n < bytes.length) {
      const { bytesRead } = await handle.read(bytes, n, bytes.length - n)
      if (!bytesRead) throw new Failure('invalid_file', '读取实验文件时内容发生变化。')
      n += bytesRead
    }
    return bytes
  } finally { await handle.close() }
}

export async function readImage(meta: Preview) {
  const bytes = await bounded(meta.path, 16 * 1024 * 1024)
  if (bytes.length !== meta.bytes || digest(bytes) !== meta.sha256) {
    throw new Failure('invalid_file', '实验产物摘要不匹配。')
  }
  return bytes
}

