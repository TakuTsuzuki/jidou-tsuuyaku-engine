import { describe, expect, it } from 'vitest'
import { shouldGenerateLiveMinutes } from '@shared/liveMinutesSchedule'
import { config } from '../src/main/config'

/**
 * S30-13: 議事録の生成ペース。**この機構にテストが無かった**(T76 観点E)。
 * 壊れると「会議中ずっとオンデバイスLLMが走って端末が重い」実地報告(2026-08-11)へ逆戻りするが、
 * 症状は重さとしてしか出ないためE2Eでも自動では気づけない。
 */
const pacing = { startDelayMs: 5 * 60_000, intervalMs: 5 * 60_000 }
const t = (sinceStartMs: number, sinceLastMs: number, force = false): boolean =>
  shouldGenerateLiveMinutes({ sinceStartMs, sinceLastMs, force }, pacing)

describe('S30-13 リアルタイム議事録の生成ペース', () => {
  it('開始直後は生成しない(序盤は材料が乏しく幻覚も出やすい)', () => {
    expect(t(0, Number.MAX_SAFE_INTEGER)).toBe(false)
    expect(t(60_000, Number.MAX_SAFE_INTEGER)).toBe(false)
    // 猶予ちょうどでは、間隔条件を満たしていれば生成する
    expect(t(pacing.startDelayMs, Number.MAX_SAFE_INTEGER)).toBe(true)
  })

  it('猶予後も最短間隔を守る(発言のたびに走らせない)', () => {
    const afterDelay = pacing.startDelayMs + 1
    expect(t(afterDelay, 0)).toBe(false)
    expect(t(afterDelay, pacing.intervalMs - 1)).toBe(false)
    expect(t(afterDelay, pacing.intervalMs)).toBe(true)
  })

  it('forceは猶予も間隔も無視する(書き出し前の最終更新・UIの今すぐ更新)', () => {
    expect(t(0, 0, true)).toBe(true)
    expect(t(1_000, 1_000, true)).toBe(true)
  })

  it('実際のconfigが「会議中ずっと走る」設定になっていない(退行の防止)', () => {
    // 4秒デバウンスで毎回走らせていた旧実装へ戻す変更を検出する
    expect(config.liveMinutes.startDelayMs).toBeGreaterThanOrEqual(60_000)
    expect(config.liveMinutes.intervalMs).toBeGreaterThanOrEqual(60_000)
    // configの実値でも判定が成立すること(型と単位の取り違え防止)
    expect(
      shouldGenerateLiveMinutes(
        { sinceStartMs: 0, sinceLastMs: 0, force: false },
        config.liveMinutes
      )
    ).toBe(false)
  })
})
