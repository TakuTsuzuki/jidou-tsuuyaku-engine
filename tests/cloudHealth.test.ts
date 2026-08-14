import { describe, expect, it } from 'vitest'
import {
  initialCloudHealthState,
  isCloudActive,
  reduceCloudHealth,
  type CloudHealthTimings
} from '../src/shared/cloudHealth'

const timings: CloudHealthTimings = {
  okIntervalMs: 30_000,
  failBaseMs: 2_000,
  failMaxMs: 30_000
}

describe('S32-2 reduceCloudHealth(クラウド活性の状態遷移純関数)', () => {
  it('probe成功でonline、次回は定常間隔', () => {
    const { state, changed } = reduceCloudHealth(initialCloudHealthState(), 'probe-ok', timings)
    expect(state.online).toBe(true)
    expect(state.failures).toBe(0)
    expect(state.nextProbeDelayMs).toBe(30_000)
    expect(changed).toBe(true) // null(未判定)→true
  })

  it('probe失敗でoffline、リトライは指数バックオフ+上限', () => {
    let s = initialCloudHealthState()
    const delays: number[] = []
    for (let i = 0; i < 6; i++) {
      const r = reduceCloudHealth(s, 'probe-fail', timings)
      s = r.state
      delays.push(s.nextProbeDelayMs)
    }
    expect(s.online).toBe(false)
    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
  })

  it('同じ判定の繰り返しはchanged=false(通知の重複抑制の材料)', () => {
    const first = reduceCloudHealth(initialCloudHealthState(), 'probe-ok', timings)
    const second = reduceCloudHealth(first.state, 'probe-ok', timings)
    expect(second.changed).toBe(false)
  })

  it('offline→成功で即復帰し失敗カウントをリセット', () => {
    let s = reduceCloudHealth(initialCloudHealthState(), 'probe-fail', timings).state
    s = reduceCloudHealth(s, 'probe-fail', timings).state
    const r = reduceCloudHealth(s, 'probe-ok', timings)
    expect(r.state.online).toBe(true)
    expect(r.state.failures).toBe(0)
    expect(r.changed).toBe(true)
  })
})

describe('S32-2 isCloudActive(活性=オンライン+APIキー)', () => {
  it('未判定(起動直後)はクラウド前提で活性扱い(ユーザー決定 2026-08-14: 起動時は常にクラウド前提)', () => {
    expect(isCloudActive(initialCloudHealthState(), true)).toBe(true)
  })

  it('オフライン判定なら非活性', () => {
    const s = reduceCloudHealth(initialCloudHealthState(), 'probe-fail', timings).state
    expect(isCloudActive(s, true)).toBe(false)
  })

  it('APIキーが無ければオンラインでも非活性', () => {
    const s = reduceCloudHealth(initialCloudHealthState(), 'probe-ok', timings).state
    expect(isCloudActive(s, false)).toBe(false)
  })
})
