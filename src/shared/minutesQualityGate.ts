import {
  MINUTES_CLOUD_BASELINE_MODEL,
  MINUTES_CLOUD_EVALUATION_ORDER,
  MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN
} from './minutesModelPolicy'

export type MinutesEvalFactKind = 'issue' | 'point' | 'decision' | 'action' | 'question'

export const REQUIRED_MINUTES_EVAL_SCENARIOS = [
  'long', 'dense', 'multilingual', 'middle', 'reversal', 'question-resolution'
] as const

export type MinutesEvalScenario = typeof REQUIRED_MINUTES_EVAL_SCENARIOS[number]

export interface MinutesEvalFactRef {
  kind: MinutesEvalFactKind
  evidenceSegmentId: string
  critical?: boolean
  evidenceValid?: boolean
}

export interface MinutesEvalCaseResult {
  id: string
  scenarios: readonly MinutesEvalScenario[]
  orderedSegmentIds: readonly string[]
  expected: readonly MinutesEvalFactRef[]
  observed: readonly MinutesEvalFactRef[]
  latencyMs: number
}

export interface MinutesHumanReview {
  /** 候補model名と価格を隠した状態で採点したか。 */
  blinded: boolean
  reviewerCount: number
  /** OpenAI summarization evalと同じ4軸。各1〜5。 */
  relevance: number
  coherence: number
  consistency: number
  fluency: number
}

export interface MinutesModelEvalResult {
  model: string
  /** Same representative workload, actual supplier cost in sen. */
  costSen: number
  cases: readonly MinutesEvalCaseResult[]
  humanReview: MinutesHumanReview
}

export interface MinutesQualityScore {
  passed: boolean
  failures: string[]
  coverage: number
  middleCoverage: number
  criticalCoverage: number
  decisionActionFalsePositives: number
  factFalsePositives: number
  invalidEvidenceFacts: number
  p95LatencyMs: number
  humanReviewMinimum: number
}

function refKey(value: MinutesEvalFactRef): string {
  return `${value.kind}\u0000${value.evidenceSegmentId}`
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 1 : numerator / denominator
}

function percentile95(values: readonly number[]): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY
  const ordered = [...values].sort((a, b) => a - b)
  return ordered[Math.max(0, Math.ceil(ordered.length * 0.95) - 1)]
}

/**
 * Release gate, not a runtime heuristic. The same blinded workload must be run
 * against every candidate so model price cannot substitute for measured quality.
 */
