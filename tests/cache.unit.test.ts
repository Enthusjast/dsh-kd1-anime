import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { keys } from '../src/experiments/store.js'
import { config } from '../src/config.js'
import type { Request } from '../src/protocol.js'

it('separates adjacent increments and rebuilt venv dependencies without keying on request IDs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kd1-cache-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const python = join(dir, 'bin/python')
  await mkdir(join(dir, 'bin'))
  await symlink(process.execPath, python)
  const input: Request = {
    requestId: 'one', model: 'calculus.secant', protocolVersion: 1, modelVersion: 1, operation: 'visualize',
    parameters: { function: 'square', x0: 1, h: 1 }, output: 'png',
  }
  const baseline = await keys(input, python)
  expect(await keys({ ...input, requestId: 'two' }, python)).toEqual(baseline)
  const next = { ...input.parameters, h: 1 + Number.EPSILON }
  expect((await keys({ ...input, parameters: next }, python)).view).not.toBe(baseline.view)
  await mkdir(join(dir, 'lib/python3.13/site-packages'), { recursive: true })
  expect((await keys(input, python)).view).not.toBe(baseline.view)
})

it('rejects workspace-relative interpreters and invalid timeout overrides', () => {
  for (const raw of [{ python: './python' }, { timeoutMs: Infinity }, { timeoutMs: 0 }, { shell: 'sh' }]) {
    expect(() => config(raw)).toThrow()
  }
})
