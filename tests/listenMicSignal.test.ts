import { afterEach, describe, expect, it, vi } from 'vitest'
import * as pcm from '../src/shared/pcm'
import { STT_LANE_GAIN } from '../src/shared/pcm'
import {
  gainListenSttAfterAec,
  splitListenMicFrame
} from '../src/main/audio/listenMicSignal'

describe('S64 Listen mic signal order', () => {
  afterEach(() => vi.restoreAllMocks())

  it('Listen全frameのraw16を保ち、未使用のSpeak gain/Realtime変換は実行しない', () => {
    const gain = vi.spyOn(pcm, 'applyGainInt16')
    const resample24 = vi.spyOn(pcm, 'downsample48to24')
    const frames = Array.from({ length: 20 }, (_, index) => {
      const source = new Int16Array(2_400).fill(index + 1)
      return splitListenMicFrame(source.buffer)
    })
    expect(frames.map((frame) => new Int16Array(frame.aecInput16)[0]))
      .toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
    expect(gain).not.toHaveBeenCalled()
    expect(resample24).not.toHaveBeenCalled()

    const first = frames[0]
    expect(new Int16Array(first.speakInput16)[0]).toBe(STT_LANE_GAIN)
    expect(first.speakInput16).toBe(first.speakInput16)
    expect(gain).toHaveBeenCalledOnce()
    expect(resample24).not.toHaveBeenCalled()
    expect(new Int16Array(first.realtimeInput24)[0]).toBe(1)
    expect(first.realtimeInput24).toBe(first.realtimeInput24)
    expect(resample24).toHaveBeenCalledOnce()
  })

  it('AECへは生16k、Speakへは6x、Realtimeへは未増幅24kを分岐する', () => {
    const source = new Int16Array(2_400)
    source.fill(100)
    const frames = splitListenMicFrame(source.buffer)

    expect(new Int16Array(frames.aecInput16)).toHaveLength(800)
    expect(new Int16Array(frames.aecInput16)[0]).toBe(100)
    expect(new Int16Array(frames.speakInput16)[0]).toBe(100 * STT_LANE_GAIN)
    expect(new Int16Array(frames.realtimeInput24)).toHaveLength(1_200)
    expect(new Int16Array(frames.realtimeInput24)[0]).toBe(100)
  })

  it('STT lane gainはAEC出力後に一度だけ適用する', () => {
    const processed = new Int16Array(800)
    processed.fill(123)
    const gained = new Int16Array(gainListenSttAfterAec(processed.buffer))
    expect(gained[0]).toBe(123 * STT_LANE_GAIN)
  })
})
