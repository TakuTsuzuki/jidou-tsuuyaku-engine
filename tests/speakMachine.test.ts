import { describe, expect, it } from 'vitest'
import {
  canTransition,
  phaseTimeoutMs,
  type PhaseTimeoutTable,
  type SpeakPhase
} from '@shared/speakMachine'

const PHASES: readonly SpeakPhase[] = ['idle', 'recording', 'translating', 'speaking', 'live']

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

describe('speakMachine.canTransition: 遷移妥当性表の全網羅(5×5)', () => {
  /** 現実装(src/main/speak.ts)から抽出した妥当遷移。from===toは状態payload更新として常に妥当 */
  const expected: Record<SpeakPhase, Record<SpeakPhase, boolean>> = {
    idle: { idle: true, recording: true, translating: true, speaking: true, live: true },
    recording: { idle: true, recording: true, translating: true, speaking: true, live: false },
    translating: { idle: true, recording: false, translating: true, speaking: true, live: false },
    speaking: { idle: true, recording: false, translating: false, speaking: true, live: false },
    live: { idle: true, recording: false, translating: false, speaking: false, live: true }
  }

  for (const from of PHASES) {
    for (const to of PHASES) {
      it(`${from} → ${to} は ${expected[from][to] ? '妥当' : '不正'}`, () => {
        expect(canTransition(from, to)).toBe(expected[from][to])
      })
    }
  }
})

describe('speakMachine: 逐次系フェーズとliveの排他(ドキュメントテスト)', () => {
  const consecutive: readonly SpeakPhase[] = ['recording', 'translating', 'speaking']

  it('逐次系フェーズ⇄liveの直接遷移は双方向とも存在しない(必ずidleを経由する)', () => {
    for (const phase of consecutive) {
      expect(canTransition(phase, 'live')).toBe(false)
      expect(canTransition('live', phase)).toBe(false)
    }
  })

  it('liveから抜ける先はidleのみ(=逐次通訳とliveセッションの同時成立が構造上ない)', () => {
    const exits = PHASES.filter((to) => to !== 'live' && canTransition('live', to))
    expect(exits).toEqual(['idle'])
  })
})
