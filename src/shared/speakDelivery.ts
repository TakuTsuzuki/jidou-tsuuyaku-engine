/**
 * S4-6: 送達確認 —— 発言ログ・議事録のme行を「実際に相手へ流れた内容」へ事後補正する純ロジック。
 *
 * ライティング(ログ記録)と発話(ネイティブ再生)は並行で走り、同期していない。
 * 記録される訳文は「再生キューへ入れた全文」なので、
 *   - barge-in(通訳キーで即中断)     → 後半は相手に届いていない
 *   - 再生停滞(AP-19: 送出成功に見えて無音) → 何も届いていない
 * のとき、ログが実際の会話と食い違う。誤訳の検知にはログが実送出の忠実な記録である
 * ことが前提になるため、再生の決着を待ってから記録を補正する(数秒〜十数秒遅れてよい)。
 *
 * 位置の基準は S15-2 のハイライトと同一: マーカーの endByteOffset(受信音声の累計、
 * 24k PCM16・ストリーム相対)と、ネイティブ再生の排水バイト数の比較(精度±1秒)。
 * **切り詰めはマーカーがある場合だけ行い、無い場合は捏造せず全文+注記に留める。**
 */
import type { SpeakMarker } from './playbackPosition'
import { bindSpeechTerminalOutcome, type PlaybackTerminalFact, type SpeechTerminalOutcome } from './speechOutcome'

/** 再生の決着理由。drained=排水完了 / aborted=barge-in等の中断 / stalled=watchdog停滞 */
export type DeliveryEnd = 'drained' | 'aborted' | 'stalled'

export interface DeliveryObservation {
  end: DeliveryEnd
  /** ネイティブ再生が実際に排水したバイト数(ストリーム相対・単調最大) */
  playedBytes: number
  /** 文マーカー(S15-2)。ローカルTTSレーンは空 */
  markers: SpeakMarker[]
  /** 再生キューへ入れた全文 */
  spoken: string
}

export interface DeliveryResolution {
  status: 'playback-completed' | 'interrupted' | 'undelivered'
  /** 発言ログに残すべき本文(deliveredならspokenと同一) */
  text: string
}

/** ログ上で「途中まで送出して中断した」ことを示す注記 */
export const DELIVERY_NOTE_INTERRUPTED = '(送出中断)'
/** ログ上で「相手に1バイトも届いていない」ことを示す注記(AP-19の可視化) */
export const DELIVERY_NOTE_UNDELIVERED = '(⚠未送出)'
/** ログ上で「再生は終わったが途中の音声を送出できなかった」ことを示す注記(背圧による欠落) */
export const DELIVERY_NOTE_PARTIAL = '(⚠一部未送出)'

export function resolveDelivery(obs: DeliveryObservation): DeliveryResolution {
  if (obs.end === 'drained') {
    return { status: 'playback-completed', text: obs.spoken }
  }
  if (obs.playedBytes <= 0) {
    return { status: 'undelivered', text: `${obs.spoken}${DELIVERY_NOTE_UNDELIVERED}` }
  }
  // 中断: マーカー終端まで再生が到達した文だけが「相手に届いた」
  const played = obs.markers.filter((m) => m.endByteOffset <= obs.playedBytes)
  if (played.length === 0) {
    // マーカー無し(ローカルTTS)や1文目途中の中断は、切り詰め位置を捏造せず全文+注記
    return { status: 'interrupted', text: `${obs.spoken}${DELIVERY_NOTE_INTERRUPTED}` }
  }
  const body = played.map((m) => m.text).join(' ')
  return { status: 'interrupted', text: `${body}${DELIVERY_NOTE_INTERRUPTED}` }
}

export interface PendingDelivery {
  /** 発言ログのセグメントID(補正は同一IDでの上書き=addSpeakTranscriptの既存経路) */
  id: string
  source: string
  spoken: string
  markers: SpeakMarker[]
}

export interface DeliveryCorrection {
  id: string
  source: string
  text: string
}

/**
 * 発話1件の再生を追跡し、決着時に「補正が必要なときだけ」補正内容を返す状態機械。
 *
 * 守っている不変条件(ここが壊れるとログの二重補正・交差汚染になる):
 * - 決着は発話1件につき**一度だけ**(barge-in直後にwatchdogが重ねて発火しても2回目はnull)
 * - 位置は**単調最大**(abortでプレイヤー世代が進み位置カウンタが0へ巻き戻っても後退しない)
 * - 追跡開始前・追跡外(liveレーン)の位置・決着イベントには反応しない
 * - 新しいbeginは前の追跡を丸ごと破棄する(位置を引き継がない)
 * - 途中で音声を送出できなかった(背圧)事実は、後の再生完了で上書きしない
 * - 再生側が「送出できなかった」と確定した発話は、drainedで決着しても全文送出と読まない
 */
