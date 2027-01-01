import assert from 'node:assert/strict'
import { deepStrictEqual } from 'node:assert'
import { pathToFileURL } from 'node:url'

const [reference, ...paths] = process.argv.slice(2)
if (!reference || !paths.length) throw new Error('Pass a full-parse reference and at least one candidate')
const load = async (path, lines) => (await import(pathToFileURL(path).href + '?lines=' + lines)).predict
const behavior = ({ hunks, syntaxIssues }) => ({ hunks, syntaxIssues })

const replace = (code, before, after) => {
  assert.ok(code.includes(before), before)
  return code.replace(before, after)
}
const seedCode = [
  'interface Item { count: number }',
  'type Kind = "red" | "blue";',
  'function count(value: number) { return value + 1; }',
  'function read(item: Item): number { return item.count; }',
  'function choose(k: Kind) { switch (k) { case "red": return 1; case "blue": return 2; } }',
  'namespace N { export interface Thing { n: number } export const x: Thing = { n: 0 }; }',
  'const kind: Kind = "blue";',
  'let a = 1;',
  'let b = 2;',
  'a;',
  '[b].forEach(() => {});',
  'const template = `before ${a} after`;',
  'const obj: Item = { count: count(0) };',
]
const patch = (code) => code.replace('count: number }', 'count: number; active: boolean }')
  .replace('value: number) { return value + 1;', 'amount: number) { return value + 1;')
  .replace('"red" | "blue"', '"red" | "blue" | "green"')
const types = [
  ['remove statement terminator / ASI merge', (s) => replace(s, 'a;\n[b]', 'a\n[b]')],
  ['another ASI boundary', (s) => replace(s, 'let a = 1;\nlet b', 'let a = 1\nlet b')],
  ['split variable declaration', (s) => replace(s, 'let a = 1;', 'let a; a = 1;')],
  ['merge variable declarations', (s) => replace(s, 'let a = 1;\nlet b = 2;', 'let a = 1, b = 2;')],
  ['insert function in sequence', (s) => replace(s, 'let a = 1;', 'function out(v: number) { return v; } let a = 1;')],
  ['delete function', (s) => replace(s, 'function read(item: Item): number { return item.count; }', '')],
  ['insert interface merge', (s) => replace(s, 'type Kind', 'interface Item { note?: string }; type Kind')],
  ['delete interface', (s) => replace(s, 'interface Item { count: number; active: boolean }\n', '')],
  ['open namespace across statements', (s) => replace(s, 'let a = 1;', 'namespace Added { let a = 1;')],
  ['wrap statements and add scopes', (s) => replace(s, 'let a = 1;\nlet b = 2;', 'if (true) { let a = 1; let b = 2; }')],
  ['delete namespace brace', (s) => replace(s, 'n: 0 }; }', 'n: 0 }; ')],
  ['add paired braces around declaration', (s) => replace(s, 'let a = 1;', '{ let a = 1; }')],
  ['open long comment', (s) => replace(s, 'let a = 1;', '/* let a = 1;')],
  ['comment out two statements', (s) => replace(s, 'let a = 1;\nlet b = 2;', '/* let a = 1;\nlet b = 2; */')],
  ['open string across boundary', (s) => replace(s, 'before ${a} after', '"before\nlet k = "after"')],
  ['lose template delimiter', (s) => replace(s, 'after`;', 'after;')],
  ['template relex', (s) => replace(s, 'before ${a}', 'before ${`outer 🧪 ${a}`}')],
  ['regex vs. divide scan', (s) => replace(s, 'let a = 1;', 'let a = /[/]/.test("/");')],
  ['end of file / unterminated expression', (s) => s + '\nconst x = { open: [1,'],
  ['prefix shebang and CRLF', (s) => '#!/usr/bin/env node\r\n' + s],
  ['prefix BOM', (s) => '\ufeff' + s],
  ['add export and top-level await', (s) => replace(s, 'let a = 1;', 'export {}; let a = await (1);')],
  ['refresh shadowing target scope', (s) => replace(s, 'const obj: Item', 'type Alias = Item; const obj: Alias')],
  ['qualifier and modifier changes', (s) => replace(s, 'function read(', 'export async function read(')],
  ['JSDoc and ignored directive', (s) => replace(s, 'let a = 1;', '/** @deprecated */\n// @ts-ignore\nlet a = 1;')],
  ['conflict marker', (s) => replace(s, 'let a = 1;', '<<<<<<< before\nlet a = 1;\n=======\nlet a = 5;\n>>>>>>> after')],
  ['switch newline style', (s) => s.replaceAll('\n', '\r\n')],
  ['empty paste', () => ''],
]
const changes = [' ', '\r\n', ';\n', '/*', '*/', '"', '`', '{}', '/* 🧪 */', ' as const', 'interface More {}\n', '=> ', 'export {};\n', '</>', '\\u0061']
let compared = 0
for (const lines of [16, 24, 40, 1000, 3000]) {
  const filler = Array.from({ length: lines - seedCode.length }, (_, i) =>
    i % 8 === 0 ? `const item${i}: Item = { count: count(${i}) }; // item row ${i}`
      : `const pad${i} = "line ${i} for syntax coverage and incremental parser testing";`)
  const pivot = Math.floor(filler.length / 2)
  const anchor = [...filler.slice(0, pivot), ...seedCode, ...filler.slice(pivot)].join('\n')
  const base = patch(anchor)
  assert.equal(anchor.split('\n').length, lines)
  const full = await load(reference, lines)
  const candidates = await Promise.all(paths.map(async (path) => ({ path, predict: await load(path, lines) })))
  const steps = [
    ['initial edit', base],
    ...types.flatMap(([label, change]) => [[label, change(base)], ['recover ' + label, base]]),
    ...[0, Math.floor(base.length / 2), base.length - 1].flatMap((at) => [
      ['insert statement at ' + at, base.slice(0, at) + '\nfunction pasted() { return 2; }\n' + base.slice(at)],
      ['delete span at ' + at, base.slice(0, at) + base.slice(at + Math.max(12, Math.floor(base.length / 15)))],
      ['restore', base],
    ]),
    ...fuzz(base),
  ]
  for (const [label, text] of steps) {
    const expected = behavior(full(anchor, text))
    for (const { path, predict } of candidates) {
      const actual = behavior(predict(anchor, text))
      deepStrictEqual(actual, expected, `${path}: ${lines} lines, ${label}`)
      for (const hunk of actual.hunks) assert.equal(text.slice(hunk.from, hunk.to), hunk.remove)
    }
    compared++
  }
}
console.log(`Matched full parsing on ${compared} adversarial revisions for each of ${paths.length} candidate(s)`)

function* fuzz(base) {
  let text = base
  let seed = 0xa1b2c3d4
  for (let i = 0; i < 120; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    const spots = [0, seed % (text.length + 1), Math.floor(text.length / 2), text.length]
    const from = spots[i % spots.length]
    const remove = [0, 1, 6, 0, 18][(seed >>> 18) % 5]
    const insert = changes[(seed >>> 8) % changes.length]
    text = text.slice(0, from) + insert + text.slice(from + remove)
    yield ['seeded ' + i, text]
    if (i % 3 === 2) {
      text = base
      yield ['seeded rollback ' + i, text]
    }
  }
}
