import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
import { minimalSkill } from '../src/skill.ts'

// Compile from a clean tree so removed tools cannot survive an in-place upgrade.
await rm('dist', { recursive: true, force: true })
const require = createRequire(import.meta.url)
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc')], { stdio: 'inherit' })

const source = 'skills/dsh-kd1-anime'
const target = 'dist/skills/dsh-kd1-anime'
await mkdir(target, { recursive: true })
await cp(`${source}/scenes`, `${target}/scenes`, {
  recursive: true, filter: name => ['scenes', 'index.md'].includes(basename(name)) || name.endsWith('.py'),
})
const skill = await readFile(`${source}/SKILL.md`, 'utf8')
if (skill.includes('kd1_scene')) {
  await cp(`${source}/references`, `${target}/references`, {
    recursive: true, filter: name => basename(name) !== 'scene.md' &&
      (['references', 'manimgx'].includes(basename(name)) || name.endsWith('.md')),
  })
  await writeFile(`${target}/SKILL.md`, skill)
} else {
  // A code-only checkout can contain older tracked Markdown. Never register its obsolete instructions.
  await writeFile(`${target}/SKILL.md`, minimalSkill)
}
