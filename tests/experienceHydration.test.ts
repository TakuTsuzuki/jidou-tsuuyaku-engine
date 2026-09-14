import { describe, expect, it } from 'vitest'
import { TranscriptState } from '../src/renderer/src/transcriptState'
import type { TranscriptSegment } from '../src/shared/types'

const row = (id = 'a', text = 'original'): TranscriptSegment => ({
  id, text, speaker: 'S1', lang: 'en', startMs: 0, isFinal: true
})

describe('frozen round 1: snapshot and concurrent transcript changes', () => {
  it('restores existing history and applies updates received during the read', () => {
    const state = new TranscriptState()
    const snapshot = state.beginHydration()
    state.upsert(row('a', 'corrected'))
    state.upsert(row('b', 'new'))
    expect(snapshot.commit([row()])).toBe(true)
    expect(state.getSnapshot().map(s => s.text)).toEqual(['corrected', 'new'])
  })
  it('does not resurrect a row removed before its snapshot arrives', () => {
    const state = new TranscriptState()
    const snapshot = state.beginHydration()
    state.remove('a')
    expect(snapshot.commit([row()])).toBe(true)
    expect(state.getSnapshot()).toEqual([])
  })
  it('keeps a translation received before the original snapshot', () => {
    const state = new TranscriptState()
    const snapshot = state.beginHydration()
    state.translate({ segmentId: 'a', lang: 'ja', text: '更新後の訳', done: true })
    snapshot.commit([row()])
    expect(state.getSnapshot()[0].translations?.ja).toBe('更新後の訳')
  })
  it('rejects an old snapshot after reset, even when the old view was empty', () => {
    const state = new TranscriptState()
    const snapshot = state.beginHydration()
    state.reset()
    state.upsert(row('new-meeting', 'next meeting'))
    expect(snapshot.commit([row()])).toBe(false)
    expect(state.getSnapshot().map(s => s.id)).toEqual(['new-meeting'])
  })
  it('allows only the latest read and a single commit; cancellation preserves live data', () => {
    const state = new TranscriptState()
    const old = state.beginHydration()
    const current = state.beginHydration()
    expect(old.commit([row('old')])).toBe(false)
    expect(current.commit([row('current')])).toBe(true)
    expect(current.commit([row('second')])).toBe(false)
    const cancelled = state.beginHydration()
    state.upsert(row('live'))
    cancelled.cancel()
    expect(cancelled.commit([row('cancelled')])).toBe(false)
    expect(state.getSnapshot().map(s => s.id)).toEqual(['current', 'live'])
  })
  it('bounds pending replay and refuses an incomplete hydration instead of losing live updates', () => {
    const state = new TranscriptState()
    const snapshot = state.beginHydration()
    for (let i = 0; i < 5000; i++) state.upsert(row('a', `live-${i}`))
    expect(snapshot.commit([row()])).toBe(false)
    expect(state.getSnapshot()[0].text).toBe('live-4999')
    expect(state.beginHydration().commit([row('a', 'fresh snapshot')])).toBe(true)
  })
})
