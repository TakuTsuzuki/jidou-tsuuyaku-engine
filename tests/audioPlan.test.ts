// S6(v3): 通訳モード区間のみの既定入力切替の計画(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { planInterpreterOff, planInterpreterOn, type AudioStatus } from '../src/main/audioPlan'

const st = (over: Partial<AudioStatus>): AudioStatus => ({
  devices: [
    { uid: 'spk', name: 'MacBook Pro Speakers', inputs: 0, outputs: 2 },
    { uid: 'mic', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 },
    { uid: 'ninjamic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
  ],
  defaultOutput: 'spk',
  defaultInput: 'mic',
  ...over
})

describe('S6-8 planInterpreterOn: 通訳モード開始(既定入力→仮想マイクのみ。出力は触らない)', () => {
  it('NinjaMic 16chのみ存在するとNinjaMicへ切り替える', () => {
    expect(planInterpreterOn(st({}))).toEqual({
      ok: true,
      setInput: 'ninjamic',
      prevInput: 'mic',
      realMicName: 'MacBook Pro Microphone'
    })
  })

  it('S30-14: 候補外の仮想デバイスしか無い端末では切り替えない(候補から除外済み)', () => {
    const status = st({})
    status.devices = status.devices.map((device) =>
      device.uid === 'ninjamic'
        ? { uid: 'vmic', name: 'Loopback Audio 16ch', inputs: 16, outputs: 16 }
        : device
    )
    // 仮想マイク未検出として扱う。曖昧な相手へ勝手に流すより「未検出」を出す方が安全
    expect(planInterpreterOn(status).ok).toBe(false)
  })

  it('候補外の仮想デバイスが同居していてもNinjaMic 16chを選ぶ', () => {
    const status = st({})
    status.devices.push({ uid: 'vmic', name: 'Loopback Audio 16ch', inputs: 16, outputs: 16 })
    expect(planInterpreterOn(status)).toEqual({
      ok: true,
      setInput: 'ninjamic',
      prevInput: 'mic',
      realMicName: 'MacBook Pro Microphone'
    })
  })

  it('既に切替済みなら prevInput は null(上書きしない)', () => {
    const plan = planInterpreterOn(st({ defaultInput: 'ninjamic' }))
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.prevInput).toBeNull()
  })

  it('仮想マイク不在は一般化したエラーで失敗する', () => {
    const s = st({})
    s.devices = s.devices.filter((d) => d.uid !== 'ninjamic')
    expect(planInterpreterOn(s)).toEqual({
      ok: false,
      reason: '仮想マイクがありません(ドライバ未導入)'
    })
  })
})

describe('S6-8/S7-14 planInterpreterOff: 復元(消えた復元先は実マイクへフォールバック)', () => {
  it('保存済みマイクが存在すれば復元', () => {
    expect(planInterpreterOff({ prevInput: 'mic' }, st({}))).toEqual({ setInput: 'mic' })
  })
  it('復元先が抜かれていて既定入力が仮想マイクのままなら、実在する実マイクへフォールバック(BT切断の実地)', () => {
    expect(planInterpreterOff({ prevInput: 'gone' }, st({ defaultInput: 'ninjamic' }))).toEqual({
      setInput: 'mic'
    })
  })
  it('S7-18: 復元フォールバックはTeams Audioを飛ばして物理マイクを選ぶ', () => {
    expect(
      planInterpreterOff(
        { prevInput: 'gone' },
        st({
          defaultInput: 'ninjamic',
          devices: [
            { uid: 'ninjamic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 },
            { uid: 'teams', name: 'Microsoft Teams Audio', inputs: 1, outputs: 0 },
            { uid: 'mic', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 }
          ]
        })
      )
    ).toEqual({ setInput: 'mic' })
  })
  it('復元先が抜かれていても既定入力が仮想マイク以外(ユーザーが手動変更済み)なら触らない', () => {
    expect(planInterpreterOff({ prevInput: 'gone' }, st({ defaultInput: 'mic' }))).toEqual({
      setInput: null
    })
  })
  it('保存なしは何もしない', () => {
    expect(planInterpreterOff({ prevInput: null }, st({}))).toEqual({ setInput: null })
  })
})
