// v8送信側(docs/DESIGN-SENDSIDE-V8.md): 48k統一取込の整数比ダウンサンプルと
// EpiAgent方式ゼロフィルゲート(S8-16/S7-19)
import { describe, expect, it } from 'vitest'
import { downsample48to16, downsample48to24, rmsInt16 } from '@shared/pcm'
import { InputGate } from '@shared/inputGate'

function tone(freq: number, rate: number, ms: number, amp = 10000): Int16Array {
  const n = Math.round((rate * ms) / 1000)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) out[i] = Math.round(amp * Math.sin((2 * Math.PI * freq * i) / rate))
  return out
}

describe('S7-19 downsample48to24 / downsample48to16(整数比・情報を落とすだけの変換)', () => {
  it('長さが正確に1/2・1/3になる', () => {
    const input = tone(440, 48000, 50)
    expect(downsample48to24(input).length).toBe(input.length / 2)
    expect(downsample48to16(input).length).toBe(input.length / 3)
  })

  it('可聴帯のトーンのエネルギーを保存する(±20%)', () => {
    const input = tone(1000, 48000, 100)
    const r0 = rmsInt16(input)
    expect(rmsInt16(downsample48to24(input))).toBeGreaterThan(r0 * 0.8)
    expect(rmsInt16(downsample48to24(input))).toBeLessThan(r0 * 1.2)
    expect(rmsInt16(downsample48to16(input))).toBeGreaterThan(r0 * 0.8)
    expect(rmsInt16(downsample48to16(input))).toBeLessThan(r0 * 1.2)
  })

  it('無音は無音のまま', () => {
    const silent = new Int16Array(4800)
    expect(rmsInt16(downsample48to24(silent))).toBe(0)
    expect(rmsInt16(downsample48to16(silent))).toBe(0)
  })
})

describe('S8-16 InputGate(EpiAgent方式: 閉時はゼロで時間軸を維持。既定OFF)', () => {
  const frame = (rms: number, samples = 800): Int16Array => new Int16Array(samples).fill(rms)

  it('threshold=0(既定)は素通し', () => {
    const gate = new InputGate({ thresholdRms: 0, holdMs: 700 })
    const input = frame(100)
    expect(gate.process(input, 50)).toBe(input)
  })

  it('閾値未満は同じ長さのゼロフレームに置換する(切り詰めない)', () => {
    const gate = new InputGate({ thresholdRms: 500, holdMs: 700 })
    const out = gate.process(frame(100), 50)
    expect(out.length).toBe(800)
    expect(rmsInt16(out)).toBe(0)
  })

  it('閾値以上で開き、hold時間中は無音でも素通しする', () => {
    const gate = new InputGate({ thresholdRms: 500, holdMs: 700 })
    expect(rmsInt16(gate.process(frame(1000), 50))).toBeGreaterThan(0)
    // 直後の無音はholdで素通し
    const quiet = frame(100)
    expect(gate.process(quiet, 50)).toBe(quiet)
    // holdを超えたらゼロ置換
    for (let i = 0; i < 14; i++) gate.process(frame(100), 50) // 700ms経過
    expect(rmsInt16(gate.process(frame(100), 50))).toBe(0)
  })

  it('ピークが閾値の4倍を超えたらRMSが低くても開く(EpiAgent互換)', () => {
    const gate = new InputGate({ thresholdRms: 500, holdMs: 700 })
    const spiky = new Int16Array(800)
    spiky[0] = 2100 // peak > 500*4, RMSは低い
    const out = gate.process(spiky, 50)
    expect(out).toBe(spiky)
  })
})

describe('S7-19(v2) applyGainInt16(STTレーン専用ゲイン)', () => {
  it('増幅とクランプ', async () => {
    const { applyGainInt16 } = await import('@shared/pcm')
    const out = applyGainInt16(new Int16Array([100, -100, 30000]), 6)
    expect(Array.from(out)).toEqual([600, -600, 32767])
  })
})
