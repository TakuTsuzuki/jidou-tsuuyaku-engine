import { readFileSync } from 'node:fs'
import {
  scoreMinutesModel,
  selectLowestCostPassingMinutesModel,
  type MinutesModelEvalResult
} from '../src/shared/minutesQualityGate'

const paths = process.argv.slice(2)
if (paths.length === 0) {
  console.error('usage: npm run eval:minutes-models -- <model-result.json> [...]')
  process.exit(2)
}

const results = paths.map((path) =>
  JSON.parse(readFileSync(path, 'utf8')) as MinutesModelEvalResult
)
const scored = results.map((result) => ({
  model: result.model,
  costSen: result.costSen,
  score: scoreMinutesModel(result)
}))
const selected = selectLowestCostPassingMinutesModel(results)
console.log(JSON.stringify({ selectedModel: selected?.model ?? null, results: scored }, null, 2))
if (!selected) process.exitCode = 1
