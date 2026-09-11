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
  /** 消費時だけ変換する。逐次通訳側は従来どおりSTT lane gain済み。 */
  readonly speakInput16: ArrayBuffer
  /** Realtimeが消費するときだけ24kへ変換する。gainなし。 */
  readonly realtimeInput24: ArrayBuffer
}

export function splitListenMicFrame(frame48: ArrayBuffer): ListenMicFrames {
  const input = new Int16Array(frame48)
  const raw16 = downsample48to16(input)
  let speakInput16: ArrayBuffer | undefined
  let realtimeInput24: ArrayBuffer | undefined
  return {
    aecInput16: toArrayBuffer(new Uint8Array(raw16.buffer)),
    get speakInput16() {
      return speakInput16 ??= toArrayBuffer(new Uint8Array(applyGainInt16(raw16, STT_LANE_GAIN).buffer))
    },
    get realtimeInput24() {
      return realtimeInput24 ??= toArrayBuffer(new Uint8Array(downsample48to24(input).buffer))
    }
  }
}

export function gainListenSttAfterAec(processed16: ArrayBuffer): ArrayBuffer {
  const gained = applyGainInt16(new Int16Array(processed16), STT_LANE_GAIN)
  return toArrayBuffer(new Uint8Array(gained.buffer))
}
