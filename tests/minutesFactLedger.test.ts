import { describe, expect, it } from 'vitest'
import {
  MinutesFactLedger,
  validateMinutesExtraction,
  type MinutesFact
} from '../src/main/pipeline/minutes/MinutesFactLedger'
import type { TranscriptSegment } from '../src/shared/types'

const segments: TranscriptSegment[] = [
  { id: 's1', speaker: 'S1', lang: 'ja', text: '予算案を承認します。田中さんが金曜までに見積を送ります。', isFinal: true, startMs: 0 },
  { id: 's2', speaker: 'me', lang: 'ja', text: '未解決なのは提供開始日です。', isFinal: true, startMs: 1_000 }
]

function fact(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'decision', topic: '予算', text: '予算案を承認した', speaker: '', owner: '', due: '',
    importance: 3, evidence: [{ segmentId: 's1', quote: '予算案を承認します' }], ...overrides
  }
}

describe('S60 根拠付き事実台帳', () => {
  it('実在segmentの原文引用を持つfactだけを通し、架空話者も落とす', () => {
    const result = validateMinutesExtraction({
      coveredSegmentIds: ['s1', 's2'],
      facts: [
        fact(),
        fact({ text: '架空の決定', evidence: [{ segmentId: 'missing', quote: '架空' }] }),
        fact({ kind: 'point', text: '架空話者の主張', speaker: 'S9' }),
        fact({ kind: 'action', text: '見積を送る', owner: '田中', due: '金曜', evidence: [{ segmentId: 's1', quote: '田中さんが金曜までに見積を送ります' }] }),
        fact({ kind: 'question', topic: '日程', text: '提供開始日はいつか', evidence: [{ segmentId: 's2', quote: '未解決なのは提供開始日です' }] })
      ]
    }, segments)

    expect(result.map((entry) => entry.kind)).toEqual(['decision', 'action', 'question'])
    expect(result.some((entry) => entry.speaker === 'S9')).toBe(false)
  })

  it('coverage宣言が入力segmentと一致しなければchunk全体を失敗させる', () => {
    expect(() => validateMinutesExtraction({
      coveredSegmentIds: ['s1'], facts: [fact()]
    }, segments)).toThrow('coverage')
  })

  it('同値factは統合するが、異なる根拠付きfactは12件を超えても保持する', () => {
    const ledger = new MinutesFactLedger()
    ledger.append(validateMinutesExtraction({
      coveredSegmentIds: ['s1', 's2'],
      facts: [fact(), fact({ text: ' 予算案を承認した。 ' })]
    }, segments))
    for (let index = 0; index < 20; index++) {
      ledger.append(validateMinutesExtraction({
        coveredSegmentIds: ['s1'], facts: [fact({ text: `決定 ${index}` })]
      }, [segments[0]]))
    }

    expect(ledger.allFacts().filter((entry) => entry.text.includes('予算案')).length).toBe(1)
    expect(ledger.toMarkdown('detailed')).toContain('決定 19')
    expect(ledger.toMarkdown('detailed')).toContain('「予算案を承認します」')
    expect((ledger.toMarkdown('detailed').match(/^- /gmu) ?? []).length).toBeGreaterThan(12)
  })

  it('active registerは全件再投入せず、固定budget内でcurrent chunkに関連する旧項目を優先する', () => {
    const ledger = new MinutesFactLedger()
    const active = (id: string, text: string, sourceStartMs: number): MinutesFact => ({
      id,
      kind: 'question',
      topic: text,
      text,
      speaker: 'S1',
      owner: '',
      due: '',
      importance: 2,
      evidence: [{ segmentId: id, quote: text, speaker: 'S1', startMs: sourceStartMs }],
      sourceStartMs
    })
    ledger.append([
      active('old-budget', '予算承認の条件は何か', 0),
      active('recent-hiring', '採用候補者の面談日はいつか', 10_000)
    ])
    for (let index = 0; index < 140; index++) {
      ledger.append([active(`noise-${index}`, `採用候補項目${index}の確認`, 20_000 + index)])
    }

    const maxChars = JSON.stringify({ id: 'old-budget', kind: 'question', text: '予算承認の条件は何か' }).length + 1
    const selected = ledger.activeFactRegister({ query: '予算承認の条件を回答します', maxChars })

    expect(selected).toEqual([{ id: 'old-budget', kind: 'question', text: '予算承認の条件は何か' }])
    expect(selected.map((item) => JSON.stringify(item).length + 1).reduce((a, b) => a + b, 0))
      .toBeLessThanOrEqual(maxChars)
  })
})
