import { describe, expect, it } from 'vitest'
import { appleVoiceUsable } from '../src/main/pipeline/tts/appleTts'

describe('S27-10: appleVoiceUsable(Apple声の採用判定)', () => {
  it('minQuality=enhancedではcompact(default)声を採用しない', () => {
    expect(appleVoiceUsable('default', 'enhanced')).toBe(false)
    expect(appleVoiceUsable('enhanced', 'enhanced')).toBe(true)
    expect(appleVoiceUsable('premium', 'enhanced')).toBe(true)
  })

  it('声が見つからない(null)は常に不採用=縮退', () => {
    expect(appleVoiceUsable(null, 'default')).toBe(false)
  })

  it('minQuality=premiumはpremiumのみ採用', () => {
    expect(appleVoiceUsable('enhanced', 'premium')).toBe(false)
    expect(appleVoiceUsable('premium', 'premium')).toBe(true)
  })
})
