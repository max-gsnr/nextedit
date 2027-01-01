import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { scenarios, simulateFirstEdit } from '../src/scenarios/index.ts'

const [referencePath, ...candidatePaths] = process.argv.slice(2)
if (!referencePath || !candidatePaths.length) throw new Error('Pass a reference predictor path and at least one candidate path')
const load = async (path) => (await import(pathToFileURL(path).href)).predict
const reference = await load(referencePath)
const candidates = await Promise.all(candidatePaths.map(load))
let compared = 0
function check(anchor, code) {
  const { hunks, syntaxIssues } = reference(anchor, code)
  candidates.forEach((predict, i) => {
    const result = predict(anchor, code)
    assert.deepEqual({ hunks: result.hunks, syntaxIssues: result.syntaxIssues }, { hunks, syntaxIssues },
      `${candidatePaths[i]} differs at edit ${compared}: ${JSON.stringify(code.slice(0, 200))}`)
  })
  compared++
  return hunks
}

function exercise(anchor, code) {
  let edited = code
  for (let i = 0; i < 12; i++) {
    const [hunk] = check(anchor, edited)
    if (!hunk) break
    edited = edited.slice(0, hunk.from) + hunk.insert + edited.slice(hunk.to)
  }
  for (const edit of [code, code, anchor, code + '\n// 😀', '{' + code, code, code + '\nconst a =', code, edited]) check(anchor, edit)
  let seed = 1234567
  for (let i = 0; i < 240; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    const at = seed % (edited.length + 1)
    const [remove, insert] = [[0, ' '], [0, '\n'], [1, '🤖'], [3, ''], [0, '/*x*/'], [2, 'as const'], [0, '// @ts-ignore\r\n']][(seed >>> 16) % 7]
    edited = edited.slice(0, at) + insert + edited.slice(at + remove)
    check(anchor, edited)
    if (i % 5 === 0) edited = code
  }
}

for (const scenario of scenarios) {
  const { from, to, insert } = simulateFirstEdit(scenario)
  exercise(scenario.code, scenario.code.slice(0, from) + insert + scenario.code.slice(to))
}
const nested = 'namespace Outer { interface Item { count: number }; const item: Item = { count: 1 }; function read(n: number) { if (n) { const next = n; return next }; return n } }'
exercise(nested, nested.replace('count: number', 'count: number; enabled: boolean').replace('read(n:', 'read(total:'))

for (const lines of [1000, 3000]) {
  const before = ['interface Item { count: number }', 'function measure(value: number) { return value + 1 }',
    ...Array.from({ length: lines - 2 }, (_, i) => `const item${i}: Item = { count: measure(${i}) }; // row ${i}`)].join('\n')
  const after = before.replace('count: number }', 'count: number; active: boolean }').replace('measure(value:', 'measure(amount:')
  for (const edit of [after, '\n' + after, after.replace('item0', 'itemZero'), after + '\nconst bad =', before,
    after, after.replace('row 1', 'row 😀') + '\r\n', after.slice(after.indexOf('\n') + 1), after]) check(before, edit)
}

console.log(`Matched all hunk fields and syntax diagnostics on ${compared} edits for each of ${candidates.length} candidate(s)`)
