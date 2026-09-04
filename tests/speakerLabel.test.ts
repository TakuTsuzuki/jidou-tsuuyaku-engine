import { describe, expect, it } from 'vitest'
import { displaySpeakerLabel } from '@shared/speakerLabel'

describe('利用者向け話者表示', () => {
  it('低信頼の内部センチネルS?をUIへ漏らさない', () => {
    expect(displaySpeakerLabel('S?')).toBe('相手')
    expect(displaySpeakerLabel('')).toBe('相手')
  })

  it('確定済み匿名話者は安定した番号で表示する', () => {
    expect(displaySpeakerLabel('S1')).toBe('相手 1')
    expect(displaySpeakerLabel('S2')).toBe('相手 2')
    expect(displaySpeakerLabel('me')).toBe('自分')
  })

  it('将来の名前付き話者は壊さない', () => {
    expect(displaySpeakerLabel('田中さん')).toBe('田中さん')
  })

  it('英語UIでは匿名話者と自分を英語で表示する', () => {
    expect(displaySpeakerLabel('S?', 'en')).toBe('Other')
    expect(displaySpeakerLabel('S2', 'en')).toBe('Other 2')
    expect(displaySpeakerLabel('me', 'en')).toBe('Me')
  })
})
