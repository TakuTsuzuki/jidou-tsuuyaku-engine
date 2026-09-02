export interface PcmCorrelationConfig {
  sampleRate: number
  threshold: number
  maxLagMs: number
  lagStepMs: number
  downsampleFactor: number
  minEvidenceMs: number
  maxEvidenceMs: number
}

interface TimedPcmFrame {
  startMs: number
  endMs: number
  samples: Int16Array
}

export interface AudioInterval {
  startMs: number
  endMs: number
}

function decimateTail(samples: Int16Array, cfg: PcmCorrelationConfig): Float64Array {
  const maxSourceSamples = Math.floor((cfg.maxEvidenceMs / 1_000) * cfg.sampleRate)
  const sourceStart = Math.max(0, samples.length - maxSourceSamples)
  const count = Math.ceil((samples.length - sourceStart) / cfg.downsampleFactor)
  const out = new Float64Array(count)
  for (let i = 0, source = sourceStart; source < samples.length; i++, source += cfg.downsampleFactor) {
    out[i] = samples[source]
  }
  return out
}

/** scale/polarity不変の正規化PCM相関。silenceや短すぎる窓は証拠なし(0)へ倒す。 */
export function maxNormalizedPcmCorrelation(
  leftPcm: Int16Array,
  rightPcm: Int16Array,
  cfg: PcmCorrelationConfig
): number {
  const left = decimateTail(leftPcm, cfg)
  const right = decimateTail(rightPcm, cfg)
  const reducedRate = cfg.sampleRate / cfg.downsampleFactor
  const minimum = Math.ceil((cfg.minEvidenceMs / 1_000) * reducedRate)
  const maxLag = Math.ceil((cfg.maxLagMs / 1_000) * reducedRate)
  const lagStep = Math.max(1, Math.round((cfg.lagStepMs / 1_000) * reducedRate))
  let maximum = 0

  for (let lag = -maxLag; lag <= maxLag; lag += lagStep) {
    const leftStart = Math.max(0, lag)
    const rightStart = Math.max(0, -lag)
    const length = Math.min(left.length - leftStart, right.length - rightStart)
    if (length < minimum) continue
    let leftSum = 0
    let rightSum = 0
    for (let i = 0; i < length; i++) {
      leftSum += left[leftStart + i]
      rightSum += right[rightStart + i]
    }
    const leftMean = leftSum / length
    const rightMean = rightSum / length
    let covariance = 0
    let leftEnergy = 0
    let rightEnergy = 0
    for (let i = 0; i < length; i++) {
      const l = left[leftStart + i] - leftMean
      const r = right[rightStart + i] - rightMean
      covariance += l * r
      leftEnergy += l * l
      rightEnergy += r * r
    }
    if (leftEnergy <= 0 || rightEnergy <= 0) continue
    maximum = Math.max(maximum, Math.abs(covariance / Math.sqrt(leftEnergy * rightEnergy)))
  }
  return maximum
}

function concat(parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** 会議中だけ保持するbounded in-memory PCM証拠。永続化・外部送信はしない。 */
export class CrossLanePcmEvidence {
  private remote: TimedPcmFrame[] = []
  private me: TimedPcmFrame[] = []

  constructor(
    private readonly retentionMs: number,
    private readonly cfg: PcmCorrelationConfig
  ) {}

  reset(): void {
    this.remote = []
    this.me = []
  }

  push(track: 'remote' | 'me', meetingAtMs: number, pcm: Buffer): void {
    const source = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2)
    const samples = source.slice()
    const durationMs = (samples.length / this.cfg.sampleRate) * 1_000
    const startMs = Math.max(0, meetingAtMs)
    const endMs = startMs + durationMs
    const frame = { startMs, endMs, samples }
    const frames = track === 'remote' ? this.remote : this.me
    frames.push(frame)
    const cutoff = endMs - this.retentionMs
    while (frames.length > 0 && frames[0].endMs < cutoff) frames.shift()
  }

  correlated(me: AudioInterval, remote: AudioInterval): boolean {
    const mePcm = this.extract(this.me, me)
    const remotePcm = this.extract(this.remote, remote)
    return maxNormalizedPcmCorrelation(mePcm, remotePcm, this.cfg) >= this.cfg.threshold
  }

  private extract(frames: readonly TimedPcmFrame[], interval: AudioInterval): Int16Array {
    const parts: Int16Array[] = []
    for (const frame of frames) {
      const overlapStart = Math.max(frame.startMs, interval.startMs)
      const overlapEnd = Math.min(frame.endMs, interval.endMs)
      if (overlapEnd <= overlapStart) continue
      const from = Math.max(
        0,
        Math.floor(((overlapStart - frame.startMs) / 1_000) * this.cfg.sampleRate)
      )
      const to = Math.min(
        frame.samples.length,
        Math.ceil(((overlapEnd - frame.startMs) / 1_000) * this.cfg.sampleRate)
      )
      if (to > from) parts.push(frame.samples.slice(from, to))
    }
    return concat(parts)
  }
}
