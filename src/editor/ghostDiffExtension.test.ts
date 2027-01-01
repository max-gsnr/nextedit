import { history, redo, undo } from '@codemirror/commands'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { beforeAll, expect, it, vi } from 'vitest'
import { predict } from '../engine/predictor'
import { loadPredictor } from '../engine/predictorLoader'
import { scenarios, simulateFirstEdit } from '../scenarios'
import { acceptedCount, dismiss, ghostDiffExtension, ghostState, predictionBaseline, redoWithPredictionCaret, setGhosts, tabAction, visiblePredictions } from './ghostDiffExtension'

beforeAll(loadPredictor)

it.each(['\n', '\r\n'])('places the caret after a model insertion at EOF (line separator %j)', (separator) => {
  const doc = 'const x = 1;'
  const hunk = { id: 'model', line: 1, from: doc.length, to: doc.length, insert: separator + '// x',
    remove: '', reason: 'Add a note', rule: 'model', confidence: 1 } as const
  const view = {
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: ghostDiffExtension })
      .update({ effects: setGhosts.of({ hunks: [hunk], active: 0 }) }).state,
    dispatch(spec: TransactionSpec) { view.state = view.state.update(spec).state },
    focus() {},
  }
  expect(tabAction(view as unknown as EditorView)).toBe(true)
  expect(view.state.doc.toString()).toBe(doc + '\n// x')
  expect(view.state.selection.main.head).toBe(view.state.doc.length)
})

it('restores the accepted caret on repeated redo of a multiline replacement', () => {
  const view = {
    state: EditorState.create({ doc: 'é🚀\nx', extensions: [history(), ghostDiffExtension] }),
    dispatch(spec: TransactionSpec | Transaction) {
      view.state = (spec instanceof Transaction ? spec : view.state.update(spec)).state
    },
    focus() {},
  }
  const editor = view as unknown as EditorView
  const hunk = { id: 'model', line: 1, from: 0, to: 4, insert: '𝔘\r\n中\r\n',
    remove: 'é🚀\n', reason: 'Replace first line', rule: 'model', confidence: 1 } as const
  view.dispatch({ effects: setGhosts.of({ hunks: [hunk], active: 0 }) })
  expect(tabAction(editor)).toBe(true)
  expect(view.state.doc.toString()).toBe('𝔘\n中\nx')
  expect(view.state.selection.main.head).toBe(5)
  for (let i = 0; i < 2; i++) {
    expect(undo(editor)).toBe(true)
    expect(view.state.doc.toString()).toBe('é🚀\nx')
    expect(view.state.selection.main.head).toBe(0)
    expect(redoWithPredictionCaret(editor)).toBe(true)
    expect(view.state.doc.toString()).toBe('𝔘\n中\nx')
    expect(view.state.selection.main.head).toBe(5)
  }
})

it.each([0, 1])('keeps hunk %i dismissed when a later accept is undone and redone', (dismissedIndex) => {
  const scenario = scenarios[0]
  const view = {
    state: EditorState.create({ doc: scenario.code, extensions: [history(), ghostDiffExtension] }),
    dispatch(spec: TransactionSpec | Transaction) {
      view.state = (spec instanceof Transaction ? spec : view.state.update(spec)).state
    },
    focus() {},
  }
  const editor = view as unknown as EditorView
  const suggestions = () => visiblePredictions(view.state, predict(view.state.field(predictionBaseline), view.state.doc.toString()).hunks)
  view.dispatch({ changes: simulateFirstEdit(scenario), userEvent: 'input' })
  const hunks = suggestions()
  const originalLines = [12, 19, 24, 32]
  const withoutDismissed = originalLines.filter((_, index) => index !== dismissedIndex)
  expect(hunks.map(({ line }) => line)).toEqual(originalLines)
  view.dispatch({ effects: setGhosts.of({ hunks, active: dismissedIndex }) })
  expect(dismiss(editor)).toBe(true)

  // Accept a hunk before or after the dismissal to exercise offset mapping in both directions.
  if (dismissedIndex > 0) expect(tabAction(editor, 0)).toBe(true)
  expect(tabAction(editor)).toBe(true)
  const accepted = suggestions()
  expect(accepted).toHaveLength(2)
  expect(undo(editor)).toBe(true)
  expect(suggestions().map(({ line }) => line)).toEqual(withoutDismissed)
  expect(redo(editor)).toBe(true)
  expect(suggestions()).toEqual(accepted)

  expect(undo(editor)).toBe(true)
  expect(undo(editor)).toBe(true)
  expect(view.state.doc.toString()).toBe(scenario.code)
  expect(suggestions()).toEqual([])
  expect(redo(editor)).toBe(true)
  expect(suggestions().map(({ line }) => line)).toEqual(originalLines)
})

