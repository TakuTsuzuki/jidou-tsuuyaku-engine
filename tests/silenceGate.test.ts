import { describe, expect, it } from 'vitest'
import { SilenceGate, type SilenceGateConfig } from '@shared/silenceGate'

const baseConfig: SilenceGateConfig = {
  holdMs: 100,
  releaseSilenceMs: 100,
  energyThreshold: 0.015,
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

  it('発話後の無音がholdへ到達するとrelease分をまとめて1回だけ出力する', () => {
    const gate = new SilenceGate(baseConfig)
    gate.push(pcmFrame(10_000))

    expect(gate.push(pcmFrame(0))).toEqual([])
    const released = gate.push(pcmFrame(0))
    expect(released).toHaveLength(2)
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

  it('RMSが閾値ちょうどなら発話として扱う', () => {
    const gate = new SilenceGate({ ...baseConfig, energyThreshold: 0.5 })
    const boundary = pcmFrame(16_384)

    expect(gate.push(boundary)).toEqual([boundary])
  })
})
