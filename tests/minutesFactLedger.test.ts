import { describe, expect, it } from 'vitest'
import {
  createEmptyMinutesFactLedger,
  mergeMinutesFactLedger,
  projectLiveMinutes,
  renderMinutesFactLedgerMarkdown,
  validateMinutesFactCandidates
} from '../src/main/pipeline/minutes/MinutesFactLedger'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, speaker: string, text: string, startMs: number): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs }
}

describe('S49 根拠付き議事録台帳', () => {
  it('実在segmentの完全一致quoteだけを事実として受理し、表示文も原文から作る', () => {
    const source = [segment('s1', 'S1', '次回までに解析条件を確認します。', 0)]
    const facts = validateMinutesFactCandidates({
      facts: [
        {
          kind: 'action',
          segmentId: 's1',
          quote: '次回までに解析条件を確認します。',
          text: '田中さんが明日までに全解析を完了する。'
        },
        { kind: 'decision', segmentId: 'missing', quote: '採用を決定した。' },
        { kind: 'question', segmentId: 's1', quote: '予算は未確定ですか。' }
      ]
    }, source)

    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      kind: 'action',
      sourceSegmentId: 's1',
      text: '次回までに解析条件を確認します。'
    })
  })

  it('明示根拠のない決定・担当作業・質問は高確度sectionへ昇格させない', () => {
    const source = [
      segment('s1', 'S1', '免疫状態の解析技術をがん検体へ応用する可能性を探る。', 0)
    ]
    const facts = validateMinutesFactCandidates({
      facts: [
        { kind: 'decision', segmentId: 's1', quote: source[0].text },
        { kind: 'action', segmentId: 's1', quote: source[0].text },
        { kind: 'question', segmentId: 's1', quote: source[0].text }
      ]
    }, source)

    expect(facts).toHaveLength(1)
    expect(facts[0].kind).toBe('point')
  })

  it('根拠は原文へ固定したまま、表示には同じ確定segmentの自分言語訳を使える', () => {
    const source: TranscriptSegment[] = [{
      id: 's1',
      speaker: 'S1',
      lang: 'en',
      text: 'We will verify the assay by Friday.',
      translations: { ja: '金曜日までに解析法を確認します。' },
      isFinal: true,
      startMs: 0
    }]
    const verified = validateMinutesFactCandidates({
      facts: [{ kind: 'action', segmentId: 's1', quote: source[0].text }]
    }, source)
    const ledger = mergeMinutesFactLedger(createEmptyMinutesFactLedger(), source, verified, 'ja')

    expect(ledger.facts[0]).toMatchObject({
      text: '金曜日までに解析法を確認します。',
      sourceQuote: 'We will verify the assay by Friday.'
    })
  })

  it('抽出されなかったsegmentも原文のpointとして保持し、入力coverageを欠かさない', () => {
    const source = [
      segment('s1', 'S1', '冒頭の予算課題。', 0),
      segment('s2', 'S1', '中盤の技術課題。', 60_000)
    ]
    const verified = validateMinutesFactCandidates({
      facts: [{ kind: 'point', segmentId: 's2', quote: '中盤の技術課題。' }]
    }, source)
    const ledger = mergeMinutesFactLedger(createEmptyMinutesFactLedger(), source, verified)

    expect(ledger.coveredSegmentIds).toEqual(['s1', 's2'])
    expect(ledger.facts.map((fact) => fact.text)).toEqual([
      '冒頭の予算課題。',
      '中盤の技術課題。'
    ])
  })

  it('同一・近似事実を種類をまたいで一件へ畳み、未検証の反復状態を構築できない', () => {
    const text = '免疫状態の解析技術をがん検体へ応用する可能性を探る。'
    const source = [
      segment('s1', 'S1', text, 0),
      segment('s2', 'S1', text.replace('。', ''), 60_000),
      segment('s3', 'S1', '免疫状態の解析技術をがん検体へ応用する可能性を探る方針。', 120_000)
    ]
    const facts = validateMinutesFactCandidates({
      facts: [
        { kind: 'action', segmentId: 's1', quote: text },
        { kind: 'question', segmentId: 's1', quote: text },
        { kind: 'point', segmentId: 's2', quote: text.replace('。', '') },
        { kind: 'point', segmentId: 's3', quote: source[2].text }
      ]
    }, source)
    const ledger = mergeMinutesFactLedger(createEmptyMinutesFactLedger(), source, facts)
    const live = projectLiveMinutes(ledger, 'standard')
    const all = [
      live.currentIssue,
      ...live.points.map((point) => point.text),
      ...live.decisions.map((item) => item.text),
      ...(live.actionItems ?? []).map((item) => item.text),
      ...live.openQuestions.map((item) => item.text)
    ]

    expect(all).toHaveLength(1)
    expect(live.currentIssue).toBe(source[2].text)
    expect(live.points).toHaveLength(0)
  })

  it('話者推定は全sectionで根拠segmentの値を保持し、モデル出力から補完しない', () => {
    const source = [
      segment('decision', 'S2', 'この方針を採用することに決定します。', 0),
      segment('action', 'me', '金曜日までに資料を作成します。', 1_000),
      segment('question', 'S?', '検証環境は準備できていますか？', 2_000)
    ]
    const verified = validateMinutesFactCandidates({
      facts: [
        { kind: 'decision', segmentId: 'decision', quote: source[0].text, speaker: '架空の人' },
        { kind: 'action', segmentId: 'action', quote: source[1].text, speaker: '架空の人' },
        { kind: 'question', segmentId: 'question', quote: source[2].text, speaker: '架空の人' }
      ]
    }, source)
    const live = projectLiveMinutes(
      mergeMinutesFactLedger(createEmptyMinutesFactLedger(), source, verified),
      'standard'
    )

    expect(live.decisions).toEqual([{ speaker: 'S2', text: source[0].text }])
    expect(live.actionItems).toEqual([{ speaker: 'me', text: source[1].text }])
    expect(live.currentIssue).toBe(source[2].text)
    expect(live.currentIssueSpeaker).toBe('S?')
    expect(live.openQuestions).toEqual([])
  })

  it('Live投影だけを件数制限し、詳細保存では異なる事実を落とさない', () => {
    const source = Array.from({ length: 15 }, (_, index) =>
      segment(`s${index}`, 'S1', `固有の論点${index}を検討した。`, index * 1_000)
    )
    const ledger = mergeMinutesFactLedger(createEmptyMinutesFactLedger(), source, [])

    expect(projectLiveMinutes(ledger, 'concise').points).toHaveLength(3)
    expect(projectLiveMinutes(ledger, 'standard').points).toHaveLength(6)
    expect(projectLiveMinutes(ledger, 'detailed').points).toHaveLength(12)
    const markdown = renderMinutesFactLedgerMarkdown(ledger, 'detailed')
    for (let index = 0; index < 15; index += 1) {
      expect(markdown).toContain(`固有の論点${index}を検討した。`)
    }
  })
})
