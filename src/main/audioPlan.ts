/**
 * 音声ルーティング計画の純ロジック(S6 v3)。副作用なし・テスト対象。
 * v3(R15 タップ方式)では既定デバイスの変更は**通訳モード区間の既定入力のみ**。
 * 実行(CoreAudio操作)は audioSetup.ts / scripts/audio-setup.swift が担う。
 */

/** 旧方式(複数出力装置)のUID。起動時の掃除にのみ使う */
export const AGG_UID = 'jp.epistra.jido-tsuyaku.multi-output'

export interface AudioDeviceInfo {
  uid: string
  name: string
  inputs: number
  outputs: number
}

export interface AudioStatus {
  devices: AudioDeviceInfo[]
  defaultOutput: string
  defaultInput: string
}

const byUid = (s: AudioStatus, uid: string): AudioDeviceInfo | undefined =>
  s.devices.find((d) => d.uid === uid)

export const findBh16 = (s: AudioStatus): AudioDeviceInfo | undefined =>
  s.devices.find((d) => /blackhole 16ch/i.test(d.name))

export type InterpreterOnPlan =
  | {
      ok: true
      setInput: string
      /** 復元用。既に切替済みならnull(上書き保存しない) */
      prevInput: string | null
      /** 切替前の実マイク名(rendererのマイク解決 S4-3 用) */
      realMicName: string | null
    }
  | { ok: false; reason: string }

/**
 * S6-8: 通訳モード開始の計画。既定入力→BlackHole 16ch(=会議アプリへは無音、
 * AI音声のみ届く)。既定出力には一切触れない(会議音声はタップで取得, R15)
 */
export function planInterpreterOn(s: AudioStatus): InterpreterOnPlan {
  const bh16 = findBh16(s)
  if (!bh16) return { ok: false, reason: 'BlackHole 16ch がありません(ドライバ未導入)' }
  const already = s.defaultInput === bh16.uid
  const prevDev = already ? undefined : byUid(s, s.defaultInput)
  return {
    ok: true,
    setInput: bh16.uid,
    prevInput: already ? null : s.defaultInput,
    realMicName: prevDev?.name ?? null
  }
}

export interface InterpreterState {
  prevInput: string | null
}

/**
 * S6-8/S7-14: 通訳モード終了の復元。
 * 復元先が消えている(BT切断等)のに既定入力がBH16のままだと、無音の仮想マイクで
 * 固着する事故になるため、実在する実マイクへフォールバックする。
 * ユーザーが手動で別デバイスへ変更済み(既定がBH16以外)の場合は触らない
 */
export function planInterpreterOff(
  state: InterpreterState,
  s: AudioStatus
): { setInput: string | null } {
  if (state.prevInput && byUid(s, state.prevInput)) return { setInput: state.prevInput }
  const bh16 = findBh16(s)
  if (state.prevInput && bh16 && s.defaultInput === bh16.uid) {
    const real = s.devices.find((d) => d.inputs > 0 && !/blackhole/i.test(d.name))
    if (real) return { setInput: real.uid }
  }
  return { setInput: null }
}
