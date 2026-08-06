// S1-2/S1-7: STT共通ノイズゲート(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { isNoiseText } from '@shared/segmentMerge'

describe('S1-2/S1-7 isNoiseText', () => {
  it.each(['*Wooft*', '(犬の鳴き声)', '[BLANK_AUDIO]', '【笑】'])(
    '全体が効果音表記の %s は破棄する',
    (text) => {
      expect(isNoiseText(text)).toBe(true)
    }
  )

  it.each([
    '通常の発話です。',
    'Use the (new) API.',
    '今日は（笑）確認します。',
    '配列 [a, b] を使います。'
  ])('通常文 %s は残す', (text) => {
    expect(isNoiseText(text)).toBe(false)
  })

  it.each(['', '   ', '[MUSIC]', '[inaudible]', '[silence]', 'ご視聴ありがとうございました。', 'Thank you.'])(
    '既存Whisper定型ノイズ %j は破棄する',
    (text) => {
      expect(isNoiseText(text)).toBe(true)
    }
  )
})
