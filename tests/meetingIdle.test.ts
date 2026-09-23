import { describe, expect, it } from 'vitest'
import { MeetingIdleGuard } from '@shared/meetingIdle'

const quietMs = 10_000
const warningMs = 180_000
const create = (): MeetingIdleGuard => new MeetingIdleGuard({ quietMs, warningMs })
const warningId = (guard: MeetingIdleGuard, now: number): number => {
  guard.poll(now)
  const state = guard.snapshot(now)
  expect(state?.kind).toBe('warning')
  if (state?.kind !== 'warning') throw new Error('warning expected')
  return state.id
}

describe('S60-7: main-owned meeting idle deadline', () => {
  it('inactive observations do nothing; repeated listening status does not postpone the quiet boundary', () => {
    const guard = create()
    guard.observeActivity(100)
    expect(guard.poll(100_000)).toBeNull()
    guard.setListening(true, 100_000)
    guard.setListening(true, 109_000)
    expect(guard.poll(109_999)).toBeNull()
    const id = warningId(guard, 110_000)
    expect(guard.snapshot(110_000)).toEqual({ kind: 'warning', id, remainingSeconds: 180, reason: 'quiet' })
  })

  it('activity resets monitoring and clears an existing warning with a fresh quiet period', () => {
    const guard = create()
    guard.setListening(true, 0)
    guard.observeActivity(9_000)
    expect(guard.poll(18_999)).toBeNull()
    const oldId = warningId(guard, 19_000)
    guard.observeActivity(20_000)
    expect(guard.snapshot(20_000)).toBeNull()
    expect(guard.expired(20_000)).toBeNull()
    expect(guard.poll(29_999)).toBeNull()
    expect(warningId(guard, 30_000)).toBeGreaterThan(oldId)
  })

  it('a late poll gives the displayed warning its full grace period, with a stable deadline', () => {
    const guard = create()
    guard.setListening(true, 0)
    const id = warningId(guard, 50_000)
    expect(guard.snapshot(50_001)).toEqual({ kind: 'warning', id, remainingSeconds: 180, reason: 'quiet' })
    expect(guard.poll(229_999)).toEqual({ kind: 'warning', id, remainingSeconds: 1, reason: 'quiet' })
    expect(guard.expired(229_999)).toBeNull()
    expect(guard.expired(230_000)).toBe(id)
    expect(guard.poll(230_001)).toEqual({ kind: 'warning', id, remainingSeconds: 0, reason: 'quiet' })
  })

  it('only the current warning can continue; continuing resets the full quiet period', () => {
    const guard = create()
    guard.setListening(true, 0)
    const firstId = warningId(guard, quietMs)
    expect(guard.continue(firstId + 1, 11_000)).toBe(false)
    expect(guard.continue(firstId, 12_000)).toBe(true)
    expect(guard.continue(firstId, 13_000)).toBe(false)
    expect(guard.poll(21_999)).toBeNull()
    const nextId = warningId(guard, 22_000)
    expect(nextId).toBeGreaterThan(firstId)
    expect(guard.claimStop(firstId)).toBe(false)
    expect(guard.continue(firstId, 23_000)).toBe(false)
  })

  it('stop is claimed once; listening=false and activity cannot erase stopping or failure', () => {
    const guard = create()
    guard.setListening(true, 0)
    const id = warningId(guard, quietMs)
    expect(guard.claimStop(id)).toBe(true)
    expect(guard.claimStop(id)).toBe(false)
    guard.setListening(false, 11_000)
    guard.observeActivity(12_000)
    expect(guard.poll(500_000)).toEqual({ kind: 'stopping', id })
    expect(guard.expired(500_000)).toBeNull()
    guard.finishStop(id, true)
    guard.setListening(false, 500_001)
    guard.observeActivity(500_002)
    expect(guard.poll(900_000)).toEqual({ kind: 'failed', id })
    expect(guard.continue(id, 900_001)).toBe(false)
    expect(guard.claimStop(id + 1)).toBe(false)
    expect(guard.claimStop(id)).toBe(true)
    guard.finishStop(id, false)
    expect(guard.snapshot(900_002)).toBeNull()
  })

  it('a new listening transition invalidates old stop completions and UI responses', () => {
    const guard = create()
    guard.setListening(true, 0)
    const oldId = warningId(guard, quietMs)
    expect(guard.claimStop(oldId)).toBe(true)
    guard.setListening(false, 11_000)
    guard.setListening(true, 12_000)
    const newId = warningId(guard, 22_000)
    expect(newId).toBeGreaterThan(oldId)
    expect(guard.claimStop(newId)).toBe(true)
    guard.finishStop(oldId, false)
    guard.finishStop(oldId, true)
    expect(guard.snapshot(22_001)).toEqual({ kind: 'stopping', id: newId })
    expect(guard.continue(oldId, 22_002)).toBe(false)
    guard.finishStop(newId, false)
    expect(guard.snapshot(22_003)).toBeNull()
  })

  it('an ordinary listening stop clears the warning and revokes its commands', () => {
    const guard = create()
    guard.setListening(true, 0)
    const id = warningId(guard, quietMs)
    guard.setListening(false, 11_000)
    expect(guard.poll(300_000)).toBeNull()
    expect(guard.expired(300_000)).toBeNull()
    expect(guard.claimStop(id)).toBe(false)
    expect(guard.continue(id, 300_001)).toBe(false)
    guard.finishStop(id, true)
    expect(guard.snapshot(300_002)).toBeNull()
  })

  it('an external Stop replaces a warning with a new owned stopping id and preserves cleanup failure', () => {
    const guard = create()
    guard.setListening(true, 0)
    const oldId = warningId(guard, quietMs)
    const id = guard.beginExternalStop()!
    expect(id).toBeGreaterThan(oldId)
    expect(guard.claimStop(oldId)).toBe(false)
    guard.setListening(false, 11_000)
    guard.finishStop(id, true)
    expect(guard.snapshot(12_000)).toEqual({ kind: 'failed', id })
    expect(guard.claimStop(id)).toBe(true)
    guard.finishStop(id, false)
    expect(guard.snapshot(12_000)).toBeNull()
  })

  it('an external Stop does not steal an in-flight automatic stop', () => {
    const guard = create()
    guard.setListening(true, 0)
    const id = warningId(guard, quietMs)
    guard.claimStop(id)
    expect(guard.beginExternalStop()).toBeNull()
    expect(guard.snapshot(quietMs)).toEqual({ kind: 'stopping', id })
  })

  it('an external Stop is tracked without an idle warning and a later Stop owns a new id', () => {
    const guard = create()
    guard.setListening(true, 0)
    const first = guard.beginExternalStop()!
    expect(guard.snapshot(1)).toEqual({ kind: 'stopping', id: first })
    guard.finishStop(first, true)
    const latest = guard.beginExternalStop()!
    expect(latest).toBeGreaterThan(first)
    guard.finishStop(first, false)
    expect(guard.snapshot(2)).toEqual({ kind: 'stopping', id: latest })
  })

})

