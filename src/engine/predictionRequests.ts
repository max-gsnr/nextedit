import { OpenAICompatibleProvider, type ModelSettings, type PredictionContext } from './llmBackend'
import type { Prediction } from './predictor'

export class PredictionRequests {
  private pending?: AbortController

  cancel() {
    this.pending?.abort()
    this.pending = undefined
  }

  async refresh(
    context: PredictionContext,
    fallback: Prediction,
    model: ModelSettings | undefined,
    render: (prediction: Prediction, status: string) => void,
    setStatus: (status: string) => void,
  ) {
    this.cancel()
    if (fallback.syntaxIssues || !model?.baseUrl || !model.model || context.code === context.anchor) {
      render(fallback, fallback.syntaxIssues ? 'Waiting for valid syntax' : 'Deterministic AST')
      return
    }
    const controller = new AbortController()
    this.pending = controller
    render(fallback, 'LLM pending · AST preview')
    const prediction = await new OpenAICompatibleProvider(model).predict(context, controller.signal, fallback)
    if (controller.signal.aborted) return
    this.pending = undefined
    if (prediction.source === 'model') render(prediction, 'LLM response')
    else setStatus('AST fallback')
  }
}
