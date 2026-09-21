import { describe, expect, it } from 'vitest'
import { minutesLinkage } from '../src/renderer/src/components/minutesLinkage'

describe('S74-5 minutes linkage selector', () => {
  it.each([
    [{ confirmedAt: null, linkedEvent: null }, { kind: 'unconfirmed' }],
    [{ confirmedAt: '2026-09-21T00:00:00Z', linkedEvent: null }, { kind: 'confirmed' }],
    [{ confirmedAt: null, linkedEvent: { eventId: 'e1', title: 'zh-Hans 顾客会议', calendar: 'Google' } },
      { kind: 'linked', title: 'zh-Hans 顾客会议' }]
  ] as const)('%o -> %o', (snapshot, expected) => {
    expect(minutesLinkage(snapshot)).toEqual(expected)
  })
})
