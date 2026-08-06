export interface SilenceGateConfig {
  holdMs: number
  releaseSilenceMs: number
  energyThreshold: number
  frameMs: number
}

/** S8-11: 短い無音をRealtimeサーバへ見せず、翻訳の発話単位をまとめる。 */
export class SilenceGate {
  private silenceMs = 0
  private released = false

  constructor(private readonly cfg: SilenceGateConfig) {}

  /** 1フレーム(PCM16 mono)を入れ、いま転送すべきフレーム列を返す。 */
  push(frame: ArrayBuffer): ArrayBuffer[] {
    if (this.cfg.holdMs === 0) return [frame]

    if (rms(frame) >= this.cfg.energyThreshold) {
      this.silenceMs = 0
      this.released = false
      return [frame]
    }

    if (this.released) return []
    this.silenceMs += this.cfg.frameMs
    if (this.silenceMs < this.cfg.holdMs) return []

    this.released = true
    const releaseFrames = Math.ceil(this.cfg.releaseSilenceMs / this.cfg.frameMs)
    return Array.from({ length: releaseFrames }, () => new ArrayBuffer(frame.byteLength))
  }
}

/** PCM16を[-1, 1)へ正規化した二乗平均平方根。 */
function rms(frame: ArrayBuffer): number {
  const sampleCount = Math.floor(frame.byteLength / Int16Array.BYTES_PER_ELEMENT)
  if (sampleCount === 0) return 0

  const samples = new Int16Array(frame, 0, sampleCount)
  let sumSquares = 0
  for (const sample of samples) {
    const normalized = sample / 32768
    sumSquares += normalized * normalized
  }
  return Math.sqrt(sumSquares / samples.length)
}
