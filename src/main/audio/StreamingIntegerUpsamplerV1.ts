/**
 * Boundary-independent integer-phase upsampler. It never reads caller memory after return
 * and supports only source rates up to the canonical 48 kHz device clock.
 */
export class StreamingIntegerUpsamplerV1 {
  private nextSequence = 1n
  private previous: number | null = null
  private ended = false
  private readonly factor: number

  constructor(readonly sourceRateHz: number, readonly targetRateHz = 48_000) {
    if (![16_000, 24_000, 48_000].includes(sourceRateHz) || targetRateHz !== 48_000 ||
      targetRateHz % sourceRateHz !== 0) throw new Error('unsupported-source-rate')
    this.factor = targetRateHz / sourceRateHz
  }

  push(sourceSequenceU64: bigint, samples: Float32Array): Float32Array {
    if (this.ended) throw new Error('source-ended')
    if (sourceSequenceU64 !== this.nextSequence) throw new Error('source-sequence-invalid')
    if (Object.getPrototypeOf(samples) !== Float32Array.prototype || !(samples.buffer instanceof ArrayBuffer) ||
      samples.buffer instanceof SharedArrayBuffer || samples.length < 1 || samples.length > 4_096) throw new Error('invalid-sample')
    const owned = new Float32Array(samples)
    for (const sample of owned) if (!Number.isFinite(sample)) throw new Error('invalid-sample')
    const output: number[] = []
    let previous = this.previous
    for (const current of owned) {
      if (previous !== null) {
        for (let phase = 0; phase < this.factor; phase++) {
          const sample = Math.fround(previous + (current - previous) * (phase / this.factor))
          output.push(Object.is(sample, -0) ? 0 : sample)
        }
      }
      previous = current
    }
    this.previous = previous
    this.nextSequence++
    return Float32Array.from(output)
  }

  /** EOS owns the final sample's exact factor-sized tail. Replays and gaps mutate no state. */
  finish(sourceSequenceU64: bigint): Float32Array {
    if (this.ended) throw new Error('source-ended')
    if (sourceSequenceU64 !== this.nextSequence) throw new Error('source-sequence-invalid')
    if (this.previous === null) throw new Error('empty-source')
    const output = new Float32Array(this.factor)
    output.fill(Object.is(this.previous, -0) ? 0 : this.previous)
    this.ended = true
    this.nextSequence++
    return output
  }
}
