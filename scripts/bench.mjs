import { readFileSync, readdirSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { gzipSync } from 'node:zlib'
import ts from 'typescript'
import { predict } from '../src/engine/predictor.ts'
import { scenarios, simulateFirstEdit } from '../src/scenarios/index.ts'

const samples = Number(process.env.BENCH_SAMPLES ?? 160)
const warmup = 30
const rows = []

function measure(name, input, invoke, count = samples) {
  for (let i = -warmup; i < 0; i++) invoke(input(i))
  const values = []
  let consumed = 0
  for (let i = 0; i < count; i++) {
    const args = input(i)
    const start = performance.now()
    consumed += invoke(args)
    values.push((performance.now() - start) * 1000)
  }
  values.sort((a, b) => a - b)
  const mean = values.reduce((a, b) => a + b, 0) / count
  rows.push({ name, count, median: values[Math.ceil(count * .5) - 1], mean,
    p95: values[Math.ceil(count * .95) - 1], opsPerSec: 1e6 / mean, consumed })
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

if (process.env.BENCH_JSON) {
  console.log(JSON.stringify({ node: process.version, rows, bundles }, null, 2))
} else {
  console.log(`Node ${process.version}; warmup=${warmup}; units=µs per operation (burst = 20 edits)`)
  console.table(rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) =>
    [key, typeof value === 'number' ? Number(value.toFixed(3)) : value]))))
  console.table(bundles)
}
