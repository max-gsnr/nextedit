import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { scenarios, simulateFirstEdit } from '../scenarios'
import { EditHistory } from './editHistory'
import { modelEndpoint, OpenAICompatibleProvider, parseModelHunks } from './llmBackend'
import { applyHunk, predict } from './predictor'

describe('prediction reuse', () => {
  it.each(['true', 'false'])('inserts the canonical %s literal without altering its spelling', (literal) => {
    const anchor = 'interface Example { count: number }\nconst object: Example = { count: 1 }'
    const current = anchor.replace('count: number', `count: number; enabled: ${literal}`)
    expect(predict(anchor, current).hunks).toMatchObject([{ rule: 'field-added', insert: `, enabled: ${literal}` }])
  })

  it('updates reused statement positions and scope after edits, undo, and syntax recovery on large documents', () => {
    const filler = 'const untouched = 1; // ' + 'x'.repeat(33_000)
    const anchor = [
      'interface Item { count: number }',
      'function read(value: number) { return value }',
      filler,
      'const item: Item = { count: read(1) };',
    ].join('\n')
    const edited = anchor.replace('count: number', 'count: number; active: boolean').replace('read(value:', 'read(amount:')
    const original = predict(anchor, edited)
    expect(original.hunks.map(({ rule, insert }) => [rule, insert])).toEqual([
      ['parameter-renamed', 'amount'], ['field-added', ', active: false'],
    ])
    const moved = '\r\n// 😀\n' + edited
    const shift = moved.length - edited.length
    expect(predict(anchor, moved).hunks.map(({ from, to, line }) => [from, to, line])).toEqual(
      original.hunks.map(({ from, to, line }) => [from + shift, to + shift, line + 2]),
    )
    const changedType = moved.replace('const item: Item', 'const item: { count: number }')
    expect(predict(anchor, changedType).hunks.map(({ rule }) => rule)).toEqual(['parameter-renamed'])
    expect(predict(anchor, changedType + '\nconst broken =').syntaxIssues).toBeGreaterThan(0)
    expect(predict(anchor, edited).hunks).toEqual(original.hunks)
    expect(predict(edited, edited + '\n// clean').hunks).toEqual([])
  })

  it('serves exact repeats without exposing cached hunks and invalidates on either input', () => {
    const anchor = 'interface Item { count: number }\nconst item: Item = { count: 1 };'
    const code = anchor.replace('count: number', 'count: number; active: boolean')
    const first = predict(anchor, code)
    expect(first.hunks).toHaveLength(1)
    const expected = { ...first.hunks[0] }
    first.hunks[0].insert = 'mutated by caller'
    first.hunks.pop()
    expect(predict(anchor, code)).toMatchObject({ hunks: [expected], parseMs: 0, syntaxIssues: 0 })
    expect(predict(code + '\n', code).hunks).toEqual([])
    expect(predict(anchor, anchor + ' // no declaration change').hunks).toEqual([])
    expect(predict(anchor, code).hunks).toEqual([expected])
  })

  it('keeps syntax errors on cache hits and resumes prediction when the edit is repaired', () => {
    const anchor = 'function read(value: number) { return value }'
    const code = 'function read(amount: number) { return value'
    const invalid = predict(anchor, code)
    expect(invalid.syntaxIssues).toBeGreaterThan(0)
    expect(predict(anchor, code)).toMatchObject({ hunks: [], syntaxIssues: invalid.syntaxIssues, parseMs: 0 })
    expect(predict(anchor, code + ' }').hunks).toMatchObject([{ insert: 'amount' }])
  })
})

function typeErrors(code: string) {
  const name = 'custom.ts'
  const options = { target: ts.ScriptTarget.ESNext, strict: true, noEmit: true, types: [] }
  const host = ts.createCompilerHost(options)
  const getSourceFile = host.getSourceFile
  host.getSourceFile = (file, ...args) => file === name ? ts.createSourceFile(file, code, args[0], true) : getSourceFile(file, ...args)
  return ts.getPreEmitDiagnostics(ts.createProgram([name], options, host))
    .map((issue) => `TS${issue.code}: ${ts.flattenDiagnosticMessageText(issue.messageText, '\n')}`)
}

