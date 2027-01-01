import { Session } from 'node:inspector/promises'
import { predict } from '../src/engine/predictor.ts'

const lines = Number(process.argv[2] ?? 1000)
const before = ['interface Item { count: number }', 'function measure(value: number) { return value + 1 }',
  ...Array.from({ length: lines - 2 }, (_, i) => `const item${i}: Item = { count: measure(${i}) }; // row ${i}`)].join('\n')
const after = before.replace('count: number }', 'count: number; active: boolean }').replace('measure(value:', 'measure(amount:')
for (let i = -30; i < 0; i++) predict(before, after + ' sample ' + i)

const session = new Session()
session.connect()
try {
  await session.post('Profiler.enable')
  await session.post('Profiler.setSamplingInterval', { interval: 100 })
  await session.post('Profiler.start')
  for (let i = 0; i < 160; i++) predict(before, after + ' sample ' + i)
  const { profile } = await session.post('Profiler.stop')
  const parents = new Map()
  const frames = new Map()
  for (const { id, callFrame, children = [] } of profile.nodes) {
    frames.set(id, callFrame.functionName)
    for (const child of children) parents.set(child, id)
  }
  function category(id) {
    const stack = new Set()
    for (let cursor = id; cursor; cursor = parents.get(cursor)) stack.add(frames.get(cursor))
    if (stack.has('(garbage collector)')) return 'GC'
    if (!stack.has('predict')) return 'Outside predictor'
    if (stack.has('parseCurrent')) return 'Current parser and diff'
    if (stack.has('programFor') || stack.has('getSyntacticDiagnostics')) return 'Program and syntax diagnostics'
    if (stack.has('indexSource')) return 'AST index and interface groups'
    if (['getTypeChecker', 'getTypeAtLocation', 'getContextualType', 'getSymbolAtLocation', 'getResolvedSignature',
      'getDeclaredTypeOfSymbol', 'getTypeFromTypeNode', 'getPropertyOfType', 'matchesObject', 'resolveName']
      .some((name) => stack.has(name))) return 'Checker, binding and object matching'
    if (['objectInsertion', 'add', 'defaultFor', 'objectPropertyRange'].some((name) => stack.has(name))) return 'Hunk construction and formatting'
    return 'Rule dispatch, allocation and unclassified predictor work'
  }
  const groups = new Map()
  for (const [i, id] of profile.samples.entries()) {
    const label = category(id)
    groups.set(label, (groups.get(label) ?? 0) + profile.timeDeltas[i])
  }
  const total = [...groups.values()].reduce((sum, time) => sum + time, 0)
  console.log(JSON.stringify({ lines, samples: profile.samples.length, totalUs: total,
    groups: [...groups].map(([label, durationUs]) => ({ label, durationUs, percent: durationUs * 100 / total })) }))
} finally {
  session.disconnect()
}
