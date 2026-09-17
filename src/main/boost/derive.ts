/**
 * 導出(純関数)。root Local/Boost 状態モデル §5〜§7 を (intent, facts) → 合法状態 の関数にする。
 * 設計 docs/design/BOOST-RECONCILER-2026-09-17.md §4 の D1〜D10 と同じ順序で評価する。
 */
import {
  ACTIVE_LOCAL_LANES,
  IDLE_LOCAL_LANES,
  type BoostDegradedReason,
  type BoostEntry,
  type CoreLaneSnapshot,
  type MeetingProcessingState
} from '@shared/processingState'
import type { BoostFacts, BoostIntent, BoostLeaveCause } from './types'

type Recovery = Extract<MeetingProcessingState, { kind: 'boost_degraded' }>['recovery']
type LeavingPending = Extract<MeetingProcessingState, { kind: 'boost_leaving' }>['pending']

export interface LaneReadiness {
  /** 相手/自分 STT(と字幕訳)が言語別の期待 lane で確立したか */
  readonly stt: boolean
  /** 議事録 lane が cloud で確立したか */
  readonly minutes: boolean
}

export interface DeriveOptions {
  /** 必須 lane の確立(言語別の期待 STT lane / 議事録 cloud)。Personal/Commercial・言語で違うため port が与える */
  readonly laneReadiness: (lanes: CoreLaneSnapshot) => LaneReadiness
}

/** 入場証拠(idle 縮退)の理由。閉じた集合から閉じた集合への写像 */
export function degradedReasonFromEntry(entry: BoostEntry): BoostDegradedReason {
  if (entry.kind === 'action_required') {
    switch (entry.action) {
      case 'add_time': return 'quota_exhausted'
      case 'accept_consent': return 'consent_required'
      case 'contact_support': return 'account_blocked'
      case 'configure_provider': return 'provider_unavailable'
      case 'login': return 'account_blocked'
    }
  }
  if (entry.kind === 'unavailable') return entry.reason === 'offline' ? 'connection_failed' : 'service_unavailable'
  return 'connection_failed'
}

/** recovery は理由と port の再試行方針から毎回同じに決まる(R12)。別経路が緩めることは構造上ない */
export function recoveryFor(reason: BoostDegradedReason, retry: 'automatic' | 'none'): Recovery {
  if (reason === 'quota_exhausted' || reason === 'consent_required') return 'after_user_action'
  // AP-97: provider_unavailable は Personal では OpenAI probe の一時失敗や STT 再起動中にも出る。
  // 「復旧なし(サポートへ)」は account_blocked だけ。それ以外は port の再試行方針に従う
  if (reason === 'account_blocked') return 'none'
  if (reason === 'stt_forced_local') return 'next_meeting'
  return retry === 'automatic' ? 'automatic_bounded' : 'after_user_action'
}

const LEAVE_PENDING: LeavingPending = ['audio_route', 'simultaneous', 'cloud_session', 'retry']

function leavingLanes(lanes: CoreLaneSnapshot): CoreLaneSnapshot {
  const stop = (lane: CoreLaneSnapshot[keyof CoreLaneSnapshot]) => (lane === 'cloud' ? 'stopping' : lane)
  return Object.freeze({
    remoteStt: stop(lanes.remoteStt), myStt: stop(lanes.myStt),
    translation: stop(lanes.translation), minutes: stop(lanes.minutes)
  })
}