describe('accepted AST predictions on custom TypeScript', () => {
  it.each(['Array', 'ReadonlyArray', 'OtherList'])('matches Item in the element intersection of %s', (name) => {
    const anchor = [
      'export {};',
      `type ${name}<T> = { [index: number]: T & { note?: string } };`,
      'interface Item { count: number }',
      `const items: ${name}<Item> = [{ count: 1 }];`,
    ].join('\n')
    const code = anchor.replace('count: number', 'count: number; active: boolean')
    const { hunks } = predict(anchor, code)
    expect(hunks).toMatchObject([{ line: 4, insert: ', active: false' }])
    expect(typeErrors([...hunks].reverse().reduce(applyHunk, code))).toEqual([])
  })

  it('does not insert a field default when an intersected wrapper constrains that field', () => {
    const anchor = [
      'export {};',
      'type OtherList<T> = { [index: number]: T & { active?: string } };',
      'interface Item { count: number }',
      'const items: OtherList<Item> = [{ count: 1 }];',
    ].join('\n')
    const code = anchor.replace('count: number', 'count: number; active: boolean')
    expect(predict(anchor, code).hunks).toEqual([])
  })

  it.each(['Array', 'ReadonlyArray'])('matches a globally augmented standard %s', (name) => {
    const anchor = [
      'export {};',
      `declare global { interface ${name}<T> { 0: T & { note?: string } } }`,
      'interface Item { count: number }',
      `const items: ${name}<Item> = [{ count: 1 }];`,
    ].join('\n')
    const code = anchor.replace('count: number', 'count: number; active: boolean')
    const { hunks } = predict(anchor, code)
    expect(hunks).toMatchObject([{ line: 4, insert: ', active: false' }])
    expect(typeErrors([...hunks].reverse().reduce(applyHunk, code))).toEqual([])
  })

  it.each(['Array', 'ReadonlyArray'])('does not confuse a shadowed %s with the standard array type', (name) => {
    const anchor = [
      'export {};',
      'interface Other { note: string }',
      'interface Item { count: number }',
      `const items: ${name}<Item> = [{ count: 1 }];`,
      'namespace Custom {',
      `  type ${name}<T> = { [index: number]: Other };`,
      `  const unrelated: ${name}<Item> = [{ note: "not an Item" }];`,
      '}',
    ].join('\n')
    const code = anchor.replace('count: number', 'count: number; active: boolean')
    const { hunks, syntaxIssues } = predict(anchor, code)
    expect(syntaxIssues).toBe(0)
    expect(hunks).toMatchObject([{ line: 4, insert: ', active: false' }])
    expect(typeErrors([...hunks].reverse().reduce(applyHunk, code))).toEqual([])
  })

  it.each([
    ['add a role without elevating the guest',
      'interface Account { name: string }\nfunction createGuest(): Account { return { name: "visitor" } }',
      'name: string', 'name: string; role: "admin" | "reader"', ['role: "reader"']],
    ['remove a field and update its reads',
      'type RecordData = { keep: boolean; obsolete: number };\nconst record: RecordData = { keep: true, obsolete: 7 };\nfunction read(): number { return record.obsolete; }',
      '; obsolete: number', '', ['', 'TODO: replace removed RecordData.obsolete access']],
    ['rename union values at declarations, assignments, and returns',
      'type QueueState = "pending" | "done";\nlet state: QueueState = "pending";\nstate = "pending";\nfunction read(): QueueState { return "pending"; }\nconst unrelated = "pending";',
      '"pending"', '"queued"', ['"queued"', '"queued"', '"queued"']],
    ['replace removed union values',
      'type QueueState = "pending" | "done";\nconst state: QueueState = "pending";',
      '"pending" | ', '', ['TODO: choose a replacement for "pending"']],
    ['supply a required argument typed as an alias',
      'type Priority = 200 | 404;\nfunction enqueue(id: number) { return id; }\nenqueue(1);',
      'id: number', 'id: number, priority: Priority', [', 200']],
    ['supply a named string enum member as the required argument',
      'enum Color { Red = "red" }\nfunction enqueue(id: number) { return id; }\nenqueue(1);',
      'id: number', 'id: number, color: Color', [', Color.Red']],
    ['use the first declared member of a namespaced numeric enum',
      'namespace Queue { export enum Priority { Normal = 5, Urgent = 1 } }\nfunction enqueue(id: number) { return id; }\nenqueue(1);',
      'id: number', 'id: number, priority: Queue.Priority', [', Queue.Priority.Normal']],
    ['supply an empty array to a new required argument',
      'function enqueue(id: number) { return id; }\nenqueue(1);',
      'id: number', 'id: number, tags: string[]', [', []']],
    ['mark a required argument with no simple default',
      'function enqueue(id: number) { return id; }\nenqueue(1);',
      'id: number', 'id: number, process: () => void', ['TODO: provide process']],
    ['generate a return value allowed by the function signature',
      'type QueueState = "pending" | "done";\nfunction statusCode(state: QueueState): 200 | 404 { switch (state) { case "pending": return 200; case "done": return 404; } }',
      '| "done"', '| "done" | "paused"', ['/* TODO: choose a value for "paused" */ return 200;']],
    ['generate a break if the switch continues to a shared return',
      'type QueueState = "pending" | "done";\nfunction statusCode(state: QueueState): 200 | 404 { let code: 200 | 404 = 200; switch (state) { case "pending": code = 404; break; case "done": code = 200; break; } return code; }',
      '| "done"', '| "done" | "paused"', ['/* TODO: handle "paused" */ break;']],
  ] as const)('%s', (_name, baseline, from, to, inserts) => {
    const edited = baseline.replace(from, to)
    const { hunks } = predict(baseline, edited)
    expect(hunks).toHaveLength(inserts.length)
    inserts.forEach((insert, index) => expect(hunks[index].insert).toContain(insert))
    const accepted = [...hunks].reverse().reduce(applyHunk, edited)
    expect(typeErrors(accepted)).toEqual([])
  })
})

