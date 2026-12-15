import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { keys, revision } from '../src/experiments/store.js'
import { digest } from '../src/results/media.js'
import { config } from '../src/config.js'
import type { Request } from '../src/protocol.js'

it('separates adjacent increments and rebuilt venv dependencies without keying on request IDs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kd1-cache-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const python = join(dir, 'bin/python')
  await mkdir(join(dir, 'bin'))
  await symlink(process.execPath, python)
  const input: Request = {
    requestId: 'one', topic: '移动与坐标', protocolVersion: 2, operation: 'visualize',
    scene: { elements: [{ type: 'point', x: 'pos', y: 2 }] },
    parameters: { pos: 1 }, output: 'png',
  }
  const baseline = await keys(input, python)
  expect(await keys({ ...input, requestId: 'two' }, python)).toEqual(baseline)
  expect((await keys({ ...input, topic: '同一幅图，另一个标题' }, python)).view).not.toBe(baseline.view)
  const scene = { ...input.scene, subtitle: '横坐标' }
  expect((await keys({ ...input, scene }, python)).view).not.toBe(baseline.view)
  const next = { pos: 1 + Number.EPSILON }
  expect((await keys({ ...input, parameters: next }, python)).view).not.toBe(baseline.view)
  const site = join(dir, 'lib/python3.13/site-packages')
  await mkdir(join(site, 'dsh_kd1_anime'), { recursive: true })
  expect((await keys(input, python)).view).not.toBe(baseline.view)

  const source = join(dir, 'src')
  const views = join(source, 'dsh_kd1_anime/views')
  await mkdir(views, { recursive: true })
  await writeFile(join(site, '_editable_impl_dsh_kd1_anime.pth'), source)
  const file = join(views, 'geometry.py')
  await writeFile(file, 'width = 1')
  await utimes(file, 100, 100)
  const initial = await keys(input, python)
  await writeFile(file, 'width = 2')
  await utimes(file, 100, 100)
  const edited = await keys(input, python)
  expect(edited.view).not.toBe(initial.view)
  await writeFile(join(views, 'geometry.pyc'), 'ignored')
  expect(await keys(input, python)).toEqual(edited)
})

it('loads a pre-extension v2 comparison without requiring new parameters or media metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kd1-legacy-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const input: Request = {
    protocolVersion: 2, requestId: 'legacy', operation: 'compare', output: 'png', topic: '速度',
    parameters: { speed: 3 }, base: { speed: 1 }, scene: { time: .25, elements: [{ type: 'point', x: 't*speed', y: 2 }] },
  }
  await mkdir(join(dir, '2'))
  await writeFile(join(dir, '2', 'revision.json'), JSON.stringify({ input, checksum: digest(JSON.stringify(input)), baseRevision: 1 }))
  expect(await revision(dir, 2)).toEqual(input)
})

it('rejects workspace-relative interpreters and invalid timeout overrides', () => {
  for (const raw of [{ python: './python' }, { timeoutMs: Infinity }, { timeoutMs: 0 }, { shell: 'sh' }]) {
    expect(() => config(raw)).toThrow()
  }
})
