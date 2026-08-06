export interface SilenceGateConfig {
  holdMs: number
  releaseSilenceMs: number
  minEnergyThreshold: number
  peakRatio: number
  bypassAfterMs: number
  frameMs: number
}

const ROLLING_PEAK_DECAY = 0.995
const NON_ZERO_RMS = 0.0005

/** S8-11: 短い無音をRealtimeサーバへ見せず、翻訳の発話単位をまとめる。 */
export class SilenceGate {
  private silenceMs = 0
  private released = false
  private rollingPeak = 0
  private unforwardedNonZeroMs = 0
  private bypassed = false

  constructor(private readonly cfg: SilenceGateConfig) {}

  /** 1フレーム(PCM16 mono)を入れ、いま転送すべきフレーム列を返す。 */
  push(frame: ArrayBuffer): ArrayBuffer[] {
    if (this.cfg.holdMs === 0) return [frame]
    if (this.bypassed) return [frame]

    const energy = rms(frame)
    this.rollingPeak = Math.max(energy, this.rollingPeak * ROLLING_PEAK_DECAY)
    const energyThreshold = Math.max(
      this.cfg.minEnergyThreshold,
      this.cfg.peakRatio * this.rollingPeak
    )

    if (energy >= energyThreshold) {
      this.silenceMs = 0
      this.released = false
      this.unforwardedNonZeroMs = 0
      return [frame]
    }

    let output: ArrayBuffer[] = []
    if (!this.released) {
      this.silenceMs += this.cfg.frameMs
      if (this.silenceMs >= this.cfg.holdMs) {
        this.released = true
        const releaseFrames = Math.ceil(this.cfg.releaseSilenceMs / this.cfg.frameMs)
        output = Array.from({ length: releaseFrames }, () => new ArrayBuffer(frame.byteLength))
      }
    }

    if (output.length > 0 || energy <= NON_ZERO_RMS) {
      this.unforwardedNonZeroMs = 0
    } else {
      this.unforwardedNonZeroMs += this.cfg.frameMs
      if (this.unforwardedNonZeroMs >= this.cfg.bypassAfterMs) {
        this.bypassed = true
        return [frame]
      }
    }

    return output
  }

  /** フェイルセーフにより以後のフレームを素通ししているか。 */
  wasBypassed(): boolean {
    return this.bypassed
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
