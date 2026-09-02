import { AudioJournal } from '@shared/audioJournal'

/**
 * S1-12/S14-5: チャンネル(remote/me)ごとの取込点。
 * キャプチャ層からのフレームを無条件でジャーナルへ記録し(R21「キャプチャ層は神聖」)、
 * STT consumerの消費位置と流量カウンタを保持する。
 * この層にフェーズ・セッション状態による破棄コードを置かないこと。
 */
export interface IngestCounters {
  ingestFrames: number
  journalDropped: number
  sttConsumed: number
}

export class ChannelIngest {
  private journal: AudioJournal
  private captureStartBySlot: Array<number | undefined>
  private consumedSeq = 0
  private ingested = 0
  private dropped = 0
  private consumed = 0

  constructor(private readonly capacityFrames: number) {
    this.journal = new AudioJournal(capacityFrames)
    this.captureStartBySlot = new Array(capacityFrames)
  }

  push(frame: Buffer, captureStartMs?: number): void {
    const seq = this.journal.push(frame)
    this.captureStartBySlot[seq % this.capacityFrames] = captureStartMs
    this.ingested++
  }

  /** consumer(STT)の未消費フレームを取り出し、消費位置を進める。 */
  take(): { frames: Buffer[]; dropped: number } {
    const r = this.journal.read(this.consumedSeq)
    this.consumedSeq = r.nextSeq
    this.dropped += r.dropped
    this.consumed += r.frames.length
    return { frames: r.frames, dropped: r.dropped }
  }

  /**
   * STT sessionがfinalを返す前に死んだ場合だけ、直近の投入済み区間を再送対象へ戻す。
   * AudioJournalの保持範囲より前へは戻さず、戻した実フレーム数を返す。
   */
  replayLast(maxFrames: number): { frames: number; captureStartMs: number | null } {
    const target = Math.max(this.journal.firstSeq, this.consumedSeq - Math.max(0, maxFrames))
    const replayed = this.consumedSeq - target
    this.consumedSeq = target
    this.consumed = Math.max(0, this.consumed - replayed)
    return {
      frames: replayed,
      captureStartMs:
        replayed > 0 ? (this.captureStartBySlot[target % this.capacityFrames] ?? null) : null
    }
  }

  counters(): IngestCounters {
    return {
      ingestFrames: this.ingested,
      journalDropped: this.dropped,
      sttConsumed: this.consumed
    }
  }
}
