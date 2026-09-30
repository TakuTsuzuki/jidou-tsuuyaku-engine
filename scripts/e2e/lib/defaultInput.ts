/**
 * 約束4(CORE-3 / S6-8): どの終わり方でも既定入力が元へ戻ることを、E2E が OS の実値で照合するための読み取り口。
 * アプリの自己申告(状態の表示)ではなく、audio-setup が HAL から読んだ既定入力の UID を見る。
 */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export interface AudioDeviceStatus {
  defaultInput: string
  defaultOutput: string
  devices: Array<{ uid: string; name: string; inputs: number; outputs: number }>
}

export function readAudioStatus(root: string): AudioDeviceStatus {
  const out = execFileSync(join(root, 'vendor/bin/audio-setup'), ['status'], { encoding: 'utf8', timeout: 10_000 })
  return JSON.parse(out) as AudioDeviceStatus
}

export function readDefaultInput(root: string): string {
  return readAudioStatus(root).defaultInput
}

/** 表示用: UID を機器名つきで出す(失敗しても UID だけ返す) */
export function describeInput(root: string, uid: string): string {
  try {
    const name = readAudioStatus(root).devices.find((device) => device.uid === uid)?.name
    return name ? `${name} (${uid})` : uid
  } catch {
    return uid
  }
}

/** 既定入力が期待値へ戻るのを待つ(調停器の復元は非同期)。戻らなければ最後の観測値を返す */
export async function waitForDefaultInput(root: string, expected: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let last = readDefaultInput(root)
  while (last !== expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250))
    last = readDefaultInput(root)
  }
  return last
}