const expected = [
  { rule: 'field-added', lines: [12, 19, 24, 32], remove: '', insert: ['  role: "member",\n', '    role: "member",\n', '    role: "member",\n', '    role: "member",\n'] },
  { rule: 'parameter-added', lines: [6, 7, 8], remove: '', insert: [', "USD"', ', "USD"', ', "USD"'] },
  { rule: 'parameter-renamed', lines: [4, 7, 11], remove: 'userId', insert: ['accountId', 'accountId', 'accountId'] },
  { rule: 'switch-case', lines: [11, 22], remove: '', insert: ['    case "cancelled":\n      /* TODO: choose a value for "cancelled" */ return "Cancelled";\n', '    case "cancelled":\n      /* TODO: choose a value for "cancelled" */ return "amber";\n'] },
  { rule: 'field-renamed', lines: [8, 13, 19], remove: 'timeoutMs', insert: ['requestTimeoutMs', 'requestTimeoutMs', 'requestTimeoutMs'] },
]

describe('scenario predictions', () => {
  scenarios.forEach((scenario, index) => {
    it(`predicts and applies exact hunks for ${scenario.title} in under 50 ms`, () => {
      const edit = { ...simulateFirstEdit(scenario), remove: scenario.simulatedEdit.remove }
      const changed = applyHunk(scenario.code, edit)
      const first = predict(scenario.code, changed)
      const spec = expected[index]
      expect(first.hunks.map(({ line, rule, remove, insert }) => ({ line, rule, remove, insert }))).toEqual(spec.lines.map((line, index) =>
        ({ line, rule: spec.rule, remove: spec.remove, insert: spec.insert[index] })))
      expect(first.totalMs).toBeLessThan(50)
      let code = changed
      for (let i = spec.lines.length; i > 0; i--) {
        const { hunks, syntaxIssues } = predict(scenario.code, code)
        expect(syntaxIssues).toBe(0)
        expect(hunks).toHaveLength(i)
        const next = applyHunk(code, hunks[0])
        expect(next).not.toBe(code)
        code = next
      }
      expect(predict(scenario.code, code)).toMatchObject({ hunks: [], syntaxIssues: 0 })
    })
  })

  it('uses the stable anchor across invalid and later keystrokes', () => {
    const { code } = scenarios[0]
    const incomplete = code.replace('  email: string;', '  email: string;\n  role: "admin" |')
    expect(predict(code, incomplete)).toMatchObject({ hunks: [], syntaxIssues: expect.any(Number) })
    expect(predict(code, incomplete).syntaxIssues).toBeGreaterThan(0)
    const finished = incomplete.replace('  role: "admin" |', '  role: "admin" | "member";')
    expect(predict(code, finished).hunks).toHaveLength(4)
    expect(predict(code, finished + '\n').hunks).toHaveLength(4)
    expect(predict(code, code).hunks).toEqual([])
  })

  it('updates typed arguments and returns without touching unrelated objects', () => {
    const before = 'interface Box { id: number }\nfunction take(box: Box) {}\ntake({ id: 1 });\nconst loose = { id: 2 };\nfunction boxes(): Box[] { return [{ id: 3 }]; }'
    const after = before.replace('id: number', 'id: number; open: boolean')
    expect(predict(before, after).hunks.map(({ line, insert }) => [line, insert])).toEqual([[3, ', open: false'], [5, ', open: false']])
  })

  it.each(['timeout', 'retries'])('recognizes a rename of %s in merged interface declarations', (field) => {
    const before = `interface Config { timeout: number }
interface Config { retries: number }
const config: Config = { timeout: 50, retries: 2 };
log(config.${field});`
    const after = before.replace(`${field}: number`, 'updated: number')
    expect(predict(before, after).hunks.map(({ line, rule, remove, insert }) => [line, rule, remove, insert])).toEqual([
      [3, 'field-renamed', field, 'updated'], [4, 'field-renamed', field, 'updated'],
    ])
    expect(predict(before, before + '\n').hunks).toEqual([])
    const added = before.replace('retries: number', 'retries: number; active: boolean')
    expect(predict(before, added).hunks.map(({ rule, insert }) => [rule, insert])).toEqual([['field-added', ', active: false']])
  })

  it('removes the targeted argument and ignores shadowed functions and updated calls', () => {
    const before = 'function greet(name: string, loud: boolean, times: number) {}\ngreet("A", true, 1);\ngreet("B", 2);\n{ const greet = (...args: unknown[]) => {}; greet("C", true, 4); }'
    const after = before.replace(' loud: boolean,', '')
    const { hunks } = predict(before, after)
    expect(hunks).toHaveLength(1)
    expect(hunks[0]).toMatchObject({ rule: 'parameter-removed', remove: 'true, ', insert: '' })
    expect(applyHunk(after, hunks[0])).toContain('greet("A", 1);')
    expect(applyHunk(after.replace('true', 'false'), hunks[0])).toBe(after.replace('true', 'false'))
  })

  it('keeps same-spelled nested declarations and preserves shorthand object keys', () => {
    const before = 'function f(old: string) { const out = { old }; { const old = 1; log(old); } return old; }'
    const after = before.replace('old: string', 'fresh: string')
    const { hunks } = predict(before, after)
    expect(hunks.map(({ remove, insert }) => [remove, insert])).toEqual([['old', 'old: fresh'], ['old', 'fresh']])
  })

  it('does not rename references that would bind to an inner variable or parameter', () => {
    const before = `function f(old: string) {
  { log(old); const fresh = 1; }
  const nested = (fresh: number) => ({ old });
  const unshadowed = () => old;
  return old;
}`
    const after = before.replace('old: string', 'fresh: string')
    const { hunks } = predict(before, after)
    expect(hunks.map(({ line, insert }) => [line, insert])).toEqual([[4, 'fresh'], [5, 'fresh']])
    const shadowedOnly = before.replace('  const unshadowed = () => old;\n  return old;\n', '')
    expect(predict(shadowedOnly, shadowedOnly.replace('old: string', 'fresh: string')).hunks).toEqual([])
  })

  it.each(['', '    default: log();\n'])('inserts a case before any existing fallthrough path (default: %j)', (defaultClause) => {
    const before = `type Status = "open" | "closed";
function f(status: Status) {
  switch (status) {
    case "open":
    case "closed": log();
${defaultClause}  }
}`
    const after = before.replace('"closed";', '"closed" | "paused";')
    const result = predict(before, after)
    expect(result.hunks).toHaveLength(1)
    expect(applyHunk(after, result.hunks[0])).toContain(
      '    case "paused":\n      /* TODO: handle "paused" */ break;\n    case "open":\n    case "closed": log();\n' + defaultClause)
  })

  it.each(['interface Box { key: string; flag: boolean }', 'type Box = { key: string; flag: boolean }'])('removes deleted fields from %s without affecting other objects', (declaration) => {
    const before = `${declaration}\nconst box: Box = { key: "a", flag: true };\nconst unrelated = { flag: true };`
    const after = before.replace('; flag: boolean', '')
    const { hunks } = predict(before, after)
    expect(hunks).toHaveLength(1)
    expect(hunks[0].rule).toBe('field-removed')
    expect(applyHunk(after, hunks[0])).toContain('const box: Box = { key: "a" };\nconst unrelated = { flag: true };')
  })

  it('updates object type alias fields and keeps separate block interfaces separate', () => {
    const before = 'type Box = { key: string };\nconst box: Box = { key: "value" };\nconst f = () => { interface Box { key: string } const b: Box = { key: "f" }; };\nconst g = () => { interface Box { key: string } const b: Box = { key: "g" }; };'
    const after = before.replace('type Box = { key: string }', 'type Box = { key: string; role: "admin" | "member" }')
    expect(predict(before, after).hunks.map(({ line, insert }) => [line, insert])).toEqual([[2, ', role: "member"']])
    const scoped = before.replace('interface Box { key: string } const b: Box = { key: "g"', 'interface Box { tag: string } const b: Box = { key: "g"')
    expect(predict(before, scoped).hunks.map(({ line, rule, insert }) => [line, rule, insert])).toEqual([[4, 'field-renamed', 'tag']])
  })

  it('does not delete a field that is still inherited after its redeclaration is removed', () => {
    const before = `interface Root { inherited: number }
interface Parent extends Root {}
interface Child extends Parent { inherited: number; obsolete: string }
const child: Child = { inherited: 1, obsolete: "remove me" };`
    const withoutRedeclaration = before.replace('inherited: number; obsolete', 'obsolete')
    expect(predict(before, withoutRedeclaration).hunks).toEqual([])
    const withoutBoth = before.replace('inherited: number; obsolete: string', '')
    const { hunks } = predict(before, withoutBoth)
    expect(hunks).toHaveLength(1)
    expect(hunks[0].remove).toBe(', obsolete: "remove me"')
    expect(applyHunk(withoutBoth, hunks[0])).toContain('{ inherited: 1 }')
  })

  it.each(['interface Token { text: string }', 'type Token = { text: string }'])('renames references to %s', (declaration) => {
    const before = `${declaration}\nconst value: Token = { text: "" };\ninterface Child extends Token {}\n{ type Token = number; const own: Token = 1; }`
    const after = before.replace('Token', 'Label')
    expect(predict(before, after).hunks.map(({ line, insert }) => [line, insert])).toEqual([[2, 'Label'], [3, 'Label']])
  })

  it('renames function calls and scoped variable references without rewriting shadowed names', () => {
    const before = 'function calculate() { return 1 }\nconst count = calculate();\nlog(count, { count });\n{ const count = 2; log(count); }\n{ const total = 3; log(count); }'
    const functionEdit = before.replace('function calculate', 'function measure')
    expect(predict(before, functionEdit).hunks.map(({ line, insert }) => [line, insert])).toEqual([[2, 'measure']])
    const variableEdit = before.replace('const count = calculate', 'const total = calculate')
    expect(predict(before, variableEdit).hunks.map(({ line, insert }) => [line, insert])).toEqual([[3, 'total'], [3, 'count: total']])
    const local = 'function scoped() { let old = 1; return old; }\nlog(old);'
    expect(predict(local, local.replace('let old', 'let fresh')).hunks.map(({ line, insert }) => [line, insert])).toEqual([[1, 'fresh']])
  })

  it('renames type-space heritage references without renaming a same-named base constructor', () => {
    const before = `interface Foo { id: number }
const Foo = class {};
interface Child extends Foo {}
class Subclass extends Foo {}
class Implementation implements Foo { id = 1 }
const typed: Foo = { id: 1 };`
    const after = before.replace('interface Foo', 'interface Shape')
    expect(predict(before, after).hunks.map(({ line, remove, insert }) => [line, remove, insert])).toEqual([
      [3, 'Foo', 'Shape'], [5, 'Foo', 'Shape'], [6, 'Foo', 'Shape'],
    ])
  })

  it('does not treat a surviving function shifted into a deleted function’s position as a rename', () => {
    const before = 'function first() {}\nfunction second() {}\nfirst();\nsecond();'
    expect(predict(before, before.replace('function first() {}\n', '')).hunks).toEqual([])
    expect(predict(before, before.replace('function first', 'function fresh')).hunks.map(({ remove, insert }) => [remove, insert]))
      .toEqual([['first', 'fresh']])
  })

  it('renames variable references, not literal property names or destructuring keys', () => {
    const before = `const foo = "key";
const { foo: bar, [foo]: computed } = obj;
{ const { foo } = obj; log(foo); }
const literal = { foo: 1 };
log(obj.foo, foo, { foo });`
    const after = before.replace('const foo =', 'const fresh =')
    const { hunks } = predict(before, after)
    const updated = [...hunks].reverse().reduce((code, hunk) => applyHunk(code, hunk), after)
    expect(updated).toBe(`const fresh = "key";
const { foo: bar, [fresh]: computed } = obj;
{ const { foo } = obj; log(foo); }
const literal = { foo: 1 };
log(obj.foo, fresh, { foo: fresh });`)
  })

  it('removes or renames obsolete cases and preserves existing fallthrough bodies', () => {
    const before = 'type Status = "open" | "closed";\nfunction f(status: Status) {\n  switch(status) {\n    case "open": log();\n    case "closed": return false;\n  }\n}'
    const renamed = before.replace('| "closed";', '| "paused";')
    expect(predict(before, renamed).hunks.map(({ remove, insert }) => [remove, insert])).toEqual([['"closed"', '"paused"']])
    const removed = before.replace(' | "closed"', '')
    const { hunks } = predict(before, removed)
    expect(hunks).toHaveLength(1)
    expect(applyHunk(removed, hunks[0])).toContain('case "open": log();\n    return false;')
    const noFallthrough = before.replace('case "open": log()', 'case "open": return true')
    const edited = noFallthrough.replace(' | "closed"', '')
    expect(applyHunk(edited, predict(noFallthrough, edited).hunks[0])).not.toContain('return false;')
  })

  it.each(['string', 'any', 'unknown', 'Wide'])('preserves existing cases when the union is widened with %s', (wide) => {
    const before = 'type Wide = string;\ntype Status = "open" | "closed";\nfunction f(status: Status) { switch(status) { case "open": return 1; case "closed": return 2; } }'
    const after = before.replace('| "closed";', `| ${wide};`)
    expect(predict(before, after).hunks).toEqual([])
  })
})

