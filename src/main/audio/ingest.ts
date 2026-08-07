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
  private consumedSeq = 0
  private ingested = 0
  private dropped = 0
  private consumed = 0

  constructor(capacityFrames: number) {
    this.journal = new AudioJournal(capacityFrames)
  }

  push(frame: Buffer): void {
    this.journal.push(frame)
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

  counters(): IngestCounters {
    return {
      ingestFrames: this.ingested,
      journalDropped: this.dropped,
      sttConsumed: this.consumed
    }
  }
}
