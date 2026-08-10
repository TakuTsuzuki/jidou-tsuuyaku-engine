import { describe, expect, it } from 'vitest'
import { decideMtRoute } from '../src/main/pipeline/translate/appleMt'

const LANGUAGES = { ja: 'ja', en: 'en', zh: 'zh-Hans' }

describe('S21-8: decideMtRoute(Apple MTルーティング)', () => {
  it('字幕・source既知・ペア導入済みのみappleへ', () => {
    expect(
      decideMtRoute({
        mode: 'subtitle',
        sourceLang: 'ja',
        targetLang: 'en',
        languages: LANGUAGES,
        pairInstalled: true
      })
    ).toBe('apple')
  })

  it('speak整形はスタイル・文脈注入が必要なので常にLLM', () => {
    expect(
      decideMtRoute({
        mode: 'speak',
        sourceLang: 'ja',
        targetLang: 'en',
        languages: LANGUAGES,
        pairInstalled: true
      })
    ).toBe('llm')
  })

  it('source不明・同一言語・未対応言語・ペア未導入はLLM縮退', () => {
    const base = {
      mode: 'subtitle' as const,
      targetLang: 'en',
      languages: LANGUAGES,
      pairInstalled: true
    }
    expect(decideMtRoute({ ...base, sourceLang: undefined })).toBe('llm')
    expect(decideMtRoute({ ...base, sourceLang: 'en' })).toBe('llm')
    expect(decideMtRoute({ ...base, sourceLang: 'ko' })).toBe('llm')
    expect(
      decideMtRoute({ ...base, sourceLang: 'ja', pairInstalled: false })
    ).toBe('llm')
  })

  it('R23: 非既定ペア(zh→ja)もルーティングは言語表参照のみで成立する', () => {
    expect(
      decideMtRoute({
        mode: 'subtitle',
        sourceLang: 'zh',
        targetLang: 'ja',
        languages: LANGUAGES,
        pairInstalled: true
      })
    ).toBe('apple')
  })
})
