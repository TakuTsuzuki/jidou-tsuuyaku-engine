import { describe, expect, it } from 'vitest'
import { SilenceGate, type SilenceGateConfig } from '@shared/silenceGate'

const baseConfig: SilenceGateConfig = {
  holdMs: 100,
  releaseSilenceMs: 1200,
  minEnergyThreshold: 0.005,
  floorRatio: 3.0,
  bypassAfterMs: 8000,
  frameMs: 50
}

function pcmFrame(sample: number, samples = 8): ArrayBuffer {
  const frame = new ArrayBuffer(samples * Int16Array.BYTES_PER_ELEMENT)
  new Int16Array(frame).fill(sample)
  return frame
}

function isSilent(frame: ArrayBuffer): boolean {
  return Array.from(new Int16Array(frame)).every((sample) => sample === 0)
}

describe('SilenceGate (S8-11)', () => {
  it('holdMs=0なら全フレームを同一参照のまま素通しする', () => {
    const gate = new SilenceGate({ ...baseConfig, holdMs: 0 })
    const speech = pcmFrame(10_000)
    const silence = pcmFrame(0)

    expect(gate.push(speech)).toEqual([speech])
    expect(gate.push(silence)).toEqual([silence])
  })

  it('発話→hold未満の無音→発話では保留した無音を破棄して連結する', () => {
    const gate = new SilenceGate(baseConfig)
    const firstSpeech = pcmFrame(10_000)
    const shortSilence = pcmFrame(0)
    const nextSpeech = pcmFrame(12_000)

    const output = [
      ...gate.push(firstSpeech),
      ...gate.push(shortSilence),
      ...gate.push(nextSpeech)
    ]

    expect(output).toEqual([firstSpeech, nextSpeech])
    expect(output.some(isSilent)).toBe(false)
  })

  it('発話後の無音がholdへ到達すると1200ms分のreleaseをまとめて1回だけ出力する', () => {
    const gate = new SilenceGate(baseConfig)
    gate.push(pcmFrame(10_000))

    expect(gate.push(pcmFrame(0))).toEqual([])
    const released = gate.push(pcmFrame(0))
    expect(released).toHaveLength(24)
    expect(released.every(isSilent)).toBe(true)
    expect(gate.push(pcmFrame(0))).toEqual([])
    expect(gate.push(pcmFrame(0))).toEqual([])
  })

  it('確定促し後も無音明けの発話は即時出力する', () => {
    const gate = new SilenceGate(baseConfig)
    gate.push(pcmFrame(10_000))
    gate.push(pcmFrame(0))
    gate.push(pcmFrame(0))
    gate.push(pcmFrame(0))
    const resumed = pcmFrame(11_000)

    expect(gate.push(resumed)).toEqual([resumed])
  })

  it('RMSが絶対下限ちょうどなら発話として扱う', () => {
    const gate = new SilenceGate({ ...baseConfig, minEnergyThreshold: 0.5 })
    const boundary = pcmFrame(16_384)

    expect(gate.push(boundary)).toEqual([boundary])
  })

  it('絶対下限以上の静かな発話は即時転送する', () => {
    const gate = new SilenceGate(baseConfig)
    gate.push(pcmFrame(655)) // RMS≈0.020
    const quietSpeech = pcmFrame(300) // RMS≈0.0092 >= minEnergyThreshold 0.005

    expect(gate.push(quietSpeech)).toEqual([quietSpeech])
    expect(gate.wasBypassed()).toBe(false)
  })

  it('v3回帰: 大声の直後でも閾値が吊り上がらず、続く普通の声を堰き止めない', () => {
    // 実地 2026-08-08: 旧ピーク基準(peakRatio 0.3)は大声(RMS≈0.12)後に閾値0.037となり、
    // 普通の声(RMS≈0.03)を無音と誤分類して8秒間堰き止めた(訳が歯抜けになる根本原因)
    const gate = new SilenceGate(baseConfig)
    const loud = pcmFrame(4000) // RMS≈0.122(大声)
    const moderate = pcmFrame(1000) // RMS≈0.031(普通の声)

    expect(gate.push(loud)).toEqual([loud])
    expect(gate.push(moderate)).toEqual([moderate]) // 旧実装ではここで堰き止められた
    expect(gate.wasBypassed()).toBe(false)
  })

  it('v3: ノイズフロアは非発話フレームだけで学習し、騒がしい環境では閾値が床に追従する', () => {
    const gate = new SilenceGate(baseConfig)
    // 環境ノイズRMS≈0.006(閾値0.005超=発話扱い)が続く…のではなく、
    // 明確な無音(0.001)が続けばフロアは下がったまま、発話(0.0092)は通る
    for (let i = 0; i < 20; i++) gate.push(pcmFrame(33)) // RMS≈0.001(無音扱い、フロア学習)
    const speech = pcmFrame(300) // RMS≈0.0092
    expect(gate.push(speech)).toEqual([speech])
  })

  it('極小の非ゼロ音声しか来なくてもbypassAfterMs経過後は素通しする', () => {
    const gate = new SilenceGate({
      ...baseConfig,
      holdMs: 10_000,
      bypassAfterMs: 200
    })
    const veryQuiet = pcmFrame(20) // RMS≈0.00061: 非ゼロだが発話閾値未満

    expect(gate.push(veryQuiet)).toEqual([])
    expect(gate.push(veryQuiet)).toEqual([])
    expect(gate.push(veryQuiet)).toEqual([])
    expect(gate.wasBypassed()).toBe(false)
    expect(gate.push(veryQuiet)).toEqual([veryQuiet])
    expect(gate.wasBypassed()).toBe(true)

    const silence = pcmFrame(0)
    expect(gate.push(silence)).toEqual([silence])
  })
})
