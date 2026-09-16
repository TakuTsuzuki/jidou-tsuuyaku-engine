import { describe, expect, it, vi } from 'vitest'
import {
  activateBoost,
  beginBoostAdmission,
  beginLeavingBoost,
  degradeBoost,
  localProcessing,
  meetingScope,
  startBoost
} from '../src/shared/processingState'
import { ProcessingStateOwner } from '../src/main/processingStateOwner'

const proof = { revision: 'quota-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const entry = { kind: 'ready' as const, proofRevision: proof.revision, checkedAt: proof.checkedAt }

function startingState() {
  const local = localProcessing(entry, meetingScope(4, 'meeting-4'), 'active')
  return startBoost(beginBoostAdmission(local, 'checking', 'intent-4'), proof)
}

describe('ProcessingStateOwner cloud effect fencing', () => {
  it('Local/OFFでleavingに入った後は遅延relay readyのcloud effectを拒否する', () => {
    const publish = vi.fn()
    const owner = new ProcessingStateOwner(startingState(), publish, () => 7)
    const token = owner.captureCloudEffect(31)
    expect(token).not.toBeNull()

    owner.dispatch({
      type: 'replace',
      state: beginLeavingBoost(owner.snapshot(), 'user', ['cloud_session', 'retry'])
    })

    expect(owner.authorizesCloudEffect(token!, 31)).toBe(false)
    expect(owner.captureCloudEffect(31)).toBeNull()
    owner.dispatch({ type: 'replace', state: activateBoost(startingState()) })
    expect(owner.snapshot().kind).toBe('boost_leaving')
  })

  it('relay epoch・account epoch・state revisionのどれかが変わればeffect capabilityを失効する', () => {
    let accountEpoch = 2
    const owner = new ProcessingStateOwner(startingState(), vi.fn(), () => accountEpoch)
    const token = owner.captureCloudEffect(10)!
    expect(owner.authorizesCloudEffect(token, 11)).toBe(false)
    expect(owner.authorizesCloudEffect(token, 10)).toBe(true)
    accountEpoch += 1
    expect(owner.authorizesCloudEffect(token, 10)).toBe(false)
  })

  it("Cloud active中の明示cloud lane変更は新relay epochだけにcapabilityを発行する", () => {
    const owner = new ProcessingStateOwner(activateBoost(startingState()), vi.fn(), () => 12)
    const token = owner.captureCloudEffect(41)
    expect(token).not.toBeNull()
    expect(owner.authorizesCloudEffect(token!, 41)).toBe(true)
    expect(owner.authorizesCloudEffect(token!, 40)).toBe(false)

    owner.dispatch({ type: 'cloud_degraded', reason: 'account_blocked' })
    expect(owner.authorizesCloudEffect(token!, 41)).toBe(false)
    expect(owner.captureCloudEffect(42)).toBeNull()
  })

  it('自動復旧対象のdegradedだけ再入場capabilityを発行する', () => {
    const recoverable = degradeBoost(activateBoost(startingState()), 'connection_failed')
    const recoverableOwner = new ProcessingStateOwner(recoverable, vi.fn())
    expect(recoverableOwner.captureCloudEffect(5)).not.toBeNull()

    const blocked = degradeBoost(activateBoost(startingState()), 'account_blocked')
    const blockedOwner = new ProcessingStateOwner(blocked, vi.fn())
    expect(blockedOwner.captureCloudEffect(5)).toBeNull()
  })

  it('AP-94 (F10): 縮退中の recovery は後続の cloud_degraded で緩めない', () => {
    const owner = new ProcessingStateOwner(activateBoost(startingState()), vi.fn())
    owner.dispatch({ type: 'cloud_degraded', reason: 'quota_exhausted' })
    expect(owner.snapshot()).toMatchObject({ kind: 'boost_degraded', reason: 'quota_exhausted', recovery: 'after_user_action' })
    // relay 断の connection_failed(既定 automatic_bounded)が来ても「利用者操作が必要」を維持する
    owner.dispatch({ type: 'cloud_degraded', reason: 'connection_failed' })
    expect(owner.snapshot()).toMatchObject({ kind: 'boost_degraded', reason: 'connection_failed', recovery: 'after_user_action' })
    // 逆向き(厳しくなる)は通す
    owner.dispatch({ type: 'cloud_degraded', reason: 'account_blocked' })
    expect(owner.snapshot()).toMatchObject({ kind: 'boost_degraded', reason: 'account_blocked', recovery: 'none' })
  })

  it('Local cleanup失敗だけはleaving内の再試行状態へ進め、cloud復活は拒否し続ける', () => {
    const owner = new ProcessingStateOwner(startingState(), vi.fn())
    owner.dispatch({
      type: 'replace',
      state: beginLeavingBoost(owner.snapshot(), 'user', ['audio_route', 'cloud_session'])
    })
    const failedToken = owner.captureLeaveCleanup()!
    owner.dispatch({ type: 'leave_cleanup_failed', token: failedToken })
    expect(owner.snapshot()).toMatchObject({ kind: 'boost_leaving', cleanup: 'retry_required' })

    owner.dispatch({ type: 'replace', state: activateBoost(startingState()) })
    expect(owner.snapshot()).toMatchObject({ kind: 'boost_leaving', cleanup: 'retry_required' })

    owner.dispatch({
      type: 'replace',
      state: beginLeavingBoost(owner.snapshot(), 'user', ['audio_route', 'cloud_session'])
    })
    expect(owner.snapshot()).toMatchObject({ kind: 'boost_leaving', cleanup: 'pending' })
  })

  it('leavingからのterminal Localはcleanup完了イベントだけが公開できる', () => {
    const owner = new ProcessingStateOwner(startingState(), vi.fn())
    owner.dispatch({
      type: 'replace',
      state: beginLeavingBoost(owner.snapshot(), 'authority_lost', ['cloud_session', 'account'])
    })
    const terminal = localProcessing(
      { kind: 'action_required', action: 'login' },
      meetingScope(5),
      'idle'
    )

    owner.dispatch({ type: 'replace', state: terminal })
    expect(owner.snapshot().kind).toBe('boost_leaving')

    const token = owner.captureLeaveCleanup()
    expect(token).not.toBeNull()
    owner.dispatch({ type: 'leave_cleanup_completed', token: token!, state: terminal })
    expect(owner.snapshot()).toEqual(terminal)
  })

  it('authority lossは進行中のuser cleanup leaseを失効し、account lifecycleだけが完了できる', () => {
    const owner = new ProcessingStateOwner(startingState(), vi.fn())
    owner.dispatch({
      type: 'replace',
      state: beginLeavingBoost(owner.snapshot(), 'user', ['cloud_session'])
    })
    const userToken = owner.captureLeaveCleanup()!
    owner.dispatch({ type: 'authority_loss_started' })
    expect(owner.snapshot()).toMatchObject({
      kind: 'boost_leaving', cause: 'authority_lost', cleanup: 'pending'
    })

    const terminal = localProcessing(
      { kind: 'action_required', action: 'login' },
      meetingScope(5),
      'idle'
    )
    owner.dispatch({ type: 'leave_cleanup_completed', token: userToken, state: terminal })
    expect(owner.snapshot().kind).toBe('boost_leaving')
    owner.dispatch({ type: 'leave_cleanup_failed', token: userToken })
    expect(owner.snapshot()).toMatchObject({
      kind: 'boost_leaving', cause: 'authority_lost', cleanup: 'pending'
    })

    const accountLifecycleToken = owner.captureLeaveCleanup()!
    owner.dispatch({
      type: 'leave_cleanup_completed', token: accountLifecycleToken, state: terminal
    })
    expect(owner.snapshot()).toEqual(terminal)
  })
})
