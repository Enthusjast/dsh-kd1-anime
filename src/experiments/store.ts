import { randomUUID } from 'node:crypto'
import { lstat, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { root, version } from '../config.js'
import { Failure, invalid } from '../contracts.js'
import { request, response } from '../protocol.js'
import type { Request, Response } from '../protocol.js'
import { bounded, digest, directory, hasCode, verify } from '../results/media.js'

export type CacheKeys = { computation: string; view: string }

// Object key order carries no meaning. Array order does: later elements are drawn on top.
function canonical(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, (value as Record<string, unknown>)[k]]))
}

// Hatch's editable install points at the checkout, not a copy in site-packages.
// Hash content rather than timestamps: hot edits can preserve both size and mtime.
async function workerFingerprint(site: string) {
  let source = site
  try {
    const path = (await readFile(join(site, '_editable_impl_dsh_kd1_anime.pth'), 'utf8')).trim()
    if (isAbsolute(path)) source = path
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
  const worker = join(source, 'dsh_kd1_anime')
  const files = await readdir(worker, { recursive: true, withFileTypes: true })
  const paths = files.filter(file => file.isFile() && file.name.endsWith('.py'))
    .map(file => join(file.parentPath, file.name)).sort()
  return Promise.all(paths.map(async path => [path, digest(await readFile(path))]))
}

export async function workerIdentity(python: string): Promise<string> {
  const interpreter = await stat(python).catch(error => {
    if (hasCode(error, 'ENOENT', 'EACCES')) throw new Failure('python_unavailable', '找不到专用解释器，请运行 kd1-env setup 或配置 python。')
    throw error
  })
  const lock = digest(await readFile(join(root, 'python/uv.lock')))
  // A venv can be rebuilt in place while its python symlink still points at the same binary.
  const folders = process.platform === 'win32' ? ['Lib'] : ['lib/python3.13', 'lib/python3.14']
  const libraries = await Promise.all(folders.map(async folder => {
    const path = join(dirname(python), '..', folder, 'site-packages')
    try {
      const info = await stat(path)
      return [folder, info.dev, info.ino, info.mtimeMs, await workerFingerprint(path)]
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error
      return null
    }
  }))
  const identity = [version, lock, python, interpreter.dev, interpreter.ino, interpreter.mtimeMs, libraries]
  return digest(JSON.stringify(identity))
}

export async function keys(input: Request, python: string) {
  const identity = await workerIdentity(python)
  const computation = digest(JSON.stringify([identity, input.protocolVersion, input.scene, input.atTime, input.parameters, input.probe], canonical))
  const view = digest(JSON.stringify([computation, input.topic, input.operation, input.base, input.output, 'zh-CN', '1280x720', 30], canonical))
  return { computation, view }
}

async function json(path: string): Promise<unknown> {
  return JSON.parse((await bounded(path, 262144)).toString('utf8'))
}

export async function revision(dir: string, number: number) {
  try {
    const folder = await directory(join(dir, String(number)))
    const record = await json(join(folder, 'revision.json')) as { input: Request; checksum: string }
    if (!record || digest(JSON.stringify(record.input) ?? '') !== record.checksum) {
      throw new Failure('invalid_revision', '实验记录不完整或已损坏。')
    }
    if (record.input?.protocolVersion !== 2) {
      throw new Failure('incompatible_revision', '此修订来自不同版本的协议。原文件仍保留，请按原题重新建立场景。')
    }
    const input = request(record.input)
    if (input.operation === 'probe') throw new Failure('invalid_revision', '不允许从探查结果派生修订。')
    return input
  } catch (error) {
    if (hasCode(error, 'ENOENT')) invalid('所选实验或修订不存在，请检查工作区、experimentId 与版本号。')
    if (error instanceof SyntaxError) throw new Failure('invalid_revision', '无法解析实验记录。')
    throw error
  }
}

export type Product = { result: Response; path?: string; cached: boolean }

// Only validated response data is reused. The caller never supplies an artifact location.
export async function lookup(cache: string, key: string, input: Request): Promise<Product | undefined> {
  try {
    const entry = await json(join(cache, key + '.json')) as { key: string; result: Response; checksum: string }
    if (!entry || entry.key !== key || digest(JSON.stringify(entry.result) ?? '') !== entry.checksum) return
    const result = response(JSON.stringify(entry.result), { ...input, requestId: entry.result?.requestId })
    const media = result.artifacts[0]
    if (!media) return { result, cached: true }
    const path = join(cache, media.sha256 + '.' + input.output)
    await verify(path, media)
    return { path, result, cached: true }
  } catch (error) {
    if (hasCode(error, 'ENOENT') || error instanceof SyntaxError ||
        (error instanceof Failure && ['invalid_file', 'invalid_media', 'invalid_response'].includes(error.code))) return
    throw error
  }
}

export async function publish(cache: string, key: string, input: Request, attempt: string, result: Response): Promise<Product> {
  const media = result.artifacts[0]
  const temp = join(attempt, 'entry.json')
  await writeFile(temp, JSON.stringify({ key, result, checksum: digest(JSON.stringify(result)) }), { flag: 'wx' })
  let path: string | undefined
  if (media) {
    const from = join(attempt, media.path)
    await verify(from, media)
    await directory(cache)
    path = join(cache, media.sha256 + '.' + input.output)
    // A cache miss (e.g. after a worker update) may still hit the same content digest.
    const target = await lstat(path).catch(error => {
      if (!hasCode(error, 'ENOENT')) throw error
    })
    if (target && (!target.isFile() || target.nlink !== 1)) {
      throw new Failure('unsafe_path', '实验产物目标包含链接或非普通文件。')
    }
    await rename(from, path)
  } else await directory(cache)
  await rename(temp, join(cache, key + '.json'))
  return { result, path, cached: false }
}

export async function commitRevision(dir: string, input: Request, baseRevision: number | undefined,
  parent: Request | undefined, product: Product, key: CacheKeys, signal: AbortSignal) {
  await directory(dir)
  if (parent && JSON.stringify(await revision(dir, baseRevision!)) !== JSON.stringify(parent)) {
    throw new Failure('revision_changed', '基准修订已发生变化，本次结果未提交。')
  }
  const temp = await directory(join(dir, '.pending-' + randomUUID()), true)
  await writeFile(join(temp, 'revision.json'), JSON.stringify({
    input, checksum: digest(JSON.stringify(input)), baseRevision, key, result: product.result,
  }), { flag: 'wx' })
  // Atomic rename into a nonempty directory acts as a cross-process compare-and-set.
  // There is no mutable HEAD: two branches from the same revision cannot switch each other.
  let n = 1
  for (const entry of await readdir(dir)) {
    if (/^[1-9]\d{0,8}$/.test(entry)) n = Math.max(n, Number(entry) + 1)
  }
  while (n <= 999999999) {
    signal.throwIfAborted()
    try {
      await rename(temp, join(dir, String(n)))
      return n
    } catch (error) {
      if (!hasCode(error, 'EEXIST', 'ENOTEMPTY')) throw error
      n++
    }
  }
  throw new Failure('revision_limit', '实验修订数量已达上限。')
}
