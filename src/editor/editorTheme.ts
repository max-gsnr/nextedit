import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'

export const editorTheme = [
  EditorView.theme({
    '&': { color: '#c5c7cf', backgroundColor: '#121317' },
    '&.cm-focused': { outline: 'none' },
    '.cm-content, .cm-gutters': { fontFamily: 'var(--mono)', fontSize: '13px', lineHeight: '24px' },
    '.cm-content': { padding: '16px 0 35px', caretColor: '#eee8ff' },
    '.cm-scroller': { overflow: 'auto' },
    '.cm-line': { padding: '0 14px 0 9px' },
    '.cm-gutters': { backgroundColor: '#121317', color: '#606474', border: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 15px', minWidth: '29px' },
    '.cm-activeLineGutter': { color: '#d4c5f1', backgroundColor: '#1a1a24' },
    '.cm-activeLine': { backgroundColor: '#1a1a24' },
    '.cm-cursor': { borderLeftColor: '#d1b8ff' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#3c3156' },
    '.cm-ghost-active-line': { backgroundColor: '#242035', boxShadow: 'inset 2px 0 #ab8afc' },
    '.cm-ghost-related-line': { backgroundColor: '#191824' },
    '.cm-ghost-badge': { color: '#b99bff', padding: '0 4px', fontSize: '11px' },
    '.cm-ghost-remove': { color: '#e89ca9', backgroundColor: '#502a38', textDecoration: 'line-through' },
    '.cm-ghost-insert': { whiteSpace: 'pre', color: '#b9a1f2', fontStyle: 'italic', backgroundColor: '#28213b', borderRadius: '3px' },
    '.cm-line + .cm-ghost-insert': { display: 'block', minWidth: 'max-content' },
    '.cm-lineWrapping .cm-ghost-insert': { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: '0' },
    '.cm-ghost-gutter .cm-gutterElement': { minWidth: '15px' },
  }, { dark: true }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: [t.keyword, t.operatorKeyword, t.modifier], color: '#bc9bf6' },
    { tag: [t.typeName, t.className, t.standard(t.typeName)], color: '#e4bd87' },
    { tag: [t.string, t.special(t.string)], color: '#a4ce9d' },
    { tag: [t.number, t.bool, t.null], color: '#e6a77e' },
    { tag: [t.comment], color: '#737789', fontStyle: 'italic' },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#a6bcf1' },
    { tag: [t.propertyName], color: '#d4c8ea' },
    { tag: [t.punctuation, t.operator], color: '#8e94a9' },
  ])),
]
