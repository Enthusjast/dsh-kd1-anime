import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import Schema from '@deepseek-ai/schemastery'
import { config, type PluginConfig } from './config.js'
import { registerScene } from './tools/scene.js'
import { isolationPlatform } from './runtime/capability.js'
import { minimalSkill } from './skill.js'
import { RenderQueue } from './tools/queue.js'
import { PythonSetup } from './runtime/setup.js'
import { registerLessons } from './media/routes.js'

export const name = 'dsh-kd1-anime'
export const inject = ['tools', 'skills', 'workingDirectory', 'sandboxPolicy', 'subprocess']
export type Config = Partial<PluginConfig>
export const Config: Schema<Config> = Schema.object({
  python: Schema.string().description('专用 Python 解释器的绝对路径'),
  timeoutMs: Schema.number().description('单次工作进程超时（毫秒）'),
  pythonScenes: Schema.boolean().default(false).description('启用动画并自动准备本机 Python。仅在 Windows x64 AppContainer 或 Linux x64 隔离可用时执行。'),
  sceneAssets: Schema.dict(Schema.string()).description('允许场景只读的素材：工作区相对路径到 SHA-256 的映射。'),
})

const directory = new URL(import.meta.url.endsWith('.ts') ? '../skills/dsh-kd1-anime/' : './skills/dsh-kd1-anime/', import.meta.url)
const path = fileURLToPath(new URL('SKILL.md', directory))

// Only our bundled skill's fixed two-line front matter is accepted here.
async function readSkill(signal?: AbortSignal) {
  const source = await readFile(path, { encoding: 'utf8', signal })
  const raw = source.includes('kd1_scene') ? source : minimalSkill
  const header = /^---\r?\nname: dsh-kd1-anime\r?\ndescription: (.+)\r?\n---\r?\n/u.exec(raw)
  if (!header?.[1]) throw new Error('dsh-kd1-anime 技能元数据缺失')
  return { description: header[1], content: raw.slice(header[0].length).trim() }
}

export function apply(ctx: Context, raw?: Config): void {
  const settings = config(raw)
  ctx.skills.registerProvider(() => ({
    name,
    async list({ signal }) {
      const { description } = await readSkill(signal)
      return [{
        name: 'dsh-kd1-anime', description, path, provider: name,
        source: 'bundled', rank: BUNDLED_SKILL_RANK, locator: path,
        invocation: { modelInvocable: true, userInvocable: true },
        resourceBase: { kind: 'directory', path: fileURLToPath(directory) },
      }]
    },
    async get({ rank: _rank, locator: _locator, ...summary }, { signal }) {
      return { ...summary, ...await readSkill(signal) }
    },
  }))
  const queue = new RenderQueue()
  const setup = settings.pythonScenes && isolationPlatform() && raw?.python === undefined ? new PythonSetup() : undefined
  ctx.effect(() => {
    setup?.start().catch(error => {
      if (error.name !== 'AbortError') console.warn('[dsh-kd1-anime]', error.message)
    })
    return async () => { await Promise.all([queue.close(), setup?.close()]) }
  })
  registerScene(ctx, settings, queue, setup)
  ctx.inject(['connection', 'sessionController', 'sessionQuery'], scope => registerLessons(scope, settings, queue, setup))
}
