import { afterEach, describe, expect, it, vi } from 'vitest'
import { guardedQuit } from '@shared/quitGuard'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * S30-11(AP-09): 終了時の片付けに期限を切り、必ず一度だけ終了する。
 * **実地事故済み**(片付けが固まってゾンビ化)なのに根拠が「実機+ログ」しか無かった。
 */
describe('S30-11 終了処理の期限とexitの一意性', () => {
  afterEach(() => vi.useRealTimers())

  it('片付けが終わればすぐ終了する(期限を待たない)', async () => {
    const exit = vi.fn()
    guardedQuit({ cleanup: async () => {}, exit, timeoutMs: 8_000 })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledOnce())
  })

  it('片付けが固まっても期限で必ず終了する(ゾンビ化の防止)', async () => {
    vi.useFakeTimers()
    const exit = vi.fn()
    const onTimeout = vi.fn()
    // 永久に解決しない片付け=実地で起きた状態
    guardedQuit({ cleanup: () => new Promise<void>(() => {}), exit, onTimeout, timeoutMs: 8_000 })

    await vi.advanceTimersByTimeAsync(7_999)
    expect(exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledOnce()
    expect(onTimeout).toHaveBeenCalledOnce()
  })

  it('期限切れ後に片付けが完了してもexitは二度呼ばれない', async () => {
    vi.useFakeTimers()
    const exit = vi.fn()
    let finish: (() => void) | undefined
    guardedQuit({
      cleanup: () => new Promise<void>((resolve) => (finish = resolve)),
      exit,
      timeoutMs: 1_000
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(exit).toHaveBeenCalledOnce()
    finish?.()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(exit).toHaveBeenCalledOnce() // 増えない
  })

  it('片付けが失敗しても終了する(保存できなくてもプロセスは畳む)', async () => {
    const exit = vi.fn()
    guardedQuit({
      cleanup: async () => {
        throw new Error('議事録の保存に失敗')
      },
      exit,
      timeoutMs: 8_000
    })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledOnce())
  })

  it('片付けが同期例外を投げても終了する', async () => {
    const exit = vi.fn()
    guardedQuit({
      cleanup: () => {
        throw new Error('同期例外')
      },
      exit,
      timeoutMs: 8_000
    })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledOnce())
  })

  it('production before-quitはwindow close前にcleanupし、authorized app.exitをpreventしない', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../src/main/index.ts'), 'utf8')
    const handler = source.slice(source.indexOf("app.on('before-quit'"))
    expect(handler.indexOf('if (quitExitAuthorized) return')).toBeLessThan(handler.indexOf('e.preventDefault()'))
    expect(handler.indexOf('if (quitCleanupStarted) return')).toBeLessThan(handler.indexOf('guardedQuit({'))
    // The native shortcut owner replaced Electron's globalShortcut registry.
    // Arm the quit deadline before its disposer enters a native boundary.
    expect(handler.indexOf('guardedQuit({')).toBeLessThan(handler.indexOf('ui.stopFn?.()'))
    expect(handler).toContain(`exit: () => {
      quitExitAuthorized = true
      // At this point cleanup has completed or the 8s deadline has fired.
      // Electron's app.exit()/process.exit()/SIGTERM can synchronously wait on
      // an attached inspector or native teardown hook (actual packaged
      // reproduction). Cleanup is already complete (or the 8s deadline won),
      // so use Node's pinned direct-exit binding; keep SIGKILL only as the
      // mechanically unreachable fallback if that pinned binding disappears.
      const directExit = (process as NodeJS.Process & { reallyExit?: (code: number) => never }).reallyExit
      if (directExit) directExit.call(process, 0)
      process.kill(process.pid, 'SIGKILL')
    }`)
    const guardSource = readFileSync(resolve(import.meta.dirname, '../src/shared/quitGuard.ts'), 'utf8')
    expect(guardSource).not.toContain('.unref?.()')
  })
})
