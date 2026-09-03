/**
 * 破棄済みウィンドウへのIPC送信ガード。
 * 実バグ: 終了時 stopLive→flush→addSpeakTranscript で webContents.send が
 * "TypeError: Object has been destroyed" を投げ、mainの未捕捉例外でアプリが落ちた。
 * win()はnullでなく破棄済みオブジェクトを返すため `?.` では守れない。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  isWindowUsable,
  registerBroadcastWindow,
  registerLastResortProcessHandlers,
  sendToWindow,
  withUsableWindow
} from '../src/main/ipcSend'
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

  it('S60: primary不在でも登録済みcaptionへ同じpayloadを1回broadcastする', () => {
    const send = vi.fn()
    const caption = win({ webContents: { isDestroyed: () => false, send } })
    const unregister = registerBroadcastWindow(caption)
    try {
      expect(sendToWindow(null, 'listen:transcript', { id: 's1' })).toBe(true)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith('listen:transcript', { id: 's1' })
    } finally {
      unregister()
    }
    expect(sendToWindow(null, 'listen:transcript', { id: 's2' })).toBe(false)
  })

  it('S60: primary自身が登録済みでも二重送信しない', () => {
    const send = vi.fn()
    const primary = win({ webContents: { isDestroyed: () => false, send } })
    const unregister = registerBroadcastWindow(primary)
    try {
      expect(sendToWindow(primary, 'app:status', 42)).toBe(true)
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      unregister()
    }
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

  it('破棄済みウィンドウではsend以外の操作も呼ばず、例外を出さない', () => {
    const action = vi.fn()
    const destroyed = win({ isDestroyed: () => true })

    expect(withUsableWindow(destroyed, action)).toBe(false)
    expect(action).not.toHaveBeenCalled()
  })

  it('利用可否確認後に破棄されるレースでもwindow操作の例外を外へ出さない', () => {
    const w = win()

    expect(withUsableWindow(w, () => {
      throw new TypeError('Object has been destroyed')
    })).toBe(false)
  })
})

describe('T134/J-6 main process last-resort handlers', () => {
  type LastResortHandler = (reason: unknown) => void

  it('uncaughtExceptionとunhandledRejectionを登録し、console.error境界へ記録する', () => {
    const handlers = new Map<string, LastResortHandler>()
    const report = vi.fn()

    registerLastResortProcessHandlers(
      (event, handler) => handlers.set(event, handler),
      report
    )

    expect([...handlers.keys()]).toEqual(['uncaughtException', 'unhandledRejection'])
    const uncaught = new Error('uncaught boom')
    const rejected = new Error('rejected boom')
    handlers.get('uncaughtException')?.(uncaught)
    handlers.get('unhandledRejection')?.(rejected)
    expect(report).toHaveBeenNthCalledWith(1, '[main] uncaughtException', uncaught)
    expect(report).toHaveBeenNthCalledWith(2, '[main] unhandledRejection', rejected)
  })

  it('記録処理から同じhandlerへ再入しても無限再帰せず、例外を外へ出さない', () => {
    const handlers = new Map<string, LastResortHandler>()
    const report = vi.fn(() => {
      handlers.get('uncaughtException')?.(new Error('nested'))
      throw new Error('logger failed')
    })
    registerLastResortProcessHandlers(
      (event, handler) => handlers.set(event, handler),
      report
    )

    expect(() => handlers.get('uncaughtException')?.(new Error('outer'))).not.toThrow()
    expect(report).toHaveBeenCalledTimes(1)
  })
})
