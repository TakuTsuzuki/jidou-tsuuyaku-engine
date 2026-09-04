import { describe, expect, it } from 'vitest'
import {
  isCrossLaneTranscriptEcho,
  mapAudioClockInterval,
  mapAudioClockMs
} from '@shared/crossLaneEcho'

const cfg = { containmentThreshold: 0.55, alignmentToleranceMs: 1_500 }

describe('S58-2 audio-timeline cross-lane echo arbitration', () => {
  it('me STT投入が止まった区間をpiecewise anchorで会議時計へ戻す', () => {
    const anchors = [
      { audioMs: 0, meetingMs: 0 },
      { audioMs: 50, meetingMs: 5_000 }
    ]
    expect(mapAudioClockMs(anchors, 25)).toBe(25)
    expect(mapAudioClockMs(anchors, 50)).toBe(5_000)
    expect(mapAudioClockMs(anchors, 100)).toBe(5_050)
    expect(mapAudioClockMs([], 100)).toBeNull()
    expect(mapAudioClockInterval(anchors, 0, 50)).toBeNull()
    expect(mapAudioClockInterval(anchors, 0, 49)).toEqual({ startMs: 0, endMs: 49 })
    expect(mapAudioClockInterval(anchors, 50, 100)).toEqual({ startMs: 5_000, endMs: 5_050 })
  })

  it('STT到着が遅れても、同じ音声区間から出たremote漏れだけをechoと判定する', () => {
    expect(
      isCrossLaneTranscriptEcho(
        {
          id: 'me-late',
          text: 'The quarterly budget review starts next Friday.',
          startMs: 10_200,
          endMs: 12_900
        },
        [{
          id: 'remote-source',
          text: 'The quarterly budget review starts next Friday.',
          startMs: 10_000,
          endMs: 12_700
        }],
        cfg,
        () => true
      )
    ).toBe(true)
  })

  it('大きいremoteと重なった小声の本物meは本文が別なら保持する', () => {
    expect(
      isCrossLaneTranscriptEcho(
        { id: 'me-genuine', text: '少し音量を下げます', startMs: 10_200, endMs: 11_500 },
        [{
          id: 'remote-loud',
          text: 'The quarterly budget review starts next Friday.',
          startMs: 10_000,
          endMs: 12_700
        }],
        cfg,
        () => false
      )
    ).toBe(false)
  })

  it('remote無音時のmeと、離れた時刻で本当に復唱した同文meを保持する', () => {
    const me = { id: 'me-repeat', text: 'Please confirm the schedule.', startMs: 40_000, endMs: 42_000 }
    expect(isCrossLaneTranscriptEcho(me, [], cfg, () => false)).toBe(false)
    expect(
      isCrossLaneTranscriptEcho(
        me,
        [{ id: 'remote-old', text: me.text, startMs: 10_000, endMs: 12_000 }],
        cfg,
        () => true
      )
    ).toBe(false)
  })

  it('同時刻・同文でも音響的に独立した本物meはspeaker bleedと断定しない', () => {
    const me = { id: 'me-independent', text: 'Please confirm.', startMs: 5_000, endMs: 6_000 }
    const remote = { id: 'remote', text: me.text, startMs: 5_000, endMs: 6_000 }
    expect(isCrossLaneTranscriptEcho(me, [remote], cfg, () => false)).toBe(false)
  })

  it('me側が複数発話を連結しても、部分集合のremote漏れを双方向containmentで止める', () => {
    const me = {
      id: 'me-batched-echo',
      text: 'The quarterly budget review starts next Friday. We will send the agenda tomorrow.',
      startMs: 10_000,
      endMs: 25_000
    }
    const remote = {
      id: 'remote-short-final',
      text: 'We will send the agenda tomorrow.',
      startMs: 18_000,
      endMs: 21_000
    }
    expect(isCrossLaneTranscriptEcho(me, [remote], cfg, () => true)).toBe(true)
  })
})
