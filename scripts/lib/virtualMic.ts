import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  resolveVirtualMicName,
  VIRTUAL_MIC_CANDIDATES
} from '../../src/shared/virtualMic'

interface AudioStatusJson {
  devices?: Array<{ name?: unknown }>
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
