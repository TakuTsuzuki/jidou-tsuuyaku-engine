/**
 * S17-x: rendererへのIPC送信の安全ラッパ。
 *
 * `win()` はウィンドウ破棄後もオブジェクトを返すことがあり、`?.` では守れない
 * (実バグ: 終了時 stopLive → flush → addSpeakTranscript の経路で
 *  "TypeError: Object has been destroyed" がmainプロセスの未捕捉例外になり、
 *  Electronのエラーダイアログでアプリが落ちた)。
 * 破棄済み/未生成の場合は送信せず false を返す。
 */
import type { BrowserWindow } from 'electron'

export function isWindowUsable(win: BrowserWindow | null | undefined): win is BrowserWindow {
  if (!win) return false
  try {
    // 「破棄済みと明示された時だけ」拒否する。isDestroyedを持たないテスト用スタブや
    // 将来のwindow類似オブジェクトは送信可として扱う(過剰な送信抑止で機能を殺さない)
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return false
    const contents = win.webContents
    if (!contents) return false
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return false
    return true
  } catch {
    // isDestroyed自体が投げる状況(ネイティブ側解放済み)も送信不可として扱う
    return false
  }
}

/** 破棄済みウィンドウへは送らない。送れたらtrue。 */
export function sendToWindow(
  win: BrowserWindow | null | undefined,
  channel: string,
  payload?: unknown
): boolean {
  if (!isWindowUsable(win)) return false
  try {
    if (payload === undefined) win.webContents.send(channel)
    else win.webContents.send(channel, payload)
    return true
  } catch {
    // 送信直前に破棄されたレース。落とさず握り潰す(終了処理中のため後続なし)
    return false
  }
}
