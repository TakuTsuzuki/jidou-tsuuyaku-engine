/**
 * 破棄済みウィンドウへのIPC送信ガード。
 * 実バグ: 終了時 stopLive→flush→addSpeakTranscript で webContents.send が
 * "TypeError: Object has been destroyed" を投げ、mainの未捕捉例外でアプリが落ちた。
 * win()はnullでなく破棄済みオブジェクトを返すため `?.` では守れない。
 */
import { describe, expect, it, vi } from 'vitest'
import { isWindowUsable, sendToWindow } from '../src/main/ipcSend'
import type { BrowserWindow } from 'electron'

const win = (over: Record<string, unknown> = {}): BrowserWindow =>
  ({
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: vi.fn() },
    ...over
  }) as unknown as BrowserWindow

describe('IPC送信ガード', () => {
  it('破棄済みウィンドウへは送らず落ちない', () => {
    const send = vi.fn()
    const destroyed = win({
      isDestroyed: () => true,
      webContents: { isDestroyed: () => true, send }
    })
    expect(isWindowUsable(destroyed)).toBe(false)
    expect(sendToWindow(destroyed, 'ch', { a: 1 })).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('webContentsだけ破棄済みでも送らない', () => {
    const send = vi.fn()
    const w = win({ webContents: { isDestroyed: () => true, send } })
    expect(sendToWindow(w, 'ch')).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('null/undefinedを許容する', () => {
    expect(sendToWindow(null, 'ch')).toBe(false)
    expect(sendToWindow(undefined, 'ch')).toBe(false)
  })

  it('生きたウィンドウへは通常どおり送る', () => {
    const send = vi.fn()
    const w = win({ webContents: { isDestroyed: () => false, send } })
    expect(sendToWindow(w, 'ch', 42)).toBe(true)
    expect(send).toHaveBeenCalledWith('ch', 42)
  })

  it('送信中に破棄されるレースでも例外を外へ出さない', () => {
    const w = win({
      webContents: {
        isDestroyed: () => false,
        send: () => {
          throw new TypeError('Object has been destroyed')
        }
      }
    })
    expect(() => sendToWindow(w, 'ch')).not.toThrow()
    expect(sendToWindow(w, 'ch')).toBe(false)
  })

  it('isDestroyedを持たないスタブは送信可として扱う', () => {
    const send = vi.fn()
    const w = { webContents: { send } } as unknown as BrowserWindow
    expect(sendToWindow(w, 'ch')).toBe(true)
    expect(send).toHaveBeenCalledWith('ch')
  })
})
