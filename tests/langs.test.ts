// S1-4 言語正規化 / S2-1 翻訳ターゲット決定(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { normalizeLang, translationTargets } from '@shared/langs'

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

describe('S2-1 translationTargets: 原文以外の {ja,en}∪{myLang} を全生成', () => {
  it('en原文/自分ja → [ja]', () => {
    expect(translationTargets('en', 'ja')).toEqual(['ja'])
  })
  it('ja原文/自分ja → [en](自言語でもenは必ず作る=日英併記)', () => {
    expect(translationTargets('ja', 'ja')).toEqual(['en'])
  })
  it('zh原文/自分ja → [ja, en]', () => {
    expect(translationTargets('zh', 'ja')).toEqual(['ja', 'en'])
  })
  it('言語不明(auto)/自分ja → [ja, en]', () => {
    expect(translationTargets('auto', 'ja')).toEqual(['ja', 'en'])
  })
  it('en原文/自分zh → [ja, zh]', () => {
    expect(translationTargets('en', 'zh')).toEqual(['ja', 'zh'])
  })
  it('重複しない', () => {
    for (const t of [translationTargets('en', 'en'), translationTargets('ja', 'en')]) {
      expect(new Set(t).size).toBe(t.length)
    }
  })
})
