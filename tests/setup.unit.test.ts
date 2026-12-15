import type * as FS from 'node:fs'
import type * as OS from 'node:os'
import { homedir } from 'node:os'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { environment } from '../src/config.js'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { PythonSetup } from '../src/runtime/setup.js'

// Redirect only the managed environment. Do not touch the developer's HOME or use real credentials.
vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof OS>()
  const fs = await vi.importActual<typeof FS>('node:fs')
  const home = fs.mkdtempSync(os.tmpdir() + '/kd1-setup-')
  return { ...os, homedir: () => home }
})
const base = dirname(environment)
if (!basename(homedir()).startsWith('kd1-setup-')) throw new Error('Expected an isolated test home')
afterAll(() => rm(homedir(), { recursive: true, force: true }))

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(base, { recursive: true, force: true })
})

it('shares installation, cancels a single waiter and releases a queued installer on unload', async () => {
  const setup = new PythonSetup()
  await mkdir(environment + '.installing', { recursive: true })
  const pending = setup.start()
  const other = setup.start()
  expect(other).toBe(pending)
  const caller = new AbortController()
  const waiting = setup.wait(caller.signal)
  caller.abort(new Error('只取消当前问题'))
  await expect(waiting).rejects.toThrow('只取消当前问题')
  expect(setup.start()).toBe(pending)
  await setup.close()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(await readdir(base)).toEqual([basename(environment) + '.installing'])
})

it('rejects a corrupted wheel without running it, cleans up and retries after failure', async () => {
  vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:1')
  vi.stubEnv('https_proxy', 'http://127.0.0.1:1')
  vi.stubEnv('NO_PROXY', '')
  vi.stubEnv('no_proxy', '')
  const cache = join(base, 'bootstrap')
  await mkdir(cache, { recursive: true })
  await writeFile(join(cache, `uv-0.12.1-${process.platform}-${process.arch}.whl`), 'broken')
  const setup = new PythonSetup()
  const initial = setup.start()
  await expect(initial).rejects.toMatchObject({ code: 'bootstrap_download' })
  expect(await readdir(base)).toEqual(['bootstrap'])
  const retry = setup.start()
  expect(retry).not.toBe(initial)
  await expect(retry).rejects.toMatchObject({ code: 'bootstrap_download' })
  await setup.close()
})
