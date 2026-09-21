// S6(v3): 音声デバイス selector と、既定入力の復元先選択(調停器の純関数)
import { describe, expect, it } from 'vitest'
import { findVirtualMic, type AudioStatus } from '../src/main/audioPlan'
import { selectPhysical, type Journal, type Policy } from '../src/main/audioRoute'
import { config } from '../src/main/config'
import { isPhysicalCaptureDevice } from '../src/shared/micResolve'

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

const policy: Policy = {
  maxEnterSets: 3,
  preferredPhysicalUID: null,
  findNinja: (status) => findVirtualMic(status),
  isPhysical: (device) => isPhysicalCaptureDevice(device, config.virtualMic.candidates)
}

const open = (restoreUID: string): Journal =>
  ({ kind: 'open', record: { version: 1, id: 'r', restoreUID, restoreName: restoreUID } })

describe('S6-8 findVirtualMic: AI 音声の注入口の選択', () => {
  it('NinjaMic 16ch を選ぶ', () => {
    expect(findVirtualMic(st({}))?.uid).toBe('ninjamic')
  })

  it('S30-14: 候補外の仮想デバイスしか無い端末では「未検出」にする(勝手に別デバイスへ流さない)', () => {
    const status = st({})
    status.devices = status.devices.map((device) =>
      device.uid === 'ninjamic'
        ? { uid: 'vmic', name: 'Loopback Audio 16ch', inputs: 16, outputs: 16 }
        : device
    )
    expect(findVirtualMic(status)).toBeUndefined()
  })

  it('候補外の仮想デバイスが同居していても NinjaMic 16ch を選ぶ', () => {
    const status = st({})
    status.devices.push({ uid: 'vmic', name: 'Loopback Audio 16ch', inputs: 16, outputs: 16 })
    expect(findVirtualMic(status)?.uid).toBe('ninjamic')
  })
})

describe('S6-8/S7-14 selectPhysical: 既定入力の復元先(消えた復元先は実マイクへ)', () => {
  it('いま既に物理入力なら、利用者のその選択を尊重する', () => {
    expect(selectPhysical(st({}), open('gone'), policy)?.uid).toBe('mic')
  })

  it('仮想マイクからの復元では、保存した UID が実在すればそこへ戻す', () => {
    const status = st({ defaultInput: 'ninjamic' })
    status.devices.push({ uid: 'usb', name: 'Shure MV7', inputs: 1, outputs: 0 })
    expect(selectPhysical(status, open('usb'), policy)?.uid).toBe('usb')
  })

  it('復元先が抜かれていたら実在する実マイクへフォールバックする(BT 切断の実地)', () => {
    expect(selectPhysical(st({ defaultInput: 'ninjamic' }), open('gone'), policy)?.uid).toBe('mic')
  })

  it('S7-18: フォールバックは Teams Audio のような非物理入力を飛ばす', () => {
    const status: AudioStatus = {
      defaultInput: 'ninjamic',
      defaultOutput: 'spk',
      devices: [
        { uid: 'ninjamic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 },
        { uid: 'teams', name: 'Microsoft Teams Audio', inputs: 1, outputs: 0 },
        { uid: 'mic', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 }
      ]
    }
    expect(selectPhysical(status, open('gone'), policy)?.uid).toBe('mic')
  })

  it('保存が無くても、仮想マイクからは実在する実マイクを候補に出す(P1: 何もしないにしない)', () => {
    expect(selectPhysical(st({ defaultInput: 'ninjamic' }), { kind: 'absent' }, policy)?.uid).toBe('mic')
  })

  it('物理入力が 1 つも無ければ候補を返さない', () => {
    const status = st({ defaultInput: 'ninjamic' })
    status.devices = status.devices.filter((d) => d.uid !== 'mic')
    expect(selectPhysical(status, open('gone'), policy)).toBeUndefined()
  })
})
