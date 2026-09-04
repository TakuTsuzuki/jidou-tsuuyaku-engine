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
import { IPC } from '../shared/ipc'
import type { TranscriptJournalEntry } from '../shared/transcriptAudit'

/**
 * S9-8: 表示タイムライン監査のイベントジャーナル(JIDO_E2E=1のときだけ記録)。
 * rendererが実際に受信したTRANSCRIPT/TRANSLATION/REMOVE/STATUSの全量を送信順で保持し、
 * E2Eハーネスが/transcript-journalで取得してrendererと同じreducerで再構成・検査する。
 */
const JOURNAL_CHANNELS: ReadonlySet<string> = new Set([
  IPC.M2R.TRANSCRIPT,
  IPC.M2R.TRANSCRIPT_REMOVE,
  IPC.M2R.TRANSLATION,
  IPC.M2R.STATUS
])
const JOURNAL_MAX_ENTRIES = 50_000
const journalEntries: TranscriptJournalEntry[] = []
const broadcastWindows = new Set<BrowserWindow>()
let journalDropped = 0
let journalSeq = 0

/**
 * spread時にown-property undefinedが既存値を消す意味論(AP-33の機構そのもの)を、
 * JSON化(undefinedキー脱落)で取りこぼさないようnullへ正規化して深く複製する。
 * 表示上 translations: null と undefined は等価(`?.[lang]`がundefinedを返す)
 */
function normalizeForJournal(value: unknown): unknown {
  if (value === undefined) return null
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(normalizeForJournal)
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = normalizeForJournal((value as Record<string, unknown>)[key])
  }
  return out
}

function recordJournal(channel: string, payload: unknown): void {
  if (process.env.JIDO_E2E !== '1' || !JOURNAL_CHANNELS.has(channel)) return
  if (journalEntries.length >= JOURNAL_MAX_ENTRIES) {
    journalDropped += 1
    return
  }
  journalSeq += 1
  journalEntries.push({
    seq: journalSeq,
    atMs: Date.now(),
    channel,
    payload: normalizeForJournal(payload)
  })
}

/** S9-8: ジャーナルの現在内容(debugServerの/transcript-journalが返す) */
export function transcriptJournalSnapshot(): {
  entries: TranscriptJournalEntry[]
  dropped: number
} {
  return { entries: [...journalEntries], dropped: journalDropped }
}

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

/**
 * 送信以外のBrowserWindow操作も、破棄確認と操作の間にcloseされ得る。
 * そのレースを含めて例外をmainへ漏らさず、実行できた場合だけtrueを返す。
 */
export function withUsableWindow(
  win: BrowserWindow | null | undefined,
  action: (usableWindow: BrowserWindow) => void
): boolean {
  if (!isWindowUsable(win)) return false
  try {
    action(win)
    return true
  } catch {
    return false
  }
}

/**
 * S60: auxiliary renderers are views over the same process-wide state. Registering
 * a window only mirrors existing M2R messages; it cannot start or own audio work.
 */
export function registerBroadcastWindow(win: BrowserWindow): () => void {
  broadcastWindows.add(win)
  return () => broadcastWindows.delete(win)
}

/** 破棄済みウィンドウへは送らない。送れたらtrue。 */
export function sendToWindow(
  win: BrowserWindow | null | undefined,
  channel: string,
  payload?: unknown
): boolean {
  const targets = new Set<BrowserWindow>()
  if (win) targets.add(win)
  for (const broadcastWindow of broadcastWindows) targets.add(broadcastWindow)
  let delivered = false
  for (const target of targets) {
    if (!isWindowUsable(target)) {
      broadcastWindows.delete(target)
      continue
    }
    try {
      if (payload === undefined) target.webContents.send(channel)
      else target.webContents.send(channel, payload)
      delivered = true
    } catch {
      // A renderer can close between the liveness check and send. Other views
      // still receive the event and the main process remains healthy.
      broadcastWindows.delete(target)
    }
  }
  if (delivered) recordJournal(channel, payload)
  return delivered
}

type LastResortEvent = 'uncaughtException' | 'unhandledRejection'
type LastResortHandler = (reason: unknown) => void
type LastResortRegistrar = (
  event: LastResortEvent,
  handler: LastResortHandler
) => unknown
type LastResortReporter = (message: string, reason: unknown) => unknown

const registerOnProcess: LastResortRegistrar = (event, handler) => {
  if (event === 'uncaughtException') process.on('uncaughtException', handler)
  else process.on('unhandledRejection', handler)
}

/**
 * T134/J-6: mainの最後の網。既存の局所catchは変えず、そこから漏れた例外だけを記録する。
 * handler自身から再入した場合とconsole.error自体の失敗は黙って止め、終了処理中の無限連鎖を防ぐ。
 */
export function registerLastResortProcessHandlers(
  register: LastResortRegistrar = registerOnProcess,
  report: LastResortReporter = (message, reason) => console.error(message, reason)
): void {
  let reporting = false
  const handlerFor = (event: LastResortEvent): LastResortHandler => (reason) => {
    if (reporting) return
    reporting = true
    try {
      report(`[main] ${event}`, reason)
    } catch {
      // last-resortの記録失敗から新しい未捕捉例外を作らない
    } finally {
      reporting = false
    }
  }

  register('uncaughtException', handlerFor('uncaughtException'))
  register('unhandledRejection', handlerFor('unhandledRejection'))
}