it('keeps an adjacent insertion dismissed after undo restores deleted text before it', () => {
  const view = {
    state: EditorState.create({ doc: 'abc', extensions: [history(), ghostDiffExtension] }),
    dispatch(spec: TransactionSpec | Transaction) {
      view.state = (spec instanceof Transaction ? spec : view.state.update(spec)).state
    },
    focus() {},
  }
  const editor = view as unknown as EditorView
  const defaults = { line: 1, rule: 'model', confidence: 1 } as const
  const deletion = { ...defaults, id: 'delete', from: 1, to: 2, insert: '', remove: 'b', reason: 'Delete b' }
  const insertion = { ...defaults, id: 'insert', from: 2, to: 2, insert: 'x', remove: '', reason: 'Insert x' }
  view.dispatch({ effects: setGhosts.of({ hunks: [deletion, insertion], active: 1 }) })
  expect(dismiss(editor)).toBe(true)
  expect(tabAction(editor)).toBe(true)
  expect(view.state.doc.toString()).toBe('ac')
  expect(visiblePredictions(view.state, [{ ...insertion, from: 1, to: 1 }])).toEqual([])

  expect(undo(editor)).toBe(true)
  expect(view.state.doc.toString()).toBe('abc')
  expect(visiblePredictions(view.state, [deletion, insertion])).toEqual([deletion])
  expect(redo(editor)).toBe(true)
  expect(visiblePredictions(view.state, [{ ...insertion, from: 1, to: 1 }])).toEqual([])
})

it('keeps refactoring predictions when pasting a single field name', () => {
  const original = 'interface Config { timeoutMs: number }\nconst config: Config = { timeoutMs: 500 };\nconfig.timeoutMs;'
  const from = original.indexOf('timeoutMs')
  const state = EditorState.create({ doc: original, extensions: ghostDiffExtension }).update({
    changes: { from, to: from + 'timeoutMs'.length, insert: 'requestTimeoutMs' },
    userEvent: 'input.paste',
  }).state
  expect(state.field(predictionBaseline)).toBe(original)
  expect(predict(original, state.doc.toString()).hunks.map(({ insert }) => insert)).toEqual(['requestTimeoutMs', 'requestTimeoutMs'])
})

it('seeds the baseline from a substantial multiline paste without a selection', () => {
  const original = '// Custom code\n'
  const custom = 'interface Account {\n  name: string;\n}\nconst account: Account = { name: "Lee" };'
  const state = EditorState.create({ doc: original, extensions: ghostDiffExtension }).update({
    changes: { from: original.length, insert: custom },
    userEvent: 'input.paste',
  }).state
  expect(state.field(predictionBaseline)).toBe(original + custom)
})

