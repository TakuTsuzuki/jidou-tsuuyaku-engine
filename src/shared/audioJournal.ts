/**
 * S1-12: キャプチャ〜STT間のロスレスリング(Audio Engine v4)。
 *
 * キャプチャされた音声フレームは無条件でここへ記録され(検閲なし)、consumer(STTセッション)は
 * 自分の消費位置(seq)から読み出す。セッション死亡・再起動中のフレームはリングに残り、
 * 復帰後の read() で追い付ける。リング容量を超えた欠落(dropped)は黙って失わず呼び出し側が
 * ユーザーへ明示する。
 */
export interface JournalReadResult {
  frames: Buffer[]
  nextSeq: number
  /** fromSeqがリング保持範囲より古かった場合の欠落フレーム数(正常時は0) */
  dropped: number
}

export class AudioJournal {
  private ring: Buffer[]
  private firstSeqValue = 0
  private nextSeqValue = 0

  constructor(private readonly capacityFrames: number) {
    if (capacityFrames < 1) throw new Error('capacityFrames must be >= 1')
    this.ring = new Array(capacityFrames)
  }

  /** フレームを無条件で記録しseqを返す。この関数に条件分岐を足さないこと(R21) */
  push(frame: Buffer): number {
    const seq = this.nextSeqValue
    this.ring[seq % this.capacityFrames] = frame
    this.nextSeqValue = seq + 1
    if (this.nextSeqValue - this.firstSeqValue > this.capacityFrames) {
      this.firstSeqValue = this.nextSeqValue - this.capacityFrames
    }
    return seq
  }

  read(fromSeq: number): JournalReadResult {
    const start = Math.max(fromSeq, this.firstSeqValue)
    const dropped = start - fromSeq
    const frames: Buffer[] = []
    for (let seq = start; seq < this.nextSeqValue; seq++) {
      frames.push(this.ring[seq % this.capacityFrames])
    }
    return { frames, nextSeq: this.nextSeqValue, dropped }
  }

  get firstSeq(): number {
    return this.firstSeqValue
  }

  get nextSeq(): number {
    return this.nextSeqValue
  }
}
