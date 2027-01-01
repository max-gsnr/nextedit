import type { Edit } from './editHistory'
import type { PredictedHunk, Prediction } from './predictor'
import { loadPredictor, readyPredictor } from './predictorLoader'

export interface PredictionContext {
  anchor: string
  code: string
  history: readonly Edit[]
}

export interface PredictionProvider {
  predict(context: PredictionContext, signal?: AbortSignal): Prediction | Promise<Prediction>
}

export interface ModelSettings {
  baseUrl: string
  model: string
  apiKey: string
}

export function modelEndpoint(baseUrl: string) {
  const url = new URL(baseUrl)
  if (url.username || url.password || url.search || url.hash ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use an HTTPS endpoint or an HTTP localhost endpoint.')
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
  return url
}

function splitsSurrogatePair(code: string, offset: number) {
  return /[\uD800-\uDBFF]/.test(code[offset - 1] ?? '') && /[\uDC00-\uDFFF]/.test(code[offset] ?? '')
}

export function parseModelHunks(content: string, code: string): PredictedHunk[] {
  const result: unknown = JSON.parse(content)
  if (!result || typeof result !== 'object' || !('hunks' in result) || !Array.isArray(result.hunks) || result.hunks.length > 12) {
    throw new Error('Expected at most 12 hunks.')
  }
  const hunks: PredictedHunk[] = result.hunks.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('Invalid hunk.')
    const { from, to, insert, remove, reason } = value as Record<string, unknown>
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isInteger(from) || !Number.isInteger(to)
      || from < 0 || from > to || to > code.length || typeof insert !== 'string' || insert.length > 5000
      || typeof reason !== 'string' || typeof remove !== 'string' || code.slice(from, to) !== remove || remove === insert
      || splitsSurrogatePair(code, from) || splitsSurrogatePair(code, to) || /[\uD800-\uDFFF]/u.test(insert)) {
      throw new Error('Invalid or stale hunk.')
    }
    return {
      id: `model:${from}:${to}`, line: code.slice(0, from).split('\n').length,
      from, to, insert, remove, reason: reason.slice(0, 160) || 'Follow-up edit', rule: 'model', confidence: 0.5,
    }
  })
  hunks.sort((a, b) => a.from - b.from)
  if (hunks.some((hunk, i) => i > 0 && (hunk.from < hunks[i - 1].to || hunk.from === hunks[i - 1].from))) {
    throw new Error('Overlapping hunks.')
  }
  return hunks
}

export class OpenAICompatibleProvider implements PredictionProvider {
  constructor(private settings: ModelSettings) {}

  async predict(context: PredictionContext, signal?: AbortSignal, preview?: Prediction): Promise<Prediction & { source: 'ast' | 'model' }> {
    const start = performance.now()
    const ast = preview ?? (readyPredictor() ?? await loadPredictor())(context.anchor, context.code)
    const fallback = { ...ast, source: 'ast' as const }
    if (!this.settings.baseUrl || !this.settings.model || context.code === context.anchor || fallback.syntaxIssues) return fallback
    try {
      const res = await fetch(modelEndpoint(this.settings.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.settings.apiKey ? { Authorization: `Bearer ${this.settings.apiKey}` } : {}),
        },
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
        body: JSON.stringify({
          model: this.settings.model,
          temperature: 0,
          messages: [
            { role: 'system', content: 'Suggest small follow-up TypeScript edits implied by the author’s recent edits. Do not undo the author’s edit. Respond only with JSON {"hunks":[{"from":0,"to":0,"insert":"...","remove":"","reason":"..."}]}. Use zero-based UTF-16 offsets into code and include exact removed text. Return an empty array if no follow-up is needed.' },
            { role: 'user', content: JSON.stringify({ anchor: context.anchor, code: context.code, recent: context.history.slice(-4).map(({ summary, changedFrom, changedTo }) => ({ summary, changedFrom, changedTo })), syntaxIssues: fallback.syntaxIssues }) },
          ],
        }),
      })
      if (!res.ok) return fallback
      const data = await res.json()
      const content = data.choices?.[0]?.message?.content
      if (typeof content !== 'string') return fallback
      const hunks = parseModelHunks(content, context.code)
      const totalMs = performance.now() - start + (preview?.totalMs ?? 0)
      return { ...fallback, source: 'model' as const, hunks, predictMs: totalMs - fallback.parseMs, totalMs }
    } catch {
      return fallback
    }
  }
}
