// S1-4 言語正規化 / S2-1 翻訳ターゲット決定(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { PRODUCT_TO_WIRE_V1 } from '@shared/generated/languageCapabilities'
import {
  gateSttEvent,
  inferSupportedLang,
  isSupportedLang,
  missingTranslationTargets,
  normalizeLang,
  translationTargets
} from '@shared/langs'

describe('S1-6 isSupportedLang', () => {
  it('生成カタログのLang型12言語をすべて受け入れる', () => {
    expect(Object.values(PRODUCT_TO_WIRE_V1).every(isSupportedLang)).toBe(true)
  })

  it.each(['ja', 'en', 'zh'])('%s は対応言語', (lang) => {
    expect(isSupportedLang(lang)).toBe(true)
  })

  it.each(['auto', 'is', 'korean', '', undefined])('%s は対応言語ではない', (lang) => {
    expect(isSupportedLang(lang)).toBe(false)
  })
})

describe('auto言語メタデータ欠落時の文字体系フォールバック', () => {
  it('日本語・英語・中国語を保守的に補完し、数字だけは不明のままにする', () => {
    expect(inferSupportedLang('これは日本語です。')).toBe('ja')
    expect(inferSupportedLang('This is English.')).toBe('en')
    expect(inferSupportedLang('我们讨论预算。')).toBe('zh')
    expect(inferSupportedLang('1234')).toBeUndefined()
  })
})

