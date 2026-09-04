import {
  applyGainInt16,
  downsample48to16,
  downsample48to24,
  STT_LANE_GAIN,
  toArrayBuffer
} from '@shared/pcm'

export interface ListenMicFrames {
  /** AEC near-end。far-endと同じ生PCM scaleを保つ。 */
  aecInput16: ArrayBuffer
  /** 逐次通訳側は従来どおりSTT lane gain済み。 */
  speakInput16: ArrayBuffer
  /** Realtime送信用。gainなし。 */
  realtimeInput24: ArrayBuffer
}

export function splitListenMicFrame(frame48: ArrayBuffer): ListenMicFrames {
  const input = new Int16Array(frame48)
  const raw16 = downsample48to16(input)
  return {
    aecInput16: toArrayBuffer(new Uint8Array(raw16.buffer)),
    speakInput16: toArrayBuffer(new Uint8Array(applyGainInt16(raw16, STT_LANE_GAIN).buffer)),
    realtimeInput24: toArrayBuffer(new Uint8Array(downsample48to24(input).buffer))
  }
}

export function gainListenSttAfterAec(processed16: ArrayBuffer): ArrayBuffer {
  const gained = applyGainInt16(new Int16Array(processed16), STT_LANE_GAIN)
  return toArrayBuffer(new Uint8Array(gained.buffer))
}
