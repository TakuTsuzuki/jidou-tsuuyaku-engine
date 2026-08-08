/**
 * S8-16(v8): EpiAgent方式の入力ゲート(参照: EpiAgent feeder TranslationRouter)。
 * 旧SilenceGate(無音の切り詰め=時間軸不連続)を全廃し、閉時は**同尺のゼロフレーム**を
 * 送って時間軸を維持する(サーバVADの文脈を壊さない)。
 * - 開条件: RMS >= threshold または peak >= threshold*4(子音頭の取りこぼし防止)
 * - 開いたら holdMs の間は無音でも素通し
 * - threshold=0(既定)はゲート無効=素通し(EpiAgent既定と同じ)
 */

import { rmsInt16 } from './pcm'

export interface InputGateConfig {
  /** int16スケールのRMS閾値。0で無効(既定) */
  thresholdRms: number
  /** 開放保持時間(EpiAgent実装は700ms固定) */
  holdMs: number
}

export class InputGate {
  private openRemainingMs = 0

  constructor(private readonly cfg: InputGateConfig) {}

  /** 開いていれば入力をそのまま、閉じていれば同じ長さのゼロフレームを返す */
  process(frame: Int16Array, frameMs: number): Int16Array {
    if (this.cfg.thresholdRms <= 0) return frame

    const rms = rmsInt16(frame)
    let peak = 0
    for (let i = 0; i < frame.length; i++) {
      const a = Math.abs(frame[i])
      if (a > peak) peak = a
    }
    if (rms >= this.cfg.thresholdRms || peak >= this.cfg.thresholdRms * 4) {
      this.openRemainingMs = this.cfg.holdMs
      return frame
    }
    if (this.openRemainingMs > 0) {
      this.openRemainingMs -= frameMs
      return frame
    }
    return new Int16Array(frame.length)
  }

  reset(): void {
    this.openRemainingMs = 0
  }
}
