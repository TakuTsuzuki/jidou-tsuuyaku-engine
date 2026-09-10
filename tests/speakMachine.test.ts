import { describe, expect, it } from 'vitest'
import {
  phaseTimeoutMs,
  type PhaseTimeoutTable
} from '@shared/speakMachine'

const TABLE: PhaseTimeoutTable = {
  recording: 120_000,
  translating: 30_000,
  speaking: 30_000
}
const GRACE_MS = 5_000

describe('speakMachine.phaseTimeoutMs: 純ロジック版(表とgraceを引数で受ける)', () => {
  it('idle/liveはウォッチドッグ対象外(null)', () => {
    expect(phaseTimeoutMs('idle', TABLE, GRACE_MS)).toBeNull()
    expect(phaseTimeoutMs('live', TABLE, GRACE_MS)).toBeNull()
  })

  it('非idleフェーズは表の最大滞留時間を返す', () => {
    expect(phaseTimeoutMs('recording', TABLE, GRACE_MS)).toBe(120_000)
    expect(phaseTimeoutMs('translating', TABLE, GRACE_MS)).toBe(30_000)
    expect(phaseTimeoutMs('speaking', TABLE, GRACE_MS)).toBe(30_000)
  })

  it('speakingで既知のTTS尺は尺+余裕(v2: capなし。30秒超の訳を途中切断しない)', () => {
    expect(phaseTimeoutMs('speaking', TABLE, GRACE_MS, 8_000)).toBe(13_000)
    expect(phaseTimeoutMs('speaking', TABLE, GRACE_MS, 40_000)).toBe(45_000)
    expect(phaseTimeoutMs('speaking', TABLE, GRACE_MS, -100)).toBe(GRACE_MS)
  })

  it('TTS尺が非有限なら表の値へフォールバックする', () => {
    expect(phaseTimeoutMs('speaking', TABLE, GRACE_MS, Number.NaN)).toBe(30_000)
    expect(phaseTimeoutMs('speaking', TABLE, GRACE_MS, Number.POSITIVE_INFINITY)).toBe(30_000)
  })
})
