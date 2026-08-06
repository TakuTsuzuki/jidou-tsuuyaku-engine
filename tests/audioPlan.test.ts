// S6(v3): 通訳モード区間のみの既定入力切替の計画(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { planInterpreterOff, planInterpreterOn, type AudioStatus } from '../src/main/audioPlan'

const st = (over: Partial<AudioStatus>): AudioStatus => ({
  devices: [
    { uid: 'spk', name: 'MacBook Pro Speakers', inputs: 0, outputs: 2 },
    { uid: 'mic', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 },
    { uid: 'bh16', name: 'BlackHole 16ch', inputs: 16, outputs: 16 }
  ],
  defaultOutput: 'spk',
  defaultInput: 'mic',
  ...over
})

describe('S6-8 planInterpreterOn: 通訳モード開始(既定入力→BH16のみ。出力は触らない)', () => {
  it('既定入力→BH16、復元用の実マイクuid/名を返す', () => {
    expect(planInterpreterOn(st({}))).toEqual({
      ok: true,
      setInput: 'bh16',
      prevInput: 'mic',
      realMicName: 'MacBook Pro Microphone'
    })
  })

  it('既に切替済みなら prevInput は null(上書きしない)', () => {
    const plan = planInterpreterOn(st({ defaultInput: 'bh16' }))
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.prevInput).toBeNull()
  })

  it('BH16不在は ok:false(通訳AI音声を届けられない)', () => {
    const s = st({})
    s.devices = s.devices.filter((d) => d.uid !== 'bh16')
    expect(planInterpreterOn(s).ok).toBe(false)
  })
})

describe('S6-8 planInterpreterOff: 復元(存在しないデバイスはスキップ)', () => {
  it('保存済みマイクが存在すれば復元', () => {
    expect(planInterpreterOff({ prevInput: 'mic' }, st({}))).toEqual({ setInput: 'mic' })
  })
  it('抜かれたデバイスはスキップ', () => {
    expect(planInterpreterOff({ prevInput: 'gone' }, st({}))).toEqual({ setInput: null })
  })
  it('保存なしは何もしない', () => {
    expect(planInterpreterOff({ prevInput: null }, st({}))).toEqual({ setInput: null })
  })
})
