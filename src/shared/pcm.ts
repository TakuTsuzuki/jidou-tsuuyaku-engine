/**
 * PCM音声の共通定数・純関数。
 * パイプラインの正規形は 16kHz mono PCM16、フレームは50ms=1600バイト(不変条件)。
 * 旧実装はRMS×3(スケール不一致)・リサンプル×2・フレーム定数×4箇所に分散していた。
 */

/** パイプラインの正規サンプルレート(Realtime通訳のみ内部で24kHzへ変換) */
export const PCM_SAMPLE_RATE = 16_000
/** キャプチャ/タップの1フレーム長 */
export const PCM_FRAME_MS = 50
/** 16kHz mono PCM16 の50msフレーム = 1600バイト */
export const PCM_FRAME_BYTES = (PCM_SAMPLE_RATE / 1000) * PCM_FRAME_MS * 2

/** RMS(int16スケール 0〜32767)。正規化スケール(0〜1)は 32768 で割る */
export function rmsInt16(samples: Int16Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** Node Buffer等のviewから、その範囲だけの新しいArrayBufferを得る(3箇所のas ArrayBufferイディオムの置換) */
export function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer
}

/** S8-2: 16kHz PCM16 → 24kHz PCM16(線形補間)。Realtime通訳の入力用 */
export function resample16to24(input: Int16Array): Int16Array {
  const outLen = Math.floor((input.length * 3) / 2)
  const out = new Int16Array(outLen)
  const last = input.length - 1
  for (let i = 0; i < outLen; i++) {
    const pos = (i * 2) / 3
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, last)
    const frac = pos - i0
    out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac)
  }
  return out
}

/**
 * 入出力の時間長を保つ線形補間リサンプル(Float32)。
 * rendererのAudioWorklet(public/worklets/pcm-stream-player.js)は同一アルゴリズムを
 * 自前実装している(workletはバンドル外でimport不可)。変更時は両方を同期すること
 */
export function resampleLinear(
  input: Float32Array,
  inputRate: number,
  outputRate: number
): Float32Array {
  if (!Number.isFinite(inputRate) || inputRate <= 0) {
    throw new RangeError('inputRate must be positive')
  }
  if (!Number.isFinite(outputRate) || outputRate <= 0) {
    throw new RangeError('outputRate must be positive')
  }
  if (input.length === 0) return new Float32Array()
  if (inputRate === outputRate) return input.slice()

  const outputLength = Math.max(1, Math.round((input.length * outputRate) / inputRate))
  const output = new Float32Array(outputLength)
  const sourceStep = inputRate / outputRate
  for (let i = 0; i < outputLength; i++) {
    const position = i * sourceStep
    const left = Math.min(input.length - 1, Math.floor(position))
    const right = Math.min(input.length - 1, left + 1)
    const fraction = position - left
    output[i] = input[left] + (input[right] - input[left]) * fraction
  }
  return output
}
