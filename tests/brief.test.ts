import { describe, expect, it } from 'vitest'
import { formatGlossary, parseGlossary } from '@shared/brief'

describe('R12: 会議ブリーフの用語集パース', () => {
  it('「原語 = 訳語」の行をパースする', () => {
    expect(parseGlossary('Epistra = エピストラ\nPMF = プロダクトマーケットフィット')).toEqual([
      { term: 'Epistra', translation: 'エピストラ' },
      { term: 'PMF', translation: 'プロダクトマーケットフィット' }
    ])
  })

  it('空行・=なし行・片側空の行は無視する', () => {
    expect(parseGlossary('\nno-separator\n= only-right\nleft-only =\n  \nA = B')).toEqual([
      { term: 'A', translation: 'B' }
    ])
  })

  it('訳語側に=を含む行は最初の=で分割する', () => {
    expect(parseGlossary('式 = a=b')).toEqual([{ term: '式', translation: 'a=b' }])
  })

  it('formatGlossaryと相互変換できる', () => {
    const glossary = [
      { term: 'LLM', translation: '大規模言語モデル' },
      { term: 'STT', translation: '音声認識' }
    ]
    expect(parseGlossary(formatGlossary(glossary))).toEqual(glossary)
  })
})