describe('editor data', () => {
  it('groups fast Backspaces into a single deletion and never labels partial deletes as renames', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const history = new EditHistory()
      let code = 'let view: string'
      for (let i = 0; i < 6; i++) {
        const next = code.slice(0, -1)
        history.record(code, next)
        expect(history.recent().map(({ summary }) => summary)).toEqual([`Delete ${'string'.slice(5 - i)}`])
        code = next
      }
      expect(history.recent()[0]).toMatchObject({ prevCode: 'let view: string', nextCode: 'let view: ' })
      now.mockReturnValue(1601)
      history.record(code, code.slice(0, -1))
      expect(history.recent()).toHaveLength(2)
    } finally {
      now.mockRestore()
    }
  })

  it('groups forward deletes but starts a new edit across lines or non-adjacent positions', () => {
    const history = new EditHistory()
    history.record('abc\nxy', 'bc\nxy')
    history.record('bc\nxy', 'c\nxy')
    history.record('c\nxy', 'c\ny')
    history.record('c\ny', 'cy')
    expect(history.recent().map(({ summary }) => summary)).toEqual(['Delete ab', 'Delete x', 'Delete 1 characters'])
  })

  it('coalesces adjacent typing, summarizes full renames, and separates undo', () => {
    const history = new EditHistory()
    history.record('const name = old;', 'const name = a;')
    history.record('const name = a;', 'const name = ac;')
    history.record('const name = ac;', 'const name = acc;')
    expect(history.recent().map(({ summary }) => summary)).toEqual(['Renamed old → acc'])
    history.record('const name = acc;', 'const name = old;', false, 'undo')
    expect(history.recent().map(({ summary }) => summary)).toEqual(['Renamed old → acc', 'Undid edit'])
  })
  it('retains at most ten recent changes and clears on reset', () => {
    const history = new EditHistory()
    history.record('', '')
    expect(history.recent()).toEqual([])
    for (let i = 0; i < 12; i++) history.record(String(i), String(i + 1), i === 11)
    expect(history.recent().map(({ id }) => id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(history.recent().at(-1)?.summary).toBe('Applied prediction')
    history.clear()
    expect(history.recent()).toEqual([])
  })
})

