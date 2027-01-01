import { history, redo, undo } from '@codemirror/commands'
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { expect, it } from 'vitest'
import { predict } from '../engine/predictor'
import { acceptedCount, ghostDiffExtension, ghostState, predictionBaseline, setGhosts, tabAction } from './ghostDiffExtension'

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
