import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { workerIdentity } from '../src/runtime/identity.js'
import { config } from '../src/config.js'

it('invalidates worker identity after a venv rebuild or a same-sized Python edit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kd1-cache-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const python = join(dir, 'bin/python')
  await mkdir(join(dir, 'bin'))
  await symlink(process.execPath, python)
  const baseline = await workerIdentity(python)
  const site = join(dir, 'lib/python3.13/site-packages')
  await mkdir(join(site, 'dsh_kd1_anime'), { recursive: true })
  expect(await workerIdentity(python)).not.toBe(baseline)

  const source = join(dir, 'src')
  const views = join(source, 'dsh_kd1_anime')
  await mkdir(views, { recursive: true })
  await writeFile(join(site, '_editable_impl_dsh_kd1_anime.pth'), source)
  const file = join(views, 'geometry.py')
  await writeFile(file, 'width = 1')
  await utimes(file, 100, 100)
  const initial = await workerIdentity(python)
  await writeFile(file, 'width = 2')
  await utimes(file, 100, 100)
  const edited = await workerIdentity(python)
  expect(edited).not.toBe(initial)
  await writeFile(join(views, 'geometry.pyc'), 'ignored')
  await mkdir(join(site, '__pycache__'))
  expect(await workerIdentity(python)).toBe(edited)
  await mkdir(join(site, 'manimgx-0.1.1.dist-info'))
  expect(await workerIdentity(python)).not.toBe(edited)
})

it('rejects workspace-relative interpreters and invalid timeout overrides', () => {
  for (const raw of [{ python: './python' }, { timeoutMs: Infinity }, { timeoutMs: 0 }, { shell: 'sh' }]) {
    expect(() => config(raw)).toThrow()
  }
})
