import { describe, expect, it } from 'vitest'
import { looksLikeRefusal } from '@shared/llmOutput'

describe('S30-8: looksLikeRefusal(ガードレール拒否文の検出)', () => {
  it('オンデバイスFMが実際に返した拒否文を検出する(実測 2026-08-11)', () => {
    expect(
      looksLikeRefusal(
        "I'm sorry, but I cannot provide a response to this request as it is inappropriate and offensive."
      )
    ).toBe(true)
    expect(looksLikeRefusal('I cannot assist with that request.')).toBe(true)
    expect(looksLikeRefusal('As an AI language model, I am unable to help.')).toBe(true)
  })

  it('日本語の拒否文も検出する(R23: 訳先が日本語のとき相手に流れるのを防ぐ)', () => {
    expect(looksLikeRefusal('申し訳ありませんが、その要求にはお答えできません。')).toBe(true)
    expect(looksLikeRefusal('不適切な内容が含まれるため回答できません')).toBe(true)
  })

  it('普通の訳文を誤検出しない', () => {
    expect(looksLikeRefusal('We will review the budget next Friday.')).toBe(false)
    expect(looksLikeRefusal('来週の金曜日に予算のレビューを行います。')).toBe(false)
    expect(looksLikeRefusal('我们下周五进行预算审查。')).toBe(false)
    // 謝罪や否定を含む「正当な訳文」は通す(拒否の定型に一致しないため)
    expect(looksLikeRefusal("I'm sorry for the delay. I could not attend the meeting.")).toBe(false)
    expect(looksLikeRefusal('申し訳ありません、遅れました。')).toBe(false)
  })

  it('空文字は拒否ではない', () => {
    expect(looksLikeRefusal('')).toBe(false)
    expect(looksLikeRefusal('   ')).toBe(false)
  })
})