export function deriveProcessingState(
  intent: BoostIntent,
  facts: BoostFacts,
  options: DeriveOptions
): MeetingProcessingState {
  const meetingIdleOrActive = facts.meeting === 'ending' ? 'active' : facts.meeting
  const localLanes = facts.meeting === 'idle' ? IDLE_LOCAL_LANES : facts.lanes

  // D1 / D10: 離脱中
  if (intent.kind === 'revoked' || (intent.kind === 'admitted' && facts.meeting === 'ending')) {
    const cause: BoostLeaveCause = intent.kind === 'revoked' ? intent.cause : 'meeting_ended'
    return {
      kind: 'boost_leaving',
      scope: facts.scope,
      meeting: cause === 'meeting_ended' ? 'ending' : meetingIdleOrActive,
      cause,
      cleanup: facts.cleanup === 'retry_required' ? 'retry_required' : 'pending',
      pending: cause === 'authority_lost' ? [...LEAVE_PENDING, 'account'] : LEAVE_PENDING,
      lanes: leavingLanes(facts.lanes),
      simultaneous: facts.simultaneous === 'off' ? 'off' : 'stopping'
    }
  }

  // D2: 意図なし
  if (intent.kind === 'none') {
    return {
      kind: 'local', scope: facts.scope, meeting: meetingIdleOrActive,
      entry: facts.entry, lanes: localLanes, simultaneous: 'hidden'
    }
  }

  // D3 / D4: 入場判定中
  if (intent.kind === 'requested') {
    return {
      kind: 'boost_admitting', scope: facts.scope, meeting: meetingIdleOrActive,
      stage: facts.entry.kind === 'ready' && !intent.confirmed ? 'awaiting_confirmation' : 'checking',
      intentId: intent.intentId, lanes: localLanes, simultaneous: 'hidden'
    }
  }

  // intent.kind === 'admitted'
  if (facts.meeting === 'idle') {
    // D5 / D6
    if (facts.entry.kind === 'ready') {
      return {
        kind: 'boost_ready', scope: facts.scope, meeting: 'idle', proof: intent.proof,
        intentId: intent.intentId, lanes: IDLE_LOCAL_LANES, simultaneous: 'off'
      }
    }
    if (facts.entry.kind === 'checking') {
      // 再評価中は前の判断(ready)を維持する。障害ではない(AP-94 #1)
      return {
        kind: 'boost_ready', scope: facts.scope, meeting: 'idle', proof: intent.proof,
        intentId: intent.intentId, lanes: IDLE_LOCAL_LANES, simultaneous: 'off'
      }
    }
    const reason = degradedReasonFromEntry(facts.entry)
    return {
      kind: 'boost_degraded', scope: facts.scope, meeting: 'idle', reason,
      lanes: IDLE_LOCAL_LANES, simultaneous: 'off',
      recovery: recoveryFor(reason, facts.entry.kind === 'unavailable' && facts.entry.retry === 'bounded' ? 'automatic' : 'none'),
      intentId: intent.intentId
    }
  }

  // meeting active
  // D7 / D7b
  if (facts.session.kind === 'ready' && facts.providerMode === 'cloud') {
    const readiness = options.laneReadiness(facts.lanes)
    if (readiness.stt && readiness.minutes) {
      return {
        kind: 'boost_active', scope: facts.scope, meeting: 'active', lanes: facts.lanes,
        simultaneous: facts.simultaneous, allowance: facts.allowance, intentId: intent.intentId
      }
    }
    // D7b: 音声 lane は cloud、議事録だけ未確立=部分縮退(lane 独立の原則: STT を止めない)
    if (readiness.stt && !readiness.minutes && facts.lanes.minutes !== 'stopping') {
      return {
        kind: 'boost_degraded', scope: facts.scope, meeting: 'active', reason: 'minutes_unavailable',
        lanes: facts.lanes, simultaneous: facts.simultaneous,
        // 自動再試行が尽きたら「再確認しています」を出し続けない(利用者の操作で引き直す)
        recovery: facts.minutesRetry === 'exhausted' ? 'after_user_action' : 'automatic_bounded',
        intentId: intent.intentId
      }
    }
  }
  // D8
  if (facts.session.kind === 'failed') {
    return {
      kind: 'boost_degraded', scope: facts.scope, meeting: 'active', reason: facts.session.reason,
      lanes: facts.lanes, simultaneous: facts.simultaneous === 'on' || facts.simultaneous === 'starting' ? 'stopping' : facts.simultaneous,
      recovery: recoveryFor(facts.session.reason, facts.session.retry), intentId: intent.intentId
    }
  }
  // D9: 起動中(provider 切替待ち / session 確立待ち / lane 確立待ち)
  return {
    kind: 'boost_starting', scope: facts.scope, meeting: 'active', proof: intent.proof,
    intentId: intent.intentId, lanes: ACTIVE_LOCAL_LANES, simultaneous: 'off'
  }
}
