/**
 * 音声ルーティング計画の純ロジック(S6 v3)。副作用なし・テスト対象。
 * v3(R15 タップ方式)では既定デバイスの変更は**通訳モード区間の既定入力のみ**。
 * 実行(CoreAudio操作)は audioSetup.ts / scripts/audio-setup.swift が担う。
 */
import { resolveVirtualMicName } from '@shared/virtualMic'
import { isPhysicalCaptureDevice } from '@shared/micResolve'
import { config } from './config'

/** 旧方式(複数出力装置)のUID。起動時の掃除にのみ使う */
export const LEGACY_AGG_UIDS = [
  'com.takutsuzuki.jido-tsuyaku.multi-output',
  'jp.epistra.jido-tsuyaku.multi-output'
] as const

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

const sameName = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase()

const isConfiguredVirtualMicName = (name: string): boolean =>
  resolveVirtualMicName([name], config.virtualMic.candidates) !== null

export const findVirtualMic = (s: AudioStatus): AudioDeviceInfo | undefined => {
  const name = resolveVirtualMicName(
    s.devices.map((device) => device.name),
    config.virtualMic.candidates
  )
  return name ? s.devices.find((device) => sameName(device.name, name)) : undefined
}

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
 * S6-8: 通訳モード開始の計画。既定入力→仮想マイク(=会議アプリへは無音、
 * AI音声のみ届く)。既定出力には一切触れない(会議音声はタップで取得, R15)
 */
export function planInterpreterOn(s: AudioStatus): InterpreterOnPlan {
  const vmic = findVirtualMic(s)
  if (!vmic) return { ok: false, reason: '仮想マイクがありません(ドライバ未導入)' }
  const already = s.defaultInput === vmic.uid
  const prevDev = already ? undefined : byUid(s, s.defaultInput)
  return {
    ok: true,
    setInput: vmic.uid,
    prevInput: already ? null : s.defaultInput,
    realMicName: prevDev?.name ?? null
  }
}

export interface InterpreterState {
  prevInput: string | null
}

/**
 * S6-8/S7-14: 通訳モード終了の復元。
 * 復元先が消えている(BT切断等)のに既定入力が仮想マイクのままだと、無音の仮想マイクで
 * 固着する事故になるため、実在する実マイクへフォールバックする。
 * ユーザーが手動で別デバイスへ変更済み(既定が仮想マイク以外)の場合は触らない
 */
export function planInterpreterOff(
  state: InterpreterState,
  s: AudioStatus
): { setInput: string | null } {
  if (state.prevInput && byUid(s, state.prevInput)) return { setInput: state.prevInput }
  const current = byUid(s, s.defaultInput)
  if (state.prevInput && current && isConfiguredVirtualMicName(current.name)) {
    const real = s.devices.find((device) =>
      isPhysicalCaptureDevice(device, config.virtualMic.candidates)
    )
    if (real) return { setInput: real.uid }
  }
  return { setInput: null }
}
