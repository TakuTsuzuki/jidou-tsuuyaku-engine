#!/usr/bin/env npx tsx
import { whisperConfig } from '../../experimental/whisper/config'
// OWNER同意済みローカル診断WAVを、内容を出力せずAEC+製品VADへ再生する。
// raw/processed音声はメモリ内だけ。標準出力はhash・frame数・発話窓数に限定する。
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { config } from '../../src/main/config'
import { applyGainInt16, rmsInt16, STT_LANE_GAIN } from '../../src/shared/pcm'
import { initialVadState, updateVad } from '../../experimental/whisper/vad'

const FRAME_BYTES = 1_600
const HEADER_BYTES = 16
const PACKET_BYTES = HEADER_BYTES + FRAME_BYTES

function value(name: string): string {
  const prefix = `--${name}=`
  const arg = process.argv.find((entry) => entry.startsWith(prefix))
  if (!arg || arg.length === prefix.length) throw new Error(`missing ${prefix}<path>`)
  return resolve(arg.slice(prefix.length))
}

function positiveNumber(name: string, fallback: number): number {
  const prefix = `--${name}=`
  const arg = process.argv.find((entry) => entry.startsWith(prefix))
  if (!arg) return fallback
  const parsed = Number(arg.slice(prefix.length))
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be positive`)
  return parsed
}

function undoCaptureGain(pcm: Buffer, gain: number): Buffer {
  if (gain === 1) return pcm
  const result = Buffer.allocUnsafe(pcm.length)
  for (let offset = 0; offset < pcm.length; offset += 2) {
    result.writeInt16LE(Math.round(pcm.readInt16LE(offset) / gain), offset)
  }
  return result
}

function wavPcm16Mono16k(path: string): Buffer {
  const wav = readFileSync(path)
  if (wav.subarray(0, 4).toString() !== 'RIFF' || wav.subarray(8, 12).toString() !== 'WAVE') {
    throw new Error('not RIFF/WAVE')
  }
  let offset = 12
  let formatOk = false
  let data: Buffer | null = null
  while (offset + 8 <= wav.length) {
    const id = wav.subarray(offset, offset + 4).toString()
    const size = wav.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + size > wav.length) throw new Error('truncated WAV chunk')
    if (id === 'fmt ') {
      formatOk = size >= 16 && wav.readUInt16LE(start) === 1 &&
        wav.readUInt16LE(start + 2) === 1 && wav.readUInt32LE(start + 4) === 16_000 &&
        wav.readUInt16LE(start + 14) === 16
    }
    if (id === 'data') data = Buffer.from(wav.subarray(start, start + size))
    offset = start + size + (size % 2)
  }
  if (!formatOk || !data) throw new Error('expected PCM16 mono 16k WAV')
  return data
}

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function countAcceptedWindows(frames: Buffer[]): number {
  const vad = { ...whisperConfig.vad, absMinRms: config.listen.acousticEcho.meVadAbsMinRms }
  let state = initialVadState(vad)
  let utteranceSamples = 0
  let voicedSamples = 0
  let accepted = 0
  const finish = (): void => {
    if (voicedSamples >= 16_000 * whisperConfig.minUtteranceSec) accepted += 1
    utteranceSamples = 0
    voicedSamples = 0
  }
  for (const frame of frames) {
    // 実製品と同じ順序: 生mic→AEC→STT lane gain→VAD/STT。
    const rawSamples = new Int16Array(frame.buffer, frame.byteOffset, frame.byteLength / 2)
    const samples = applyGainInt16(rawSamples, STT_LANE_GAIN)
    const result = updateVad(state, rmsInt16(samples), 50, vad)
    state = result.state
    if (state.inSpeech || result.edge === 'end') {
      utteranceSamples += samples.length
      if (result.voiced) voicedSamples += samples.length
    }
    if (result.edge === 'end') finish()
    else if (state.inSpeech && utteranceSamples / 16_000 >= whisperConfig.maxUtteranceSec) {
      finish()
    }
  }
  if (utteranceSamples > 0) finish()
  return accepted
}

const remote = wavPcm16Mono16k(value('remote'))
const capturedMic = wavPcm16Mono16k(value('mic'))
// 旧録音はSTT_LANE_GAIN適用後だった。manifest由来の値を明示し、AECへは生scaleを戻す。
const micCaptureGain = positiveNumber('mic-capture-gain', 1)
const mic = undoCaptureGain(capturedMic, micCaptureGain)
const frameCount = Math.floor(Math.min(remote.length, mic.length) / FRAME_BYTES)
if (frameCount === 0) throw new Error('no complete 50ms frame pair')
const input: Buffer[] = []
for (let index = 0; index < frameCount; index += 1) {
  const header = Buffer.alloc(HEADER_BYTES)
  header.write('JAE1')
  header.writeUInt32LE(1, 4)
  header.writeBigUInt64LE(BigInt(index), 8)
  input.push(
    header,
    remote.subarray(index * FRAME_BYTES, (index + 1) * FRAME_BYTES),
    mic.subarray(index * FRAME_BYTES, (index + 1) * FRAME_BYTES)
  )
}
const helper = resolve('vendor/bin/audio-aec')
const processingStartedAt = performance.now()
const run = spawnSync(helper, [], { input: Buffer.concat(input), maxBuffer: 128 * 1024 * 1024 })
const processingMs = performance.now() - processingStartedAt
if (run.status !== 0) throw new Error(`audio-aec failed: status=${run.status ?? 'signal'}`)
if (run.stdout.length !== frameCount * PACKET_BYTES) throw new Error('AEC output frame count mismatch')
const processed: Buffer[] = []
for (let index = 0; index < frameCount; index += 1) {
  const packet = run.stdout.subarray(index * PACKET_BYTES, (index + 1) * PACKET_BYTES)
  if (packet.subarray(0, 4).toString() !== 'JAO1' ||
      packet.readUInt32LE(4) !== 1 || packet.readBigUInt64LE(8) !== BigInt(index)) {
    throw new Error(`AEC output identity mismatch at frame ${index}`)
  }
  processed.push(Buffer.from(packet.subarray(HEADER_BYTES)))
}

process.stdout.write(`${JSON.stringify({
  schemaVersion: 1,
  remoteSha256: sha(remote),
  capturedMicSha256: sha(capturedMic),
  aecMicSha256: sha(mic),
  micCaptureGain,
  frameCount,
  processedFrames: processed.length,
  rawFallbackFrames: 0,
  acceptedMeWindows: countAcceptedWindows(processed),
  audioDurationMs: frameCount * 50,
  processingMs: Math.round(processingMs * 10) / 10,
  realtimeFactor: Math.round((processingMs / (frameCount * 50)) * 10_000) / 10_000,
  invariant: processed.length === frameCount ? 'PASS' : 'FAIL'
})}\n`)
