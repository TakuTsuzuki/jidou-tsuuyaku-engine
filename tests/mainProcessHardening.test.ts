import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * T134/J-6 (CORE-0): destroyed BrowserWindow accessをインスタンス修正でなく
 * index.ts全体のクラスとして閉じる。mainはElectron起動副作用が大きいため、
 * helperProcesses.test.tsと同じソース突合で回帰を固定する。
 */
const source = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')

describe('T134/J-6 main process last-resort hardening', () => {
  it('index.tsにwebContents.sendの直接呼び出しが残らない', () => {
    expect(source).not.toMatch(/\.webContents\.send\s*\(/)
  })

  it('optional chainingでは破棄済みwindowを守れないためcockpit?.のnative accessを残さない', () => {
    expect(source).not.toMatch(/\bcockpit\?\./)
  })

  it('closedで当該windowの権限をrevokeし、共有参照をnull化する', () => {
    expect(source).toMatch(/window\.on\('closed',[\s\S]*?revokeRendererWebContents\(rendererWebContents\)[\s\S]*?cockpit === window[\s\S]*?cockpit = null/)
  })

  it('main初期化時にlast-resort handlersを登録する', () => {
    expect(source).toContain('registerLastResortProcessHandlers(undefined,')
    expect(source).toContain('lifecycleJournal?.recordProcessFault(')
  })

  it('macOSはwindow 0でも会議を保ち、他OSだけ明示終了する', () => {
    expect(source).toMatch(/app\.on\('window-all-closed',[\s\S]*process\.platform !== 'darwin'[\s\S]*app\.quit\(\)/)
    expect(source).toContain("app.on('activate', () => {")
    expect(source).toContain('restoreMainWindow?.()')
  })
})
