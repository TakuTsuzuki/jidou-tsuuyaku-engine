// S4-3(v3): 自分マイクの解決(純ロジック)
// タップ方式では通常時の既定入力は実マイクのままだが、通訳モード区間は既定入力が仮想マイクへ
// 一時切替されるため、キャプチャは常に**具体的な実マイクdeviceId**に固定する
// ('default'追従にすると切替の瞬間に仮想マイク=無音/AI音声を拾ってしまう)
import { describe, expect, it } from 'vitest'
import { resolveMicDeviceId } from '@shared/micResolve'

const inputs = [
  { deviceId: 'default', label: 'Default - MacBook Pro Microphone', isVirtualMic: false },
  { deviceId: 'ninjamic', label: 'NinjaMic 16ch', isVirtualMic: true },
  { deviceId: 'mic', label: 'MacBook Pro Microphone', isVirtualMic: false },
  { deviceId: 'shokz', label: 'OpenComm2 by Shokz_II (Bluetooth)', isVirtualMic: false }
]

describe('resolveMicDeviceId (S4-3)', () => {
  it('明示選択はそのまま使う', () => {
    expect(resolveMicDeviceId(inputs, 'shokz', null)).toBe('shokz')
  })

  it('「システム既定」選択時は具体的な実マイクへ固定する(default疑似IDを返さない)', () => {
    const resolved = resolveMicDeviceId(inputs, 'default', null)
    expect(resolved).toBe('mic') // 非仮想の先頭(default疑似デバイス・仮想マイク除外)
  })

  it('通訳モード中(realMicLabel通知あり)はその実マイクへ解決する', () => {
    expect(resolveMicDeviceId(inputs, 'default', 'OpenComm2 by Shokz_II')).toBe('shokz')
  })

  it('通知ラベルが見つからなければ非仮想の先頭へフォールバック', () => {
    expect(resolveMicDeviceId(inputs, 'default', '抜かれたマイク')).toBe('mic')
  })

  it('実マイクが1つも無ければnull', () => {
    const onlyVirtual = inputs.filter((d) => d.isVirtualMic)
    expect(resolveMicDeviceId(onlyVirtual, 'default', null)).toBeNull()
  })

  // S4-3(v4)/V9: E2E上書きは仮想デバイスも選べる(実マイク経路のループバック検証用)
  it('E2E上書きラベルは仮想デバイスを含めて解決する', () => {
    expect(resolveMicDeviceId(inputs, 'default', null, 'NinjaMic 16ch')).toBe('ninjamic')
  })

  it('E2E上書きラベルが不在なら通常の解決へフォールバック', () => {
    expect(resolveMicDeviceId(inputs, 'default', null, '存在しないデバイス')).toBe('mic')
  })
})

// S7-18: 死んだマイク(デジタル無音継続)の自動フェイルオーバー
import { describe as d18, expect as e18, it as i18 } from 'vitest'
import { resolveMicDeviceId as resolve18 } from '@shared/micResolve'

d18('S7-18: deadLabelsによる自動フェイルオーバー解決', () => {
  const inputs = [
    { deviceId: 'default', label: 'デフォルト - OpenComm2 by Shokz_II', isVirtualMic: false },
    { deviceId: 'shokz', label: 'OpenComm2 by Shokz_II', isVirtualMic: false },
    { deviceId: 'builtin', label: 'MacBook Proのマイク', isVirtualMic: false },
    { deviceId: 'ninjamic', label: 'NinjaMic 16ch', isVirtualMic: true }
  ]

  i18('システム既定(Shokz)が死んでいたら次の実マイク(内蔵)へ', () => {
    e18(
      resolve18(inputs, 'default', 'OpenComm2 by Shokz_II', null, ['OpenComm2 by Shokz_II'])
    ).toBe('builtin')
  })

  i18('死んでいなければ従来どおりシステム既定と同一機へ固定', () => {
    e18(resolve18(inputs, 'default', 'OpenComm2 by Shokz_II', null, [])).toBe('shokz')
  })

  i18('全候補が死んでいる場合は除外を無視して通常解決(復活待ち)', () => {
    e18(
      resolve18(inputs, 'default', 'OpenComm2 by Shokz_II', null, [
        'OpenComm2 by Shokz_II',
        'MacBook Proのマイク'
      ])
    ).toBe('shokz')
  })

  i18('ユーザー明示選択とE2E上書きにはdeadLabelsを適用しない', () => {
    e18(resolve18(inputs, 'shokz', null, null, ['OpenComm2 by Shokz_II'])).toBe('shokz')
    e18(
      resolve18(inputs, 'default', null, 'NinjaMic 16ch', ['NinjaMic 16ch'])
    ).toBe('ninjamic')
  })
})
