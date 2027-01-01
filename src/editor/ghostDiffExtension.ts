import { Annotation, EditorSelection, EditorState, Prec, RangeSet, StateEffect, StateField, Transaction, type Range } from '@codemirror/state'
import { Decoration, EditorView, gutter, GutterMarker, keymap, WidgetType, type DecorationSet } from '@codemirror/view'
import { indentLess, indentMore, invertedEffects, isolateHistory, redo, simplifySelection } from '@codemirror/commands'
import type { PredictedHunk } from '../engine/predictor'
import { readyPredictor } from '../engine/predictorLoader'

export interface GhostState {
  hunks: PredictedHunk[]
  active: number
}

export const setGhosts = StateEffect.define<GhostState>()
export const appliedPrediction = Annotation.define<{ last: boolean }>()
export const dismissedPrediction = Annotation.define<PredictedHunk>()
export const clearDismissals = StateEffect.define<null>()
const changeAccepted = StateEffect.define<number>()
const redoPredictionCaret = StateEffect.define<number>({
  map: (position, changes) => changes.empty ? position : undefined,
})
const preserveDismissals = StateEffect.define<null>()
const setPredictionBaseline = StateEffect.define<string>()
export const reseededPrediction = Annotation.define<boolean>()

export const predictionBaseline = StateField.define<string>({
  create: (state) => state.doc.toString(),
  update: (baseline, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setPredictionBaseline)) return effect.value
    return baseline
  },
})

export const acceptedCount = StateField.define<number>({
  create: () => 0,
  update: (count, transaction) => transaction.effects.reduce(
    (next, effect) => effect.is(changeAccepted) ? next + effect.value : next, count),
})

export const isIndentation = (tr: Transaction) => tr.isUserEvent('input.indent') || tr.isUserEvent('delete.dedent')

export const dismissedHunks = StateField.define<readonly PredictedHunk[]>({
  create: () => [],
  update(hunks, tr) {
    if (tr.effects.some((effect) => effect.is(clearDismissals))) return []
    const dismissed = tr.annotation(dismissedPrediction)
    if (dismissed) return [...hunks, dismissed]
    if (!tr.docChanged || !hunks.length) return hunks
    if (!tr.effects.some((effect) => effect.is(changeAccepted) || effect.is(preserveDismissals))) return []
    return hunks.map((hunk) => ({
      ...hunk, from: tr.changes.mapPos(hunk.from, 1), to: tr.changes.mapPos(hunk.to, hunk.from === hunk.to ? 1 : -1),
    }))
  },
})

export function visiblePredictions(state: EditorState, hunks: PredictedHunk[]) {
  const dismissed = state.field(dismissedHunks)
  return hunks.filter((hunk) => !dismissed.some((item) =>
    item.from === hunk.from && item.to === hunk.to && item.insert === hunk.insert && item.remove === hunk.remove))
}

export const ghostState = StateField.define<GhostState>({
  create: () => ({ hunks: [], active: 0 }),
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setGhosts)) return effect.value
    return transaction.docChanged ? { hunks: [], active: 0 } : value
  },
})

class GhostText extends WidgetType {
  constructor(private readonly insert: string) { super() }

  eq(other: GhostText) { return this.insert === other.insert }

  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-ghost-insert'
    span.textContent = this.insert
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

class GhostBadge extends GutterMarker {
  toDOM() {
    const span = document.createElement('span')
    span.textContent = '✦'
    span.className = 'cm-ghost-badge'
    return span
  }
}

const badge = new GhostBadge()
const activeLine = Decoration.line({ class: 'cm-ghost-active-line' })
const addedLine = Decoration.line({ class: 'cm-ghost-related-line' })
const removal = Decoration.mark({ class: 'cm-ghost-remove' })

const ghostDecorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    const next = tr.state.field(ghostState)
    if (next === tr.startState.field(ghostState)) return value
    const doc = tr.state.doc
    const ranges: Range<Decoration>[] = []
    const lines = new Map<number, boolean>()
    next.hunks.forEach((hunk, index) => {
      const line = doc.lineAt(hunk.from)
      lines.set(line.from, index === next.active || (lines.get(line.from) ?? false))
      if (hunk.from !== hunk.to) ranges.push(removal.range(hunk.from, hunk.to))
      if (hunk.insert) {
        const multiline = hunk.insert.includes('\n')
        const widget = new GhostText(multiline && hunk.insert.endsWith('\n') ? hunk.insert.slice(0, -1) : hunk.insert)
        const atLineStart = hunk.from === line.from
        const block = multiline && atLineStart && hunk.from === hunk.to
        ranges.push(Decoration.widget({ widget, side: block ? -1 : 1, block }).range(hunk.to))
      }
    })
    for (const [from, active] of lines) ranges.push((active ? activeLine : addedLine).range(from))
    return Decoration.set(ranges, true)
  },
  provide: (field) => EditorView.decorations.from(field),
})

function gotoHunk(view: EditorView, state: GhostState, index: number) {
  const hunk = state.hunks[index]
  if (!hunk) return false
  view.dispatch({
    selection: { anchor: hunk.from },
    effects: [setGhosts.of({ ...state, active: index }), EditorView.scrollIntoView(hunk.from, { y: 'nearest', yMargin: 60 })],
  })
  view.focus()
  return true
}

