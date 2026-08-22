import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  resolveVirtualMicName,
  VIRTUAL_MIC_CANDIDATES
} from '../../src/shared/virtualMic'

interface AudioStatusJson {
  devices?: Array<{ name?: unknown; inputs?: unknown; outputs?: unknown }>
}

export interface LoopbackDevice {
  name: string
  inputs: number
  outputs: number
}

const REAL_MIC_E2E_LOOPBACK_PRIORITY = [
  'Microsoft Teams Audio',
  'BlackHole 2ch',
  'BlackHole 16ch'
] as const

/**
 * V9は「製品が相手へ送る仮想マイク」ではなく実マイク取込を測る。16ch NinjaMicを
 * monoで読み戻す開発機ではCoreAudioのchannel mixで約1/100まで減衰するため、
 * full-duplexの1/2ch loopbackがあればそちらを測定器として優先する。
 */
export function resolveRealMicE2eLoopback(devices: LoopbackDevice[]): string | null {
  const fullDuplex = devices.filter((device) => device.inputs > 0 && device.outputs > 0)
  for (const candidate of REAL_MIC_E2E_LOOPBACK_PRIORITY) {
    const match = fullDuplex.find((device) =>
      device.name.toLowerCase().includes(candidate.toLowerCase())
    )
    if (match) return match.name
  }
  return resolveVirtualMicName(fullDuplex.map((device) => device.name))
}

/** scripts用: 環境変数→実機候補順解決→NinjaMic既定の順で仮想マイク名を決める。 */
export function resolveScriptVirtualMic(projectRoot: string): string {
  const override = process.env.JIDO_VIRTUAL_MIC?.trim()
  if (override) return override

  const helper = join(projectRoot, 'vendor/bin/audio-setup')
  if (existsSync(helper)) {
    try {
      const raw = execFileSync(helper, ['status'], { encoding: 'utf8' })
      const status = JSON.parse(raw) as AudioStatusJson
      const names = (status.devices ?? [])
        .map((device) => device.name)
        .filter((name): name is string => typeof name === 'string')
      const resolved = resolveVirtualMicName(names)
      if (resolved) return resolved
    } catch {
      // 実機列挙できないE2E文脈では先頭候補へフォールバックする。
    }
  }

  return VIRTUAL_MIC_CANDIDATES[0]
}

/** V9専用。明示指定を最優先し、無ければ低ch full-duplex loopbackを選ぶ。 */
export function resolveScriptRealMicLoopback(projectRoot: string): string {
  const override = (process.env.JIDO_E2E_MIC ?? process.env.JIDO_VIRTUAL_MIC)?.trim()
  if (override) return override

  const helper = join(projectRoot, 'vendor/bin/audio-setup')
  if (existsSync(helper)) {
    try {
      const raw = execFileSync(helper, ['status'], { encoding: 'utf8' })
      const status = JSON.parse(raw) as AudioStatusJson
      const devices = (status.devices ?? []).flatMap((device): LoopbackDevice[] => {
        if (
          typeof device.name !== 'string' ||
          typeof device.inputs !== 'number' ||
          typeof device.outputs !== 'number'
        ) return []
        return [{ name: device.name, inputs: device.inputs, outputs: device.outputs }]
      })
      const resolved = resolveRealMicE2eLoopback(devices)
      if (resolved) return resolved
    } catch {
      // 実機列挙できない文脈では従来の製品仮想マイク解決へfallbackする。
    }
  }

  return resolveScriptVirtualMic(projectRoot)
}
