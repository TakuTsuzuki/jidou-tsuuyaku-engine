import { isVirtualMicName } from './virtualMic'

/** S4-3(v3): 自分マイクの解決(純ロジック。renderer/audio/capture のデバイス一覧に適用) */

export interface MicCandidate {
  deviceId: string
  label: string
  isVirtualMic: boolean
}

const isNonPhysicalLabel = (label: string): boolean => /teams audio|default -/i.test(label)

/**
 * @param micDeviceId ユーザー選択('default'=自動)
 * @param realMicLabel 通訳モード区間の実マイク名(main通知。既定入力が仮想マイクへ一時切替中)
 * @returns getUserMediaへ渡す**具体的な**deviceId。実マイク不在時のみnull。
 * 'default'疑似IDは返さない: 通訳モード中の既定入力切替に追従して仮想マイク(無音/AI音声)を
 * 拾ってしまうため、常に実マイクへ固定する
 */
export function resolveMicDeviceId(
  inputs: MicCandidate[],
  micDeviceId: string,
  realMicLabel: string | null,
  /** V9: E2E専用の上書き(JIDO_E2E_MIC)。仮想デバイスも許可し、ループバック検証を可能にする */
  e2eMicLabel: string | null = null,
  /**
   * S7-18: デジタル無音が続き「死んでいる」と判定されたデバイスのラベル
   * (BT HFPマイクの会議アプリ占有等)。自動解決時のみ除外し、次の実マイクへ
   * フェイルオーバーする。全候補が死んでいる場合は除外を無視する(何も拾えないより
   * 死んだ既定に留まって復活を待つ)。ユーザー明示選択とE2E上書きには適用しない
   */
  deadLabels: readonly string[] = []
): string | null {
  if (e2eMicLabel) {
    const match = inputs.find((d) => d.deviceId !== 'default' && d.label.includes(e2eMicLabel))
    if (match) return match.deviceId
  }
  if (micDeviceId !== 'default') return micDeviceId

  const alive = (d: MicCandidate): boolean => !deadLabels.includes(d.label)
  // 'default'疑似IDの除外はdeviceIdで行う(言語非依存=R23)。ラベル正規表現(/default -/i)は
  // 日本語macOSの「デフォルト - …」をすり抜け、疑似IDを返してS7-7(実マイク固定)を破る穴があった
  const concrete = (d: MicCandidate): boolean =>
    d.deviceId !== 'default' && !d.isVirtualMic && !isVirtualMicName(d.label) && !isNonPhysicalLabel(d.label)
  const resolveWith = (aliveOnly: boolean): string | null => {
    if (realMicLabel) {
      const match = inputs.find(
        (d) =>
          concrete(d) &&
          (!aliveOnly || alive(d)) &&
          (d.label.includes(realMicLabel) || realMicLabel.includes(d.label))
      )
      if (match) return match.deviceId
    }
    const fallback = inputs.find((d) => concrete(d) && (!aliveOnly || alive(d)))
    return fallback?.deviceId ?? null
  }
  return resolveWith(true) ?? resolveWith(false)
}
