import { describe, expect, it } from 'vitest'
import { maxNormalizedPcmCorrelation } from '@shared/crossLanePcm'

const cfg = {
  sampleRate: 16_000,
  threshold: 0.75,
  maxLagMs: 500,
  lagStepMs: 20,
  downsampleFactor: 8,
  minEvidenceMs: 400,
  maxEvidenceMs: 4_000
}

function sourceSignal(seconds = 2): Int16Array {
  const out = new Int16Array(cfg.sampleRate * seconds)
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.round(
      7_000 * Math.sin(i * 0.071) +
      3_000 * Math.sin(i * 0.017 + 0.4) +
      ((i * 7919) % 997) - 498
    )
  }
  return out
}

describe('S58-2 bounded cross-lane PCM identity', () => {
  it('scaled/delayed同一sourceは高相関として証明する', () => {
    const source = sourceSignal()
    const delayed = new Int16Array(source.length)
    const delay = 1_600 // 100ms
    for (let i = delay; i < delayed.length; i++) delayed[i] = Math.round(source[i - delay] * 0.2)
    expect(maxNormalizedPcmCorrelation(source, delayed, cfg)).toBeGreaterThanOrEqual(cfg.threshold)
  })

  it('同じ長さでも音響的に独立した発話fixtureは相関証拠にしない', () => {
    const left = sourceSignal()
    const right = new Int16Array(left.length)
    for (let i = 0; i < right.length; i++) {
      right[i] = Math.round(6_000 * Math.sin(i * 0.043 + 1.2) + 2_500 * Math.sin(i * 0.013))
    }
    expect(maxNormalizedPcmCorrelation(left, right, cfg)).toBeLessThan(cfg.threshold)
  })

  it('silenceと短すぎるPCMはidentity証拠なしへfail-openする', () => {
    expect(maxNormalizedPcmCorrelation(new Int16Array(16_000), new Int16Array(16_000), cfg)).toBe(0)
    expect(maxNormalizedPcmCorrelation(sourceSignal().slice(0, 1_000), sourceSignal().slice(0, 1_000), cfg)).toBe(0)
  })
})
