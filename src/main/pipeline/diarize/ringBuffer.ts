interface PcmChunk {
  startSample: number
  endSample: number
  pcm: Buffer
}

/**
 * PCM16 monoを、壁時計ではなく投入済みサンプル数の絶対位置で保持するリングバッファ。
 * sliceの終端は通常の配列sliceと同じくend-exclusive。
 */
export class PcmRingBuffer {
  private readonly capacitySamples: number
  private readonly chunks: PcmChunk[] = []
  private totalSamples = 0

  constructor(
    private readonly sampleRate: number,
    capacitySec: number
  ) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('sampleRate must be positive')
    if (!Number.isFinite(capacitySec) || capacitySec <= 0) throw new Error('capacitySec must be positive')
    this.capacitySamples = Math.max(1, Math.floor(sampleRate * capacitySec))
  }

  push(pcm: Buffer): void {
    if (pcm.byteLength % 2 !== 0) throw new Error('PCM16 buffer must contain whole samples')
    const inputSamples = pcm.byteLength / 2
    if (inputSamples === 0) return

    const inputEnd = this.totalSamples + inputSamples
    const keptSamples = Math.min(inputSamples, this.capacitySamples)
    const keptStart = inputEnd - keptSamples
    const byteOffset = (inputSamples - keptSamples) * 2
    this.chunks.push({
      startSample: keptStart,
      endSample: inputEnd,
      pcm: Buffer.from(pcm.subarray(byteOffset))
    })
    this.totalSamples = inputEnd
    this.trimOldSamples()
  }

  slice(startMs: number, endMs: number, marginMs: number): Buffer {
    if (endMs < startMs) return Buffer.alloc(0)
    const oldestSample = Math.max(0, this.totalSamples - this.capacitySamples)
    const requestedStart = Math.floor(((startMs - marginMs) * this.sampleRate) / 1000)
    const requestedEnd = Math.ceil(((endMs + marginMs) * this.sampleRate) / 1000)
    const startSample = Math.max(oldestSample, requestedStart, 0)
    const endSample = Math.min(this.totalSamples, requestedEnd)
    if (endSample <= startSample) return Buffer.alloc(0)

    const parts: Buffer[] = []
    for (const chunk of this.chunks) {
      const overlapStart = Math.max(startSample, chunk.startSample)
      const overlapEnd = Math.min(endSample, chunk.endSample)
      if (overlapEnd <= overlapStart) continue
      const from = (overlapStart - chunk.startSample) * 2
      const to = (overlapEnd - chunk.startSample) * 2
      parts.push(chunk.pcm.subarray(from, to))
    }
    return Buffer.concat(parts, (endSample - startSample) * 2)
  }

  private trimOldSamples(): void {
    const oldestSample = Math.max(0, this.totalSamples - this.capacitySamples)
    while (this.chunks[0]?.endSample <= oldestSample) this.chunks.shift()
    const first = this.chunks[0]
    if (first && first.startSample < oldestSample) {
      const dropped = oldestSample - first.startSample
      first.pcm = Buffer.from(first.pcm.subarray(dropped * 2))
      first.startSample = oldestSample
    }
  }
}
