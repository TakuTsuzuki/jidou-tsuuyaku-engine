import { describe, expect, it } from 'vitest'
import { normalizeLiveMinutes, toDisplayText } from '@shared/liveMinutes'

/**
 * S30-12: LLMの自由出力→LiveMinutesの正規化。
 * 実地事故(2026-08-11): actionItemsに{task, deadline}が入り、rendererのReactが
 * "Objects are not valid as a React child" で落ちて画面が真っ暗になった。
 */
describe('S30-12: normalizeLiveMinutes(LLM出力の正規化)', () => {
  it('実地事故の入力: actionItemsのオブジェクトを「担当: 内容(期限)」の文字列へ落とす', () => {
    const live = normalizeLiveMinutes({
      currentIssue: '音声経路の再設計',
      actionItems: [
        { task: '復元処理の検証を完了する', deadline: '来週金曜' },
        { content: 'OSがデフォルトのものに切り替わるための作業を完了する。' },
        { owner: '都築', task: 'エコー抑制の実機A/B', deadline: '再来週' }
      ]
    })
    expect(live.actionItems).toEqual([
      '復元処理の検証を完了する(来週金曜)',
      'OSがデフォルトのものに切り替わるための作業を完了する。',
      '都築: エコー抑制の実機A/B(再来週)'
    ])
    // 文字列以外がすり抜けないこと(Reactが落ちる条件そのもの)
    for (const item of live.actionItems) expect(typeof item).toBe('string')
  })

  it('decisions/openQuestionsも文字列配列に揃える', () => {
    const live = normalizeLiveMinutes({
      decisions: ['同時通訳はクラウド専用', { text: 'ローカルはApple純正一本' }, null, 42],
      openQuestions: [{ question: 'AECを既定ONにするか' }]
    })
    expect(live.decisions).toEqual([
      '同時通訳はクラウド専用',
      'ローカルはApple純正一本',
      '42'
    ])
    expect(live.openQuestions).toEqual(['AECを既定ONにするか'])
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

  it('詳細出力でも正規化した重複を除き、件数・話者・stateサイズを境界で強制する', () => {
    const repeated = Array.from({ length: 15 }, (_, index) => `論点 ${index}`)
    const live = normalizeLiveMinutes({
      currentIssue: '現在の論点',
      overview: '長い概要'.repeat(300),
      points: [
        { speaker: 'S1', text: '幸せと健康の関係' },
        { speaker: 'S1', text: ' 幸せと健康の関係。 ' },
        ...repeated.map((text) => ({ speaker: 'S1', text }))
      ],
      decisions: [...repeated, '論点 0。'],
      actionItems: [...repeated, '論点 0。'],
      openQuestions: [...repeated, '論点 0。']
    }, {
      detail: 'detailed',
      allowedSpeakers: ['S?', 'me'],
      maxStateChars: 3_000
    })

    expect(live.points[0]).toEqual({ speaker: 'S?', text: '幸せと健康の関係' })
    expect(live.points.filter((point) => point.text.includes('幸せと健康'))).toHaveLength(1)
    expect(live.points.length).toBeLessThanOrEqual(12)
    expect(live.decisions.length).toBeLessThanOrEqual(12)
    expect(live.actionItems?.length).toBeLessThanOrEqual(12)
    expect(live.openQuestions.length).toBeLessThanOrEqual(12)
    expect(JSON.stringify(live).length).toBeLessThanOrEqual(3_000)
  })

  it('リストが空でも指定したstate文字数を境界で強制する', () => {
    const live = normalizeLiveMinutes({
      currentIssue: '論'.repeat(200),
      overview: '概'.repeat(1_200),
      points: [],
      decisions: [],
      actionItems: [],
      openQuestions: []
    }, { detail: 'detailed', maxStateChars: 256 })

    expect(JSON.stringify(live).length).toBeLessThanOrEqual(256)
  })
})
