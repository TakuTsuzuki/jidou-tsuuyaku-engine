// S3: 発言ログ表示(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { transcriptLines } from '@shared/transcriptView'

const seg = (over: Partial<TranscriptSegment>): TranscriptSegment => ({
  id: 'u0',
  speaker: 'S1',
  lang: 'en',
  text: 'Hello.',
  isFinal: true,
  startMs: 0,
  ...over
})

describe('S3-1 日英併記: EN行→JA行の順、zh/不明原文のみ原文行を先頭に追加', () => {
  it('en原文+ja訳 → [EN(原文), JA(訳)]', () => {
    const s = seg({ lang: 'en', text: 'Hello.', translations: { ja: 'こんにちは。' } })
    expect(transcriptLines(s, 'bilingual')).toEqual([
      { lang: 'en', text: 'Hello.', isOriginal: true },
      { lang: 'ja', text: 'こんにちは。', isOriginal: false }
    ])
  })

  it('ja原文+en訳 → [EN(訳), JA(原文)]', () => {
    const s = seg({ lang: 'ja', text: 'こんにちは。', translations: { en: 'Hello.' } })
    expect(transcriptLines(s, 'bilingual')).toEqual([
      { lang: 'en', text: 'Hello.', isOriginal: false },
      { lang: 'ja', text: 'こんにちは。', isOriginal: true }
    ])
  })

  it('zh原文+両訳 → [原文(zh), EN, JA]', () => {
    const s = seg({ lang: 'zh', text: '你好。', translations: { en: 'Hello.', ja: 'こんにちは。' } })
    expect(transcriptLines(s, 'bilingual')).toEqual([
      { lang: 'zh', text: '你好。', isOriginal: true },
      { lang: 'en', text: 'Hello.', isOriginal: false },
      { lang: 'ja', text: 'こんにちは。', isOriginal: false }
    ])
  })

  it('言語不明の原文 → 原文行+EN/JAスロット', () => {
    const s = seg({ lang: 'auto', text: '???', translations: { en: 'Hello.', ja: 'こんにちは。' } })
    const lines = transcriptLines(s, 'bilingual')
    expect(lines[0]).toEqual({ lang: 'unknown', text: '???', isOriginal: true })
    expect(lines.slice(1)).toEqual([
      { lang: 'en', text: 'Hello.', isOriginal: false },
      { lang: 'ja', text: 'こんにちは。', isOriginal: false }
    ])
  })
})

describe('S3-2 二重表示禁止: 訳未着スロットはtext:null(原文の複製にしない)', () => {
  it('ja原文でen訳未着 → EN行はnull、JA行は原文1本のみ', () => {
    const s = seg({ lang: 'ja', text: 'パラレルじゃねえんだよ。' })
    const lines = transcriptLines(s, 'bilingual')
    expect(lines).toEqual([
      { lang: 'en', text: null, isOriginal: false },
      { lang: 'ja', text: 'パラレルじゃねえんだよ。', isOriginal: true }
    ])
    // 同一テキストが2回現れないこと
    const texts = lines.map((l) => l.text).filter(Boolean)
    expect(new Set(texts).size).toBe(texts.length)
  })

  it('en原文でja訳未着 → JA行はnull', () => {
    const s = seg({ lang: 'en', text: 'Parallel.' })
    expect(transcriptLines(s, 'bilingual')).toEqual([
      { lang: 'en', text: 'Parallel.', isOriginal: true },
      { lang: 'ja', text: null, isOriginal: false }
    ])
  })
})

describe('S3-3 原文ビュー', () => {
  it('検出言語の原文1行のみ', () => {
    const s = seg({ lang: 'ja', text: 'こんにちは。', translations: { en: 'Hello.' } })
    expect(transcriptLines(s, 'original')).toEqual([
      { lang: 'ja', text: 'こんにちは。', isOriginal: true }
    ])
  })
})

describe('S3-4/S3-5 EN/JAビュー', () => {
  it('ENビュー: en原文はそのまま', () => {
    expect(transcriptLines(seg({ lang: 'en', text: 'Hi.' }), 'en')).toEqual([
      { lang: 'en', text: 'Hi.', isOriginal: true }
    ])
  })
  it('ENビュー: ja原文はen訳、未着ならnull', () => {
    expect(
      transcriptLines(seg({ lang: 'ja', text: 'やあ', translations: { en: 'Hi.' } }), 'en')
    ).toEqual([{ lang: 'en', text: 'Hi.', isOriginal: false }])
    expect(transcriptLines(seg({ lang: 'ja', text: 'やあ' }), 'en')).toEqual([
      { lang: 'en', text: null, isOriginal: false }
    ])
  })
  it('JAビュー: en原文はja訳', () => {
    expect(
      transcriptLines(seg({ lang: 'en', text: 'Hi.', translations: { ja: 'やあ' } }), 'ja')
    ).toEqual([{ lang: 'ja', text: 'やあ', isOriginal: false }])
  })
})

describe('S3-6 partialは常に原文1行', () => {
  it('未確定segはビューに関係なく原文のみ', () => {
    const s = seg({ lang: 'en', text: 'Let me', isFinal: false })
    for (const v of ['bilingual', 'original', 'en', 'ja'] as const) {
      expect(transcriptLines(s, v)).toEqual([{ lang: 'en', text: 'Let me', isOriginal: true }])
    }
  })
})

describe('S3-7 自分のAI発話(me)', () => {
  it('母語原文+発話訳が通常規則で並ぶ', () => {
    const s = seg({
      speaker: 'me',
      lang: 'ja',
      text: '英語は話せません',
      translations: { en: 'I cannot speak English.' }
    })
    expect(transcriptLines(s, 'bilingual')).toEqual([
      { lang: 'en', text: 'I cannot speak English.', isOriginal: false },
      { lang: 'ja', text: '英語は話せません', isOriginal: true }
    ])
  })
})
