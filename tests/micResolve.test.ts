// S4-3(v4)/S7-7(v3)/S33-4a: 自分マイクの解決(純ロジック)。
// v4: 取込のネイティブ化(S33-4a)で入力がrendererのenumerateDevices一覧から
// CoreAudioのデバイス一覧(audioDeviceStatus)へ変わった。'default'疑似IDの穴は
// CoreAudio側には存在しない(具体デバイスのみ)ため、旧resolveMicDeviceIdの
// deviceId判定はクラスごと消滅。意味論(通訳区間はrealMicLabel優先 / 仮想マイク除外 /
// S7-18のdead除外 / E2E上書きは仮想も許可)はそのまま引き継ぐ。
import { describe, expect, it } from 'vitest'
import { resolveCaptureDeviceName } from '@shared/micResolve'

const CANDIDATES = ['NinjaMic 16ch', 'BlackHole 16ch'] as const

const devices = [
  { uid: 'uid-ninja', name: 'NinjaMic 16ch', inputs: 16 },
  { uid: 'uid-mic', name: 'MacBook Proのマイク', inputs: 1 },
  { uid: 'uid-shokz', name: 'OpenComm2 by Shokz_II', inputs: 1 },
  { uid: 'uid-speaker', name: 'MacBook Proのスピーカー', inputs: 0 },
  { uid: 'uid-teams', name: 'Microsoft Teams Audio', inputs: 1 }
]

describe('resolveCaptureDeviceName (S4-3 v4 / S7-7 v3)', () => {
  it('通常時はシステム既定入力と同一機へ固定する', () => {
    expect(resolveCaptureDeviceName(devices, 'uid-shokz', CANDIDATES)).toBe(
      'OpenComm2 by Shokz_II'
    )
  })

  it('既定入力が仮想マイク(通訳区間の残留等)なら実マイクの先頭へフォールバック', () => {
    expect(resolveCaptureDeviceName(devices, 'uid-ninja', CANDIDATES)).toBe('MacBook Proのマイク')
  })

  it('入力を持たないデバイス・Teams等の非物理デバイスは選ばない(S2-7)', () => {
    const only = [
      { uid: 'uid-speaker', name: 'MacBook Proのスピーカー', inputs: 0 },
      { uid: 'uid-teams', name: 'Microsoft Teams Audio', inputs: 1 },
      { uid: 'uid-mic', name: 'MacBook Proのマイク', inputs: 1 }
    ]
    expect(resolveCaptureDeviceName(only, 'uid-teams', CANDIDATES)).toBe('MacBook Proのマイク')
  })

  it('通訳モード中(realMicLabel通知あり)はその実マイクへ解決する(部分一致は双方向)', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-ninja', CANDIDATES, {
        realMicLabel: 'OpenComm2 by Shokz'
      })
    ).toBe('OpenComm2 by Shokz_II')
    // renderer時代のラベル(接頭辞つき)がそのまま届いても解決できる
    expect(
      resolveCaptureDeviceName(devices, 'uid-ninja', CANDIDATES, {
        realMicLabel: 'デフォルト - OpenComm2 by Shokz_II'
      })
    ).toBe('OpenComm2 by Shokz_II')
  })

  it('通知ラベルが見つからなければ既定入力→実マイク先頭の順でフォールバック', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-shokz', CANDIDATES, { realMicLabel: '抜かれたマイク' })
    ).toBe('OpenComm2 by Shokz_II')
  })

  it('実マイクが1つも無ければnull', () => {
    const onlyVirtual = [
      { uid: 'uid-ninja', name: 'NinjaMic 16ch', inputs: 16 },
      { uid: 'uid-speaker', name: 'MacBook Proのスピーカー', inputs: 0 }
    ]
    expect(resolveCaptureDeviceName(onlyVirtual, 'uid-ninja', CANDIDATES)).toBeNull()
  })

  // V9: E2E上書きは仮想デバイスも選べる(実マイク経路のループバック検証用)
  it('E2E上書きラベルは仮想デバイスを含めて解決する', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-mic', CANDIDATES, { e2eMicLabel: 'NinjaMic 16ch' })
    ).toBe('NinjaMic 16ch')
  })

  it('E2E上書きラベルが不在なら通常の解決へフォールバック', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-mic', CANDIDATES, { e2eMicLabel: '存在しないデバイス' })
    ).toBe('MacBook Proのマイク')
  })
})

// S7-18: 死んだマイク(デジタル無音継続)の自動フェイルオーバー
describe('S7-18: deadNamesによる自動フェイルオーバー解決', () => {
  it('liveと同じ候補表でもdeadNames登録済みのデバイスを避ける', () => {
    const liveDevices = [
      { uid: 'uid-dead', name: 'USB Conference Mic', inputs: 1 },
      { uid: 'uid-teams', name: 'Microsoft Teams Audio', inputs: 1 },
      { uid: 'uid-builtin', name: 'MacBook Proのマイク', inputs: 1 }
    ]

    expect(
      resolveCaptureDeviceName(liveDevices, 'uid-dead', CANDIDATES, {
        deadNames: ['USB Conference Mic']
      })
    ).toBe('MacBook Proのマイク')
  })

  it('システム既定(Shokz)が死んでいたら次の実マイク(内蔵)へ', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-shokz', CANDIDATES, {
        deadNames: ['OpenComm2 by Shokz_II']
      })
    ).toBe('MacBook Proのマイク')
  })

  it('通訳区間(realMicLabel)でも死んだデバイスは避ける', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-ninja', CANDIDATES, {
        realMicLabel: 'OpenComm2 by Shokz_II',
        deadNames: ['OpenComm2 by Shokz_II']
      })
    ).toBe('MacBook Proのマイク')
  })

  it('全候補が死んでいる場合は除外を無視して通常解決(復活待ち)', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-shokz', CANDIDATES, {
        deadNames: ['OpenComm2 by Shokz_II', 'MacBook Proのマイク']
      })
    ).toBe('OpenComm2 by Shokz_II')
  })

  it('E2E上書きにはdeadNamesを適用しない(ループバックの無音は正当)', () => {
    expect(
      resolveCaptureDeviceName(devices, 'uid-mic', CANDIDATES, {
        e2eMicLabel: 'NinjaMic 16ch',
        deadNames: ['NinjaMic 16ch']
      })
    ).toBe('NinjaMic 16ch')
  })
})

describe('S9-7 v3: JIDO_E2E_MIC=off で実マイク取込を完全停止', () => {
  it('offは実在デバイスがあってもnull(注入E2Eへの実マイク混入=音声クロック二重計上の遮断)', () => {
    const devices = [
      { name: 'MacBook Pro Microphone', uid: 'builtin', inputs: 1 }
    ]
    expect(
      resolveCaptureDeviceName(devices, 'builtin', [], { e2eMicLabel: 'off' })
    ).toBeNull()
  })
})
