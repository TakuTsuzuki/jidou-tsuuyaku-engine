/**
 * 音声デバイスの型と selector(S6 v3)。副作用なし。
 * 既定入力の切替計画そのものは `src/main/audioRoute/model.ts`(調停器の純関数)が所有する。
 */
import { resolveVirtualMicName } from '@shared/virtualMic'
import { config } from './config'

/** 旧方式(複数出力装置)のUID。起動時の掃除にのみ使う */
export const LEGACY_AGG_UIDS = [
  'com.takutsuzuki.jido-tsuyaku.multi-output'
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

const sameName = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase()

export const findVirtualMic = (s: AudioStatus): AudioDeviceInfo | undefined => {
  const name = resolveVirtualMicName(
    s.devices.map((device) => device.name),
    config.virtualMic.candidates
  )
  return name ? s.devices.find((device) => sameName(device.name, name)) : undefined
}
