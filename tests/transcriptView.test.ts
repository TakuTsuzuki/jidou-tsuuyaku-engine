// S3(v2): 発言ログ4ビューの純ロジック(docs/SPECS.md)
// ビューは言語固定(EN/JA)ではなく「相手の言語/自分の言語」の意味論(一般化)
import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { isNearBottom, transcriptLines } from '@shared/transcriptView'

const seg = (over: Partial<TranscriptSegment>): TranscriptSegment => ({
  id: 'u0',
  speaker: 'S1',
  lang: 'en',
  text: 'Hello there.',
  isFinal: true,
  startMs: 0,
  ...over
})

const langs = { meetingLang: 'en', myLang: 'ja' } as const

describe('S3-6 v2 partial: 暫定訳が無ければ原文1行のみ、あれば併記', () => {
  it('暫定訳未着: ビューに関係なく原文だけ返す(プレースホルダは出さない)', () => {
    const p = seg({ isFinal: false, translationStates: { ja: 'running' } })
    for (const view of ['both', 'original', 'meeting', 'mine'] as const) {
      expect(transcriptLines(p, view, langs)).toEqual([
        { lang: 'en', text: 'Hello there.', isOriginal: true }
      ])
    }
  })

  it('S44-1: 暫定訳が到着したpartialは併記ビューで原文+暫定訳を返す', () => {
    const p = seg({
      isFinal: false,
      translations: { ja: 'こんにちは(暫定)' },
      translationStates: { ja: 'running' }
    })
    expect(transcriptLines(p, 'both', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true },
      { lang: 'ja', text: 'こんにちは(暫定)', isOriginal: false, provisional: true }
    ])
    // 自分ビューは暫定訳のみ
    expect(transcriptLines(p, 'mine', langs)).toEqual([
      { lang: 'ja', text: 'こんにちは(暫定)', isOriginal: false, provisional: true }
    ])
    // 原文ビューは従来どおり
    expect(transcriptLines(p, 'original', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })
})

describe('S3-3 原文ビュー', () => {
  it('検出言語の原文1行のみ', () => {
    expect(transcriptLines(seg({}), 'original', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })
})

describe('S3-4 相手ビュー(会議言語のみ)', () => {
  it('原文が会議言語ならそのまま', () => {
    expect(transcriptLines(seg({}), 'meeting', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
  })

  it('me発話(日本語)は実翻訳ジョブがある間だけプレースホルダを出す', () => {
    const me = seg({ speaker: 'me', lang: 'ja', text: 'こんにちは' })
    expect(transcriptLines(me, 'meeting', langs)).toEqual([])
    const running = seg({
      speaker: 'me',
      lang: 'ja',
      text: 'こんにちは',
      translationStates: { en: 'running' }
    })
    expect(transcriptLines(running, 'meeting', langs)).toEqual([
      { lang: 'en', text: null, isOriginal: false }
    ])
    const done = seg({ speaker: 'me', lang: 'ja', text: 'こんにちは', translations: { en: 'Hello' } })
    expect(transcriptLines(done, 'meeting', langs)).toEqual([
      { lang: 'en', text: 'Hello', isOriginal: false }
    ])
  })

  it('会議言語=autoなら相手セグメントは原文言語に追従する', () => {
    const zh = seg({ lang: 'zh', text: '你好' })
    expect(transcriptLines(zh, 'meeting', { meetingLang: 'auto', myLang: 'ja' })).toEqual([
      { lang: 'zh', text: '你好', isOriginal: true }
    ])
  })
})

describe('S3-5 自分ビュー(自分の言語のみ)', () => {
  it('相手のen発話は自分の言語(ja)訳を出す', () => {
    const s = seg({ translations: { ja: 'こんにちは。' } })
    expect(transcriptLines(s, 'mine', langs)).toEqual([
      { lang: 'ja', text: 'こんにちは。', isOriginal: false }
    ])
  })

  it('自分の言語がzhなら zh 訳スロットになる(言語固定でない)', () => {
    const s = seg({ translations: { zh: '你好。' } })
    expect(transcriptLines(s, 'mine', { meetingLang: 'en', myLang: 'zh' })).toEqual([
      { lang: 'zh', text: '你好。', isOriginal: false }
    ])
  })
})

describe('S3-1 併記ビュー(原文→訳の順)', () => {
  it('相手en発話: 実ジョブなしでは謎の生成中表示を作らない', () => {
    expect(transcriptLines(seg({}), 'both', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true }
    ])
    expect(transcriptLines(seg({ translationStates: { ja: 'queued' } }), 'both', langs)).toEqual([
      { lang: 'en', text: 'Hello there.', isOriginal: true },
      { lang: 'ja', text: null, isOriginal: false }
    ])
  })

  it('会議言語autoかつ原文言語不明でもEnglish訳を捏造しない', () => {
    const unknown = seg({ lang: 'auto', text: '1234' })
    expect(transcriptLines(unknown, 'both', { meetingLang: 'auto', myLang: 'ja' })).toEqual([
      { lang: 'unknown', text: '1234', isOriginal: true }
    ])
  })

  it('me発話(ja): 原文ja+会議言語(en)訳', () => {
    const me = seg({ speaker: 'me', lang: 'ja', text: 'おはよう', translations: { en: 'Morning' } })
    expect(transcriptLines(me, 'both', langs)).toEqual([
      { lang: 'ja', text: 'おはよう', isOriginal: true },
      { lang: 'en', text: 'Morning', isOriginal: false }
    ])
  })

  it('zh原文(会議=zh, 自分=ja): 原文zh+ja訳の2行のみ(enを強制しない)', () => {
    const zh = seg({ lang: 'zh', text: '你好', translations: { ja: 'こんにちは' } })
    expect(transcriptLines(zh, 'both', { meetingLang: 'zh', myLang: 'ja' })).toEqual([
      { lang: 'zh', text: '你好', isOriginal: true },
      { lang: 'ja', text: 'こんにちは', isOriginal: false }
    ])
  })

  it('原文=自分の言語かつ相手言語と同じなら1行のみ(重複禁止=S3-2)', () => {
    const ja = seg({ lang: 'ja', text: 'そうですね' })
    expect(transcriptLines(ja, 'both', { meetingLang: 'ja', myLang: 'ja' })).toEqual([
      { lang: 'ja', text: 'そうですね', isOriginal: true }
    ])
  })
})

describe('S18-2 最下部付近判定(isNearBottom)', () => {
  it('既定threshold=40pxの境界上は追従し、1px超えると追従しない', () => {
    expect(isNearBottom(60, 200, 100)).toBe(true)
    expect(isNearBottom(59, 200, 100)).toBe(false)
  })

  it('スクロール不要ならscrollTopにかかわらず常に追従する', () => {
    expect(isNearBottom(0, 100, 100)).toBe(true)
    expect(isNearBottom(0, 80, 100)).toBe(true)
  })

  it('任意thresholdを適用する', () => {
    expect(isNearBottom(80, 200, 100, 20)).toBe(true)
    expect(isNearBottom(79, 200, 100, 20)).toBe(false)
  })
})