export function tabAction(view: EditorView, index?: number) {
  const state = view.state.field(ghostState)
  const target = index ?? state.active
  const hunk = state.hunks[target]
  if (!hunk) return false
  const caret = view.state.selection.main.head
  const doc = view.state.doc
  if (target !== state.active || (doc.lineAt(caret).number !== hunk.line && (caret < hunk.from || caret > hunk.to))) {
    return gotoHunk(view, state, target)
  }
  if (doc.sliceString(hunk.from, hunk.to) !== hunk.remove) return dismiss(view)
  const changes = view.state.changes({ from: hunk.from, to: hunk.to, insert: hunk.insert })
  const nextDoc = changes.apply(doc)
  const remaining = state.hunks.filter((_, i) => i !== target)
    .filter((other) => other.from !== hunk.from && (other.to <= hunk.from || other.from >= hunk.to))
    .map((other) => {
      const from = changes.mapPos(other.from, 1)
      const to = changes.mapPos(other.to, -1)
      return { ...other, from, to, line: nextDoc.lineAt(from).number }
    })
  const next = target % Math.max(remaining.length, 1)
  const pos = remaining[next]?.from ?? changes.mapPos(hunk.to, 1)
  const effects: StateEffect<unknown>[] = [setGhosts.of({ hunks: remaining, active: next }), changeAccepted.of(1),
    redoPredictionCaret.of(pos), EditorView.scrollIntoView(pos, { y: 'nearest', yMargin: 60 })]
  if (!remaining.length) {
    const code = nextDoc.toString()
    const result = readyPredictor()?.(view.state.field(predictionBaseline), code)
    if (result && !result.syntaxIssues && !result.hunks.length) effects.push(setPredictionBaseline.of(code))
  }
  view.dispatch({
    changes,
    selection: EditorSelection.cursor(pos),
    effects,
    annotations: [appliedPrediction.of({ last: !remaining.length }), isolateHistory.of('full')],
    userEvent: 'input.complete',
  })
  view.focus()
  return true
}

export function cycle(view: EditorView) {
  const state = view.state.field(ghostState)
  return state.hunks.length > 0 && gotoHunk(view, state, (state.active + 1) % state.hunks.length)
}

export function redoWithPredictionCaret(view: EditorView) {
  return redo({
    state: view.state,
    dispatch(tr) {
      const caret = tr.effects.find((effect) => effect.is(redoPredictionCaret))?.value
      view.dispatch(tr)
      if (caret !== undefined && caret !== view.state.selection.main.head) {
        view.dispatch({ selection: EditorSelection.cursor(caret), scrollIntoView: true,
          annotations: Transaction.addToHistory.of(false) })
      }
    },
  })
}

export function dismiss(view: EditorView) {
  const state = view.state.field(ghostState)
  const hunk = state.hunks[state.active]
  if (!hunk) return false
  const hunks = state.hunks.filter((_, index) => index !== state.active)
  const active = state.active % Math.max(hunks.length, 1)
  const next = hunks[active]
  const effects = [setGhosts.of({ hunks, active })]
  view.dispatch({
    selection: next ? EditorSelection.cursor(next.from) : undefined,
    effects: next ? [...effects, EditorView.scrollIntoView(next.from, { y: 'nearest', yMargin: 60 })] : effects,
    annotations: dismissedPrediction.of(hunk),
  })
  view.focus()
  return true
}

export const ghostDiffExtension = [
  ghostState,
  ghostDecorations,
  acceptedCount,
  predictionBaseline,
  dismissedHunks,
  EditorState.transactionExtender.of((tr) => {
    if (!tr.docChanged || tr.annotation(appliedPrediction) || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return null
    if (isIndentation(tr)) {
      return tr.startState.field(dismissedHunks).length ? { effects: preserveDismissals.of(null), annotations: isolateHistory.of('full') } : null
    }
    let replaced = 0
    let pastedBlock = false
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      if (inserted.length) replaced += to - from
      if (inserted.lines > 3 && tr.isUserEvent('input.paste')) pastedBlock = true
    })
    if (!pastedBlock && replaced <= tr.startState.doc.length / 2) return null
    return {
      effects: setPredictionBaseline.of(tr.newDoc.toString()),
      annotations: [reseededPrediction.of(true), isolateHistory.of('full')],
    }
  }),
  invertedEffects.of((tr) => tr.effects.flatMap<StateEffect<unknown>>((effect) => {
    if (effect.is(changeAccepted)) return [changeAccepted.of(-effect.value)]
    if (effect.is(redoPredictionCaret)) return [effect]
    if (effect.is(preserveDismissals)) return [effect]
    if (effect.is(setPredictionBaseline)) return [setPredictionBaseline.of(tr.startState.field(predictionBaseline))]
    return []
  })),
  Prec.highest(EditorView.domEventHandlers({
    beforeinput(event, view) {
      if (event.inputType !== 'historyRedo') return false
      event.preventDefault()
      return redoWithPredictionCaret(view)
    },
  })),
  gutter({
    class: 'cm-ghost-gutter',
    markers(view) {
      const state = view.state.field(ghostState)
      const active = state.hunks[state.active]
      return active ? RangeSet.of(badge.range(view.state.doc.lineAt(active.from).from)) : RangeSet.empty
    },
    initialSpacer: () => badge,
  }),
  Prec.highest(keymap.of([
    { key: 'Mod-y', mac: 'Mod-Shift-z', run: redoWithPredictionCaret, preventDefault: true },
    { linux: 'Ctrl-Shift-z', run: redoWithPredictionCaret, preventDefault: true },
    { key: 'Tab', run: (view) => tabAction(view) || indentMore(view) },
    { key: 'Shift-Tab', run: (view) => cycle(view) || indentLess(view) },
    { key: 'Escape', run: (view) => {
      if (!dismiss(view)) simplifySelection(view)
      return true
    } },
  ])),
]
