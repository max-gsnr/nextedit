import { expect, it, vi } from 'vitest'
import { scenarios } from '../scenarios'
import { predict } from './predictor'
import { PredictionRequests } from './predictionRequests'

it('refreshes the same file on engine changes, aborts stale requests, and replaces model results with AST', async () => {
  const { code: anchor, simulatedEdit: edit } = scenarios[1]
  const code = anchor.replace(edit.remove, edit.insert)
  const context = { anchor, code, history: [] }
  const fallback = predict(anchor, code)
  const model = { baseUrl: 'https://example.com/v1', model: 'model', apiKey: '' }
  const responses: ((response: Response) => void)[] = []
  const fakeFetch = vi.fn((_url: URL, options?: RequestInit) => {
    expect(options?.signal?.aborted).toBe(false)
    return new Promise<Response>((resolve) => responses.push(resolve))
  })
  vi.stubGlobal('fetch', fakeFetch)
  const requests = new PredictionRequests()
  const render = vi.fn()
  const status = vi.fn()
  const modelResponse = () => Response.json({ choices: [{ message: { content: JSON.stringify({
    hunks: [{ from: code.length, to: code.length, insert: '// Follow-up', remove: '', reason: 'Model suggestion' }],
  }) } }] })

  try {
    const first = requests.refresh(context, fallback, model, render, status)
    expect(render).toHaveBeenLastCalledWith(fallback, 'LLM pending · AST preview')
    await requests.refresh(context, fallback, undefined, render, status)
    expect(fakeFetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(render).toHaveBeenLastCalledWith(fallback, 'Deterministic AST')
    responses[0](modelResponse())
    await first
    expect(render).toHaveBeenCalledTimes(2)

    const second = requests.refresh(context, fallback, model, render, status)
    responses[1](modelResponse())
    await second
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({
      hunks: [expect.objectContaining({ rule: 'model' })],
    }), 'LLM response')
    await requests.refresh(context, fallback, undefined, render, status)
    expect(render).toHaveBeenLastCalledWith(fallback, 'Deterministic AST')
    expect(status).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('replaces the AST preview with zero hunks on a successful empty model response', async () => {
  const { code: anchor, simulatedEdit: edit } = scenarios[1]
  const code = anchor.replace(edit.remove, edit.insert)
  const fallback = predict(anchor, code)
  expect(fallback.hunks).toHaveLength(3)
  const model = { baseUrl: 'https://example.com/v1', model: 'model', apiKey: '' }
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{"hunks":[]}' } }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'not JSON' } }] })))
  const requests = new PredictionRequests()
  const render = vi.fn()
  const status = vi.fn()
  try {
    await requests.refresh({ anchor, code, history: [] }, fallback, model, render, status)
    expect(render).toHaveBeenNthCalledWith(1, fallback, 'LLM pending · AST preview')
    expect(render).toHaveBeenNthCalledWith(2, expect.objectContaining({ hunks: [] }), 'LLM response')
    expect(status).not.toHaveBeenCalled()

    await requests.refresh({ anchor, code, history: [] }, fallback, model, render, status)
    expect(render).toHaveBeenLastCalledWith(fallback, 'LLM pending · AST preview')
    expect(status).toHaveBeenLastCalledWith('AST fallback')
  } finally {
    vi.unstubAllGlobals()
  }
})