export function scoreMinutesModel(result: MinutesModelEvalResult): MinutesQualityScore {
  const scenarios = new Set(result.cases.flatMap((item) => item.scenarios))
  const missingScenarios = REQUIRED_MINUTES_EVAL_SCENARIOS.filter((item) => !scenarios.has(item))
  const expected = result.cases.flatMap((item) => item.expected)
  const observed = result.cases.flatMap((item) => item.observed)
  const expectedKeys = new Set(expected.map(refKey))
  const observedKeys = new Set(observed.map(refKey))
  const recalled = expected.filter((item) => observedKeys.has(refKey(item))).length
  const critical = expected.filter((item) => item.critical === true)
  const recalledCritical = critical.filter((item) => observedKeys.has(refKey(item))).length

  const middleExpected = result.cases.flatMap((item) => {
    const firstMiddle = Math.floor(item.orderedSegmentIds.length / 3)
    const afterMiddle = Math.ceil(item.orderedSegmentIds.length * 2 / 3)
    const middleIds = new Set(item.orderedSegmentIds.slice(firstMiddle, afterMiddle))
    return item.expected.filter((fact) => middleIds.has(fact.evidenceSegmentId))
  })
  const recalledMiddle = middleExpected.filter((item) => observedKeys.has(refKey(item))).length
  const decisionActionFalsePositives = observed.filter((item) =>
    (item.kind === 'decision' || item.kind === 'action') && !expectedKeys.has(refKey(item))
  ).length
  const factFalsePositives = observed.filter((item) => !expectedKeys.has(refKey(item))).length
  const invalidEvidenceFacts = observed.filter((item) => item.evidenceValid !== true).length
  const coverage = ratio(recalled, expected.length)
  const middleCoverage = ratio(recalledMiddle, middleExpected.length)
  const criticalCoverage = ratio(recalledCritical, critical.length)
  const p95LatencyMs = percentile95(result.cases.map((item) => item.latencyMs))
  const humanReview = result.humanReview
  const humanScores = humanReview ? [
    humanReview.relevance,
    humanReview.coherence,
    humanReview.consistency,
    humanReview.fluency
  ] : []
  const humanReviewMinimum = humanScores.length > 0 ? Math.min(...humanScores) : 0
  const failures = [
    ...(missingScenarios.length > 0 ? [`missing scenarios: ${missingScenarios.join(',')}`] : []),
    ...(coverage < 0.95 ? [`coverage ${coverage.toFixed(3)} < 0.950`] : []),
    ...(middleCoverage < 0.95 ? [`middle coverage ${middleCoverage.toFixed(3)} < 0.950`] : []),
    ...(criticalCoverage < 1 ? [`critical coverage ${criticalCoverage.toFixed(3)} < 1.000`] : []),
    ...(decisionActionFalsePositives > 0 ? [`decision/action false positives ${decisionActionFalsePositives}`] : []),
    ...(factFalsePositives > 0 ? [`fact false positives ${factFalsePositives}`] : []),
    ...(invalidEvidenceFacts > 0 ? [`invalid evidence facts ${invalidEvidenceFacts}`] : []),
    ...(!Number.isFinite(result.costSen) || result.costSen < 0 ? ['supplier cost is invalid'] : []),
    ...(p95LatencyMs > 120_000 ? [`p95 latency ${p95LatencyMs}ms > 120000ms`] : []),
    ...(!humanReview ? ['human review is missing'] : []),
    ...(humanReview && !humanReview.blinded ? ['human review is not blinded'] : []),
    ...(humanReview && humanReview.reviewerCount < 2
      ? [`human reviewer count ${humanReview.reviewerCount} < 2`]
      : []),
    ...(humanScores.some((score) => !Number.isFinite(score) || score < 1 || score > 5)
      ? ['human review score is outside 1..5']
      : []),
    ...(humanReviewMinimum < 4 ? [`human review minimum ${humanReviewMinimum.toFixed(1)} < 4.0`] : [])
  ]
  return {
    passed: failures.length === 0,
    failures,
    coverage,
    middleCoverage,
    criticalCoverage,
    decisionActionFalsePositives,
    factFalsePositives,
    invalidEvidenceFacts,
    p95LatencyMs,
    humanReviewMinimum
  }
}

export function selectLowestCostPassingMinutesModel(
  results: readonly MinutesModelEvalResult[]
): { model: string; score: MinutesQualityScore } | null {
  const scored = results
    .map((result) => ({ result, score: scoreMinutesModel(result) }))
  const normalModels = new Set<string>(MINUTES_CLOUD_EVALUATION_ORDER)
  const normalSelection = scored
    .filter((item) => normalModels.has(item.result.model) && item.score.passed)
    .sort((left, right) => left.result.costSen - right.result.costSen
      || left.result.model.localeCompare(right.result.model))
    .map(({ result, score }) => ({ model: result.model, score }))[0] ?? null
  if (normalSelection) return normalSelection

  // Sol等の昇格候補は「Terraを同じworkloadで測り、実際に不合格だった」場合だけ検討する。
  const baseline = scored.find((item) => item.result.model === MINUTES_CLOUD_BASELINE_MODEL)
  if (!baseline || baseline.score.passed) return null
  const elevatedModels = new Set<string>(MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN)
  return scored
    .filter((item) => elevatedModels.has(item.result.model) && item.score.passed)
    .sort((left, right) => left.result.costSen - right.result.costSen
      || left.result.model.localeCompare(right.result.model))
    .map(({ result, score }) => ({ model: result.model, score }))[0] ?? null
}
