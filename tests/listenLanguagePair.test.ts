import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listenLanguagePair } from '@shared/languagePreferences'

/**
 * D-3(監査 2026-09-29)/CORE-5: 言語設定から認識・訳の言語の組を導く規則は1つだけ。
 * 旧実装は main(相手が未選択なら自分の言語)・画面(相手が未選択なら 'auto' → 自分の発話の訳先を英語に決め打ち)・
 * 字幕(自分の言語の既定 'ja')がそれぞれ別の既定値で解釈していた。
 */
describe('listenLanguagePair', () => {
  it('準備済みで両方選べるなら、そのままの組', () => {
    expect(listenLanguagePair({ hydration: 'ready', preferences: { selfLanguage: 'ja', otherLanguage: 'zh-Hans' } }))
      .toEqual({ myLang: 'ja', meetingLang: 'zh' })
  })

  it('相手の言語が未選択なら、相手chも自分の言語で聞く(auto にしない)', () => {
    expect(listenLanguagePair({ hydration: 'ready', preferences: { selfLanguage: 'ko', otherLanguage: null } }))
      .toEqual({ myLang: 'ko', meetingLang: 'ko' })
  })

  it('読込前・読込失敗・選べない自分の言語は、main と画面で同じ既定の組になる', () => {
    const fallback = listenLanguagePair({ hydration: 'loading', preferences: { selfLanguage: 'ja', otherLanguage: 'en' } })
    expect(listenLanguagePair({ hydration: 'read_error', preferences: { selfLanguage: 'ja', otherLanguage: 'en' } })).toEqual(fallback)
    expect(listenLanguagePair({ hydration: 'ready', preferences: { selfLanguage: 'hi' as never, otherLanguage: null } })).toEqual(fallback)
    expect(fallback.myLang).toBe(fallback.meetingLang)
  })

  it('main・画面・字幕は同じ関数で導く(各所で既定値を再解釈しない)', () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
    for (const path of ['src/main/runtime/AudioRuntime.ts', 'src/renderer/src/App.tsx', 'src/renderer/src/components/CaptionRail.tsx']) {
      const source = read(path)
      expect(source, path).toContain('listenLanguagePair(')
      expect(source, path).not.toMatch(/isSelectableLanguageId\((self|selfLanguage|other|otherLanguage|selected)\)\s*\?\s*toWireV1/u)
    }
  })
})
