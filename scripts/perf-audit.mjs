import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(homedir(), '.nextedit-perf-'))
const quick = process.argv.includes('--quick')
const history = process.argv.includes('--history')
const repeat = quick ? 1 : 5
const affinity = process.env.BENCH_CPU
const predictorPath = 'src/engine/predictor.ts'

function run(binary, args, cwd = root, env = process.env) {
  const result = spawnSync(binary, args, { cwd, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${binary} exited ${result.status}\n${result.stderr}\n${result.stdout}`)
  return result.stdout.trim()
}

function node(args, env = {}) {
  const command = affinity === undefined ? process.execPath : 'taskset'
  const prefix = affinity === undefined ? [] : ['-c', affinity, process.execPath]
  return run(command, [...prefix, ...args], root, { ...process.env, ...env })
}

function makeVariant(name, source, patch, reverse = false) {
  const dir = join(scratch, name)
  mkdirSync(join(dir, 'src', 'engine'), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction')
  const file = join(dir, predictorPath)
  copyFileSync(source, file)
  run('git', ['apply', '--no-index', '--whitespace=nowarn', ...(reverse ? ['--reverse'] : []),
    join(root, 'scripts', 'perf-fixtures', patch + '.patch')], dir)
  return file
}

function summarize(runs) {
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  return runs[0].rows.map(({ name, count, consumed }, i) => {
    const values = (key) => runs.map((run) => run.rows[i][key])
    const p95 = values('p95')
    return { name, count, consumed, median: median(values('median')), mean: median(values('mean')),
      p95: median(p95), p95Min: Math.min(...p95), p95Max: Math.max(...p95), opsPerSec: median(values('opsPerSec')), p95Runs: p95 }
  })
}

try {
  if (!quick) {
    const npm = process.env.npm_execpath
    if (npm) run(process.execPath, [npm, 'run', 'build'])
    else run('npm', ['run', 'build'])
  }
  const final = join(root, predictorPath)
  const round2 = makeVariant('round2', final, 'round3-alloc', true)
  const round1 = makeVariant('round1', round2, 'round1')
  const original = makeVariant('original', round1, 'original')
  const previous = history ? {
    original, round1,
    incremental: makeVariant('incremental', round1, 'incremental'),
    statementReuse: makeVariant('statement-reuse', round1, 'statement-reuse'),
    fieldTypes: makeVariant('field-types', round2, 'field-types'),
  } : {}
  const programReuse = makeVariant('program-reuse', round2, 'round3-program')
  const contextualShortcut = makeVariant('contextual-shortcut', round2, 'round3-context')
  const variants = { ...previous, round2, programReuse, contextualShortcut, final }
  const parity = node(['scripts/bench-parity.mjs', original, round1,
    ...Object.entries(variants).filter(([name]) => name !== 'original' && name !== 'round1').map(([, path]) => path)])
  const repeats = { incremental: quick ? 1 : 3, statementReuse: quick ? 1 : 3, fieldTypes: quick ? 1 : 3 }
  const samples = quick ? '12' : '160'
  const runs = Object.fromEntries(Object.keys(variants).map((name) => [name, []]))
  for (let i = 0; i < repeat; i++) {
    const names = Object.keys(variants)
    if (i % 2) names.reverse()
    for (const name of names) {
      if (i >= (repeats[name] ?? repeat)) continue
      const output = JSON.parse(node(['scripts/bench.mjs'], {
        BENCH_JSON: '1', BENCH_SKIP_BUNDLE: name === 'final' && i === 0 && !quick ? '' : '1',
        BENCH_PREDICTOR: variants[name], BENCH_SAMPLES: samples, BENCH_GC: '', BENCH_ONLY: '',
      }))
      runs[name].push(output)
    }
  }
  const gc = quick ? undefined : [
    ['round2', round2, []], ['final', final, []],
    ...(history ? [['round1', round1, []], ['round1', round1, ['--max-semi-space-size=64']]] : []),
  ].map(([name, path, flags]) => ({
    name, flags,
    rows: JSON.parse(node([...flags, 'scripts/bench.mjs'], {
      BENCH_JSON: '1', BENCH_SKIP_BUNDLE: '1', BENCH_PREDICTOR: path, BENCH_SAMPLES: samples, BENCH_GC: '1', BENCH_ONLY: '',
    })).rows.filter(({ name }) => name.endsWith('/ prediction')),
  }))
  const worker = quick ? undefined : JSON.parse(node(['scripts/bench-worker.mjs']))
  const phases = quick ? undefined : ['1000', '3000'].map((lines) => JSON.parse(node(['scripts/bench-phases.mjs', lines])))
  const allocations = quick ? undefined : Object.fromEntries([['round2', round2], ['final', final]].map(([name, path]) => [
    name, JSON.parse(node(['scripts/bench-phases.mjs', '1000', '--alloc'], { BENCH_PREDICTOR: path })),
  ]))
  const isolated = quick || !history ? undefined : Object.fromEntries([['original', original], ['round1', round1], ['round2', round2]].map(([name, path]) => [
    name, summarize(Array.from({ length: repeat }, () => JSON.parse(node(['scripts/bench.mjs'], {
      BENCH_JSON: '1', BENCH_SKIP_BUNDLE: '1', BENCH_PREDICTOR: path,
      BENCH_SAMPLES: '400', BENCH_GC: '', BENCH_ONLY: 'Parameter rename',
    })))),
  ]))
  const counts = runs.round2[0].rows.map(({ consumed }) => consumed)
  if (Object.values(runs).flat().some((result) => result.rows.some(({ consumed }, i) => consumed !== counts[i]))) {
    throw new Error('Benchmark consumed counts differ')
  }
  console.log(JSON.stringify({
    node: process.version, affinity, quick, history, parity,
    summary: Object.fromEntries(Object.entries(runs).map(([name, results]) => [name, summarize(results)])),
    bundles: runs.final[0].bundles, gc, worker, phases, allocations, isolated, runs,
  }, null, 2))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
