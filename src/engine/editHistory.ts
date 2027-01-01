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

  record(prevCode: string, nextCode: string, predicted = false) {
    if (prevCode === nextCode) return
    const { from, to, insert } = diffText(prevCode, nextCode)
    const preview = insert.trim().replace(/\s+/g, ' ').slice(0, 36)
    const summary = predicted ? 'Applied prediction'
      : preview ? `${to > from ? 'Replace with' : 'Insert'} ${preview}`
        : to > from ? `Delete ${to - from} characters` : 'Edit whitespace'
    this.entries = [...this.entries.slice(-9), {
      id: this.nextId++, timestamp: Date.now(), prevCode, nextCode,
      changedFrom: from, changedTo: to, summary,
    }]
  }

  recent(): readonly Edit[] {
    return this.entries
  }

  clear() {
    this.entries = []
  }
}
