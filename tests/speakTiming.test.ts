// S35 Phase2: me行(Speak発話)のstartMs/endMs実尺(docs/SPECS.md S35-3/S4-6)
import { describe, expect, it } from 'vitest'
import { resolveSpeakTimes } from '@shared/speakTiming'

describe('S35 resolveSpeakTimes: Speak由来me行の表示時刻', () => {
  it('録音区間つきfinal(逐次発話)は区間の実尺で確定し、endMsを凍結する', () => {
    const t = resolveSpeakTimes({
      isFinal: true,
      nowRelMs: 95_000, // 発話確定の通知はドレイン後=区間終了より遅れて届く
      window: { startRelMs: 60_000, endRelMs: 82_000 }
    })
    expect(t).toEqual({ startMs: 60_000, endMs: 82_000, freezeEndMs: true })
  })

  it('S4-6送達補正(区間なし・凍結済みid)は凍結したendMsを保つ(再生決着時刻で伸びない)', () => {
    const t = resolveSpeakTimes({
      isFinal: true,
      nowRelMs: 120_000, // 補正は再生決着後=数秒〜十数秒遅れる
      knownStartMs: 60_000,
      frozenEndMs: 82_000
    })
    expect(t).toEqual({ startMs: 60_000, endMs: 82_000, freezeEndMs: false })
  })

  it('区間なしのfinal(live S-T)は現在時刻まで=S17-9マージ再emitで実時間どおり延長される', () => {
    const first = resolveSpeakTimes({ isFinal: true, nowRelMs: 30_000, knownStartMs: 25_000 })
    expect(first).toEqual({ startMs: 25_000, endMs: 30_000, freezeEndMs: false })
    const merged = resolveSpeakTimes({ isFinal: true, nowRelMs: 41_000, knownStartMs: 25_000 })
    expect(merged.endMs).toBe(41_000)
  })

  it('partialは現在時刻を仮endにする(発話中の実時間表示)', () => {
    const t = resolveSpeakTimes({ isFinal: false, nowRelMs: 26_500, knownStartMs: 25_000 })
    expect(t).toEqual({ startMs: 25_000, endMs: 26_500, freezeEndMs: false })
  })

  it('初出はstartMs=nowで、endMs>=startMsを常に保証する', () => {
    const t = resolveSpeakTimes({ isFinal: true, nowRelMs: 10_000 })
    expect(t.startMs).toBe(10_000)
    expect(t.endMs).toBeGreaterThanOrEqual(t.startMs)
    // 逆行入力(クロック起点ズレ)でもendMs<startMsにしない
    const guard = resolveSpeakTimes({ isFinal: false, nowRelMs: 100, knownStartMs: 500 })
    expect(guard.endMs).toBeGreaterThanOrEqual(guard.startMs)
  })

  it('partialでも区間つきなら区間のstartを使う(既知startが最優先)', () => {
    const t = resolveSpeakTimes({
      isFinal: false,
      nowRelMs: 70_000,
      knownStartMs: 60_000,
      window: { startRelMs: 61_000, endRelMs: 69_000 }
    })
    expect(t.startMs).toBe(60_000) // 既知start(初回に記録済み)が勝つ
    expect(t.freezeEndMs).toBe(false) // 凍結はfinalのみ
  })
})