describe('model provider', () => {
  it.each([
    [2, 2, 'ß'],
    [2, 3, ''],
    [1, 2, ''],
    [4, 4, '\ud800'],
    [4, 4, '\udc00'],
  ])('rejects malformed UTF-16 model edits from %i to %i', (from, to, insert) => {
    const code = 'é🚀中'
    const hunk = { from, to, insert, remove: code.slice(from, to), reason: 'Model edit' }
    expect(() => parseModelHunks(JSON.stringify({ hunks: [hunk] }), code)).toThrow('Invalid or stale')
  })

  it('accepts an astral replacement at valid UTF-16 boundaries', () => {
    const code = 'é🚀中'
    const hunk = { from: 1, to: 3, insert: '𝔘', remove: '🚀', reason: 'Model edit' }
    expect(parseModelHunks(JSON.stringify({ hunks: [hunk] }), code)).toMatchObject([hunk])
  })

  it('validates exact offsets, stale text, overlaps and empty results', () => {
    expect(parseModelHunks('{"hunks":[]}', 'abc')).toEqual([])
    const hunk = { from: 1, to: 2, insert: 'x', remove: 'b', reason: 'Change b' }
    expect(parseModelHunks(JSON.stringify({ hunks: [hunk] }), 'abc')[0]).toMatchObject({ ...hunk, line: 1, rule: 'model' })
    expect(() => parseModelHunks(JSON.stringify({ hunks: [hunk] }), 'adc')).toThrow('Invalid or stale')
    expect(() => parseModelHunks(JSON.stringify({ hunks: [hunk, hunk] }), 'abc')).toThrow('Overlapping')
    expect(modelEndpoint('http://localhost:3000/v1/').href).toBe('http://localhost:3000/v1/chat/completions')
    expect(() => modelEndpoint('http://example.com')).toThrow('Use an HTTPS endpoint')
  })

  it('falls back to AST when unconfigured or the endpoint fails', async () => {
    const { code: anchor, simulatedEdit: edit } = scenarios[1]
    const code = anchor.replace(edit.remove, edit.insert)
    const context = { anchor, code, history: [] }
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    try {
      expect((await new OpenAICompatibleProvider({ baseUrl: '', model: '', apiKey: '' }).predict(context)).hunks).toHaveLength(3)
      expect(fetch).not.toHaveBeenCalled()
      expect((await new OpenAICompatibleProvider({ baseUrl: 'https://example.com/v1', model: 'model', apiKey: '' }).predict(context)).hunks).toHaveLength(3)
      expect(fetch).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
