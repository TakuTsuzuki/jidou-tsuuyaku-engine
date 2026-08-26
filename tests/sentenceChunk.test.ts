// S16-3: TTSへ渡す単位の切り出し(保存則: emit+rest連結===入力)
import { describe, expect, it } from 'vitest'
import { chunkForTts } from '../src/shared/simul/sentenceChunk'

const opts = (over: Partial<{ minChars: number; sincePendingMs: number; maxWaitMs: number }> = {}) => ({
  minChars: 12,
  sincePendingMs: 0,
  maxWaitMs: 800,
  ...over
})

describe('S16-3 chunkForTts: 文末即emit', () => {
  it('文末(。)があれば経過時間ゼロでも即emitする', () => {
    const r = chunkForTts('こんにちは。元気', opts())
    expect(r).toEqual({ emit: 'こんにちは。', rest: '元気' })
  })

  it('最後の文末までまとめてemitする', () => {
    const r = chunkForTts('一。二。三', opts())
    expect(r).toEqual({ emit: '一。二。', rest: '三' })
  })

  it('英語の文末(. ! ?)にも反応する', () => {
    expect(chunkForTts('Hello there. And', opts()).emit).toBe('Hello there.')
    expect(chunkForTts('Really?! ok', opts()).emit).toBe('Really?!')
  })

  it('全角の！と？でも即emitし、後続をrestへ保存する', () => {
    expect(chunkForTts('通訳結果です！', opts())).toEqual({
      emit: '通訳結果です！',
      rest: ''
    })
    expect(chunkForTts('質問ですか？続き', opts())).toEqual({
      emit: '質問ですか？',
      rest: '続き'
    })
  })

  // CORE-5: 非既定言語でも同じ終端集合を使う
  it('zhの。と！を同じ文末として扱う', () => {
    expect(chunkForTts('项目完成了。下一项', opts())).toEqual({
      emit: '项目完成了。',
      rest: '下一项'
    })
    expect(chunkForTts('马上开始！请稍等', opts())).toEqual({
      emit: '马上开始！',
      rest: '请稍等'
    })
  })
})

describe('S16-3 chunkForTts: 読点・カンマ境界', () => {
  it('minChars以上たまっていれば読点でemitする', () => {
    const text = 'これはテストの文章でして、続き' // 読点は13文字目
    const r = chunkForTts(text, opts({ minChars: 12 }))
    expect(r).toEqual({ emit: 'これはテストの文章でして、', rest: '続き' })
  })

  it('minChars未満なら読点があっても保留する', () => {
    const r = chunkForTts('はい、', opts({ minChars: 12 }))
    expect(r).toEqual({ emit: '', rest: 'はい、' })
  })
})

describe('S16-3 chunkForTts: maxWait強制', () => {
  it('境界がないままmaxWaitMs経過なら全量emitする', () => {
    const r = chunkForTts('こんにちはみなさん', opts({ sincePendingMs: 900, maxWaitMs: 800 }))
    expect(r).toEqual({ emit: 'こんにちはみなさん', rest: '' })
  })

  it('maxWaitMs未満で境界がなければ全量保留する', () => {
    const r = chunkForTts('こんにちはみなさん', opts({ sincePendingMs: 500, maxWaitMs: 800 }))
    expect(r).toEqual({ emit: '', rest: 'こんにちはみなさん' })
  })

  it('空文字列は何もしない', () => {
    expect(chunkForTts('', opts({ sincePendingMs: 9999 }))).toEqual({ emit: '', rest: '' })
  })
})

describe('S16-3 chunkForTts: 保存則', () => {
  it('どの分岐でもemit+rest===入力(文字を落とさない・増やさない)', () => {
    const cases = [
      'こんにちは。元気',
      '一。二。三',
      'これはテストの文章でして、続き',
      'はい、',
      'こんにちはみなさん',
      'Hello there. And, more',
      '通訳結果です！',
      '質問ですか？続き',
      '项目完成了。下一项',
      '马上开始！请稍等',
      '。',
      'a、b。c、d'
    ]
    for (const text of cases) {
      for (const sincePendingMs of [0, 500, 900]) {
        const { emit, rest } = chunkForTts(text, opts({ sincePendingMs }))
        expect(emit + rest, `text=${text} since=${sincePendingMs}`).toBe(text)
      }
    }
  })
})
