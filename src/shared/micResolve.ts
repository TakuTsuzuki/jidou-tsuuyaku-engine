import { isVirtualMicName } from './virtualMic'

/**
 * S4-3(v4)/S7-7(v3)/S33-4a: 自分マイクの解決(純ロジック)。
 * 入力はCoreAudioのデバイス一覧(main/audioSetupの`audioDeviceStatus`)。
 * v3までのrenderer版`resolveMicDeviceId`(enumerateDevicesのdeviceId解決)は
 * S33-4a(取込のネイティブ化)で撤去した。'default'疑似IDの穴(S7-18の実バグ)は
 * CoreAudio一覧には存在しない=クラスごと消滅。
 *
 * 意味論は旧版を引き継ぐ:
 * - 常に**具体的な実マイク名**へ固定する(通訳区間の既定入力=仮想マイクを拾わない)
 * - 通訳区間はmainが切替前に保存した実マイク名(realMicLabel)を最優先
 * - E2E上書き(JIDO_E2E_MIC)は仮想デバイスも許可(V9ループバック検証)
 * - S7-18: デジタル無音が続いたデバイス(deadNames)は自動解決から除外。
 *   全滅時は除外を無視(何も拾えないより死んだ既定に留まって復活を待つ)
 */

export interface CaptureDeviceInfo {
  uid: string
  name: string
  inputs: number
}

export interface CaptureResolveOverrides {
  /** V9: E2E専用の上書き(JIDO_E2E_MIC)。仮想デバイスも許可し、deadNamesも適用しない */
  e2eMicLabel?: string | null
  /** 通訳モード区間の実マイク名(既定入力が仮想マイクへ一時切替中の解決先) */
  realMicLabel?: string | null
  /** S7-18: 「死んでいる」と判定されたデバイス名 */
  deadNames?: readonly string[]
}

const containsIgnoreCase = (haystack: string, needle: string): boolean =>
  haystack.toLowerCase().includes(needle.toLowerCase())

/** Teams等、入力を名乗るが物理マイクではない仮想デバイス(S2-7と同趣旨) */
const isNonPhysicalName = (name: string): boolean => /teams audio/i.test(name)

/** S4-3/S7-14/S8-10: 自動選択してよい物理マイク候補の共通述語。 */
export function isPhysicalCaptureDevice(
  device: CaptureDeviceInfo,
  virtualMicCandidates: readonly string[]
): boolean {
  return (
    device.inputs > 0 &&
    !isVirtualMicName(device.name, virtualMicCandidates) &&
    !isNonPhysicalName(device.name)
  )
}

/**
 * @returns audio-feedへ渡す**具体的な**デバイス名。実マイク不在時のみnull。
 */
export function resolveCaptureDeviceName(
  devices: readonly CaptureDeviceInfo[],
  defaultInputUid: string | null,
  virtualMicCandidates: readonly string[],
  overrides: CaptureResolveOverrides = {}
): string | null {
  const { e2eMicLabel = null, realMicLabel = null, deadNames = [] } = overrides

  // S9-7 v3: 'off'は取込自体を止める(注入E2Eで実マイクが混入すると、STTの
  // 音声クロックが注入+実マイクの二重計上で実時間の約2倍に進み、表示時刻・
  // 保存時刻が全部狂う。2026-08-23のクロストーク検証で実測)
  if (e2eMicLabel === 'off') return null

  if (e2eMicLabel) {
    const match = devices.find(
      (d) => d.inputs > 0 && containsIgnoreCase(d.name, e2eMicLabel)
    )
    if (match) return match.name
  }

  const alive = (d: CaptureDeviceInfo): boolean => !deadNames.includes(d.name)

  const resolveWith = (aliveOnly: boolean): string | null => {
    const usable = (d: CaptureDeviceInfo): boolean =>
      isPhysicalCaptureDevice(d, virtualMicCandidates) && (!aliveOnly || alive(d))
    if (realMicLabel) {
      const match = devices.find(
        (d) =>
          usable(d) &&
          (containsIgnoreCase(d.name, realMicLabel) || containsIgnoreCase(realMicLabel, d.name))
      )
      if (match) return match.name
    }
    const byDefault = devices.find((d) => d.uid === defaultInputUid)
    if (byDefault && usable(byDefault)) return byDefault.name
    const fallback = devices.find(usable)
    return fallback?.name ?? null
  }
  return resolveWith(true) ?? resolveWith(false)
}
