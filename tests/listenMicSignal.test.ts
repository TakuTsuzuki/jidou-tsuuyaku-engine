import { describe, expect, it } from 'vitest'
import { STT_LANE_GAIN } from '../src/shared/pcm'
import {
  gainListenSttAfterAec,
  splitListenMicFrame
} from '../src/main/audio/listenMicSignal'

describe('S62 Listen mic signal order', () => {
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
