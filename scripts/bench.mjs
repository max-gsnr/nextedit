import { readFileSync, readdirSync } from 'node:fs'
import { performance, PerformanceObserver } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import ts from 'typescript'
import { scenarios, simulateFirstEdit } from '../src/scenarios/index.ts'

const { predict } = await import(process.env.BENCH_PREDICTOR
  ? pathToFileURL(process.env.BENCH_PREDICTOR).href
  : '../src/engine/predictor.ts')

const samples = Number(process.env.BENCH_SAMPLES ?? 160)
const only = process.env.BENCH_ONLY && process.env.BENCH_ONLY.split('|')
const warmup = 30
const rows = []
const traces = new Map()
const gc = []
const observer = process.env.BENCH_GC && new PerformanceObserver((list) => gc.push(...list.getEntries()))
if (observer) observer.observe({ entryTypes: ['gc'] })

function measure(name, input, invoke, count = samples) {
  if (only && !only.includes(name)) return
  for (let i = -warmup; i < 0; i++) invoke(input(i))
  const values = []
  const trace = observer ? [] : undefined
  let consumed = 0
  for (let i = 0; i < count; i++) {
    const args = input(i)
    const start = performance.now()
    consumed += invoke(args)
    const end = performance.now()
    values.push((end - start) * 1000)
    trace?.push({ start, end })
  }
  values.sort((a, b) => a - b)
  const mean = values.reduce((a, b) => a + b, 0) / count
  rows.push({ name, count, median: values[Math.ceil(count * .5) - 1], mean,
    p95: values[Math.ceil(count * .95) - 1], opsPerSec: 1e6 / mean, consumed })
  if (trace) traces.set(name, trace)
}

const run = ([before, after]) => predict(before, after).hunks.length
const edited = scenarios.map((scenario) => {
  const { from, to, insert } = simulateFirstEdit(scenario)
  return scenario.code.slice(0, from) + insert + scenario.code.slice(to)
})
for (const [i, scenario] of scenarios.entries()) {
  measure(scenario.title, (j) => [scenario.code, edited[i] + '// sample ' + j], run)
}
measure('20-keystroke burst', (j) => Array.from({ length: 20 }, (_, i) =>
  [scenarios[0].code, edited[0] + '// ' + j + ' ' + 't'.repeat(i + 1)]),
  (edits) => edits.reduce((total, edit) => total + run(edit), 0))

for (const lines of [1000, 3000]) {
  const before = [
    'interface Item { count: number }',
    'function measure(value: number) { return value + 1 }',
    ...Array.from({ length: lines - 2 }, (_, i) => `const item${i}: Item = { count: measure(${i}) }; // row ${i}`),
  ].join('\n')
  const after = before.replace('count: number }', 'count: number; active: boolean }').replace('measure(value:', 'measure(amount:')
  measure(`${lines} lines / prediction`, (j) => [before, after + ' sample ' + j], run)
  measure(`${lines} lines / parse only`, (j) => after + ' sample ' + j,
    (code) => ts.createSourceFile('file.ts', code, ts.ScriptTarget.Latest, true).statements.length)
  if (process.env.BENCH_STRUCTURAL) {
    const pivot = Math.floor(lines / 2)
    const statement = `const item${pivot}: Item = { count: measure(${pivot}) };`
    const identifierSuffix = (j) => j < 0 ? `Warmup${-j}` : j
    measure(`${lines} lines / moving declaration`, (j) => {
      const current = after.replace(statement, '')
      const moved = `const replacement${identifierSuffix(j)}: Item = { count: measure(${j}) };\n`
      const at = j % 2 ? current.indexOf('const item0') : current.length
      return [before, current.slice(0, at) + '\n' + moved + current.slice(at)]
    }, run)
    measure(`${lines} lines / broad paste`, (j) => [before, after.replaceAll('measure(', `measure${identifierSuffix(j)}(`)], run)
  }
}

for (const [name, current] of [['Repeat exact pair', edited[0]], ['Identical input', scenarios[0].code]]) {
  measure(name, () => [scenarios[0].code, current], run, samples * 10)
}

const bundles = process.env.BENCH_SKIP_BUNDLE ? [] : (() => {
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
  const initial = new Set(Array.from(html.matchAll(/["'](?:\.\/|\/)assets\/([^"']+\.js)["']/g), ([, name]) => name))
  return readdirSync(new URL('../dist/assets/', import.meta.url)).filter((name) => name.endsWith('.js')).map((name) => {
    const file = readFileSync(new URL('../dist/assets/' + name, import.meta.url))
    return { name, initial: initial.has(name), bytes: file.length, gzipBytes: gzipSync(file).length }
  })
})()

if (observer) {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  observer.disconnect()
  for (const row of rows) {
    const samples = traces.get(row.name)
    const tail = samples.filter(({ start, end }) => (end - start) * 1000 >= row.p95)
    const overlaps = (entry, start, end) => entry.startTime < end && entry.startTime + entry.duration > start
    row.gc = {
      samplesWithGC: samples.filter(({ start, end }) => gc.some((entry) => overlaps(entry, start, end))).length,
      tailSamples: tail.length,
      tailSamplesWithGC: tail.filter(({ start, end }) => gc.some((entry) => overlaps(entry, start, end))).length,
    }
  }
}

if (process.env.BENCH_JSON) {
  console.log(JSON.stringify({ node: process.version, rows, bundles }, null, 2))
} else {
  console.log(`Node ${process.version}; warmup=${warmup}; units=µs per operation (burst = 20 edits)`)
  console.table(rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, typeof value === 'number' ? Number(value.toFixed(3)) : value]))))
  console.table(bundles)
}
