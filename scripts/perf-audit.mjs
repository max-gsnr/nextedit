import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { arch, cpus, homedir, platform, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(homedir(), '.nextedit-perf-'))
const quick = process.argv.includes('--quick')
const history = process.argv.includes('--history')
const structural = process.argv.includes('--structural')
const bundlesOnly = process.argv.includes('--bundles-only')
const repeat = quick ? 1 : 5
const affinity = process.env.BENCH_CPU
const predictorPath = 'src/engine/predictor.ts'
const appliedRound4 = ['audit-lazy-context', 'audit-field-plan']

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

function makeVariant(name, source, patches, reverse = false) {
  const dir = join(scratch, name)
  mkdirSync(join(dir, 'src', 'engine'), { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction')
  const file = join(dir, predictorPath)
  copyFileSync(source, file)
  for (const patch of [patches].flat()) {
    run('git', ['apply', '--no-index', '--whitespace=nowarn', ...(reverse ? ['--reverse'] : []),
      join(root, 'scripts', 'perf-fixtures', patch + '.patch')], dir)
  }
  return file
}

function buildHistoricalBundle(name, predictor) {
  const dir = join(scratch, 'build-' + name)
  mkdirSync(dir)
  for (const path of ['src', 'index.html', 'package.json', 'tsconfig.json']) {
    cpSync(join(root, path), join(dir, path), { recursive: true })
  }
  copyFileSync(predictor, join(dir, predictorPath))
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction')
  run('git', ['apply', '--no-index', '--reverse', '--whitespace=nowarn',
    join(root, 'scripts', 'perf-fixtures', 'audit-r2-editor.patch')], dir)
  const editor = join(dir, 'src', 'editor', 'ghostDiffExtension.ts')
  const changed = readFileSync(editor, 'utf8')
  const restored = changed.replace('remaining[next]?.from ?? changes.mapPos(hunk.to, 1)',
    'remaining[next]?.from ?? hunk.from + hunk.insert.length')
  if (restored === changed) throw new Error('Historical editor source could not be restored')
  writeFileSync(editor, restored)
  if (name === 'original') {
    run('git', ['apply', '--no-index', '--whitespace=nowarn', join(root, 'scripts', 'perf-fixtures', 'original-app.patch')], dir)
  }
  run(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], dir)
  const dist = join(dir, 'dist')
  const html = readFileSync(join(dist, 'index.html'), 'utf8')
  return readdirSync(join(dist, 'assets')).filter((file) => file.endsWith('.js')).map((file) => {
    const content = readFileSync(join(dist, 'assets', file))
    return { name: file, initial: html.includes('/assets/' + file), bytes: content.length, gzipBytes: gzipSync(content).length }
  })
}

function summarize(runs) {
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  return runs[0].rows.map(({ name, count, consumed }, i) => {
    const values = (key) => runs.map((run) => run.rows[i][key])
    const p95 = values('p95')
    const medians = values('median')
    return { name, count, consumed, median: median(medians), medianMin: Math.min(...medians), medianMax: Math.max(...medians), mean: median(values('mean')),
      p95: median(p95), p95Min: Math.min(...p95), p95Max: Math.max(...p95), opsPerSec: median(values('opsPerSec')), p95Runs: p95 }
  })
}

function audit() {
  if (!quick && !bundlesOnly) {
    const npm = process.env.npm_execpath
    if (npm) run(process.execPath, [npm, 'run', 'build'])
    else run('npm', ['run', 'build'])
  }
  const final = join(root, predictorPath)
  const auditR1 = makeVariant('audit-r1', final, 'audit-r2-array-wrapper', true)
  const fixed = makeVariant('fixed', auditR1, [...appliedRound4].reverse(), true)
  const round3 = makeVariant('round3', fixed, 'audit-fixed-array', true)
  const round2 = makeVariant('round2', round3, 'round3-alloc', true)
  const round1 = makeVariant('round1', round2, 'round1')
  const original = makeVariant('original', round1, 'original')
  const historicalBundles = bundlesOnly || (!quick && history) ? Object.fromEntries(
    Object.entries({ original, round1, round2, round3 }).map(([name, path]) => [name, buildHistoricalBundle(name, path)]),
  ) : undefined
  if (bundlesOnly) return { historicalBundles }
  const previous = history ? {
    original, round1, round2, round3,
    incremental: makeVariant('incremental', round1, 'incremental'),
    statementReuse: makeVariant('statement-reuse', round1, 'statement-reuse'),
    fieldTypes: makeVariant('field-types', round2, 'field-types'),
    programReuse: makeVariant('program-reuse', round2, 'round3-program'),
    contextualShortcut: makeVariant('contextual-shortcut', round2, 'round3-context'),
  } : {}
  const candidates = {
    lazyContext: makeVariant('lazy-context', fixed, 'audit-lazy-context'),
    fieldPlan: makeVariant('field-plan', fixed, 'audit-field-plan'),
    fieldText: makeVariant('field-text', fixed, ['audit-field-plan', 'audit-field-text']),
    chunkPrefix: makeVariant('chunk-prefix', fixed, 'audit-chunk-prefix'),
    lazyIndex: makeVariant('lazy-index', fixed, 'audit-lazy-index'),
  }
  const reviewCandidates = {
    hunkCopy: makeVariant('hunk-copy', auditR1, 'audit-r2-hunk-copy'),
    indexMerge: makeVariant('index-merge', auditR1, 'audit-r2-index-merge'),
  }
  const variants = { ...previous, fixed, ...candidates, auditR1, ...reviewCandidates, final }
  const parity = node(['scripts/bench-parity.mjs', original, round1,
    ...Object.entries(variants).filter(([name]) => name !== 'original' && name !== 'round1').map(([, path]) => path)])
  const full = makeVariant('full-parse', fixed, [])
  const fixedSource = readFileSync(full, 'utf8')
  const fullSource = fixedSource.replace('const incrementalMinLength = 32_768', 'const incrementalMinLength = Infinity')
    .replace('if (cachedPrediction?.anchor === anchor && cachedPrediction.code === code)', 'if (false && cachedPrediction?.anchor === anchor && cachedPrediction.code === code)')
  const fullLines = fullSource.split('\n')
  if (fixedSource.split('\n').filter((line, index) => line !== fullLines[index]).length !== 2) {
    throw new Error('Full-parse parity control was not constructed')
  }
  writeFileSync(full, fullSource)
  const reparseParity = node(['scripts/bench-reparse-parity.mjs', full, fixed, ...Object.values(candidates), auditR1,
    ...Object.values(reviewCandidates), final])
  const samples = quick ? '12' : '160'
  const runs = Object.fromEntries(Object.keys(variants).map((name) => [name, []]))
  for (let i = 0; i < repeat; i++) {
    const names = Object.keys(variants)
    if (i % 2) names.reverse()
    for (const name of names) {
      const output = JSON.parse(node(['scripts/bench.mjs'], {
        BENCH_JSON: '1', BENCH_SKIP_BUNDLE: name === 'final' && i === 0 && !quick ? '' : '1',
        BENCH_PREDICTOR: variants[name], BENCH_SAMPLES: samples, BENCH_GC: '', BENCH_ONLY: '', BENCH_STRUCTURAL: structural ? '1' : '',
      }))
      runs[name].push(output)
    }
  }
  const gc = quick ? undefined : []
  if (gc) {
    const configs = [['fixed', fixed, []], ['final', final, []],
      ...(history ? [['round1', round1, []], ['round1', round1, ['--max-semi-space-size=64']]] : [])]
    for (let i = 0; i < repeat; i++) {
      for (const [name, path, flags] of i % 2 ? [...configs].reverse() : configs) {
        const { rows } = JSON.parse(node([...flags, 'scripts/bench.mjs'], {
          BENCH_JSON: '1', BENCH_SKIP_BUNDLE: '1', BENCH_PREDICTOR: path, BENCH_SAMPLES: samples, BENCH_GC: '1',
          BENCH_ONLY: '1000 lines / prediction', BENCH_STRUCTURAL: '',
        }))
        gc.push({ repetition: i + 1, name, flags, rows })
      }
    }
  }
  const profileVariants = { ...(history ? { round2, round3 } : {}), final }
  const worker = quick ? undefined : Object.fromEntries(Object.entries(profileVariants).map(([name, path]) => [
    name, JSON.parse(node(['scripts/bench-worker.mjs'], { BENCH_PREDICTOR: path })),
  ]))
  const phases = quick ? undefined : Object.fromEntries(Object.entries(profileVariants).map(([name, path]) => [
    name, ['1000', '3000'].map((lines) => JSON.parse(node(['scripts/bench-phases.mjs', lines], { BENCH_PREDICTOR: path }))),
  ]))
  const allocations = quick ? undefined : Object.fromEntries(Object.entries({ fixed, ...candidates, final }).map(([name, path]) => [
    name, JSON.parse(node(['scripts/bench-phases.mjs', '1000', '--alloc'], { BENCH_PREDICTOR: path })),
  ]))
  const isolated = quick || !history ? undefined : Object.fromEntries([['original', original], ['round1', round1], ['round2', round2]].map(([name, path]) => [
    name, summarize(Array.from({ length: repeat }, () => JSON.parse(node(['scripts/bench.mjs'], {
      BENCH_JSON: '1', BENCH_SKIP_BUNDLE: '1', BENCH_PREDICTOR: path,
      BENCH_SAMPLES: '400', BENCH_GC: '', BENCH_ONLY: 'Parameter rename',
    })))),
  ]))
  const counts = runs.fixed[0].rows.map(({ consumed }) => consumed)
  if (Object.values(runs).flat().some((result) => result.rows.some(({ consumed }, i) => consumed !== counts[i]))) {
    throw new Error('Benchmark consumed counts differ')
  }
  return {
    node: process.version, platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length,
    affinity, quick, history, structural, parity, reparseParity,
    summary: Object.fromEntries(Object.entries(runs).map(([name, results]) => [name, summarize(results)])),
    bundles: runs.final[0].bundles, historicalBundles, gc, worker, phases, allocations, isolated, runs,
  }
}

try {
  console.log(JSON.stringify(audit(), null, 2))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
