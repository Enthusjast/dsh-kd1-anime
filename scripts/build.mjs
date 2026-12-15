import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename } from 'node:path'
import { minimalSkill } from '../src/skill.ts'
import { build } from 'esbuild'

// Compile from a clean tree so removed tools cannot survive an in-place upgrade.
await rm('dist', { recursive: true, force: true })
const require = createRequire(import.meta.url)
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc')], { stdio: 'inherit' })
await rm('dist/client', { recursive: true, force: true })
const client = await build({
  entryPoints: ['src/client/index.tsx'], outfile: 'dist/client.js', write: false,
  format: 'cjs', target: 'es2022', platform: 'browser', bundle: true, minify: true,
  jsx: 'automatic', external: ['react', 'react/jsx-runtime'], legalComments: 'none',
})
const script = client.outputFiles.find(file => file.path.endsWith('.js')).text
const css = client.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? ''
await writeFile('dist/client.js', `window.__ModuleLoader__.load({id:"dsh-kd1-anime",factory(require){const module={exports:{}},exports=module.exports;\n${script}\nreturn module.exports},meta:()=>({stylesheets:{"kd1.css":{text:()=>${JSON.stringify(css)}}}})});\n`)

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
