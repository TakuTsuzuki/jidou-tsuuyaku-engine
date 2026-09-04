import { describe, expect, it } from 'vitest'
import { AudioFrameTimeline } from '../src/main/audio/frameTimeline'

describe('S64 capture-owned audio timeline', () => {
  it('同一pipe callbackのburstにも50msごとの別sequence/audio timeを付ける', () => {
    let generation = 6
    const timeline = new AudioFrameTimeline(() => ++generation)
    expect(timeline.stampBurst(3, 1_000)).toEqual([
      { streamGeneration: 7, sequence: 0, audioTimeMs: 900, discontinuity: true },
      { streamGeneration: 7, sequence: 1, audioTimeMs: 950, discontinuity: false },
      { streamGeneration: 7, sequence: 2, audioTimeMs: 1_000, discontinuity: false }
    ])
    // callback arrivalは200ms遅れてもsample cadenceをSSOTとして補正する。
    expect(timeline.stampBurst(1, 1_200)).toEqual([
      { streamGeneration: 7, sequence: 3, audioTimeMs: 1_050, discontinuity: false }
    ])
  })

  it('helper再起動は新しいstream generationのsequence 0になる', () => {
    let generation = 7
    expect(new AudioFrameTimeline(() => ++generation).stampBurst(1, 2_000)).toEqual([
      { streamGeneration: 8, sequence: 0, audioTimeMs: 2_000, discontinuity: true }
    ])
  })

  it('PCM stall後の再開は古いsample clockへ戻さず新しいdiscontinuityになる', () => {
    let generation = 0
    const timeline = new AudioFrameTimeline(() => ++generation)
    expect(timeline.stampBurst(1, 1_000)[0].streamGeneration).toBe(1)
    expect(timeline.stampBurst(1, 1_050)[0].discontinuity).toBe(false)
    expect(timeline.stampBurst(1, 2_000)).toEqual([
      { streamGeneration: 2, sequence: 0, audioTimeMs: 2_000, discontinuity: true }
    ])
  })
})
