import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import {
  TURN_BREAK_RULES,
  filterTranscriptSegments,
  groupTranscriptTurns,
  hasTranslationSlot,
  isNearBottom,
  normalizeTranscriptDisplay,
  transcriptLines,
  turnParagraphs
} from '@shared/transcriptView'

const segment = (overrides: Partial<TranscriptSegment>): TranscriptSegment => ({
  id: 'u0', speaker: 'S1', lang: 'en', text: 'Hello there.', isFinal: true, startMs: 0,
  ...overrides
})
const langs = { meetingLang: 'en', myLang: 'ja' } as const

describe('発言ログの直交する表示射影', () => {
  it('訳＋原文は相手発話を自分言語の訳から表示する', () => {
    expect(transcriptLines(segment({ translations: { ja: 'こんにちは。' } }), 'translated_with_original', langs))
      .toEqual([
        { lang: 'ja', text: 'こんにちは。', isOriginal: false },
        { lang: 'en', text: 'Hello there.', isOriginal: true }
      ])
  })

  it('訳＋原文は自分発話を相手言語の訳から表示する', () => {
    expect(transcriptLines(segment({ speaker: 'me', lang: 'ja', text: 'おはよう', translations: { en: 'Morning' } }),
      'translated_with_original', langs)).toEqual([
      { lang: 'en', text: 'Morning', isOriginal: false },
      { lang: 'ja', text: 'おはよう', isOriginal: true }
    ])
  })

  it('原文形式は訳の状態にかかわらず原文1行にする', () => {
    expect(transcriptLines(segment({ translations: { ja: 'こんにちは。' } }), 'original', langs))
      .toEqual([{ lang: 'en', text: 'Hello there.', isOriginal: true }])
  })

  it('partialは到着済み暫定訳だけを先に出し、未着placeholderを出さない', () => {
    expect(transcriptLines(segment({ isFinal: false, translationStates: { ja: 'running' } }),
      'translated_with_original', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
    expect(transcriptLines(segment({
      isFinal: false,
      translations: { ja: 'こんにちは(暫定)' },
      translationStates: { ja: 'running' }
    }), 'translated_with_original', langs)).toEqual([
      { lang: 'ja', text: 'こんにちは(暫定)', isOriginal: false, provisional: true },
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('same-language pairは原文を重複させない', () => {
    expect(transcriptLines(segment({ lang: 'ja', text: 'そうですね' }),
      'translated_with_original', { meetingLang: 'ja', myLang: 'ja' }))
      .toEqual([{ lang: 'ja', text: 'そうですね', isOriginal: true }])
  })

  it('Core-12の原文言語をunknownへ落とさない', () => {
    expect(transcriptLines(segment({ lang: 'ar', text: 'مرحبا' }), 'original', { meetingLang: 'ar', myLang: 'en' }))
      .toEqual([{ lang: 'ar', text: 'مرحبا', isOriginal: true }])
  })

  it('発話者filterは入力配列を変更せず両laneを独立に射影する', () => {
    const remote = segment({ id: 'remote' })
    const me = segment({ id: 'me', speaker: 'me', lang: 'ja', text: '自分' })
    const input = [remote, me]
    expect(filterTranscriptSegments(input, 'remote')).toEqual([remote])
    expect(filterTranscriptSegments(input, 'me')).toEqual([me])
    expect(filterTranscriptSegments(input, 'both')).toEqual(input)
    expect(input).toEqual([remote, me])
  })

  it('永続値を軸ごとの既定値へ正規化する', () => {
    expect(normalizeTranscriptDisplay(null))
      .toEqual({ format: 'translated_with_original', speakers: 'both', grouping: 'utterance' })
    expect(normalizeTranscriptDisplay({ format: 'original', speakers: 'me', grouping: 'turn' }))
      .toEqual({ format: 'original', speakers: 'me', grouping: 'turn' })
    expect(normalizeTranscriptDisplay({ format: 'legacy', speakers: 'remote' }))
      .toEqual({ format: 'translated_with_original', speakers: 'remote', grouping: 'utterance' })
    // S77-1: 旧設定(grouping欠落)は既定の1行モードのまま
    expect(normalizeTranscriptDisplay({ format: 'original', speakers: 'both', grouping: 'paragraph' }).grouping)
      .toBe('utterance')
  })
})

describe('S77-1: 発言のまとまり(turn)表示', () => {
  const at = (id: string, startMs: number, endMs: number, overrides: Partial<TranscriptSegment> = {}): TranscriptSegment =>
    segment({ id, startMs, endMs, ...overrides })
  const ids = (turns: ReturnType<typeof groupTranscriptTurns>): string[][] =>
    turns.map((turn) => turn.segments.map((s) => s.id))

  it('同じ話者の続けての発話を1つにまとめ、話者が変わると区切る', () => {
    const turns = groupTranscriptTurns([
      at('a', 0, 1_000), at('b', 1_500, 3_000),
      at('c', 3_200, 4_000, { speaker: 'me', lang: 'ja', text: 'はい。' }),
      at('d', 4_500, 6_000)
    ])
    expect(ids(turns)).toEqual([['a', 'b'], ['c'], ['d']])
    expect(turns.map((turn) => [turn.id, turn.speaker])).toEqual([['a', 'S1'], ['c', 'me'], ['d', 'S1']])
  })

  it('同じ話者でも沈黙がgapを超えたら別のまとまりにする', () => {
    const { gapMs } = TURN_BREAK_RULES
    expect(ids(groupTranscriptTurns([at('a', 0, 1_000), at('b', 1_000 + gapMs, 8_000)]))).toEqual([['a', 'b']])
    expect(ids(groupTranscriptTurns([at('a', 0, 1_000), at('b', 1_001 + gapMs, 8_000)]))).toEqual([['a'], ['b']])
  })

  it('読み切れる長さを超えたら文末で閉じた発話の直後に区切り(キリのいいところ)、文末が無ければ上界で必ず切る', () => {
    const rules = { ...TURN_BREAK_RULES, softMaxChars: 20, hardMaxChars: 40, softMaxDurationMs: 1e9, hardMaxDurationMs: 1e9 }
    // 文末で閉じている: 上限超過の次の発話から新しい段落
    expect(ids(groupTranscriptTurns([
      at('a', 0, 1_000, { text: 'One sentence.' }),
      at('b', 1_000, 2_000, { text: 'Two here.' }),
      at('c', 2_000, 3_000, { text: 'Three.' })
    ], rules))).toEqual([['a', 'b'], ['c']])
    // 文末で閉じていない(途中で切れた確定): 次の文末まで持ち越す
    expect(ids(groupTranscriptTurns([
      at('a', 0, 1_000, { text: 'One sentence' }),
      at('b', 1_000, 2_000, { text: 'continues' }),
      at('c', 2_000, 3_000, { text: 'and ends.' }),
      at('d', 3_000, 4_000, { text: 'Next.' })
    ], rules))).toEqual([['a', 'b', 'c'], ['d']])
    // 文末が来なくても上界(hard)では切る
    expect(ids(groupTranscriptTurns([
      at('a', 0, 1_000, { text: 'x'.repeat(30) }),
      at('b', 1_000, 2_000, { text: 'y'.repeat(15) })
    ], rules))).toEqual([['a'], ['b']])
  })

  it('全角の文末記号も文末として扱う(CORE-5: 日本語で確認)', () => {
    const rules = { ...TURN_BREAK_RULES, softMaxChars: 5, hardMaxChars: 100, softMaxDurationMs: 1e9, hardMaxDurationMs: 1e9 }
    expect(ids(groupTranscriptTurns([
      at('a', 0, 1_000, { lang: 'ja', text: 'そうですね。' }),
      at('b', 1_000, 2_000, { lang: 'ja', text: 'はい' })
    ], rules))).toEqual([['a'], ['b']])
  })

  it('経過時間の上限も同じ規則で効く', () => {
    const rules = { ...TURN_BREAK_RULES, softMaxDurationMs: 10_000, hardMaxDurationMs: 20_000 }
    expect(ids(groupTranscriptTurns([
      at('a', 0, 4_000, { text: 'Done.' }), at('b', 4_000, 12_000, { text: 'Still' }), at('c', 12_000, 15_000, { text: 'ok.' }),
      at('d', 15_000, 18_000, { text: 'New.' })
    ], rules))).toEqual([['a', 'b', 'c'], ['d']])
  })

  it('未確定(partial)も同じ話者の末尾に付く', () => {
    const turns = groupTranscriptTurns([at('a', 0, 1_000), segment({ id: 'p', startMs: 1_200, isFinal: false, text: 'and' })])
    expect(ids(turns)).toEqual([['a', 'p']])
  })

  it('訳＋原文は上段=訳(訳先が無い発話は原文)・下段=原文へ射影し、行の意味は行モードと同じ', () => {
    const turn = groupTranscriptTurns([
      at('a', 0, 1_000, { translations: { ja: 'こんにちは。' } }),
      at('b', 1_000, 2_000, { text: 'Second.', translationStates: { ja: 'running' } }),
      segment({ id: 'p', startMs: 2_100, isFinal: false, text: 'and' })
    ])[0]
    const { primary, secondary } = turnParagraphs(turn, 'translated_with_original', langs)
    expect(primary.map(({ segment: s, line }) => [s.id, line.text])).toEqual([['a', 'こんにちは。'], ['b', null]])
    expect(secondary.map(({ segment: s, line }) => [s.id, line.text])).toEqual([['a', 'Hello there.'], ['b', 'Second.'], ['p', 'and']])
  })

  it('same-language pairと原文形式は上段だけになる', () => {
    const turn = groupTranscriptTurns([at('a', 0, 1_000, { lang: 'ja', text: 'そうですね。' }), at('b', 1_000, 2_000, { lang: 'ja', text: 'はい。' })])[0]
    const same = turnParagraphs(turn, 'translated_with_original', { meetingLang: 'ja', myLang: 'ja' })
    expect(same.primary.map(({ line }) => line.text)).toEqual(['そうですね。', 'はい。'])
    expect(same.secondary).toEqual([])
    const original = turnParagraphs(groupTranscriptTurns([at('a', 0, 1_000, { translations: { ja: 'x' } })])[0], 'original', langs)
    expect(original.primary.map(({ line }) => line.text)).toEqual(['Hello there.'])
    expect(original.secondary).toEqual([])
  })
})

describe('最下部付近判定', () => {
  it('境界とスクロール不要を判定する', () => {
    expect(isNearBottom(60, 200, 100)).toBe(true)
    expect(isNearBottom(59, 200, 100)).toBe(false)
    expect(isNearBottom(0, 100, 100)).toBe(true)
  })
})

describe('D-3/CORE-5(監査 2026-09-29): 相手の言語が未選択でも訳先を決め打ちしない', () => {
  it('相手の言語が自分と同じ(未選択)なら、自分の発話に訳の行を作らない', () => {
    const mine = segment({ speaker: 'me', lang: 'ja', text: 'こんにちは' })
    expect(transcriptLines(mine, 'translated_with_original', { meetingLang: 'ja', myLang: 'ja' }).map((line) => line.isOriginal))
      .toEqual([true])
  })

  it('相手の言語が自分と同じ(未選択)なら、自分の発話に訳の枠を作らない', () => {
    const mine = segment({ speaker: 'me', lang: 'ja', text: 'こんにちは' })
    expect(hasTranslationSlot(mine, { meetingLang: 'ja', myLang: 'ja' })).toBe(false)
  })

  it('旧データの相手言語 auto でも、自分の発話の訳先を英語に決め打ちしない(訳の枠を作らない)', () => {
    const mine = segment({ speaker: 'me', lang: 'ja', text: 'こんにちは' })
    expect(hasTranslationSlot(mine, { meetingLang: 'auto', myLang: 'ja' })).toBe(false)
  })
})

