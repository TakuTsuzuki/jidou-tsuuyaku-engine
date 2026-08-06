/** S4-3(v3): 自分マイクの解決(純ロジック。renderer/audio/capture のデバイス一覧に適用) */

export interface MicCandidate {
  deviceId: string
  label: string
  isBlackhole: boolean
}

const isVirtualLabel = (label: string): boolean => /blackhole|teams audio|default -/i.test(label)

/**
 * @param micDeviceId ユーザー選択('default'=自動)
 * @param realMicLabel 通訳モード区間の実マイク名(main通知。既定入力がBH16へ一時切替中)
 * @returns getUserMediaへ渡す**具体的な**deviceId。実マイク不在時のみnull。
 * 'default'疑似IDは返さない: 通訳モード中の既定入力切替に追従してBH16(無音/AI音声)を
 * 拾ってしまうため、常に実マイクへ固定する
 */
export function resolveMicDeviceId(
  inputs: MicCandidate[],
  micDeviceId: string,
  realMicLabel: string | null,
  /** V9: E2E専用の上書き(JIDO_E2E_MIC)。仮想デバイスも許可し、ループバック検証を可能にする */
  e2eMicLabel: string | null = null
): string | null {
  if (e2eMicLabel) {
    const match = inputs.find((d) => d.deviceId !== 'default' && d.label.includes(e2eMicLabel))
    if (match) return match.deviceId
  }
  if (micDeviceId !== 'default') return micDeviceId

  if (realMicLabel) {
    const match = inputs.find(
      (d) =>
        !d.isBlackhole &&
        !isVirtualLabel(d.label) &&
        (d.label.includes(realMicLabel) || realMicLabel.includes(d.label))
    )
    if (match) return match.deviceId
  }

  const fallback = inputs.find(
    (d) => d.deviceId !== 'default' && !d.isBlackhole && !isVirtualLabel(d.label)
  )
  return fallback?.deviceId ?? null
}