it.each(['input.paste', 'input'])('seeds an undoable baseline on a custom document replacement (%s)', (userEvent) => {
  const original = 'function demo() {}\ndemo();'
  const custom = 'function custom() {}\ncustom();'
  const view = {
    state: EditorState.create({ doc: original, extensions: [history(), ghostDiffExtension] }),
    dispatch(spec: TransactionSpec | Transaction) {
      view.state = (spec instanceof Transaction ? spec : view.state.update(spec)).state
    },
  }
  const editor = view as unknown as EditorView
  view.dispatch({ changes: { from: 0, to: original.length, insert: custom }, userEvent })
  expect(view.state.field(predictionBaseline)).toBe(custom)
  expect(view.state.field(ghostState).hunks).toEqual([])
  expect(undo(editor)).toBe(true)
  expect(view.state.field(predictionBaseline)).toBe(original)
  expect(redo(editor)).toBe(true)
  expect(view.state.field(predictionBaseline)).toBe(custom)
  view.dispatch({ changes: { from: 9, to: 15, insert: 'renamed' }, userEvent: 'input' })
  expect(view.state.field(predictionBaseline)).toBe(custom)
  expect(predict(view.state.field(predictionBaseline), view.state.doc.toString()).hunks.map(({ insert }) => insert)).toEqual(['renamed'])
})

it('keeps Tab and Shift+Tab in the editor even when Escape repeats after dismissing the last hunk', () => {
  const original = 'function first() {}\nfirst();'
  const code = original.replace('function first', 'function second')
  const hunks = predict(original, code).hunks
  expect(hunks).toHaveLength(1)
  let state = EditorState.create({ doc: code, extensions: ghostDiffExtension })
  state = state.update({ effects: setGhosts.of({ hunks, active: 0 }), selection: { anchor: hunks[0].from } }).state
  const view = {
    get state() { return state },
    dispatch(spec: TransactionSpec | Transaction) {
      state = (spec instanceof Transaction ? spec : state.update(spec)).state
    },
    focus() {},
    setTabFocusMode: vi.fn(),
  }
  const press = (key: string) => state.facet(keymap).flat().find((binding) => binding.key === key)?.run?.(view as unknown as EditorView)
  expect(press('Escape')).toBe(true)
  expect(state.field(ghostState).hunks).toEqual([])
  expect(press('Escape')).toBe(true)
  expect(view.setTabFocusMode).not.toHaveBeenCalled()
  expect(press('Tab')).toBe(true)
  expect(state.doc.line(2).text).toBe('  first();')
  expect(press('Shift-Tab')).toBe(true)
  expect(state.doc.toString()).toBe(code)
})

it('advances the baseline on the final acceptance, restores it on undo, and predicts a second rename', () => {
  const original = 'function first() {}\nfirst();\nfirst();'
  const view = {
    state: EditorState.create({ doc: original, extensions: [history(), ghostDiffExtension] }),
    dispatch(spec: TransactionSpec | Transaction) {
      view.state = (spec instanceof Transaction ? spec : view.state.update(spec)).state
    },
    focus() {},
  }
  const editor = view as unknown as EditorView
  const rename = (from: string, to: string) => {
    const position = view.state.doc.toString().indexOf(from)
    view.dispatch({ changes: { from: position, to: position + from.length, insert: to }, userEvent: 'input' })
  }
  const suggestions = () => predict(view.state.field(predictionBaseline), view.state.doc.toString()).hunks
  rename('first', 'second')
  const hunks = suggestions()
  expect(hunks).toHaveLength(2)
  view.dispatch({ effects: setGhosts.of({ hunks, active: 0 }), selection: { anchor: hunks[0].from } })
  expect(tabAction(editor)).toBe(true)
  expect(view.state.field(ghostState).hunks).toHaveLength(1)
  expect(view.state.field(predictionBaseline)).toBe(original)
  expect(tabAction(editor)).toBe(true)
  const rebased = 'function second() {}\nsecond();\nsecond();'
  expect(view.state.field(predictionBaseline)).toBe(rebased)
  expect(suggestions()).toEqual([])

  expect(undo(view)).toBe(true)
  expect(view.state.field(acceptedCount)).toBe(1)
  expect(view.state.field(predictionBaseline)).toBe(original)
  expect(suggestions().map(({ remove, insert }) => [remove, insert])).toEqual([['first', 'second']])
  expect(redo(view)).toBe(true)
  expect(view.state.field(predictionBaseline)).toBe(rebased)

  rename('second', 'third')
  expect(suggestions().map(({ remove, insert }) => [remove, insert])).toEqual([['second', 'third'], ['second', 'third']])
})
