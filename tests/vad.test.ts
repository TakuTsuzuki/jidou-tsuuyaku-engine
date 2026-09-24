import { describe, expect, it } from 'vitest'
import {
  enterThresholdRms,
  initialVadState,
  updateVad,
  type VadConfig,
  type VadState
} from '../experimental/whisper/vad'

const cfg: VadConfig = {
  preRollMs: 400,
  hangoverMs: 700,
  enterFloorRatio: 3.0,
  exitFloorRatio: 1.5,
  absMinRms: 250,
  absMaxRms: 500,
  noiseFloorAlpha: 0.05,
  floorHoldMaxMs: 8000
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

describe('S34-1: inSpeechロック解消(AP-21。フロア再推定+exit閾値のフロア直結)', () => {
  it('起動直後の定常床ノイズでinSpeechに入っても、滞留上限でフロア再推定されendが出る', () => {
    // AP-21実測の形: 起動フレームからノイズ(STT_LANE_GAIN後 RMS 300)がenter閾値(初期250)を
    // 超え続ける。旧実装ではフロアが二度と更新されず、25s強制分割でしか切れなかった
    const frames = Math.ceil((cfg.floorHoldMaxMs + cfg.hangoverMs) / FRAME_MS) + 10
    const { state, edges } = feed(initialVadState(cfg), Array(frames).fill(300))
    expect(edges).toEqual(['start', 'end'])
    expect(state.inSpeech).toBe(false)
    // 再推定後はフロア≒ノイズなので、同じノイズでは再起動しない(enter閾値が上抜ける)
    const r = updateVad(state, 300, FRAME_MS, cfg)
    expect(r.edge).toBeNull()
    expect(enterThresholdRms(state, cfg)).toBeGreaterThan(300)
  })

  it('再推定は実発話を切らない: RMS谷(子音・息継ぎ)のある発話は滞留上限を超えても継続', () => {
    // 実発話はフレームRMSが揺れる(谷が定常的に入る)。滞留中の最小有声RMSを新フロアに
    // するため、exit閾値は谷レベル×比までしか上がらず、発話本体(2000)は切れない
    const pattern: number[] = []
    while (pattern.length * FRAME_MS < cfg.floorHoldMaxMs * 2) {
      pattern.push(2000, 2000, 2000, 2000, 300)
    }
    const { state, edges } = feed(initialVadState(cfg), pattern)
    expect(edges).toEqual(['start'])
    expect(state.inSpeech).toBe(true)
  })

  it('exit閾値はenter閾値を超えない(フロアが高くても、入れた発話を即座に無音扱いしない)', () => {
    // 非有声でフロアを400へ学習 → enter閾値は上限500へクランプ。550の発話は入る。
    // フロア×exit比=600がexit閾値になると入った瞬間から無音扱いになるため、上限=enter閾値
    let { state } = feed(initialVadState(cfg), Array(200).fill(400))
    expect(enterThresholdRms(state, cfg)).toBe(cfg.absMaxRms)
    const { state: after, edges } = feed(state, Array(20).fill(550))
    expect(edges).toEqual(['start'])
    expect(after.inSpeech).toBe(true)
    expect(after.silenceMs).toBe(0)
  })

  it('exit閾値はフロアに直結する: enter閾値が上限クランプされてもexit閾値は頭打ちしない', () => {
    // 旧実装はexitTh=enterTh×比で、enterThが上限500にクランプされるとexitThが250で頭打ち。
    // フロア250に適応済みでも、発話後にノイズ300(>250)が続くと滞留上限までロックした。
    // フロア直結なら exitTh=250×1.5=375 が壁になり、300はhangoverで即切れる
    let { state } = feed(initialVadState(cfg), Array(200).fill(250)) // フロア≒250
    const start = updateVad(state, 2000, FRAME_MS, cfg)
    expect(start.edge).toBe('start')
    const { edges } = feed(start.state, Array(20).fill(300))
    expect(edges).toEqual(['end'])
  })
})
