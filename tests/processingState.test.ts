import { describe, expect, it } from 'vitest'
import {
  ACTIVE_LOCAL_LANES,
  activateBoost,
  beginBoostAdmission,
  beginLeavingBoost,
  boostCanEnter,
  boostIntentIsCurrent,
  boostSelected,
  degradeBoost,
  effectiveProcessingMode,
  leaveBoost,
  localProcessing,
  markLeavingBoostRetryRequired,
  meetingScope,
  processingPresentation,
  readyBoost,
  recoverBoost,
  startBoost,
  withBoostAllowance,
  withBoostEntry,
  type BoostEntry
} from '../src/shared/processingState'

const proof = { revision: 'quota-r1', checkedAt: '2026-09-04T00:00:00.000Z' }
const ready: BoostEntry = { kind: 'ready', proofRevision: proof.revision, checkedAt: proof.checkedAt }

describe("S61 Local / Cloud状態SSoT", () => {
  it("未認証、利用枠不足、確認不能ではCloudへ入場できない", () => {
    for (const entry of [
      { kind: 'checking' as const },
      { kind: 'action_required' as const, action: 'login' as const },
      { kind: 'action_required' as const, action: 'add_time' as const, secondaryAction: 'view_plans' as const },
      { kind: 'unavailable' as const, reason: 'service_unavailable' as const, retry: 'manual' as const }
    ]) {
      const state = localProcessing(entry)
      expect(boostCanEnter(state)).toBe(false)
      expect(effectiveProcessingMode(state)).toBe('local')
      expect(processingPresentation(state).boostPressed).toBe(false)
    }
  })

  it('会議中の利用可否不明はローカル継続と一文で表す', () => {
    const state = localProcessing(
      { kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' },
      meetingScope(2, 'meeting-2'),
      'active'
    )
    const view = processingPresentation(state)
    expect(view.status).toBe("クラウドの利用可否を確認できません・ローカルで継続中")
    expect(view.boostAction).toBe('retry')
  })

  it("入場判定中はCloud未選択かつcloud effect前のLocal表示になる", () => {
    const state = beginBoostAdmission(localProcessing(ready), 'checking', 'intent-1')
    const view = processingPresentation(state)
    expect(boostSelected(state)).toBe(false)
    expect(view.boostPressed).toBe(false)
    expect(view.status).not.toContain('クラウド処理中')
    expect(effectiveProcessingMode(state)).toBe('local')
  })

  it("会議前に成立したCloudは準備済みであり利用枠使用中とは表示しない", () => {
    const state = readyBoost(beginBoostAdmission(localProcessing(ready), 'checking', 'intent-1'), proof)
    const view = processingPresentation(state)
    expect(state.kind).toBe('boost_ready')
    expect(view.boostPressed).toBe(true)
    expect(view.status).toContain('会議開始後')
    expect(view.boostDetail).toContain('まだ利用枠は使用していません')
  })

  it("session readyと全必須cloud laneが揃った場合だけCloud activeになる", () => {
    const activeLocal = localProcessing(ready, meetingScope(7, 'meeting-7'), 'active')
    const starting = startBoost(beginBoostAdmission(activeLocal, 'checking', 'intent-7'), proof)
    expect(() => activateBoost(starting, undefined, ACTIVE_LOCAL_LANES)).toThrow(
      'boost_active_requires_cloud_lanes'
    )
    const active = activateBoost(starting, { remainingSeconds: 3600, computedAt: proof.checkedAt })
    expect(effectiveProcessingMode(active)).toBe('cloud')
    expect(processingPresentation(active).status).toBe('クラウド処理中')
    // S69-2 (T140): Apple-supported languages keep STT and captions on-device under Boost; the state is still
    // boost_active as long as every audio lane runs and the minutes LLM is in the cloud (AP-79).
    const mixed = { remoteStt: 'local', myStt: 'cloud', translation: 'local', minutes: 'cloud' } as const
    expect(activateBoost(starting, undefined, mixed).kind).toBe('boost_active')
    expect(() => activateBoost(starting, undefined, { ...mixed, minutes: 'local' })).toThrow('boost_active_requires_cloud_lanes')
    expect(() => activateBoost(starting, undefined, { ...mixed, remoteStt: 'unavailable' })).toThrow('boost_active_requires_cloud_lanes')
  })

  it("非同期開始の完了判定は自分が公開したCloud activeを失効扱いしない", () => {
    const scope = meetingScope(71, 'meeting-71')
    const starting = startBoost(
      beginBoostAdmission(localProcessing(ready, scope, 'active'), 'checking', 'intent-71'),
      proof
    )
    const active = activateBoost(starting)

    expect(boostIntentIsCurrent(starting, scope.generation, 'intent-71')).toBe(true)
    expect(boostIntentIsCurrent(active, scope.generation, 'intent-71')).toBe(true)
    expect(boostIntentIsCurrent(active, scope.generation + 1, 'intent-71')).toBe(false)
    expect(boostIntentIsCurrent(active, scope.generation, 'later-intent')).toBe(false)
    expect(boostIntentIsCurrent(
      beginLeavingBoost(active, 'user', ['cloud_session']),
      scope.generation,
      'intent-71'
    )).toBe(false)
  })

  it("利用枠表示はCloud activeだけを同じquota snapshotで更新する", () => {
    const starting = startBoost(
      beginBoostAdmission(
        localProcessing(ready, meetingScope(72, 'meeting-72'), 'active'),
        'checking',
        'intent-72'
      ),
      proof
    )
    const allowance = { remainingSeconds: 2_000, computedAt: proof.checkedAt }
    expect(withBoostAllowance(starting, allowance)).toBe(starting)
    expect(withBoostAllowance(activateBoost(starting), allowance)).toMatchObject({ allowance })
  })

  it('入場後の障害だけをorange degradedとしてLocal fallbackと同時に表す', () => {
    const activeLocal = localProcessing(ready, meetingScope(8, 'meeting-8'), 'active')
    const starting = startBoost(beginBoostAdmission(activeLocal, 'checking', 'intent-8'), proof)
    const degraded = degradeBoost(activateBoost(starting), 'connection_failed')
    const view = processingPresentation(degraded)
    expect(degraded).toMatchObject({ kind: 'boost_degraded', lanes: ACTIVE_LOCAL_LANES })
    expect(view.boostPressed).toBe(true)
    expect(view.tone).toBe('warning')
    expect(view.status).toContain('ローカルで継続中')
  })

  it.each(['local', 'cloud'] as const)('S69-2: STT=%sで議事録だけの障害は通訳を維持する', (stt) => {
    const starting = startBoost(
      beginBoostAdmission(
        localProcessing(ready, meetingScope(81, 'meeting-81'), 'active'),
        'checking',
        'intent-81'
      ),
      proof
    )
    const degraded = degradeBoost(starting, 'minutes_unavailable', {
      lanes: { remoteStt: stt, myStt: stt, translation: stt, minutes: 'local' }
    })
    const view = processingPresentation(degraded)
    expect(degraded).toMatchObject({
      kind: 'boost_degraded',
      recovery: 'automatic_bounded',
      simultaneous: 'off'
    })
    expect(view.status).toBe("クラウドに問題があります・議事録を端末内処理で継続中")
    expect(view.simultaneousEnabled).toBe(true)
    expect(view.simultaneousReason).toBeNull()
  })

  it('端末内議事録も使えない時はlocal継続を偽装せず、他cloud laneだけを維持する', () => {
    const starting = startBoost(
      beginBoostAdmission(
        localProcessing(ready, meetingScope(82, 'meeting-82'), 'active'),
        'checking',
        'intent-82'
      ),
      proof
    )
    const degraded = degradeBoost(starting, 'minutes_unavailable', {
      lanes: { remoteStt: 'cloud', myStt: 'cloud', translation: 'cloud', minutes: 'unavailable' }
    })
    const view = processingPresentation(degraded)

    expect(view.status).toBe("クラウドに問題があります・議事録を現在利用できません")
    expect(view.status).not.toContain('端末内処理で継続中')
    expect(view.simultaneousEnabled).toBe(true)
  })

  it('idle degradedは処理がないため継続中と言わない', () => {
    const armed = readyBoost(beginBoostAdmission(localProcessing(ready), 'checking', 'intent-idle'), proof)
    const view = processingPresentation(degradeBoost(armed, 'connection_failed'))
    expect(view.status).toContain('準備をやり直しています')
    expect(view.status).not.toContain('継続中')
  })

  it('degraded再押下は停止中を経てLocalへ戻り、後着回復は拒否する', () => {
    const activeLocal = localProcessing(ready, meetingScope(9, 'meeting-9'), 'active')
    const active = activateBoost(startBoost(beginBoostAdmission(activeLocal, 'checking', 'intent-9'), proof))
    const leaving = beginLeavingBoost(degradeBoost(active, 'service_unavailable'), 'user', ['cloud_session', 'retry'])
    const local = leaveBoost(leaving, ready)
    expect(processingPresentation(leaving).status).toContain('停止中')
    expect(local.kind).toBe('local')
    expect(boostSelected(local)).toBe(false)
    expect(() => recoverBoost(local)).toThrow('boost_not_degraded')
  })

  it('停止barrierを確認できない時はLocalを偽装せず、再試行可能にする', () => {
    const activeLocal = localProcessing(ready, meetingScope(10, 'meeting-10'), 'active')
    const active = activateBoost(startBoost(beginBoostAdmission(activeLocal, 'checking', 'intent-10'), proof))
    const failed = markLeavingBoostRetryRequired(
      beginLeavingBoost(active, 'user', ['audio_route', 'cloud_session'])
    )
    const view = processingPresentation(failed)
    expect(failed).toMatchObject({ kind: 'boost_leaving', cleanup: 'retry_required' })
    expect(view.boostPressed).toBe(true)
    expect(view.boostBusy).toBe(false)
    expect(view.boostAction).toBe('leave')
    expect(view.status).not.toContain('ローカル処理')
  })

  it("Cloud入場可否の更新はLocalだけに適用する", () => {
    const available = withBoostEntry(localProcessing({ kind: 'checking' }), ready)
    const armed = readyBoost(beginBoostAdmission(available, 'checking', 'intent-1'), proof)
    expect(withBoostEntry(armed, {
      kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded'
    })).toEqual(armed)
  })
})
