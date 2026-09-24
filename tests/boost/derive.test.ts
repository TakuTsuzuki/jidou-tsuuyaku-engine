/**
 * R11 / R12 / R13 / R3(禁止行): 導出は (intent, facts) の純関数で、root 状態モデル §6 の正規化表と §9 の禁止組合せを満たす。
 * 設計: docs/design/BOOST-RECONCILER-2026-09-17.md §4
 */
import { describe, expect, it } from 'vitest'
import { boostCoreLanesReady } from '@shared/boostSttPolicy'
import { IDLE_LOCAL_LANES, meetingScope, processingPresentation, type BoostEntry, type CoreLaneSnapshot } from '@shared/processingState'
import { deriveProcessingState, degradedReasonFromEntry, recoveryFor } from '../../src/main/boost/derive'
import type { BoostFacts, BoostIntent } from '../../src/main/boost/types'

const READY: BoostEntry = { kind: 'ready', proofRevision: 'p1', checkedAt: '2026-09-17T00:00:00.000Z' }
// 監査 2026-09-24(A1): 本番の Boost は認識・字幕翻訳が端末内のまま、議事録だけ cloud(S62-1/S69-2)。
// 旧 fixture は「STT も cloud なら ready」という本番と逆の判定を注入していた。判定は本番と同じ関数で行う
const CLOUD: CoreLaneSnapshot = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'cloud' }
const LOCAL_ACTIVE: CoreLaneSnapshot = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' }
const PAIR = { meetingLanguage: 'en', myLanguage: 'ja' }
const laneReadiness = (lanes: CoreLaneSnapshot) => ({ stt: boostCoreLanesReady(lanes, PAIR), minutes: lanes.minutes === 'cloud' })
const coreLanesReady = (lanes: CoreLaneSnapshot) => laneReadiness(lanes).stt && laneReadiness(lanes).minutes

function facts(patch: Partial<BoostFacts> = {}): BoostFacts {
  return {
    scope: meetingScope(3, patch.meeting === 'idle' || patch.meeting === undefined ? null : 'm-1'),
    meeting: 'idle', entry: READY, entryResolving: false, session: { kind: 'absent' },
    lanes: IDLE_LOCAL_LANES, providerMode: 'local', speakIdle: true, simultaneous: 'off',
    minutesRetry: 'automatic', cleanup: 'not_started', accountEpoch: 0, allowance: { remainingSeconds: null, computedAt: null }, ...patch
  }
}
const admitted: BoostIntent = { kind: 'admitted', intentId: 'i1', proof: { revision: 'p1', checkedAt: READY.kind === 'ready' ? READY.checkedAt : '' } }
const derive = (intent: BoostIntent, f: BoostFacts) => deriveProcessingState(intent, f, { laneReadiness })

