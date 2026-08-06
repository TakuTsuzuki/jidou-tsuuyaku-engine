// R16/S10: 話者分離V1のサンプル時刻リングバッファと2クラスタ純ロジック
import { describe, expect, it } from 'vitest'
import { assign, emptyClusterState, type ClusterConfig } from '../src/main/pipeline/diarize/cluster'
import { PcmRingBuffer } from '../src/main/pipeline/diarize/ringBuffer'

const highQuality: ClusterConfig = {
  similarThreshold: 0.75,
  margin: 0.05,
  emaAlpha: 0.2,
  highQuality: true
}

function pcm(values: number[]): Buffer {
  const out = Buffer.alloc(values.length * 2)
  values.forEach((value, index) => out.writeInt16LE(value, index * 2))
  return out
}

function samples(buf: Buffer): number[] {
  return Array.from({ length: buf.length / 2 }, (_, index) => buf.readInt16LE(index * 2))
}

describe('R16/S10 ringBuffer: サンプル数ベースのslice境界', () => {
  it('前後marginを付け、保持範囲の内側をend-exclusiveで切り出す', () => {
    const ring = new PcmRingBuffer(1_000, 2)
    ring.push(pcm(Array.from({ length: 1_000 }, (_, i) => i)))
    ring.push(pcm(Array.from({ length: 1_000 }, (_, i) => 1_000 + i)))
    ring.push(pcm(Array.from({ length: 1_000 }, (_, i) => 2_000 + i)))

    const sliced = ring.slice(1_500, 2_500, 100)
    expect(samples(sliced)).toEqual(Array.from({ length: 1_200 }, (_, i) => 1_400 + i))
  })

  it('破棄済みの過去と未到来の未来を現在の保持境界へclampする', () => {
    const ring = new PcmRingBuffer(1_000, 1)
    ring.push(pcm(Array.from({ length: 2_000 }, (_, i) => i)))

    expect(samples(ring.slice(0, 3_000, 0))).toEqual(
      Array.from({ length: 1_000 }, (_, i) => 1_000 + i)
    )
    expect(ring.slice(2_500, 3_000, 0)).toHaveLength(0)
  })
})

describe('R16/S10 cluster: 2話者確定・曖昧判定・EMA品質ゲート', () => {
  it('S1確定→遠いベクトルでS2→両centroidに近い窓はS?', () => {
    const first = assign([1, 0], emptyClusterState(), highQuality)
    expect(first.label).toBe('S1')

    const second = assign([0.6, 0.8], first.state, highQuality)
    expect(second.label).toBe('S2')

    // 両centroidとのcosineが約0.894で閾値は超えるが、1位/2位差がmargin未満。
    const ambiguous = assign([2, 1], second.state, highQuality)
    expect(ambiguous.label).toBe('S?')
    expect(ambiguous.state.centroids).toEqual(second.state.centroids)
  })

  it.each([
    { highQuality: true, changed: true },
    { highQuality: false, changed: false }
  ])('高信頼=$highQualityのときEMA更新=$changed', ({ highQuality: quality, changed }) => {
    const seeded = assign([1, 0], emptyClusterState(), highQuality)
    const before = seeded.state.centroids.S1
    const result = assign([0.8, 0.6], seeded.state, { ...highQuality, highQuality: quality })

    expect(result.label).toBe('S1')
    expect(result.state.centroids.S1 === before).toBe(!changed)
    if (changed) {
      expect(result.state.centroids.S1).not.toEqual(before)
      expect(result.state.centroids.S1?.[0]).toBeCloseTo(0.9923, 3)
      expect(result.state.centroids.S1?.[1]).toBeCloseTo(0.124, 3)
    }
  })

  it('最初の低品質窓ではclusterを作らない', () => {
    const result = assign([1, 0], emptyClusterState(), { ...highQuality, highQuality: false })
    expect(result.label).toBe('S?')
    expect(result.state).toEqual(emptyClusterState())
  })
})
