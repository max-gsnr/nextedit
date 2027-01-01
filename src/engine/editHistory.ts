export interface Edit {
  id: number
  timestamp: number
  prevCode: string
  nextCode: string
  changedFrom: number
  changedTo: number
  summary: string
}

export function diffText(previous: string, next: string) {
  let from = 0
  while (from < previous.length && from < next.length && previous[from] === next[from]) from++
  let to = previous.length
  let end = next.length
  while (to > from && end > from && previous[to - 1] === next[end - 1]) {
    to--
    end--
  }
  return { from, to, insert: next.slice(from, end) }
}

export class EditHistory {
  private entries: Edit[] = []
  private nextId = 1
  private sequence?: { kind: 'insert' | 'delete'; position: number }

  record(prevCode: string, nextCode: string, predicted = false, action?: 'undo' | 'redo') {
    if (prevCode === nextCode) return
    const timestamp = Date.now()
    const step = diffText(prevCode, nextCode)
    const stepRemoved = prevCode.slice(step.from, step.to)
    const canGroup = !predicted && !action && !/[\r\n]/.test(step.insert + stepRemoved)
    const typing = canGroup && [...step.insert].length === 1
    const deleting = canGroup && !step.insert && [...stepRemoved].length === 1
    const latest = this.entries.at(-1)
    const previous = this.sequence
    const adjacent = (typing && previous?.kind === 'insert' && step.from === previous.position)
      || (deleting && previous?.kind === 'delete' && (step.to === previous.position || step.from === previous.position))
    const merge = adjacent && latest && latest.nextCode === prevCode && timestamp - latest.timestamp <= 600
    this.sequence = typing ? { kind: 'insert', position: step.from + step.insert.length }
      : deleting ? { kind: 'delete', position: step.from } : undefined
    if (merge) prevCode = latest.prevCode
    const { from, to, insert } = diffText(prevCode, nextCode)
    const preview = insert.trim().replace(/\s+/g, ' ').slice(0, 36)
    const removed = prevCode.slice(from, to)
    const left = /[\w$]+$/.exec(prevCode.slice(0, from))?.[0] ?? ''
    const right = /^[\w$]+/.exec(prevCode.slice(to))?.[0] ?? ''
    const oldName = left + removed + right
    const newName = left + insert + right
    const identifier = /^[$A-Z_a-z][$\w]*$/
    const rename = insert && (left || right || removed) && identifier.test(oldName) && identifier.test(newName)
    const summary = action ? (action === 'undo' ? 'Undid edit' : 'Redid edit')
      : predicted ? 'Applied prediction'
      : rename ? `Renamed ${oldName} → ${newName}`
      : preview ? `${to > from ? 'Replace with' : 'Insert'} ${preview}`
        : to > from ? `Delete ${removed.trim().replace(/\s+/g, ' ').slice(0, 36) || `${to - from} characters`}` : 'Edit whitespace'
    this.entries = [...(merge ? this.entries.slice(0, -1) : this.entries.slice(-9)), {
      id: merge ? latest.id : this.nextId++, timestamp, prevCode, nextCode,
      changedFrom: from, changedTo: to, summary,
    }]
  }

  recent(): readonly Edit[] {
    return this.entries
  }

  clear() {
    this.entries = []
    this.sequence = undefined
  }
}
