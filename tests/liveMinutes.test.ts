import { describe, expect, it } from 'vitest'
import { normalizeLiveMinutes, toDisplayText } from '@shared/liveMinutes'

/**
 * S30-12: LLMの自由出力→LiveMinutesの正規化。
 * 実地事故(2026-08-11): actionItemsに{task, deadline}が入り、rendererのReactが
 * "Objects are not valid as a React child" で落ちて画面が真っ暗になった。
 */
describe('S30-12: normalizeLiveMinutes(LLM出力の正規化)', () => {
  it('実地事故の入力: actionItemsのオブジェクトを話者付きの安全な項目へ落とす', () => {
    const live = normalizeLiveMinutes({
      currentIssue: '音声経路の再設計',
      actionItems: [
        { task: '復元処理の検証を完了する', deadline: '来週金曜' },
        { content: 'OSがデフォルトのものに切り替わるための作業を完了する。' },
        { owner: '都築', task: 'エコー抑制の実機A/B', deadline: '再来週' }
      ]
    })
    expect(live.actionItems).toEqual([
      { speaker: 'S?', text: '復元処理の検証を完了する(来週金曜)' },
      { speaker: 'S?', text: 'OSがデフォルトのものに切り替わるための作業を完了する。' },
      { speaker: 'S?', text: '都築: エコー抑制の実機A/B(再来週)' }
    ])
    // Reactへ任意objectを渡さず、閉じたspeaker/text形状だけにする。
    for (const item of live.actionItems ?? []) {
      expect(typeof item.speaker).toBe('string')
      expect(typeof item.text).toBe('string')
    }
  })

  it('decisions/openQuestionsも話者付き項目に揃える', () => {
    const live = normalizeLiveMinutes({
      decisions: ['同時通訳はクラウド専用', { text: 'ローカルはApple純正一本' }, null, 42],
      openQuestions: [{ question: 'AECを既定ONにするか' }]
    })
    expect(live.decisions).toEqual([
      { speaker: 'S?', text: '同時通訳はクラウド専用' },
      { speaker: 'S?', text: 'ローカルはApple純正一本' },
      { speaker: 'S?', text: '42' }
    ])
    expect(live.openQuestions).toEqual([{ speaker: 'S?', text: 'AECを既定ONにするか' }])
  })

  it('pointsはspeakerとtextに分解し、文字列だけの要素も受け入れる', () => {
    const live = normalizeLiveMinutes({
      points: [
        { speaker: 'S1', text: '予算の見直しが必要' },
        '話者不明の発言',
        { speaker: 'me', content: 'スケジュールを優先したい' }
      ]
    })
    expect(live.points).toEqual([
      { speaker: 'S1', text: '予算の見直しが必要' },
      { speaker: 'S?', text: '話者不明の発言' },
      { speaker: 'me', text: 'スケジュールを優先したい' }
    ])
  })

  it('currentIssue/overviewが文字列でなくても文字列になる', () => {
    const live = normalizeLiveMinutes({
      currentIssue: { text: '音響AECの有効性' },
      overview: ['前半は経路設計', '後半はスケジュール']
    })
    expect(live.currentIssue).toBe('音響AECの有効性')
    expect(live.currentIssueSpeaker).toBe('S?')
    expect(live.overview).toBe('前半は経路設計 / 後半はスケジュール')
  })

  it('欠損・不正な形でも例外を投げず空の構造を返す(議事録が無くても会議は続く)', () => {
    const live = normalizeLiveMinutes({})
    expect(live).toEqual({
      currentIssue: '',
      overview: '',
      points: [],
      decisions: [],
      actionItems: [],
      openQuestions: []
    })
    expect(normalizeLiveMinutes({ actionItems: 'not-an-array' }).actionItems).toEqual([])
  })

  it('toDisplayText: 未知の形でもJSONの生文字列を出さない', () => {
    expect(toDisplayText({ foo: 'bar', baz: 'qux' })).toBe('bar qux')
    expect(toDisplayText(null)).toBe('')
    expect(toDisplayText(undefined)).toBe('')
  })

  it('同一・表記揺れ・包含関係の反復を一覧内と一覧間で一度だけにする', () => {
    const repeated = 'がん検体の解析を住宅サービスに活用する可能性を探る。'
    const live = normalizeLiveMinutes({
      points: [
        { speaker: 'S1', text: repeated },
        { speaker: 'S1', text: ` ${repeated.replace('。', '')} ` },
        { speaker: 'S1', text: 'がん検体の解析を住宅サービスに活用する可能性を探る方針。' }
      ],
      actionItems: [repeated],
      openQuestions: [repeated, repeated]
    })

    const all = [
      ...live.points.map((point) => point.text),
      ...live.decisions.map((item) => item.text),
      ...(live.actionItems ?? []).map((item) => item.text),
      ...live.openQuestions.map((item) => item.text)
    ]
    expect(all).toHaveLength(1)
    expect(all[0]).toBe(repeated)
  })
})
