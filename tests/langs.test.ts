// S1-4 言語正規化 / S2-1 翻訳ターゲット決定(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import {
  acceptMyLanguage,
  isSupportedLang,
  missingTranslationTargets,
  normalizeLang,
  translationTargets
} from '@shared/langs'

describe('S1-6 isSupportedLang', () => {
  it.each(['ja', 'en', 'zh'])('%s は対応言語', (lang) => {
    expect(isSupportedLang(lang)).toBe(true)
  })

  it.each(['auto', 'is', 'korean', '', undefined])('%s は対応言語ではない', (lang) => {
    expect(isSupportedLang(lang)).toBe(false)
  })
})

describe('S1-4 normalizeLang', () => {
  it('whisperの英語名・コードを正規化する', () => {
    expect(normalizeLang('japanese')).toBe('ja')
    expect(normalizeLang('ja')).toBe('ja')
    expect(normalizeLang('English')).toBe('en')
    expect(normalizeLang('en')).toBe('en')
    expect(normalizeLang('chinese')).toBe('zh')
    expect(normalizeLang('mandarin')).toBe('zh')
    expect(normalizeLang('zh')).toBe('zh')
  })
  it('未知・空はundefined', () => {
    expect(normalizeLang('korean')).toBeUndefined()
    expect(normalizeLang('')).toBeUndefined()
    expect(normalizeLang(undefined)).toBeUndefined()
  })
})

describe('S2-1(v2) translationTargets: {自分の言語}∪{相手の言語} − 原文言語', () => {
  it('en会議×ja自分: en原文→ja訳のみ / ja原文(me)→en訳のみ', () => {
    expect(translationTargets('en', 'ja', 'en')).toEqual(['ja'])
    expect(translationTargets('ja', 'ja', 'en')).toEqual(['en'])
  })

  it('zh会議×ja自分: ja原文(me)→zh訳が生成される(実地バグの再発防止)', () => {
    expect(translationTargets('ja', 'ja', 'zh')).toEqual(['zh'])
    expect(translationTargets('zh', 'ja', 'zh')).toEqual(['ja'])
  })

  it('相手=autoは相手ターゲットなし(自分の言語のみ)。原文=自分の言語なら空', () => {
    expect(translationTargets('en', 'ja', undefined)).toEqual(['ja'])
    expect(translationTargets('ja', 'ja', undefined)).toEqual([])
  })

  it('原文言語が不明なら両ターゲットを生成', () => {
    expect(translationTargets(undefined, 'ja', 'zh')).toEqual(['ja', 'zh'])
    expect(translationTargets('auto', 'ja', 'en')).toEqual(['ja', 'en'])
  })

  it('自分=相手が同一言語なら重複しない', () => {
    expect(translationTargets('en', 'ja', 'ja')).toEqual(['ja'])
  })
})

describe('S11-2 missingTranslationTargets', () => {
  it('existing未定義ならtargetsをそのまま返す', () => {
    expect(missingTranslationTargets(['ja', 'zh'])).toEqual(['ja', 'zh'])
  })

  it('一部生成済みなら未生成のみ返す', () => {
    expect(missingTranslationTargets(['ja', 'en', 'zh'], { en: 'Hello' })).toEqual([
      'ja',
      'zh'
    ])
  })

  it('全て生成済みなら空配列を返す', () => {
    expect(missingTranslationTargets(['ja', 'en'], { ja: 'こんにちは', en: 'Hello' })).toEqual([])
  })
})

// S1-8: meチャンネルの言語ゲート(自分が絶対話さない言語の幻覚転写を破棄)
describe('S1-8 acceptMyLanguage', () => {
  it('言語判定なしは受理する(短い発話の取りこぼし防止)', () => {
    expect(acceptMyLanguage(undefined, 'ja', 'en')).toBe(true)
  })

  it('サポート外言語(アイスランド語等)は常に破棄する', () => {
    expect(acceptMyLanguage('is', 'ja', 'auto')).toBe(false)
    expect(acceptMyLanguage('icelandic', 'ja', 'en')).toBe(false)
  })

  it('相手言語が明示指定なら {自分, 相手} 以外の検出を破棄する', () => {
    expect(acceptMyLanguage('ja', 'ja', 'en')).toBe(true)
    expect(acceptMyLanguage('en', 'ja', 'en')).toBe(true)
    expect(acceptMyLanguage('zh', 'ja', 'en')).toBe(false)
  })

  it('相手言語がautoならサポート言語(日英中)は受理する', () => {
    expect(acceptMyLanguage('zh', 'ja', 'auto')).toBe(true)
    expect(acceptMyLanguage('english', 'ja', 'auto')).toBe(true)
  })
})
