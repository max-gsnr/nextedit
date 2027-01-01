import { expect, it } from 'vitest'
import { loadPredictor, readyPredictor } from './predictorLoader'

it('shares the pending load and exposes the synchronous predictor once ready', async () => {
  expect(readyPredictor()).toBeUndefined()
  const pending = loadPredictor()
  expect(loadPredictor()).toBe(pending)
  const predict = await pending
  expect(readyPredictor()).toBe(predict)
  expect(predict('const x = 1', 'const x = 1').hunks).toEqual([])
})
