import { describe, expect, it } from 'vitest'
import { FlowMonitor, type FlowSnapshot } from '@shared/flowMonitor'

const snapshot = (atMs: number, patch: Partial<FlowSnapshot> = {}): FlowSnapshot => ({
  atMs,
  micFramesIn: 0,
  gateFramesOut: 0,
  rtAudioBytesIn: 0,
  rendererChunksOut: 0,
  workletPushed: 0,
  ...patch
})

describe('S14 FlowMonitor', () => {
  it('mic停滞5秒でmic-stalledを1回だけ発火する', () => {
    const monitor = new FlowMonitor()

    expect(monitor.observe(snapshot(0))).toEqual([])
    expect(monitor.observe(snapshot(4_999))).toEqual([])
    expect(monitor.observe(snapshot(5_000))).toEqual(['mic-stalled'])
    expect(monitor.observe(snapshot(10_000))).toEqual([])
  })

  it('micが増加してgate出力が8秒増えないとgate-blockedを発火する', () => {
    const monitor = new FlowMonitor()

    monitor.observe(snapshot(0))
    expect(monitor.observe(snapshot(2_000, { micFramesIn: 1 }))).toEqual([])
    expect(monitor.observe(snapshot(7_999, { micFramesIn: 2 }))).toEqual([])
    expect(monitor.observe(snapshot(8_000, { micFramesIn: 3 }))).toContain('gate-blocked')
  })

  it('rt受信が増加してworklet投入が5秒停滞するとplayback-stalledを発火する', () => {
    const monitor = new FlowMonitor()

    monitor.observe(snapshot(0))
    expect(monitor.observe(snapshot(2_000, { rtAudioBytesIn: 480 }))).toEqual([])
    expect(monitor.observe(snapshot(4_999, { rtAudioBytesIn: 960 }))).toEqual([])
    expect(monitor.observe(snapshot(5_000, { rtAudioBytesIn: 1_440 }))).toEqual([
      'playback-stalled'
    ])
  })

  it('全ホップ増加中は発火せず、reset後は同じissueを再発火できる', () => {
    const monitor = new FlowMonitor()

    monitor.observe(snapshot(0))
    for (let atMs = 2_000; atMs <= 10_000; atMs += 2_000) {
      const n = atMs / 2_000
      expect(
        monitor.observe(
          snapshot(atMs, {
            micFramesIn: n,
            gateFramesOut: n,
            rtAudioBytesIn: n * 480,
            rendererChunksOut: n,
            workletPushed: n
          })
        )
      ).toEqual([])
    }

    monitor.reset()
    monitor.observe(snapshot(20_000))
    expect(monitor.observe(snapshot(25_000))).toEqual(['mic-stalled'])
  })
})
