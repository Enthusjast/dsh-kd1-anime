import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { root, version } from '../config.js'
import { Failure } from '../contracts.js'
import { digest, hasCode } from '../results/media.js'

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
      // Importing _virtualenv.py may create __pycache__ at the root. Only
      // installed distributions and worker content should invalidate a scene.
      const packages = (await readdir(path)).filter(name => name.endsWith('.dist-info')).sort()
      const installed = await Promise.all(packages.map(async name => {
        const record = await stat(join(path, name))
        return [name, record.ino, record.mtimeMs]
      }))
      return [folder, info.dev, info.ino, installed, await workerFingerprint(path)]
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error
      return null
    }
  }))
  // The isolated runner mounts the packaged modules, even for a custom interpreter.
  const runner = await workerFingerprint(join(root, 'python/src'))
  const identity = [version, lock, python, interpreter.dev, interpreter.ino, interpreter.mtimeMs, libraries, runner]
  return digest(JSON.stringify(identity))
}

