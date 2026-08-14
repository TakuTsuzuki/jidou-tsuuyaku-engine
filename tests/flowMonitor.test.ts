import { describe, expect, it } from 'vitest'
import { FlowMonitor, type FlowSnapshot } from '@shared/flowMonitor'

const snapshot = (atMs: number, patch: Partial<FlowSnapshot> = {}): FlowSnapshot => ({
  atMs,
  micFramesIn: 0,
  // 既定はmicと同値(=有声)。無音保留のケースだけ明示的に据え置く
  voicedFramesIn: patch.micFramesIn ?? 0,
  gateFramesOut: 0,
  rtAudioBytesIn: 0,
  playerChunksOut: 0,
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

  it('S14-2(v2): 有声フレームが増加してgate出力が8秒増えないとgate-blockedを発火する', () => {
    const monitor = new FlowMonitor()

    monitor.observe(snapshot(0))
    expect(monitor.observe(snapshot(2_000, { micFramesIn: 1 }))).toEqual([])
    expect(monitor.observe(snapshot(7_999, { micFramesIn: 2 }))).toEqual([])
    expect(monitor.observe(snapshot(8_000, { micFramesIn: 3 }))).toContain('gate-blocked')
  })

  it('S14-2(v2)回帰: 無音フレームだけが流れる区間(ユーザーが黙っている)では発火しない', () => {
    // 実地 2026-08-08: 旧v1は全フレーム数で判定したため、正当な無音保留を「堰き止め」と
    // 誤判定し、ゲートを永久バイパスへ倒していた
    const monitor = new FlowMonitor()

    monitor.observe(snapshot(0, { micFramesIn: 1, voicedFramesIn: 1, gateFramesOut: 1 }))
    // 以後、フレームは届き続けるが全て無音(voicedFramesInが増えない)
    expect(
      monitor.observe(snapshot(4_000, { micFramesIn: 80, voicedFramesIn: 1, gateFramesOut: 1 }))
    ).toEqual([])
    expect(
      monitor.observe(snapshot(9_000, { micFramesIn: 180, voicedFramesIn: 1, gateFramesOut: 1 }))
    ).toEqual([])
    expect(
      monitor.observe(snapshot(15_000, { micFramesIn: 300, voicedFramesIn: 1, gateFramesOut: 1 }))
    ).toEqual([])
  })

  // S14-2(v4/S33-4b): 旧「worklet投入」(renderer報告)はネイティブ再生の受領カウンタ
  // playerChunksOut(main→audio-playへ受け付けたチャンク数)へ置換。判定の性質は同じ:
  // 「翻訳音声は受信しているのに再生側が受け付けていない」を5秒で検知する
  it('rt受信が増加してネイティブ再生の受領が5秒停滞するとplayback-stalledを発火する', () => {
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
            playerChunksOut: n
          })
        )
      ).toEqual([])
    }

    monitor.reset()
    monitor.observe(snapshot(20_000))
    expect(monitor.observe(snapshot(25_000))).toEqual(['mic-stalled'])
  })
})
