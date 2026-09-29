import { describe, expect, it } from 'vitest'
import {
  isSpeakerPlaceholder,
  minutesSpeakerLabel,
  replaceUnknownSpeakerSentinel,
  speakerForLabel
} from '@shared/speakerLabel'

/**
 * N4(監査 2026-09-29)/CORE-5/S5-3c: 議事録の話者名は議事録の言語で出す。旧実装は ja 以外を英語に決め打ちし、
 * 中国語の議事録に "Other提出了方案" と書いていた(各言語のカタログには訳がある)。
 */
describe('議事録の話者名は議事録の言語', () => {
  it('ja/en 以外でも、その言語の表示名で出す', () => {
    expect(minutesSpeakerLabel('S?', 'zh')).toBe('对方')
    expect(minutesSpeakerLabel('S1', 'ko')).toBe('상대방 1')
    expect(minutesSpeakerLabel('me', 'es')).toBe('Yo')
    expect(minutesSpeakerLabel('S?', 'ja')).toBe('相手')
    expect(minutesSpeakerLabel('S2', 'en')).toBe('Other 2')
  })

  it('本文に書かれた S? も議事録の言語の表示名へ置き換える', () => {
    expect(replaceUnknownSpeakerSentinel('S? 提出了方案', 'zh')).toBe('对方提出了方案')
    expect(replaceUnknownSpeakerSentinel('S? は予算を確認した', 'ja')).toBe('相手は予算を確認した')
  })

  it('LLM がどの言語の表示名で返しても内部 ID へ戻し、人名として採らない', () => {
    expect(speakerForLabel('对方 1', ['S1', 'S2'])).toBe('S1')
    expect(speakerForLabel('상대방 2', ['S1', 'S2'])).toBe('S2')
    expect(speakerForLabel('我', ['me', 'S1'])).toBe('me')
    expect(isSpeakerPlaceholder('对方')).toBe(true)
    expect(isSpeakerPlaceholder('Otro 3')).toBe(true)
    expect(isSpeakerPlaceholder('田中')).toBe(false)
  })
})
