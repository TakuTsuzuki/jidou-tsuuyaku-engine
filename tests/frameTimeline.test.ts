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

  it('pipeの配送停止は音声の欠落とみなさず、連続PCMの時刻を維持する', () => {
    let generation = 0
    const timeline = new AudioFrameTimeline(() => ++generation)
    expect(timeline.stampBurst(1, 1_000)[0].streamGeneration).toBe(1)
    expect(timeline.stampBurst(1, 1_050)[0].discontinuity).toBe(false)
    expect(timeline.stampBurst(1, 2_000)).toEqual([
      { streamGeneration: 1, sequence: 2, audioTimeMs: 1_100, discontinuity: false }
    ])
  })

  it('30分後の1秒の配送停止とlane別のpipe分割でも時刻差を残さない', () => {
    let remoteGeneration = 0
    let micGeneration = 0
    const remote = new AudioFrameTimeline(() => ++remoteGeneration)
    const mic = new AudioFrameTimeline(() => ++micGeneration)
    for (let index = 0; index < 36_000; index += 1) {
      remote.stampBurst(1, 1_000 + index * 50)
      mic.stampBurst(1, 1_000 + index * 50)
    }
    const resumedAt = 1_000 + 36_019 * 50
    // 同じ1秒のPCMがremoteは一括、48k micは別々のpipe readで届く。
    const far = remote.stampBurst(20, resumedAt)
    const near = [...mic.stampBurst(6, resumedAt), ...mic.stampBurst(14, resumedAt)]
    expect(near).toEqual(far)
    for (let index = 1; index <= 1_200; index += 1) {
      expect(mic.stampBurst(1, resumedAt + index * 50))
        .toEqual(remote.stampBurst(1, resumedAt + index * 50))
    }
  })
})
