import { parser } from '@lezer/python'
import { invalid } from '../contracts.js'
import { digest } from '../results/media.js'

export type Values = Record<string, number>
export type Control = { name: string; label: string; unit: string; default: number; minimum: number; maximum: number; step: number }
type Node = ReturnType<typeof parser.parse>['topNode']

function children(node: Node) {
  const nodes: Node[] = []
  for (let n = node.firstChild; n; n = n.nextSibling) if (n.name !== 'Comment') nodes.push(n)
  return nodes
}

function onGrid(c: Control, value: number) {
  const ticks = (value - c.minimum) / c.step
  return value >= c.minimum && value <= c.maximum && Number.isFinite(ticks) && Math.abs(ticks - Math.round(ticks)) <= 1e-8
}

// Only direct module assignments with literal arguments. Never import or evaluate the lesson here.
export function declarations(code: Buffer): Control[] {
  if (!code.includes('parameter')) return []
  const source = code.toString('utf8')
  const text = (node: Node) => source.slice(node.from, node.to)
  const statements = children(parser.parse(source).topNode)
  if (!statements.some(node => node.name === 'ImportStatement' &&
      /^from\s+dsh_kd1_anime\.teaching\s+import\s+(?:\w+\s*,\s*)*parameter(?:\s*,\s*\w+)*$/.test(text(node)))) return []
  const controls: Control[] = []
  for (const node of statements) {
    if (node.name !== 'AssignStatement') continue
    const [variable, equals, call, extra] = children(node)
    if (!variable || variable.name !== 'VariableName' || !equals || text(equals) !== '=' || call?.name !== 'CallExpression' || extra) continue
    const [fn, args] = children(call)
    if (!fn || text(fn) !== 'parameter' || args?.name !== 'ArgList') continue
    const name = text(variable)
    const tokens = children(args).slice(1, -1)
    const literal = (n: Node) => /^(['"])([^'"\\\x00-\x1f]+)\1$/u.exec(text(n))?.[2]
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || !tokens[0] || literal(tokens[0]) !== name ||
        ['constructor', 'prototype', 'parameter'].includes(name)) return []
    if (controls.some(c => c.name === name) || controls.length === 16) invalid('参数重复定义或超过 16 个。')
    const fields: Record<string, number | string> = Object.create(null)
    for (let i = 1; i < tokens.length; i += 4) {
      if (tokens[i]!.name !== ',') return []
      if (i + 1 === tokens.length) break
      const key = text(tokens[i + 1]!)
      const value = tokens[i + 3]
      if (!value || tokens[i + 2]?.name !== 'AssignOp' || Object.hasOwn(fields, key)) return []
      if (key === 'unit' || key === 'label') {
        const s = literal(value)
        if (!s?.trim() || s.length > (key === 'label' ? 80 : 32)) return []
        fields[key] = s
      } else {
        if (!['default', 'minimum', 'maximum', 'step'].includes(key) || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text(value))) return []
        fields[key] = Number(text(value))
        if (!Number.isFinite(fields[key])) invalid('参数定义必须是有限数值。')
      }
    }
    if (Object.keys(fields).length !== 6) return []
    const control = { name, ...fields } as Control
    if (control.step <= 0 || control.minimum >= control.maximum || !onGrid(control, control.default)) invalid('参数默认值、范围或步长无效。')
    controls.push(control)
  }
  return controls.sort((a, b) => a.name < b.name ? -1 : 1)
}

export function instance(controls: Control[], overrides: Values = {}, base?: Values) {
  for (const name of Object.keys(overrides)) {
    if (!controls.some(c => c.name === name)) invalid(`没有可调整的参数 ${name}，请检查声明。`)
  }
  if (!controls.length) return {}
  const changed: string[] = [], fixed: string[] = []
  const parameters = Object.fromEntries(controls.map(c => {
    const prior = base && Object.hasOwn(base, c.name) ? base[c.name]! : c.default
    const value = Object.hasOwn(overrides, c.name) ? overrides[c.name]! : prior
    if (!onGrid(c, value)) invalid(`${c.name} 必须在 ${c.minimum} 至 ${c.maximum} 之间，步长 ${c.step} ${c.unit}。`)
    if (value === prior) fixed.push(c.name)
    else changed.push(c.name)
    return [c.name, value]
  })) as Values
  return { instanceId: digest(JSON.stringify([controls, parameters])), parameters, changed, fixed, controls }
}
