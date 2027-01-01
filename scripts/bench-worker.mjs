import { parentPort, Worker } from 'node:worker_threads'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { scenarios, simulateFirstEdit } from '../src/scenarios/index.ts'

const { predict } = await import(process.env.BENCH_PREDICTOR
  ? pathToFileURL(process.env.BENCH_PREDICTOR).href
  : '../src/engine/predictor.ts')

if (parentPort) {
  parentPort.on('message', ({ before, after, mode }) => {
    const start = performance.now()
    const result = mode === 'predict' ? predict(before, after) : after.length
    parentPort.postMessage({ result, computeUs: (performance.now() - start) * 1000 })
  })
} else {
  const boot = performance.now()
  const worker = new Worker(new URL(import.meta.url))
  function request(before, after, mode) {
    return new Promise((resolve, reject) => {
      const fail = (error) => reject(error)
      worker.once('error', fail)
      worker.once('message', (result) => {
        worker.off('error', fail)
        resolve(result)
      })
      worker.postMessage({ before, after, mode })
    })
  }

  function stats(values) {
    const sorted = [...values].sort((a, b) => a - b)
    return { median: sorted[Math.ceil(sorted.length * .5) - 1], p95: sorted[Math.ceil(sorted.length * .95) - 1] }
  }

  const { code: demo } = scenarios[0]
  const { from, to, insert } = simulateFirstEdit(scenarios[0])
  const cases = [['demo', demo, demo.slice(0, from) + insert + demo.slice(to)]]
  for (const lines of [1000, 3000]) {
    const before = ['interface Item { count: number }', 'function measure(value: number) { return value + 1 }',
      ...Array.from({ length: lines - 2 }, (_, i) => `const item${i}: Item = { count: measure(${i}) }; // row ${i}`)].join('\n')
    cases.push([`${lines} lines`, before, before.replace('count: number }', 'count: number; active: boolean }').replace('measure(value:', 'measure(amount:')])
  }

  try {
    await request('', '', 'echo')
    const startupUs = (performance.now() - boot) * 1000
    const rows = []
    for (const [name, before, edited] of cases) {
      const metrics = { roundTripUs: [], computeUs: [], overheadUs: [], echoUs: [], synchronousUs: [] }
      for (let i = -30; i < 160; i++) {
        const after = edited + '\n// sample ' + i
        let start = performance.now()
        await request(before, after, 'echo')
        const echoUs = (performance.now() - start) * 1000
        start = performance.now()
        const { computeUs, result } = await request(before, after, 'predict')
        const roundTripUs = (performance.now() - start) * 1000
        start = performance.now()
        const direct = predict(before, after)
        const synchronousUs = (performance.now() - start) * 1000
        if (JSON.stringify(result.hunks) !== JSON.stringify(direct.hunks) || result.syntaxIssues !== direct.syntaxIssues) {
          throw new Error(`Worker prediction differed: ${name} sample ${i}`)
        }
        if (i < 0) continue
        metrics.roundTripUs.push(roundTripUs)
        metrics.computeUs.push(computeUs)
        metrics.overheadUs.push(roundTripUs - computeUs)
        metrics.echoUs.push(echoUs)
        metrics.synchronousUs.push(synchronousUs)
      }
      rows.push({ name, ...Object.fromEntries(Object.entries(metrics).map(([key, values]) => [key, stats(values)])) })
    }
    console.log(JSON.stringify({ startupUs, rows }, null, 2))
  } finally {
    await worker.terminate()
  }
}
