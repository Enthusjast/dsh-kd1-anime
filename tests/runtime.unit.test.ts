import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import { expect, it, onTestFinished } from 'vitest'
import { workspace } from '../src/runtime/index.js'

it('never restores a directory or accesses local history on behalf of a remote agent', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'kd1-workspace-')))
  onTestFinished(() => rm(temp, { recursive: true, force: true }))
  const ctx = new Context()
  const agent = { session: { id: 'local' } } as Agent
  const state = { root: join(temp, 'missing'), remote: true, mode: 'read-only' as SandboxMode }
  let restored = 0
  ctx.provide('workingDirectory', {
    host: () => state.remote ? { id: 'ssh', cwd: state.root } : undefined,
    ensure: async () => { restored++; return state.root },
  })
  ctx.provide('sandboxPolicy', { resolve: () => ({ workspaceRoot: state.root, mode: state.mode }) })
  const read = () => workspace(ctx, agent, AbortSignal.timeout(5000), true)
  const write = () => workspace(ctx, agent, AbortSignal.timeout(5000))
  await expect(read()).rejects.toMatchObject({ code: 'remote_workspace' })
  await expect(write()).rejects.toMatchObject({ code: 'remote_workspace' })
  state.remote = false
  await expect(read()).rejects.toMatchObject({ code: 'workspace_unavailable' })
  await expect(write()).rejects.toMatchObject({ code: 'read_only' })
  expect(restored).toBe(0)
  state.mode = 'workspace-write'
  await expect(write()).rejects.toMatchObject({ code: 'sandbox_unavailable' })
  const actual = join(temp, 'real')
  await mkdir(actual)
  await symlink(actual, state.root)
  await expect(read()).resolves.toEqual(actual)
  state.mode = 'danger-full-access'
  await expect(write()).resolves.toEqual(actual)
  state.root = temp
  await expect(write()).resolves.toEqual(temp)
})
