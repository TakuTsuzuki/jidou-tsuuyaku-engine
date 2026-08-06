// S14-4: 送出信号のギャップ検出と原因の自動診断(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { diagnoseOutputGap, GapDetector } from '@shared/signalGap'

const cfg = { voicedRms: 0.004, gapMinMs: 120, gapMaxMs: 2000 }
const V = 0.05 // 有声
const S = 0.0001 // 無音

describe('S14-4 GapDetector', () => {
  it('発話中の120ms以上の落ち込みを穴として検出する', () => {
    const d = new GapDetector(cfg)
    expect(d.observe(0, V)?.type).toBe('speech-start')
    d.observe(100, V)
    d.observe(200, S)
    d.observe(300, S)
    const ev = d.observe(400, V)
    expect(ev).toEqual({ type: 'gap', atMs: 400, gapMs: 200 })
    expect(d.gaps).toBe(1)
  })

  it('gapMin未満の短い落ち込み(句読点の間)は穴にしない', () => {
    const d = new GapDetector(cfg)
    d.observe(0, V)
    d.observe(100, S)
    expect(d.observe(200, V)).toBeNull() // 100ms < 120ms
    expect(d.gaps).toBe(0)
  })

  it('gapMaxを超えた無音は発話終了(穴ではない)', () => {
    const d = new GapDetector(cfg)
    d.observe(0, V)
    d.observe(100, S)
    expect(d.observe(2200, S)?.type).toBe('speech-end')
    expect(d.observe(2300, V)?.type).toBe('speech-start') // 新しい発話
    expect(d.gaps).toBe(0)
  })

  it('発話開始前の無音は何も発火しない/resetで穴カウントが戻る', () => {
    const d = new GapDetector(cfg)
    expect(d.observe(0, S)).toBeNull()
    d.observe(100, V)
    d.observe(200, S)
    d.observe(400, V)
    expect(d.gaps).toBe(1)
    d.reset()
    expect(d.gaps).toBe(0)
    expect(d.observe(500, V)?.type).toBe('speech-start')
  })
})

describe('S14-4 diagnoseOutputGap', () => {
  it('マイク側にも穴 → mic-input', () => {
    expect(diagnoseOutputGap(true, true)).toBe('mic-input')
    expect(diagnoseOutputGap(true, false)).toBe('mic-input')
  })
  it('マイク連続+アンダーラン増 → network-jitter', () => {
    expect(diagnoseOutputGap(false, true)).toBe('network-jitter')
  })
  it('どちらでもない → renderer-path', () => {
    expect(diagnoseOutputGap(false, false)).toBe('renderer-path')
  })
})
