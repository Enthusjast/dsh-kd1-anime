import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { request, response } from '../src/protocol.js'
import { verify } from '../src/results/media.js'
import { publish } from '../src/experiments/store.js'

const example = JSON.parse(readFileSync('protocol/examples/probe.json', 'utf8'))
const invalid = JSON.parse(readFileSync('protocol/examples/invalid.json', 'utf8'))
  .map((patch: object) => ({ ...example, ...patch }))
invalid.push(
  { ...example, output: 'mp4' }, { ...example, atTime: 1 },
  { ...example, scene: { ...example.scene, keyTimes: [1, 1] } },
  { ...example, scene: { ...example.scene, keyTimes: [1, 11] } },
  { ...example, operation: 'visualize', probe: undefined, output: 'data' },
  { ...example, operation: 'compare', probe: undefined, base: example.parameters, output: 'data' },
)
const python = resolve('python/.venv/bin/python')

it('rejects malformed requests on both sides, including non-finite and oversized input', () => {
  for (const input of [...invalid, { ...example, probe: { ...example.probe, at: Infinity } }]) {
    expect(() => request(input)).toThrow()
  }
  const raw = invalid.map((s: unknown) => JSON.stringify(s)).concat(['{', ' '.repeat(65537), JSON.stringify(example).replace('"at":0', '"at":1e999')])
  for (const input of raw) {
    const p = spawnSync(python, ['-I', '-m', 'dsh_kd1_anime'], { input, encoding: 'utf8' })
    expect(p.status, p.stderr).toBe(2)
    expect(p.stdout).toBe('')
    expect(p.stderr).toContain('invalid_request')
  }
}, 15000)

it('accepts file-free probe data only when requested and validates effective values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kd1-data-'))
  try {
    const input = request({ ...example, output: 'data' })
    const p = spawnSync(python, ['-I', '-m', 'dsh_kd1_anime'], {
      cwd: dir, encoding: 'utf8', input: JSON.stringify(input),
    })
    expect(p.status, p.stderr).toBe(0)
    const result = response(p.stdout, input)
    expect(result).toMatchObject({ output: 'data', artifacts: [], effectiveParameters: { budget: 120, people: 0 } })
    expect(readdirSync(dir)).toEqual([])
    expect(() => response(p.stdout, request(example))).toThrow()
    for (const change of [{ output: 'png' }, { effectiveParameters: undefined }, { effectiveParameters: example.parameters }]) {
      expect(() => response(JSON.stringify({ ...result, ...change }), input)).toThrow()
    }
  } finally { rmSync(dir, { recursive: true }) }
})

it('renders a real probe in isolation, then rejects tampered responses and files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kd1-contract-'))
  try {
    writeFileSync(join(dir, 'dsh_kd1_anime.py'), 'raise RuntimeError("must not be imported")')
    const input = request(example)
    const p = spawnSync(python, ['-I', '-m', 'dsh_kd1_anime'], {
      cwd: dir, env: { ...process.env, PYTHONPATH: dir }, encoding: 'utf8', input: JSON.stringify(input),
    })
    expect(p.status, p.stderr).toBe(0)
    const result = response(p.stdout, input)
    expect(result.observations).toMatchObject([{ name: 'share', status: 'undefined' }, { name: 'total', status: 'approximate', value: 120 }])
    const media = result.artifacts[0]!
    expect(media.checkedAt).toEqual([0])
    expect(() => response(p.stdout, request({ ...example, output: 'data' }))).toThrow()
    const path = join(dir, media.path)
    await verify(path, media)
    for (const change of [
      { requestId: 'different' }, { protocolVersion: 1 }, { script: 'untrusted' }, { observations: [] },
      { observations: [{ ...result.observations[0], value: 0 }, result.observations[1]] },
      { artifacts: [{ ...media, path: '../result.png' }] }, { artifacts: [{ ...media, bytes: 0 }] },
      { artifacts: [] }, { artifacts: [{ ...media, checkedAt: [1] }] }, { effectiveParameters: example.parameters },
    ]) expect(() => response(JSON.stringify({ ...result, ...change }), input)).toThrow()
    expect(() => response(p.stdout + '{}', input)).toThrow()
    const cache = mkdtempSync(join(dir, 'cache-'))
    symlinkSync(path, join(cache, media.sha256 + '.png'))
    await expect(publish(cache, 'uncached', input, dir, result)).rejects.toMatchObject({ code: 'unsafe_path' })
    writeFileSync(path, '')
    await expect(verify(path, media)).rejects.toMatchObject({ code: 'invalid_file' })
  } finally { rmSync(dir, { recursive: true }) }
}, 30000)