export class DeliveryTracker {
  private pending: (PendingDelivery & { playedBytes: number }) | null = null
  private openId: string | null = null
  private terminalFact: PlaybackTerminalFact | null = null
  /** 追跡中の発話で一部のchunkを送出できなかった */
  private partialLoss = false
  private terminalOutcome: SpeechTerminalOutcome | null = null
  private terminalPublication: { id: string; source: string; spoken: string; outcome: SpeechTerminalOutcome } | null = null

  /** Realtimeは最初の音声投入前に開き、同じ発話IDのbeginで本文を補充する。 */
  open(id: string): void {
    this.begin({ id, source: '', spoken: '', markers: [] })
    this.openId = id
  }

  begin(delivery: PendingDelivery): void {
    if (this.openId === delivery.id && this.pending?.id === delivery.id) {
      this.pending = { ...delivery, markers: [...delivery.markers], playedBytes: this.pending.playedBytes }
      this.openId = null
      return
    }
    this.openId = null
    this.pending = { ...delivery, markers: [...delivery.markers], playedBytes: 0 }
    this.terminalFact = null
    this.partialLoss = false
    this.terminalOutcome = null
    this.terminalPublication = null
  }

  noteTerminal(fact: PlaybackTerminalFact): void {
    if (!this.pending) return
    if (fact.kind === 'undelivered' && fact.reason === 'backpressure') this.partialLoss = true
    this.terminalFact = fact
  }

  notePosition(playedBytes: number): void {
    if (!this.pending) return
    this.pending.playedBytes = Math.max(this.pending.playedBytes, playedBytes)
  }

  /** 決着。補正不要(完了・全文一致)ならnull。呼び出し後は追跡解除される */
  settle(end: DeliveryEnd): DeliveryCorrection | null {
    const pending = this.pending
    if (!pending) { this.terminalOutcome = null; return null }
    this.pending = null
    if (this.openId !== null) {
      this.openId = null
      this.terminalFact = null
      this.partialLoss = false
      return null
    }
    // 監査 2026-09-24 C7: 経路が無い・閉じた等で送出できなかったと再生側が確定した発話は、
    // 完了通知の経路(drained)で決着しても「排水完了=全文送出」と読まない
    const known = this.terminalFact
    const neverSent = known?.kind === 'undelivered' && known.lastFact === 'none' && known.reason !== 'backpressure'
    const resolved = resolveDelivery({
      end: neverSent && end === 'drained' ? 'stalled' : end,
      playedBytes: pending.playedBytes,
      markers: pending.markers,
      spoken: pending.spoken
    })
    const fallback: PlaybackTerminalFact = resolved.status === 'undelivered'
      ? { kind: 'undelivered', lastFact: 'none', reason: 'no-route' }
      : resolved.status === 'interrupted'
        ? { kind: 'cancelled', playbackGeneration: 0 }
        : { kind: 'failed', retryable: true, reason: 'diagnostics-invalid' }
    // 監査 2026-09-24 C9: 途中の背圧で欠けた発話を、後から届いた再生完了で「完了」にしない
    const partial = this.partialLoss && resolved.status === 'playback-completed'
    const fact: PlaybackTerminalFact = partial
      ? { kind: 'undelivered', lastFact: 'playback-completed', reason: 'backpressure' }
      : this.terminalFact ?? fallback
    const text = partial ? `${resolved.text}${DELIVERY_NOTE_PARTIAL}` : resolved.text
    this.terminalOutcome = bindSpeechTerminalOutcome(pending.id, fact)
    this.terminalPublication = { id: pending.id, source: pending.source, spoken: text, outcome: this.terminalOutcome }
    this.terminalFact = null
    this.partialLoss = false
    if (text === pending.spoken) return null
    return { id: pending.id, source: pending.source, text }
  }

  takeTerminalOutcome(): SpeechTerminalOutcome | null {
    const outcome = this.terminalOutcome
    this.terminalOutcome = null
    return outcome
  }

  takeTerminalPublication(): { id: string; source: string; spoken: string; outcome: SpeechTerminalOutcome } | null {
    const publication = this.terminalPublication
    this.terminalPublication = null
    this.terminalOutcome = null
    return publication
  }
}
