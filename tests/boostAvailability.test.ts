import { UI_LANGUAGES } from '@shared/uiLanguage'
import { describe, expect, it } from 'vitest'
import {
  boostAvailability,
  localProcessing,
  meetingScope,
  processingPresentation,
  type BoostDegradedReason,
  type BoostEntry
} from '../src/shared/processingState'
import {
  activateBoost,
  beginBoostAdmission,
  beginLeavingBoost,
  degradeBoost,
  markLeavingBoostRetryRequired,
  readyBoost,
  startBoost
} from './helpers/legacyProcessingTransitions'
import { initialCloudHealthState, reduceCloudHealth, type CloudHealthTimings } from '../src/shared/cloudHealth'

const proof = { revision: 'proof-1', checkedAt: '2026-09-06T00:00:00.000Z' }
const readyEntry: BoostEntry = { kind: 'ready', proofRevision: 'entry-1', checkedAt: proof.checkedAt }
const activeState = () => activateBoost(startBoost(
  readyBoost(beginBoostAdmission(localProcessing(readyEntry), 'checking', 'intent-1'), proof),
  proof, meetingScope(1, 'meeting-1')
))

/** Every way Boost can be refused before admission, as the entry projection publishes it. */
const ENTRY_BLOCKERS: ReadonlyArray<readonly [BoostEntry, string]> = [
  [{ kind: 'action_required', action: 'configure_provider' }, 'provider_credential_missing'],
  [{ kind: 'action_required', action: 'configure_provider', cause: 'credential_rejected' }, 'provider_credential_rejected'],
  [{ kind: 'action_required', action: 'login' }, 'signed_out'],
  [{ kind: 'action_required', action: 'accept_consent' }, 'consent_required'],
  [{ kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }, 'no_allowance'],
  [{ kind: 'action_required', action: 'contact_support' }, 'account_blocked'],
  [{ kind: 'unavailable', reason: 'offline', retry: 'bounded' }, 'offline'],
  [{ kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' }, 'provider_unreachable'],
  [{ kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }, 'verification_failed']
]

const DEGRADED_REASONS: readonly BoostDegradedReason[] = [
  'connection_failed', 'service_unavailable', 'quota_exhausted', 'consent_required',
  'account_blocked', 'provider_unavailable', 'minutes_unavailable', 'stt_forced_local',
  'cost_ceiling', 'reserve_failed'
]

describe("S66-1 Cloud不可理由は閉じた判別共用体から一文+一actionへ投影する", () => {
  it('入場前の全blockerがreason・一文・action labelを全表示言語で持つ', () => {
    const seen = new Set<string>()
    for (const [entry, reason] of ENTRY_BLOCKERS) {
      for (const language of UI_LANGUAGES) {
        const availability = boostAvailability(localProcessing(entry), language)
        expect(availability.kind, `${reason}/${language}`).toBe('blocked')
        if (availability.kind !== 'blocked') continue
        expect(availability.blocker).toEqual({ stage: 'entry', reason })
        expect(availability.message.length).toBeGreaterThan(0)
        expect(availability.actionLabel.length).toBeGreaterThan(0)
        expect(availability.action).not.toBe('none')
        seen.add(`${language}:${availability.message}`)
      }
    }
    // Distinct reasons must not collapse into the same sentence (CORE-7: 理由が判断に使える).
    expect(seen.size).toBe(ENTRY_BLOCKERS.length * UI_LANGUAGES.length)
  })

  it('入場前blockerの主actionはentryのactionと一致し、presentationも同じ理由を出す', () => {
    const expectations: Record<string, string> = {
      provider_credential_missing: 'configure_provider',
      provider_credential_rejected: 'configure_provider',
      signed_out: 'login',
      consent_required: 'accept_consent',
      no_allowance: 'add_time',
      account_blocked: 'contact_support',
      offline: 'retry',
      provider_unreachable: 'retry',
      verification_failed: 'retry'
    }
    for (const [entry, reason] of ENTRY_BLOCKERS) {
      const state = localProcessing(entry)
      const availability = boostAvailability(state)
      const view = processingPresentation(state)
      expect(availability.kind).toBe('blocked')
      if (availability.kind !== 'blocked') continue
      expect(availability.action, reason).toBe(expectations[reason])
      expect(view.boostAction).toBe(availability.action)
      expect(view.boostReason).toEqual(availability)
      expect(view.boostDetail).toBe(availability.message)
    }
  })

  it('入場後の全縮退理由もblockedとして一文+一actionを持ち、入場前の理由と混ざらない', () => {
    for (const reason of DEGRADED_REASONS) {
      const degraded = degradeBoost(activeState(), reason)
      for (const language of UI_LANGUAGES) {
        const availability = boostAvailability(degraded, language)
        expect(availability.kind, reason).toBe('blocked')
        if (availability.kind !== 'blocked') continue
        expect(availability.blocker).toEqual({ stage: 'degraded', reason })
        expect(availability.message.length).toBeGreaterThan(0)
        expect(availability.actionLabel.length).toBeGreaterThan(0)
      }
      expect(processingPresentation(degraded).boostReason?.blocker).toEqual({ stage: 'degraded', reason })
    }
  })

  it('入場後の縮退理由は全表示言語で互いに異なる一文を持つ(mutation fence)', () => {
    for (const language of UI_LANGUAGES) {
      const sentences = DEGRADED_REASONS.map((reason) => {
        const availability = boostAvailability(degradeBoost(activeState(), reason), language)
        return availability.kind === 'blocked' ? availability.message : ''
      })
      expect(new Set(sentences).size, language).toBe(DEGRADED_REASONS.length)
    }
  })

  it('S66-3: 上限/予約失敗はserver主導で自動回復する縮退であり、端末内へ戻す一actionを持つ', () => {
    for (const reason of ['cost_ceiling', 'reserve_failed'] as const) {
      const degraded = degradeBoost(activeState(), reason)
      expect(degraded.kind === 'boost_degraded' && degraded.recovery).toBe('automatic_bounded')
      for (const language of UI_LANGUAGES) {
        const availability = boostAvailability(degraded, language)
        expect(availability).toMatchObject({ kind: 'blocked', blocker: { stage: 'degraded', reason }, action: 'leave' })
      }
    }
    expect(boostAvailability(degradeBoost(activeState(), 'cost_ceiling'), 'ja')).toMatchObject({ message: expect.stringMatching(/上限/u) })
    expect(boostAvailability(degradeBoost(activeState(), 'reserve_failed'), 'en')).toMatchObject({ message: expect.stringMatching(/reserve/iu) })
  })

  it('停止確認失敗はleaving段のblockerとして再試行actionを持つ', () => {
    const leaving = markLeavingBoostRetryRequired(beginLeavingBoost(activeState(), 'user', ['cloud_session']))
    const availability = boostAvailability(leaving)
    expect(availability).toMatchObject({
      kind: 'blocked', blocker: { stage: 'leaving', reason: 'cleanup_unverified' }, action: 'leave'
    })
  })

  it('利用可能・準備済み・稼働中・遷移中はblockerを持たない', () => {
    const ready = readyBoost(beginBoostAdmission(localProcessing(readyEntry), 'checking', 'intent-1'), proof)
    expect(boostAvailability(localProcessing(readyEntry)).kind).toBe('available')
    expect(boostAvailability(localProcessing({ kind: 'checking' })).kind).toBe('checking')
    expect(boostAvailability(beginBoostAdmission(localProcessing(readyEntry), 'checking', 'i')).kind).toBe('transitioning')
    expect(boostAvailability(ready).kind).toBe('available')
    expect(boostAvailability(activeState()).kind).toBe('available')
    expect(boostAvailability(beginLeavingBoost(activeState(), 'user', [])).kind).toBe('transitioning')
    expect(processingPresentation(activeState()).boostReason).toBeNull()
    expect(processingPresentation(ready).boostReason).toBeNull()
  })

  it('actionが無い文言だけの理由を返さない(mutation fence)', () => {
    for (const [entry] of ENTRY_BLOCKERS) {
      const availability = boostAvailability(localProcessing(entry, meetingScope(3, 'm-3'), 'active'))
      expect(availability.kind).toBe('blocked')
      if (availability.kind === 'blocked') expect(availability.actionLabel).not.toBe(availability.message)
    }
  })
})

describe('S66-1 Personal probeは失敗原因を区別してentryへ投影する', () => {
  const timings: CloudHealthTimings = { okIntervalMs: 30_000, failBaseMs: 2_000, failMaxMs: 30_000 }

  it('network失敗はoffline、credential失敗は設定へ、その他はprovider到達不能として残る', () => {
    const network = reduceCloudHealth(initialCloudHealthState(), 'probe-fail', timings, 'network').state
    const credential = reduceCloudHealth(network, 'probe-fail', timings, 'credential').state
    const service = reduceCloudHealth(credential, 'probe-fail', timings, 'service').state
    const recovered = reduceCloudHealth(service, 'probe-ok', timings).state
    expect(network.failureCause).toBe('network')
    expect(credential.failureCause).toBe('credential')
    expect(service.failureCause).toBe('service')
    expect(recovered.failureCause).toBeNull()
    // Legacy callers that do not pass a cause keep the service classification.
    expect(reduceCloudHealth(initialCloudHealthState(), 'probe-fail', timings).state.failureCause).toBe('service')
  })
})
