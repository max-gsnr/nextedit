import { describe, expect, it, vi } from 'vitest'
import { scenarios, simulateFirstEdit } from '../scenarios'
import { EditHistory } from './editHistory'
import { modelEndpoint, OpenAICompatibleProvider, parseModelHunks } from './llmBackend'
import { applyHunk, predict } from './predictor'

const expected = [
  { rule: 'field-added', lines: [12, 19, 24, 32], remove: '', insert: ['  role: "admin",\n', '    role: "admin",\n', '    role: "admin",\n', '    role: "admin",\n'] },
  { rule: 'parameter-added', lines: [6, 7, 8], remove: '', insert: [', ""', ', ""', ', ""'] },
  { rule: 'parameter-renamed', lines: [4, 7, 11], remove: 'userId', insert: ['accountId', 'accountId', 'accountId'] },
  { rule: 'switch-case', lines: [11, 22], remove: '', insert: Array(2).fill('    case "cancelled":\n      throw new Error("Unhandled status: cancelled");\n') },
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
      '    case "paused":\n      throw new Error("Unhandled status: paused");\n    case "open":\n    case "closed": log();\n' + defaultClause)
  })
})

describe('editor data', () => {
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
