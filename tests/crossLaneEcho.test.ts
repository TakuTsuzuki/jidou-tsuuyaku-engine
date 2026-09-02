import { describe, expect, it } from 'vitest'
import { isCrossLaneTranscriptEcho } from '@shared/crossLaneEcho'

const cfg = { containmentThreshold: 0.55, alignmentToleranceMs: 1_500 }

describe('S57-2 audio-timeline cross-lane echo arbitration', () => {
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
        cfg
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
        cfg
      )
    ).toBe(false)
  })

  it('remote無音時のmeと、離れた時刻で本当に復唱した同文meを保持する', () => {
    const me = { id: 'me-repeat', text: 'Please confirm the schedule.', startMs: 40_000, endMs: 42_000 }
    expect(isCrossLaneTranscriptEcho(me, [], cfg)).toBe(false)
    expect(
      isCrossLaneTranscriptEcho(
        me,
        [{ id: 'remote-old', text: me.text, startMs: 10_000, endMs: 12_000 }],
        cfg
      )
    ).toBe(false)
  })
})
