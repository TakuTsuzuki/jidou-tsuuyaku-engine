import { existsSync, statSync } from 'node:fs'

export interface SwiftHelperCheck {
  helperBin: string
  helperSrc: string
  label: string
  /** テストから注入可能。productionはElectronのapp.isPackagedで判定する。 */
  isPackaged?: boolean
}

function electronAppIsPackaged(): boolean {
  // plain Nodeではelectronがbinary path、Electron mainではAPI objectへ解決される。
  // 差をここへ閉じ込め、helper moduleをnode環境のunit testでもimport可能に保つ。
  const electron = require('electron') as unknown
  if (typeof electron !== 'object' || electron === null || !('app' in electron)) return false
  const app = (electron as { app?: { isPackaged?: unknown } }).app
  return app?.isPackaged === true
}

/**
 * P23/T133: 配布版consumerが実行できるのは同梱helperだけ。
 * 実行時compileは開発時の利便機能であり、顧客Macのfallbackにしない。
 */
export function swiftHelperNeedsBuild(check: SwiftHelperCheck): boolean {
  const isPackaged = check.isPackaged ?? electronAppIsPackaged()
  if (isPackaged) {
    if (!existsSync(check.helperBin) || (statSync(check.helperBin).mode & 0o111) === 0) {
      throw new Error(
        `packaged ${check.label} binary is missing or not executable: ${check.helperBin}`
      )
    }
    return false
  }

  return !(
    existsSync(check.helperBin) &&
    statSync(check.helperBin).mtimeMs >= statSync(check.helperSrc).mtimeMs
  )
}
