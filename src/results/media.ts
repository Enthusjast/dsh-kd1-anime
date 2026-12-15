import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { Failure } from '../contracts.js'
import type { Result } from '../contracts.js'
import type { Media } from '../protocol.js'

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

async function verified(path: string, meta: Pick<Media, 'bytes' | 'sha256'>) {
  const bytes = await bounded(path, 32 * 1024 * 1024)
  if (bytes.length !== meta.bytes || digest(bytes) !== meta.sha256) {
    throw new Failure('invalid_file', '实验产物摘要不匹配。')
  }
  return bytes
}

export async function readImage(result: Exclude<Result, { output: 'data' }>) {
  return verified(result.path, result)
}

export async function verify(path: string, media: Media) {
  const data = await verified(path, media)
  const bad = new Failure('invalid_media', '渲染产物格式或尺寸错误。')
  if (media.path === 'result.png') {
    // Bound dimensions before the decoder allocates pixel storage.
    if (data.length < 33 || data.readUInt32BE(16) !== media.width || data.readUInt32BE(20) !== media.height) throw bad
    try { PNG.sync.read(data, { checkCRC: true }) } catch { throw bad }
  } else {
    // The worker decoded every frame with PyAV before hashing. Check the container here as well.
    const boxes = new Set<string>()
    let pos = 0
    while (pos + 8 <= data.length) {
      const length = data.readUInt32BE(pos)
      if (length < 8) throw bad
      boxes.add(data.toString('ascii', pos + 4, pos + 8))
      pos += length
    }
    if (pos !== data.length || !['ftyp', 'moov', 'mdat'].every(t => boxes.has(t))) throw bad
  }
}