describe('root §6 正規化表(R13)', () => {
  it.each<[string, BoostIntent, Partial<BoostFacts>, string]>([
    ['意図なし・idle', { kind: 'none' }, {}, 'local'],
    ['意図なし・active', { kind: 'none' }, { meeting: 'active', lanes: LOCAL_ACTIVE }, 'local'],
    ['要求・確認中', { kind: 'requested', intentId: 'i', confirmed: true }, { entry: { kind: 'checking' } }, 'boost_admitting'],
    ['要求・ready・未確認', { kind: 'requested', intentId: 'i', confirmed: false }, {}, 'boost_admitting'],
    ['入場・idle・ready', admitted, {}, 'boost_ready'],
    ['入場・idle・再評価中は ready を維持(AP-94 #1)', admitted, { entry: { kind: 'checking' } }, 'boost_ready'],
    ['入場・idle・到達性なし', admitted, { entry: { kind: 'unavailable', reason: 'offline', retry: 'bounded' } }, 'boost_degraded'],
    ['入場・active・session 未確立', admitted, { meeting: 'active', lanes: LOCAL_ACTIVE }, 'boost_starting'],
    ['入場・active・provider cloud だが session 未確立', admitted, { meeting: 'active', providerMode: 'cloud', lanes: CLOUD }, 'boost_starting'],
    ['入場・active・session ready・STT 端末内・議事録 cloud', admitted, { meeting: 'active', providerMode: 'cloud', lanes: CLOUD, session: { kind: 'ready', epoch: 1 } }, 'boost_active'],
    ['入場・active・session ready だが STT lane が未確立(必須 lane commit 前)', admitted, { meeting: 'active', providerMode: 'cloud', lanes: { ...CLOUD, remoteStt: 'unavailable', myStt: 'unavailable' }, session: { kind: 'ready', epoch: 1 } }, 'boost_starting'],
    ['入場・active・session failed', admitted, { meeting: 'active', lanes: LOCAL_ACTIVE, session: { kind: 'failed', epoch: 1, reason: 'connection_failed', retry: 'automatic' } }, 'boost_degraded'],
    ['入場・active・session ready・STT 端末内・議事録だけ未確立(D7b: lane 独立の部分縮退)', admitted, { meeting: 'active', providerMode: 'cloud', lanes: { ...CLOUD, minutes: 'local' }, session: { kind: 'ready', epoch: 1 } }, 'boost_degraded'],
    ['入場・会議終了中', admitted, { meeting: 'ending', lanes: LOCAL_ACTIVE }, 'boost_leaving'],
    ['失効・後始末中', { kind: 'revoked', intentId: 'i', cause: 'user' }, { meeting: 'active', lanes: CLOUD, cleanup: 'running' }, 'boost_leaving'],
    ['失効・後始末失敗', { kind: 'revoked', intentId: 'i', cause: 'meeting_ended' }, { cleanup: 'retry_required' }, 'boost_leaving']
  ])('%s → %s', (_name, intent, patch, kind) => {
    expect(derive(intent, facts(patch)).kind).toBe(kind)
  })

  it('D7b: 議事録だけの縮退は minutes_unavailable / automatic_bounded で、音声 lane を止めない', () => {
    const state = derive(admitted, facts({ meeting: 'active', providerMode: 'cloud', lanes: { ...CLOUD, minutes: 'local' }, session: { kind: 'ready', epoch: 1 } }))
    expect(state).toMatchObject({ kind: 'boost_degraded', reason: 'minutes_unavailable', recovery: 'automatic_bounded', lanes: { remoteStt: 'local' } })
    expect(processingPresentation(state).simultaneousEnabled).toBe(true)
  })

  it('後始末失敗は retry_required として投影され、ボタンは押せる(R8)', () => {
    const state = derive({ kind: 'revoked', intentId: 'i', cause: 'meeting_ended' }, facts({ cleanup: 'retry_required' }))
    expect(state).toMatchObject({ kind: 'boost_leaving', cleanup: 'retry_required', cause: 'meeting_ended' })
    expect(processingPresentation(state).boostBusy).toBe(false)
  })
})

