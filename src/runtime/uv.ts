import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { Agent, get } from 'node:https'
import { join } from 'node:path'
import { unzip } from 'fflate'
import { Failure } from '../contracts.js'

// Pinned from https://pypi.org/pypi/uv/0.12.1/json. Never execute a PATH lookup or an installer script.
const release = '0.12.1'
type Wheel = { path: string; sha256: string; size: number }
const wheels: Record<string, Wheel> = {
  'win32-x64': {
    path: '0d/a4/467c99c76fefa8b1259a1d382a5e49f73068f38a2d58db401504a783ed2c/uv-0.12.1-py3-none-win_amd64.whl',
    sha256: 'bd02f2da212e6a983115dc64a6fc94e9256c2d60e056d6b669de0a6025aaec05', size: 20277937,
  },
  'darwin-arm64': {
    path: 'c9/68/391ff0cc3d8020e64adc43bb4e50607f744c69e792fb7623dc7c1526704b/uv-0.12.1-py3-none-macosx_11_0_arm64.whl',
    sha256: '2e9b0b86e180abc5968b979c6e25203b32e85969abb5083ee1e8b88a5aa98a76', size: 18419745,
  },
  'darwin-x64': {
    path: 'fd/07/a417475380e901f4325d13b09938baab227b0c143547124b944c5bc71783/uv-0.12.1-py3-none-macosx_10_12_x86_64.whl',
    sha256: '41b8fc2335f682312a1ca39a7b4abfd6af800992065c663582ca3e4d51cf9258', size: 20155103,
  },
  'linux-x64': {
    path: '72/d6/207945fe69903b9794e2ef3e42608c91a59972567343a6719078d99c71f7/uv-0.12.1-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.whl',
    sha256: '27211df9b277f440dea438a4e525ba40250fb721ad39b8927eefc2d91f9aea15', size: 22386347,
  },
  'linux-arm64': {
    path: '9a/c7/29e426865c2eb8df61253dae93b953523f48c9fca1e471c7e49ff068f19a/uv-0.12.1-py3-none-manylinux_2_28_aarch64.whl',
    sha256: 'b255ac23958e45f39f9c7a4cd65890df5ef46f539a3b14de03bd296bbba9cb60', size: 21409254,
  },
}

async function download(wheel: Wheel, signal: AbortSignal) {
  const agent = new Agent({ proxyEnv: process.env })
  try {
    const request = Promise.withResolvers<IncomingMessage>()
    get('https://files.pythonhosted.org/packages/' + wheel.path, { agent, signal }, request.resolve).on('error', request.reject)
    const response = await request.promise
    if (response.statusCode !== 200) throw new Error(`HTTP ${response.statusCode}`)
    const data = Buffer.allocUnsafe(wheel.size)
    let offset = 0
    for await (const chunk of response) {
      if (offset + chunk.length > wheel.size) throw new Error('oversized wheel')
      offset += chunk.copy(data, offset)
    }
    if (offset !== wheel.size) throw new Error('incomplete wheel')
    return data
  } catch {
    signal.throwIfAborted()
    throw new Failure('bootstrap_download', `无法从 files.pythonhosted.org 下载 uv ${release}，请检查网络或代理后重试。`)
  } finally { agent.destroy() }
}

export async function provisionUv(cache: string, temporary: string, signal: AbortSignal) {
  const platform = `${process.platform}-${process.arch}`
  const wheel = wheels[platform]
  if (!wheel) throw new Failure('unsupported_platform', `暂未提供 ${platform} 的自动绘图环境。`)
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const path = join(cache, `uv-${release}-${platform}.whl`)
  const valid = (data: Buffer) => data.length === wheel.size && createHash('sha256').update(data).digest('hex') === wheel.sha256
  let data = await readFile(path, { signal }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!data || !valid(data)) {
    data = await download(wheel, signal)
    if (!valid(data)) throw new Failure('bootstrap_integrity', 'uv 下载文件校验失败，已拒绝执行。')
    const partial = join(temporary, 'download.whl')
    await writeFile(partial, data, { flag: 'wx', signal })
    await rename(partial, path)
  }
  const executable = process.platform === 'win32' ? 'uv.exe' : 'uv'
  const entry = `uv-${release}.data/scripts/${executable}`
  const unpacked = Promise.withResolvers<Uint8Array>()
  unzip(data, { filter: file => file.name === entry }, (error, files) => {
    if (error) unpacked.reject(error)
    else if (!files[entry]) unpacked.reject(new Failure('bootstrap_integrity', 'uv 安装包缺少可执行文件。'))
    else unpacked.resolve(files[entry])
  })
  const uv = join(temporary, executable)
  await writeFile(uv, await unpacked.promise, { flag: 'wx', mode: 0o700, signal })
  return uv
}
