import { describe, expect, it } from 'vitest'
import {
  normalizeMeetingTitle,
  pendingAutoTitleStamps,
  titleWidth,
  truncateByWidth
} from '@shared/meetingTitle'
import { EMPTY_HISTORY_META, type HistoryMeta } from '@shared/history'

describe('S31-4: 会議タイトルの自動命名(純ロジック)', () => {
  it('LLMの装飾(見出し・引用符・ラベル・コードフェンス)を剥がして1行にする', () => {
    expect(normalizeMeetingTitle('## 新機能のリリース判断')).toBe('新機能のリリース判断')
    expect(normalizeMeetingTitle('「予算配分の見直し」')).toBe('予算配分の見直し')
    expect(normalizeMeetingTitle('タイトル: 採用計画のすり合わせ')).toBe('採用計画のすり合わせ')
    expect(normalizeMeetingTitle('- 定例の進捗共有')).toBe('定例の進捗共有')
    expect(normalizeMeetingTitle('```\nQ4ロードマップ\n```')).toBe('Q4ロードマップ')
    expect(normalizeMeetingTitle('"Pricing review with Acme"')).toBe('Pricing review with Acme')
  })

  it('Markdownの強調と引用符の入れ子を取り切る(実測: FMが**「件名」**を返す)', () => {
    // 旧実装は先頭の*を1文字しか剥がせず `*「中国語通訳の…」**` が一覧に出た
    expect(normalizeMeetingTitle('**「中国語通訳の誤解と解決策」**')).toBe('中国語通訳の誤解と解決策')
    expect(normalizeMeetingTitle('*音声途切れの原因と対策*')).toBe('音声途切れの原因と対策')
    expect(normalizeMeetingTitle('__Pricing review__')).toBe('Pricing review')
  })

  it('ラベル前置きと話者プレフィクスを落とす(実測: 小型モデルが文字起こしを写す)', () => {
    expect(normalizeMeetingTitle('会議記録: 通話音質問題')).toBe('通話音質問題')
    expect(normalizeMeetingTitle('件名:採用計画')).toBe('採用計画')
    expect(normalizeMeetingTitle('me: こんにちは')).toBe('こんにちは')
    expect(normalizeMeetingTitle('S?: Thank you')).toBe('Thank you')
    expect(normalizeMeetingTitle('S1: 予算の話')).toBe('予算の話')
  })

  it('前置き行つきの出力でも本題の行を拾う', () => {
    expect(normalizeMeetingTitle('タイトル:\n物流コストの再交渉')).toBe('物流コストの再交渉')
  })

  it('改行・連続空白を潰し、末尾の句点を落とす', () => {
    expect(normalizeMeetingTitle('  営業  戦略の\n見直し。 ')).toBe('営業 戦略の')
  })

  it('空・記号だけの出力はnull(呼び出し側が日時タイトルへ倒す)', () => {
    expect(normalizeMeetingTitle('')).toBe(null)
    expect(normalizeMeetingTitle('   \n  ')).toBe(null)
    expect(normalizeMeetingTitle('##')).toBe(null)
    expect(normalizeMeetingTitle('「」')).toBe(null)
  })

  it('R23: 長さは文字数でなく表示幅で測る(CJK=2/ラテン=1)', () => {
    expect(titleWidth('予算')).toBe(4)
    expect(titleWidth('budget')).toBe(6)
    expect(titleWidth('予算review')).toBe(10)
  })

  it('R23: 上限を超えたら幅で切り詰める。日英中で情報量が揃う', () => {
    const ja = normalizeMeetingTitle('あ'.repeat(40), 10)
    expect(ja).toBe('ああああ…')
    const en = normalizeMeetingTitle('a'.repeat(40), 10)
    expect(en).toBe(`${'a'.repeat(9)}…`)
    const zh = normalizeMeetingTitle('预'.repeat(40), 10)
    expect(zh).toBe('预预预预…')
    // 幅で測っているので、切り詰め後の表示幅は上限以内に収まる
    for (const t of [ja, en, zh]) expect(titleWidth(t!)).toBeLessThanOrEqual(10)
  })

  it('上限以内はそのまま返す(不要な…を付けない)', () => {
    expect(truncateByWidth('短い件名', 40)).toBe('短い件名')
  })

  it('表示名を持たない会議だけが自動命名の対象(手動リネームを守る)', () => {
    const meta: HistoryMeta = {
      folders: [],
      sessions: {
        'meeting-20260811-100000': { title: 'ユーザーが付けた名前' },
        'meeting-20260811-110000': { title: '   ' },
        'meeting-20260811-120000': { folderId: 'f1' }
      }
    }
    const entries = [
      { stamp: 'meeting-20260811-100000' },
      { stamp: 'meeting-20260811-110000' },
      { stamp: 'meeting-20260811-120000' },
      { stamp: 'meeting-20260811-130000' }
    ]
    expect(pendingAutoTitleStamps(entries, meta)).toEqual([
      'meeting-20260811-110000',
      'meeting-20260811-120000',
      'meeting-20260811-130000'
    ])
    expect(pendingAutoTitleStamps(entries, EMPTY_HISTORY_META)).toHaveLength(4)
  })
})
