import { describe, expect, it } from 'vitest'
import {
  scoreMinutesModel,
  selectLowestCostPassingMinutesModel,
  type MinutesEvalCaseResult,
  type MinutesModelEvalResult
} from '../src/shared/minutesQualityGate'

const caseResult = (overrides: Partial<MinutesEvalCaseResult> = {}): MinutesEvalCaseResult => ({
  id: 'representative-combined',
  scenarios: ['long', 'dense', 'multilingual', 'middle', 'reversal', 'question-resolution'],
  orderedSegmentIds: ['start', 'middle', 'end'],
  expected: [
    { kind: 'point', evidenceSegmentId: 'start' },
    { kind: 'decision', evidenceSegmentId: 'middle', critical: true },
    { kind: 'action', evidenceSegmentId: 'end', critical: true }
  ],
  observed: [
    { kind: 'point', evidenceSegmentId: 'start', evidenceValid: true },
    { kind: 'decision', evidenceSegmentId: 'middle', critical: true, evidenceValid: true },
    { kind: 'action', evidenceSegmentId: 'end', critical: true, evidenceValid: true }
  ],
  latencyMs: 20_000,
  ...overrides
})

const modelResult = (
  model: string,
  costSen: number,
  cases: readonly MinutesEvalCaseResult[] = [caseResult()],
  humanReview: MinutesModelEvalResult['humanReview'] = {
    blinded: true,
    reviewerCount: 2,
    relevance: 4,
    coherence: 4,
    consistency: 5,
    fluency: 4
  }
): MinutesModelEvalResult => ({ model, costSen, cases, humanReview })

describe('S60 cloud minutes model qualification gate', () => {
  it('requires coverage, middle retention, critical recall, evidence and zero false decisions/actions', () => {
    const bad = modelResult('cheap', 1, [caseResult({
      observed: [
        { kind: 'point', evidenceSegmentId: 'start', evidenceValid: true },
        { kind: 'decision', evidenceSegmentId: 'invented', evidenceValid: false }
      ]
    })])
    expect(scoreMinutesModel(bad)).toEqual(expect.objectContaining({
      passed: false,
      decisionActionFalsePositives: 1,
      factFalsePositives: 1,
      invalidEvidenceFacts: 1
    }))
  })

  it('selects the cheapest passing result, never the most expensive by default', () => {
    const lunaFail = modelResult('gpt-5.6-luna', 10, [caseResult({
      observed: [{ kind: 'point', evidenceSegmentId: 'start', evidenceValid: true }]
    })])
    const terraPass = modelResult('gpt-5.6-terra', 50)
    const solPass = modelResult('gpt-5.6-sol', 100)
    expect(selectLowestCostPassingMinutesModel([solPass, lunaFail, terraPass])?.model)
      .toBe('gpt-5.6-terra')
  })

  it('requires a blinded two-reviewer human rubric and all four axes at 4/5以上', () => {
    const unreviewed = modelResult('unreviewed', 1, [caseResult()], {
      blinded: false,
      reviewerCount: 1,
      relevance: 5,
      coherence: 5,
      consistency: 3,
      fluency: 5
    })
    expect(scoreMinutesModel(unreviewed)).toEqual(expect.objectContaining({
      passed: false,
      humanReviewMinimum: 3
    }))
    expect(scoreMinutesModel(unreviewed).failures).toEqual(expect.arrayContaining([
      'human review is not blinded',
      'human reviewer count 1 < 2',
      'human review minimum 3.0 < 4.0'
    ]))
  })

  it('promotes Luna when it passes the same gate', () => {
    expect(selectLowestCostPassingMinutesModel([
      modelResult('gpt-5.6-terra', 50), modelResult('gpt-5.6-luna', 10)
    ])?.model).toBe('gpt-5.6-luna')
  })

  it('Terra合格時は価格にかかわらずSolを通常経路へ入れない', () => {
    expect(selectLowestCostPassingMinutesModel([
      modelResult('gpt-5.6-sol', 1), modelResult('gpt-5.6-terra', 50)
    ])?.model).toBe('gpt-5.6-terra')
  })

  it('Luna/Terraが同じgateを落ちた比較証拠がある場合だけSolを昇格する', () => {
    const failed = (model: string, cost: number) => modelResult(model, cost, [caseResult({
      observed: [{ kind: 'point', evidenceSegmentId: 'start', evidenceValid: true }]
    })])
    expect(selectLowestCostPassingMinutesModel([
      modelResult('gpt-5.6-sol', 100), failed('gpt-5.6-luna', 10), failed('gpt-5.6-terra', 50)
    ])?.model).toBe('gpt-5.6-sol')
    expect(selectLowestCostPassingMinutesModel([
      modelResult('gpt-5.6-sol', 100), failed('gpt-5.6-luna', 10)
    ])).toBeNull()
  })
})