describe('S1-4 normalizeLang', () => {
  it('12言語のwhisper英語名と地域付きコードをwire言語へ正規化する', () => {
    expect([
      'english',
      'japanese',
      'chinese',
      'korean',
      'spanish',
      'french',
      'german',
      'portuguese',
      'hindi',
      'indonesian',
      'vietnamese',
      'arabic'
    ].map(normalizeLang)).toEqual([
      'en',
      'ja',
      'zh',
      'ko',
      'es',
      'fr',
      'de',
      'pt',
      'hi',
      'id',
      'vi',
      'ar'
    ])
    expect(normalizeLang('ja-JP')).toBe('ja')
    expect(normalizeLang('zh-CN')).toBe('zh')
    expect(normalizeLang('pt-BR')).toBe('pt')
  })

  it('whisperの英語名・コードを正規化する', () => {
    expect(normalizeLang('japanese')).toBe('ja')
    expect(normalizeLang('ja')).toBe('ja')
    expect(normalizeLang('English')).toBe('en')
    expect(normalizeLang('en')).toBe('en')
    expect(normalizeLang('chinese')).toBe('zh')
    expect(normalizeLang('mandarin')).toBe('zh')
    expect(normalizeLang('zh')).toBe('zh')
  })
  it('韓国語はwave-4として正規化する', () => {
    expect(normalizeLang('ko')).toBe('ko')
    expect(normalizeLang('korean')).toBe('ko')
  })
  it('未知・空はundefined', () => {
    expect(normalizeLang('italian')).toBeUndefined()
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

describe('S1-8(v2) gateSttEvent: partial/final共通STTゲート', () => {
  const event = (
    speaker: 'me' | 'remote',
    isFinal: boolean,
    lang: string | undefined,
    text = '通常の発話'
  ) => ({ speaker, isFinal, text, lang })

  it("myLang='es'のme finalを対応言語として受け入れる", () => {
    expect(gateSttEvent(event('me', true, 'es', 'Revisamos el presupuesto.'), 'es', 'zh')).toBe(
      'accept'
    )
  })

  it('partialのアイスランド語はme/remote×autoの両方でdropする', () => {
    expect(gateSttEvent(event('me', false, 'is', 'petta er profun'), 'ja', 'auto')).toBe('drop')
    expect(gateSttEvent(event('remote', false, 'is', 'petta er profun'), 'ja', 'auto')).toBe('drop')
  })

  it('partialでlang未定義はacceptする', () => {
    expect(gateSttEvent(event('me', false, undefined), 'ja', 'en')).toBe('accept')
    expect(gateSttEvent(event('remote', false, undefined), 'ja', 'auto')).toBe('accept')
  })

  it('finalのノイズテキストは話者と言語に関係なくdropする', () => {
    expect(gateSttEvent(event('me', true, 'ja', '[BLANK_AUDIO]'), 'ja', 'en')).toBe('drop')
    expect(gateSttEvent(event('remote', true, 'en', '*music*'), 'ja', 'auto')).toBe('drop')
  })

  it('partialのノイズテキストは言語ゲートを通ればacceptする', () => {
    expect(gateSttEvent(event('remote', false, 'en', '[BLANK_AUDIO]'), 'ja', 'auto')).toBe(
      'accept'
    )
  })

  it('remoteはauto時のみ未対応言語をdropし、明示言語時はlang不問でacceptする', () => {
    expect(gateSttEvent(event('remote', true, 'icelandic', 'petta er profun'), 'ja', 'auto')).toBe('drop')
    expect(gateSttEvent(event('remote', true, 'is'), 'ja', 'en')).toBe('accept')
    expect(gateSttEvent(event('remote', false, 'is'), 'ja', 'zh')).toBe('accept')
  })

  it('meはサポート外言語をpartial/finalともdropする', () => {
    expect(gateSttEvent(event('me', false, 'is', 'petta er profun'), 'ja', 'auto')).toBe('drop')
    expect(gateSttEvent(event('me', true, 'icelandic', 'petta er profun'), 'ja', 'en')).toBe('drop')
  })

  it('me×相手言語明示は {自分, 相手} 以外をdropする', () => {
    expect(gateSttEvent(event('me', true, 'ja'), 'ja', 'en')).toBe('accept')
    expect(gateSttEvent(event('me', false, 'english'), 'ja', 'en')).toBe('accept')
    expect(gateSttEvent(event('me', true, 'zh', '我们进行预算审查'), 'ja', 'en')).toBe('drop')
  })

  it('me×autoは正規化可能な対応言語をacceptする', () => {
    expect(gateSttEvent(event('me', true, 'zh', '我们进行预算审查'), 'ja', 'auto')).toBe('accept')
    expect(gateSttEvent(event('me', false, 'English'), 'ja', 'auto')).toBe('accept')
  })
})

describe('S45-2: 言語ラベルの本文スクリプト補正(短発話のwhisper誤ラベル)', () => {
  it('実測ケース: 日本語本文にlang=ko → 本文優先で受理する', () => {
    // stress00実測(2026-08-23): 1.4秒の日本語相槌がlang=koで届き、meゲートが破棄した
    expect(
      gateSttEvent(
        { speaker: 'me', isFinal: true, lang: 'ko', text: 'お客様という言い方ができる。' },
        'ja',
        'en'
      )
    ).toBe('accept')
  })

  it('漢字のみの本文はja/zh判別不能なのでラベルを上書きしない', () => {
    // ja本文(漢字のみ)にlang=ja → zhへ誤補正してはならない
    expect(
      gateSttEvent({ speaker: 'me', isFinal: true, lang: 'ja', text: '半導体加工' }, 'ja', 'en')
    ).toBe('accept')
  })

  it('本当にハングルの本文はkoのまま(meの対象外言語として破棄)', () => {
    expect(
      gateSttEvent({ speaker: 'me', isFinal: true, lang: 'ko', text: '안녕하세요' }, 'ja', 'en')
    ).toBe('drop')
  })

  it('ラテン文字の本文はラベルを上書きしない(未対応言語ゲートS1-6を保つ)', () => {
    // is/de/fr等の未対応言語はラテン文字なので、enへの補正はS1-6を無効化する。
    // ラテン本文は常にラベルどおりに扱う
    expect(
      gateSttEvent(
        { speaker: 'me', isFinal: true, lang: 'is', text: 'Thetta er profun i dag' },
        'ja',
        'en'
      )
    ).toBe('drop')
  })
})
