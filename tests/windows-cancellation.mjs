// Desktop integration fixture. Run in an isolated, writable profile with a private TEMP directory.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { access, readFile, watch, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function checkCancellation(ctx, agent, cwd) {
  const source = `cancel-${randomUUID()}.py`
  const marker = randomUUID()
  await writeFile(join(cwd, source), `import os, time
from pathlib import Path
import manimgx as m
class LongRender(m.Scene):
    def construct(self):
        self.add(m.Dot())
        if Path('out/video.mp4').exists():
            # AppContainer maps TEMP to Packages/<profile>/AC/Temp. Synchronize on
            # actual scene execution, not on a guessed Python startup delay.
            name = Path(os.environ['TEMP']).parts[-3]
            Path('out/report.json').write_text('${marker}' + name, encoding='ascii')
            time.sleep(60)
        self.wait(.1)
`, { flag: 'wx' })
  async function call(args, signal) {
    const { results } = await ctx.tools.execute({ agent, signal, calls: [
      { type: 'tool-call', name: 'kd1_scene', id: randomUUID(), arguments: JSON.stringify(args) },
    ] })
    const { result } = results[0]
    assert.equal(result.isError, false, JSON.stringify(result.error))
    return result.value
  }
  const checked = await call({ action: 'inspect', source, sceneClass: 'LongRender' }, AbortSignal.timeout(120000))
  assert.equal(checked.status, 'ok')
  const { experimentId, revision } = checked
  const control = new AbortController()
  const events = watch(tmpdir(), { recursive: true, signal: AbortSignal.timeout(30000) })
  const started = (async () => {
    for await (const { filename } of events) {
      if (!/^kd1-scene-[\w-]+[\\/]out[\\/]report\.json$/.test(filename)) continue
      const data = await readFile(join(tmpdir(), filename), 'ascii')
      if (!data.startsWith(marker)) continue
      const name = data.slice(marker.length)
      assert.match(name, /^kd1\.[a-f0-9]{32}$/i)
      // Windows creates the profile under the account's real known folder even if the test redirects LOCALAPPDATA.
      const profile = join(process.env.KD1_TEST_LOCALAPPDATA ?? process.env.LOCALAPPDATA, 'Packages', name)
      await access(profile)
      return profile
    }
    throw Error('Worker did not start rendering')
  })()
  const render = call({ action: 'render', experimentId, revision }, control.signal)
  const profile = await Promise.race([started, render.then(() => { throw Error('Render unexpectedly finished') })])
    .finally(() => control.abort())
  await assert.rejects(render)
  // The host may settle a cancelled tool before the queue finishes tearing it down.
  const next = await call({ action: 'frame', experimentId, revision, at: 0 }, AbortSignal.timeout(30000))
  assert.equal(next.status, 'ok')
  await assert.rejects(access(profile), { code: 'ENOENT' })
  const history = await call({ action: 'describe', experimentId, revision }, AbortSignal.timeout(5000))
  assert.equal(history.results.some(b => b.action === 'render'), false)
}
