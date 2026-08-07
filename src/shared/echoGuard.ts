import { isEchoOfRemote } from './segmentMerge'

/**
 * S4-2(v3): TTS/AI訳の回り込みガード(意味層)。
 *
 * 旧実装はspeakingフェーズ中に相手ch音声を丸ごと破棄していた(最長35秒、R21違反)。
 * TTSはBH16直結でスピーカーへ出ないため音響回り込みは原理上ほぼ起きないが、
 * BH16が既定出力に設定されている等の異常系の保険として、Speakが送出した訳文と
 * 相手ch finalの類似判定(正規化+レーベンシュタイン、S3-8と同一実装)で破棄する。
 */
export interface EchoGuardConfig {
  /** 送出訳文を照合対象として保持する窓(ms) */
  windowMs: number
}

export class TtsEchoGuard {
  private spoken: Array<{ text: string; atMs: number }> = []

  constructor(private readonly cfg: EchoGuardConfig) {}

  /** Speakが相手へ送出したAI訳文を記録する */
  recordSpoken(text: string, atMs: number): void {
    if (!text.trim()) return
    this.spoken.push({ text, atMs })
    this.prune(atMs)
  }

  /** 相手ch finalが直近の自TTS訳文のエコーかを判定する */
  isEcho(finalText: string, atMs: number): boolean {
    this.prune(atMs)
    if (this.spoken.length === 0) return false
    return isEchoOfRemote(
      finalText,
      this.spoken.map((s) => s.text)
    )
  }

  reset(): void {
    this.spoken = []
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.cfg.windowMs
    this.spoken = this.spoken.filter((s) => s.atMs >= cutoff)
  }
}
