export interface SilenceGateConfig {
  holdMs: number
  releaseSilenceMs: number
  minEnergyThreshold: number
  /**
   * v3: 発話閾値=max(minEnergyThreshold, ノイズフロア×floorRatio)。
   * 旧v2の「ローリングピーク×peakRatio」は、大声(実測RMS≈0.12)の直後に閾値が
   * 0.037へ跳ね上がり、続く普通の声(≈0.03)を無音と誤分類して堰き止める実地事故を
   * 起こした(2026-08-08 Discordテスト: 発話がAPIへ届かず訳が歯抜けに)。
   * フロアはS1-11のVADと同じ思想で「非発話フレームのみEMA更新」し、発話で閾値が
   * 吊り上がる構造を排除する
   */
  floorRatio: number
  bypassAfterMs: number
  frameMs: number
}

const FLOOR_ALPHA = 0.05
const NON_ZERO_RMS = 0.0005

/** S8-11: 短い無音をRealtimeサーバへ見せず、翻訳の発話単位をまとめる。 */
export class SilenceGate {
  private silenceMs = 0
  private released = false
  private noiseFloor: number
  private unforwardedNonZeroMs = 0
  private bypassed = false

  constructor(private readonly cfg: SilenceGateConfig) {
    // 初期フロアは「閾値がちょうどminEnergyThresholdになる」値(起動直後から静かな声を通す)
    this.noiseFloor = cfg.minEnergyThreshold / Math.max(1, cfg.floorRatio)
  }

  /** 1フレーム(PCM16 mono)を入れ、いま転送すべきフレーム列を返す。 */
  push(frame: ArrayBuffer): ArrayBuffer[] {
    if (this.cfg.holdMs === 0) return [frame]
    if (this.bypassed) return [frame]

    const energy = rms(frame)
    const energyThreshold = Math.max(
      this.cfg.minEnergyThreshold,
      this.noiseFloor * this.cfg.floorRatio
    )

    if (energy >= energyThreshold) {
      // 発話フレームではフロアを更新しない(発話で閾値が吊り上がらない=v3の核心)
      this.silenceMs = 0
      this.released = false
      this.unforwardedNonZeroMs = 0
      return [frame]
    }

    // 非発話フレームのみノイズフロアを追従させる
    this.noiseFloor = this.noiseFloor * (1 - FLOOR_ALPHA) + energy * FLOOR_ALPHA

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
