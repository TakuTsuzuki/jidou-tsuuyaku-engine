import { app } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { PttKey, HotkeyClaimResult } from '@shared/types'
import { ensurePttHelper } from './hotkeys'

const exec = promisify(execFile)

/** Inspection is read-only. Changes require first-run consent or an explicit settings operation. */
export async function changeHotkeyPreferences(key: PttKey, restore = false, scan = false): Promise<HotkeyClaimResult> {
  try {
    const helperBin = await ensurePttHelper({ isPackaged: app.isPackaged })
    const journal = join(app.getPath('userData'), 'hotkey-preferences-backup.json')
    const { stdout } = await exec(helperBin, restore ? ['--restore-hotkeys', journal] : [scan ? '--scan-hotkeys' : '--claim-hotkeys', key, journal], { timeout: 10_000 })
    const result = JSON.parse(stdout) as Pick<HotkeyClaimResult, 'changed' | 'skipped' | 'planned' | 'apps' | 'scannedApps'>
    if (!Array.isArray(result.apps) || !Number.isInteger(result.planned) || !Number.isInteger(result.scannedApps) || !Number.isInteger(result.changed) || result.changed < 0 || !Number.isInteger(result.skipped) || result.skipped < 0) throw new Error('invalid_result')
    // macOS persists these preferences separately from active shortcut registration.
    // This system utility is best-effort; registration below remains the success oracle.
    const activate = '/System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings'
    if (result.changed && existsSync(activate)) {
      await exec(activate, ['-u'], { timeout: 5_000 }).catch(() => undefined)
    }
    return { state: scan ? 'scanned' : restore ? 'restored' : 'applied', ...result, blocked: [] }
  } catch {
    return { state: 'failed', changed: 0, skipped: 0, planned: 0, scannedApps: 0, apps: [], blocked: [] }
  }
}
