import { describe, expect, it } from 'vitest'
import {
  enterThresholdRms,
  initialVadState,
  updateVad,
  type VadConfig,
  type VadState
} from '../src/shared/vad'

const cfg: VadConfig = {
  preRollMs: 400,
  hangoverMs: 700,
  enterFloorRatio: 3.0,
  exitFloorRatio: 1.5,
  absMinRms: 250,
  absMaxRms: 500,
  noiseFloorAlpha: 0.05
}

const FRAME_MS = 50

function feed(s: VadState, rmsList: number[]): { state: VadState; edges: Array<'start' | 'end'> } {
  const edges: Array<'start' | 'end'> = []
  let state = s
  for (const rms of rmsList) {
    const r = updateVad(state, rms, FRAME_MS, cfg)
    state = r.state
    if (r.edge) edges.push(r.edge)
  }
  return { state, edges }
}

describe('S1-11: 適応VAD(ヒステリシス+ノイズフロアEMA)', () => {
  it('起動直後から小音量発話(RMS 300)を拾える(旧固定閾値500では全損だったケース)', () => {
    const r = updateVad(initialVadState(cfg), 300, FRAME_MS, cfg)
    expect(r.edge).toBe('start')
    expect(r.voiced).toBe(true)
  })

  it('騒がしい環境ではフロアが追従し、環境ノイズで誤起動しない', () => {
    // 背景ノイズRMS 200が続く → フロア上昇 → 閾値が上限500へクランプ
    let { state } = feed(initialVadState(cfg), Array(100).fill(200))
    expect(enterThresholdRms(state, cfg)).toBe(cfg.absMaxRms)
    // ノイズと同レベルの音では開始しない
    const r = updateVad(state, 400, FRAME_MS, cfg)
    expect(r.edge).toBeNull()
  })

  it('開始閾値は絶対上限(旧固定値500)を超えない=旧実装より拾えなくなる退行がない', () => {
    const { state } = feed(initialVadState(cfg), Array(200).fill(450))
    expect(enterThresholdRms(state, cfg)).toBeLessThanOrEqual(cfg.absMaxRms)
  })

  it('発話中の短い無音(hangover未満)では切れない(ヒステリシス)', () => {
    const start = updateVad(initialVadState(cfg), 400, FRAME_MS, cfg)
    // 300ms無音(hangover 700ms未満)→ 発話継続
    const { state, edges } = feed(start.state, Array(6).fill(0))
    expect(edges).toEqual([])
    expect(state.inSpeech).toBe(true)
    expect(state.silenceMs).toBe(300)
  })

  it('無音がhangover継続でend、silenceMsはリセット', () => {
    const start = updateVad(initialVadState(cfg), 400, FRAME_MS, cfg)
    const { state, edges } = feed(start.state, Array(14).fill(0))
    expect(edges).toEqual(['end'])
    expect(state.inSpeech).toBe(false)
    expect(state.silenceMs).toBe(0)
  })

  it('ノイズフロアは有声フレームで更新されない(発話で閾値が吊り上がらない)', () => {
    const s0 = initialVadState(cfg)
    const start = updateVad(s0, 400, FRAME_MS, cfg)
    const loud = updateVad(start.state, 5000, FRAME_MS, cfg)
    expect(loud.voiced).toBe(true)
    expect(loud.state.noiseFloor).toBe(start.state.noiseFloor)
  })

  it('VPIOダッキング相当: 背景が沈んでもフロアが下がり小音量発話を再び拾える', () => {
    // 通常環境(ノイズ150)で学習 → ダッキングで背景20へ → フロア低下 → RMS 260で開始
    let { state } = feed(initialVadState(cfg), Array(50).fill(150))
    ;({ state } = feed(state, Array(100).fill(20)))
    const r = updateVad(state, 260, FRAME_MS, cfg)
    expect(r.edge).toBe('start')
  })
})