describe('S60-10: end-of-meeting suggestion shares the S60-7 warning', () => {
  it('opens a topic warning only while monitoring, and speech does not cancel it', () => {
    const guard = create()
    expect(guard.suggestEnd(0)).toBeNull()
    guard.setListening(true, 0)
    const id = guard.suggestEnd(1_000)
    expect(id).not.toBeNull()
    expect(guard.snapshot(1_000)).toEqual({ kind: 'warning', id, remainingSeconds: 180, reason: 'topic' })
    guard.observeActivity(2_000)
    expect(guard.poll(2_000)).toMatchObject({ kind: 'warning', id, reason: 'topic' })
    expect(guard.suggestEnd(3_000)).toBeNull()
    expect(guard.expired(181_000)).toBe(id)
  })

  it('continue returns to monitoring with a full quiet period; stale ids stay rejected', () => {
    const guard = create()
    guard.setListening(true, 0)
    const id = guard.suggestEnd(1_000) as number
    expect(guard.continue(id + 1, 2_000)).toBe(false)
    expect(guard.continue(id, 2_000)).toBe(true)
    expect(guard.monitoring()).toBe(true)
    expect(guard.poll(11_999)).toBeNull()
    expect(guard.claimStop(id)).toBe(false)
  })

  it('does not replace a quiet warning that is already counting down', () => {
    const guard = create()
    guard.setListening(true, 0)
    const quiet = warningId(guard, quietMs)
    expect(guard.suggestEnd(quietMs + 1)).toBeNull()
    expect(guard.snapshot(quietMs + 1)).toMatchObject({ id: quiet, reason: 'quiet' })
  })
})
