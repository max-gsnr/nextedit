import type { predict } from './predictor'

let predictor: typeof predict | undefined
let pending: Promise<typeof predict> | undefined

export function readyPredictor() {
  return predictor
}

export function loadPredictor() {
  return pending ??= import('./predictor').then(({ predict }) => {
    predictor = predict
    return predict
  }, (error: unknown) => {
    pending = undefined
    throw error
  })
}
