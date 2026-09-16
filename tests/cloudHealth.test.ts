import { describe, expect, it } from 'vitest'
import {
  initialCloudHealthState,
  isCloudActive,
  reduceCloudHealth,
  type CloudHealthTimings
} from '../src/shared/cloudHealth'
import {
  effectiveProcessingMode,
  localProcessing,
  processingPresentation
} from '../src/shared/processingState'
import {
  boostCanEnter
} from './helpers/legacyProcessingTransitions'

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

describe("S61 Cloud入場可否の材料としてのクラウドhealth", () => {
  it("未判定(起動直後)はCloud入場前の確認待ちで、実効処理はlocalのまま", () => {
    expect(isCloudActive(initialCloudHealthState(), true)).toBe(false)
    const state = localProcessing({ kind: 'checking' })

    expect(effectiveProcessingMode(state)).toBe('local')
    expect(boostCanEnter(state)).toBe(false)
    expect(processingPresentation(state).boostDetail).toBe('利用可否を確認中')
  })

  it("オンライン判定かつAPIキーありで初めてCloud入場可能なready entryを作れる", () => {
    const s = reduceCloudHealth(initialCloudHealthState(), 'probe-ok', timings).state
    expect(isCloudActive(s, true)).toBe(true)
    const state = localProcessing({
      kind: 'ready',
      proofRevision: 'cloud-health:1',
      checkedAt: '2026-09-04T00:00:00.000Z'
    })

    expect(effectiveProcessingMode(state)).toBe('local')
    expect(boostCanEnter(state)).toBe(true)
    expect(processingPresentation(state).boostDetail).toBe('この会議だけ高性能クラウドを利用')
  })

  it("オフライン判定ならCloudは入場不可でlocal表示を保つ", () => {
    const s = reduceCloudHealth(initialCloudHealthState(), 'probe-fail', timings).state
    expect(isCloudActive(s, true)).toBe(false)
    const state = localProcessing({ kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' })

    expect(effectiveProcessingMode(state)).toBe('local')
    expect(boostCanEnter(state)).toBe(false)
    expect(processingPresentation(state).boostAction).toBe('retry')
  })

  it("APIキーが無ければオンラインでもCloudはlogin/configure等のaction_requiredに留まる", () => {
    const s = reduceCloudHealth(initialCloudHealthState(), 'probe-ok', timings).state
    expect(isCloudActive(s, false)).toBe(false)
    const state = localProcessing({ kind: 'action_required', action: 'configure_provider' })

    expect(effectiveProcessingMode(state)).toBe('local')
    expect(boostCanEnter(state)).toBe(false)
    expect(processingPresentation(state).boostDetail).toBe('APIキーが未設定です')
  })
})