describe('root §9 禁止組合せ(R3)', () => {
  const allIntents: BoostIntent[] = [
    { kind: 'none' }, { kind: 'requested', intentId: 'i', confirmed: true }, admitted,
    { kind: 'revoked', intentId: 'i', cause: 'user' }
  ]
  const entries: BoostEntry[] = [
    READY, { kind: 'checking' }, { kind: 'action_required', action: 'login' }, { kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' },
    { kind: 'action_required', action: 'configure_provider' }, { kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' }
  ]
  const sessions: BoostFacts['session'][] = [
    { kind: 'absent' }, { kind: 'starting', epoch: 1 }, { kind: 'ready', epoch: 1 },
    { kind: 'failed', epoch: 1, reason: 'quota_exhausted', retry: 'automatic' }
  ]
  it('全直積で: local は pressed でない / active は intent=admitted ∧ session ready ∧ provider cloud ∧ lane cloud のときだけ / degraded は admitted からだけ', () => {
    let combos = 0
    for (const intent of allIntents) for (const entry of entries) for (const session of sessions)
      for (const meeting of ['idle', 'active', 'ending'] as const) for (const providerMode of ['local', 'cloud'] as const)
        for (const lanes of [IDLE_LOCAL_LANES, LOCAL_ACTIVE, CLOUD]) {
          combos += 1
          const f = facts({ entry, session, meeting, providerMode, lanes })
          const state = derive(intent, f)
          const presentation = processingPresentation(state)
          if (state.kind === 'local') expect(presentation.boostPressed).toBe(false)
          if (state.kind === 'boost_active') {
            expect(intent.kind).toBe('admitted'); expect(session.kind).toBe('ready'); expect(providerMode).toBe('cloud'); expect(coreLanesReady(lanes)).toBe(true)
          }
          if (state.kind === 'boost_degraded') expect(intent.kind).toBe('admitted')
          if (intent.kind === 'none') expect(state.kind).toBe('local')
          if (intent.kind === 'revoked') expect(state.kind).toBe('boost_leaving')
          // 同時通訳は導出で on を作らない(R11)
          if ('simultaneous' in state && state.simultaneous === 'on') expect(f.simultaneous).toBe('on')
          // 純関数(R12)
          expect(JSON.stringify(derive(intent, f))).toBe(JSON.stringify(state))
        }
    expect(combos).toBe(allIntents.length * entries.length * sessions.length * 3 * 2 * 3)
  })
})

describe('理由と recovery の写像(R12/R13)', () => {
  it('入場証拠 → 縮退理由は閉じた集合へ', () => {
    expect(degradedReasonFromEntry({ kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' })).toBe('quota_exhausted')
    expect(degradedReasonFromEntry({ kind: 'action_required', action: 'accept_consent' })).toBe('consent_required')
    expect(degradedReasonFromEntry({ kind: 'action_required', action: 'contact_support' })).toBe('account_blocked')
    expect(degradedReasonFromEntry({ kind: 'action_required', action: 'configure_provider' })).toBe('provider_unavailable')
    expect(degradedReasonFromEntry({ kind: 'unavailable', reason: 'offline', retry: 'bounded' })).toBe('connection_failed')
    expect(degradedReasonFromEntry({ kind: 'unavailable', reason: 'service_unavailable', retry: 'manual' })).toBe('service_unavailable')
  })
  it('recovery は理由と再試行方針から一意', () => {
    expect(recoveryFor('connection_failed', 'automatic')).toBe('automatic_bounded')
    expect(recoveryFor('connection_failed', 'none')).toBe('after_user_action')
    expect(recoveryFor('quota_exhausted', 'automatic')).toBe('after_user_action')
    expect(recoveryFor('account_blocked', 'automatic')).toBe('none')
    // AP-97: provider 失敗は「サポートへ」ではなく再試行方針に従う(BYOK の一時失敗・STT 再起動中に出る)
    expect(recoveryFor('provider_unavailable', 'none')).toBe('after_user_action')
    expect(recoveryFor('provider_unavailable', 'automatic')).toBe('automatic_bounded')
    expect(recoveryFor('stt_forced_local', 'none')).toBe('next_meeting')
  })
})

describe('D7b: 議事録 lane だけの縮退は、自動再試行が尽きたら利用者の操作待ちへ落ちる(AP-94 follow-up)', () => {
  const base = {
    meeting: 'active' as const, providerMode: 'cloud' as const,
    session: { kind: 'ready' as const, epoch: 1 },
    lanes: { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' } as const
  }
  it('再試行中は automatic_bounded、尽きたら after_user_action', () => {
    const automatic = derive(admitted, facts({ ...base, minutesRetry: 'automatic' }))
    expect(automatic).toMatchObject({ kind: 'boost_degraded', reason: 'minutes_unavailable', recovery: 'automatic_bounded' })
    const exhausted = derive(admitted, facts({ ...base, minutesRetry: 'exhausted' }))
    expect(exhausted).toMatchObject({ kind: 'boost_degraded', reason: 'minutes_unavailable', recovery: 'after_user_action' })
  })
})

