import { Session } from 'node:inspector/promises'
import { pathToFileURL } from 'node:url'

const { predict } = await import(process.env.BENCH_PREDICTOR
  ? pathToFileURL(process.env.BENCH_PREDICTOR).href
  : '../src/engine/predictor.ts')

const lines = Number(process.argv[2] ?? 1000)
const allocation = process.argv.includes('--alloc')
const before = ['interface Item { count: number }', 'function measure(value: number) { return value + 1 }',
  ...Array.from({ length: lines - 2 }, (_, i) => `const item${i}: Item = { count: measure(${i}) }; // row ${i}`)].join('\n')
const after = before.replace('count: number }', 'count: number; active: boolean }').replace('measure(value:', 'measure(amount:')
for (let i = -30; i < 0; i++) predict(before, after + ' sample ' + i)

async function sampleAllocations(session) {
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 16 * 1024, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
  })
  for (let i = 0; i < 160; i++) predict(before, after + ' sample ' + i)
  const { profile } = await session.post('HeapProfiler.stopSampling')
  const sites = new Map()
  function count(node, parent = '(root)') {
    const owner = node.callFrame.functionName || '(anonymous)'
    if (node.selfSize) {
      const key = owner + ' ← ' + parent
      sites.set(key, (sites.get(key) ?? 0) + node.selfSize)
    }
    for (const child of node.children) count(child, owner)
  }
  count(profile.head)
  const total = [...sites.values()].reduce((sum, size) => sum + size, 0)
  return { lines, samples: profile.samples.length, estimatedBytes: total,
    sites: [...sites].sort(([, a], [, b]) => b - a).slice(0, 16)
      .map(([site, bytes]) => ({ site, bytes, percent: bytes * 100 / total })) }
}

async function sampleCpu(session) {
  await session.post('Profiler.enable')
  await session.post('Profiler.setSamplingInterval', { interval: 100 })
  await session.post('Profiler.start')
  for (let i = 0; i < 160; i++) predict(before, after + ' sample ' + i)
  const { profile } = await session.post('Profiler.stop')
  const parents = new Map()
  const frames = new Map()
  for (const { id, callFrame: { functionName, url, lineNumber }, children = [] } of profile.nodes) {
    const file = url.split('/').at(-1)
    frames.set(id, { functionName, site: (functionName || '(anonymous)') + (file ? ` @ ${file}:${lineNumber + 1}` : '') })
    for (const child of children) parents.set(child, id)
  }
  function category(id) {
    const stack = new Set()
    for (let cursor = id; cursor; cursor = parents.get(cursor)) stack.add(frames.get(cursor).functionName)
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
  const sites = new Map()
  for (const [i, id] of profile.samples.entries()) {
    const label = category(id)
    const time = profile.timeDeltas[i]
    const { site } = frames.get(id)
    groups.set(label, (groups.get(label) ?? 0) + time)
    sites.set(site, (sites.get(site) ?? 0) + time)
  }
  const total = [...groups.values()].reduce((sum, time) => sum + time, 0)
  return { lines, samples: profile.samples.length, totalUs: total,
    groups: [...groups].map(([label, durationUs]) => ({ label, durationUs, percent: durationUs * 100 / total })),
    sites: [...sites].sort(([, a], [, b]) => b - a).slice(0, 20)
      .map(([site, durationUs]) => ({ site, durationUs, percent: durationUs * 100 / total })) }
}

const session = new Session()
session.connect()
try {
  console.log(JSON.stringify(await (allocation ? sampleAllocations(session) : sampleCpu(session))))
} finally {
  session.disconnect()
}
