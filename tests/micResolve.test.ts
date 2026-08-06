// S4-3(v3): 自分マイクの解決(純ロジック)
// タップ方式では通常時の既定入力は実マイクのままだが、通訳モード区間は既定入力がBH16へ
// 一時切替されるため、キャプチャは常に**具体的な実マイクdeviceId**に固定する
// ('default'追従にすると切替の瞬間にBH16=無音/AI音声を拾ってしまう)
import { describe, expect, it } from 'vitest'
import { resolveMicDeviceId } from '@shared/micResolve'

const inputs = [
  { deviceId: 'default', label: 'Default - MacBook Pro Microphone', isBlackhole: false },
  { deviceId: 'bh16', label: 'BlackHole 16ch', isBlackhole: true },
  { deviceId: 'mic', label: 'MacBook Pro Microphone', isBlackhole: false },
  { deviceId: 'shokz', label: 'OpenComm2 by Shokz_II (Bluetooth)', isBlackhole: false }
]

describe('resolveMicDeviceId (S4-3)', () => {
  it('明示選択はそのまま使う', () => {
    expect(resolveMicDeviceId(inputs, 'shokz', null)).toBe('shokz')
  })

  it('「システム既定」選択時は具体的な実マイクへ固定する(default疑似IDを返さない)', () => {
    const resolved = resolveMicDeviceId(inputs, 'default', null)
    expect(resolved).toBe('mic') // 非仮想の先頭(default疑似デバイス・BlackHole除外)
  })

  it('通訳モード中(realMicLabel通知あり)はその実マイクへ解決する', () => {
    expect(resolveMicDeviceId(inputs, 'default', 'OpenComm2 by Shokz_II')).toBe('shokz')
  })

  it('通知ラベルが見つからなければ非仮想の先頭へフォールバック', () => {
    expect(resolveMicDeviceId(inputs, 'default', '抜かれたマイク')).toBe('mic')
  })

  it('実マイクが1つも無ければnull', () => {
    const onlyVirtual = inputs.filter((d) => d.isBlackhole)
    expect(resolveMicDeviceId(onlyVirtual, 'default', null)).toBeNull()
  })

  // S4-3(v4)/V9: E2E上書きは仮想デバイス(BH16)も選べる(実マイク経路のループバック検証用)
  it('E2E上書きラベルは仮想デバイスを含めて解決する', () => {
    expect(resolveMicDeviceId(inputs, 'default', null, 'BlackHole 16ch')).toBe('bh16')
  })

  it('E2E上書きラベルが不在なら通常の解決へフォールバック', () => {
    expect(resolveMicDeviceId(inputs, 'default', null, '存在しないデバイス')).toBe('mic')
  })
})
