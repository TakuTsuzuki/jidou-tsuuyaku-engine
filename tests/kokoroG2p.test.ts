import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { appRoot } from '../src/main/paths'
import { enG2p, normalizeEnglishText } from '../src/main/pipeline/tts/kokoro/enG2p'
import { jaG2p, kanaToIpa } from '../src/main/pipeline/tts/kokoro/jaG2p'
import {
  japaneseNumberToKanji,
  normalizeJapaneseNumbers
} from '../src/main/pipeline/tts/kokoro/jaNumber'
import { zhG2p } from '../src/main/pipeline/tts/kokoro/zhG2p'

describe('S20-7 jaG2p (misaki cutlet互換)', () => {
  it.each([
    ['こんにちは', 'koɲɲiʨiβa'],
    ['きょう', 'kʲoː'],
    // HEPBURN表は単独「き」もkʲi、「す」はsɨと定義する。
    ['きって', 'kʲiʔte'],
    ['スーパー', 'sɨːpaː']
  ])('%sをcutlet IPAへ変換する', async (text, expected) => {
    expect(await jaG2p(text)).toBe(expected)
  })

  it.each([
    ['あんぱ', 'ampa'],
    ['あんか', 'aŋka'],
    ['あんに', 'aɲɲi'],
    ['あんた', 'anta'],
    ['あんあ', 'aɴa']
  ])('撥音の後続音文脈を処理する: %s', (kana, expected) => {
    expect(kanaToIpa(kana)).toBe(expected)
  })

  it('数字を0〜9999兆と小数点まで読み下せる漢数字へ変換する', () => {
    expect(japaneseNumberToKanji('0')).toBe('零')
    expect(japaneseNumberToKanji('105')).toBe('百五')
    expect(japaneseNumberToKanji('1234')).toBe('千二百三十四')
    expect(japaneseNumberToKanji('9999999999999999')).toBe(
      '九千九百九十九兆九千九百九十九億九千九百九十九万九千九百九十九'
    )
    expect(normalizeJapaneseNumbers('価格は１２３．０５円')).toBe('価格は百二十三点零五円')
  })

  it('日本語句読点をKokoroの記号へ写す', async () => {
    expect(await jaG2p('こんにちは、きょう？')).toBe('koɲɲiʨiβa,kʲoː?')
  })
})

describe('S20-7 zhG2p (misaki transcription互換)', () => {
  it.each([
    ['妈', 'ma→'],
    ['你好', 'ni↓xau↓'],
    ['你好，妈妈！', 'ni↓xau↓, ma→ma!']
  ])('%sを声調記号付きIPAへ変換する', (text, expected) => {
    expect(zhG2p(text)).toBe(expected)
  })
})

describe('S20-7 enG2p (espeak-ng WASM)', () => {
  it('数字・通貨・時刻をkokoro.jsと同じ前処理で展開する', () => {
    expect(normalizeEnglishText('It was 1999 at 9:05, and cost $12.50.')).toBe(
      'It was 19 99 at 9 oh 5, and cost 12 dollars and 50 cents.'
    )
  })

  it('短文をKokoro vocab内の音素だけへ変換する', async () => {
    const tokenizer = JSON.parse(
      await readFile(`${appRoot}/data/models/kokoro/tokenizer.json`, 'utf8')
    ) as { model: { vocab: Record<string, number> } }
    const phonemes = await enG2p('Hello world.')
    expect(phonemes.length).toBeGreaterThan(0)
    expect([...phonemes].filter((char) => tokenizer.model.vocab[char] === undefined)).toEqual([])
  })
})
