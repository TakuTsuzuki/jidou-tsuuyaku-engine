import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseWavPcm16 } from '../../src/shared/wav'
import { maxNormalizedPcmCorrelation } from '../../src/shared/crossLanePcm'

function readMono(path: string): { bytes: Buffer; samples: Int16Array; sampleRate: number } {
  const bytes = readFileSync(path)
  const parsed = parseWavPcm16(bytes)
  if (!parsed || parsed.channels !== 1) throw new Error(`expected PCM16 mono WAV: ${path}`)
  const source = new Int16Array(parsed.data.buffer, parsed.data.byteOffset, parsed.data.byteLength / 2)
  return { bytes, samples: source.slice(), sampleRate: parsed.sampleRate }
}

function rms(samples: Int16Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))]
}

const [remotePath, micPath] = process.argv.slice(2)
if (!remotePath || !micPath) throw new Error('usage: tsx cross-lane-wav-correlation.ts remote.wav mic.wav')
const remote = readMono(remotePath)
const mic = readMono(micPath)
if (remote.sampleRate !== mic.sampleRate) throw new Error('sample-rate mismatch')

const windowSamples = remote.sampleRate * 4
const hopSamples = remote.sampleRate
const commonSamples = Math.min(remote.samples.length, mic.samples.length)
const correlations: number[] = []
const micToRemoteRms: number[] = []

for (let offset = 0; offset + windowSamples <= commonSamples; offset += hopSamples) {
  const remoteWindow = remote.samples.slice(offset, offset + windowSamples)
  const micWindow = mic.samples.slice(offset, offset + windowSamples)
  const remoteRms = rms(remoteWindow)
  if (remoteRms < 100) continue
  correlations.push(maxNormalizedPcmCorrelation(micWindow, remoteWindow, {
    sampleRate: remote.sampleRate,
    threshold: 0,
    maxLagMs: 500,
    lagStepMs: 20,
    downsampleFactor: 8,
    minEvidenceMs: 400,
    maxEvidenceMs: 4_000
  }))
  micToRemoteRms.push(rms(micWindow) / remoteRms)
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
console.log(JSON.stringify({
  sampleRate: remote.sampleRate,
  durationMs: Math.round((commonSamples / remote.sampleRate) * 1_000),
  voicedWindows: correlations.length,
  correlation: {
    maximum: Math.max(0, ...correlations),
    p95: percentile(correlations, 0.95),
    median: percentile(correlations, 0.5),
    above055: correlations.filter((value) => value >= 0.55).length,
    above065: correlations.filter((value) => value >= 0.65).length,
    above075: correlations.filter((value) => value >= 0.75).length
  },
  micToRemoteRms: {
    p95: percentile(micToRemoteRms, 0.95),
    median: percentile(micToRemoteRms, 0.5)
  },
  remoteSha256: sha256(remote.bytes),
  micSha256: sha256(mic.bytes)
}, null, 2))
