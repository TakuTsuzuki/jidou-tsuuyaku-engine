/**
 * テスト専用: 旧 processingState の遷移純関数(2026-09-17 に本番から削除。本番の導出は src/main/boost/derive.ts)。
 * 8 本のテストが「合法状態の fixture」を作るためだけに使う。振る舞いの正本ではない。
 */
import {
  ACTIVE_CLOUD_LANES,
  ACTIVE_LOCAL_LANES,
  IDLE_LOCAL_LANES,
  boostSelected,
  localProcessing,
  type AdmissionProof,
  type AllowancePresentation,
  type BoostDegradedReason,
  type BoostEntry,
  type CoreLaneSnapshot,
  type MeetingProcessingState,
  type MeetingScope,
  type SimultaneousRuntime
} from '@shared/processingState'

const isoNow = (): string => new Date().toISOString()

export function beginBoostAdmission(
  state: MeetingProcessingState,
  stage: Extract<MeetingProcessingState, { kind: 'boost_admitting' }>['stage'],
  intentId: string
): MeetingProcessingState {
  if (state.kind !== 'local') throw new Error('boost_admission_invalid_state')
  return {
    kind: 'boost_admitting', scope: state.scope, meeting: state.meeting, stage, intentId,
    lanes: state.lanes, simultaneous: 'hidden'
  }
}

export function readyBoost(state: MeetingProcessingState, proof: AdmissionProof): MeetingProcessingState {
  if (state.kind !== 'boost_admitting' || state.meeting !== 'idle') {
    throw new Error('boost_ready_invalid_state')
  }
  return {
    kind: 'boost_ready', scope: state.scope, meeting: 'idle', proof,
    intentId: state.intentId, lanes: IDLE_LOCAL_LANES, simultaneous: 'off'
  }
}

export function startBoost(
  state: MeetingProcessingState,
  proof: AdmissionProof,
  scope: MeetingScope = state.scope
): MeetingProcessingState {
  if (state.kind !== 'boost_admitting' && state.kind !== 'boost_ready') {
    throw new Error('boost_start_invalid_state')
  }
  return {
    kind: 'boost_starting', scope,
    meeting: 'active', proof, intentId: state.intentId,
    lanes: ACTIVE_LOCAL_LANES, simultaneous: 'off'
  }
}

export function activateBoost(
  state: MeetingProcessingState,
  allowance: AllowancePresentation = { remainingSeconds: null, computedAt: null },
  lanes: CoreLaneSnapshot = ACTIVE_CLOUD_LANES
): MeetingProcessingState {
  if (state.kind !== 'boost_starting') throw new Error('boost_activation_invalid_state')
  // S69-2 (T140): STT and caption lanes may run on-device under Boost (Apple-supported languages);
  // what makes the state "boost_active" is every audio lane running and the minutes LLM in the cloud.
  if (!coreAudioLanesRunning(lanes) || lanes.minutes !== 'cloud') {
    throw new Error('boost_active_requires_cloud_lanes')
  }
  return {
    kind: 'boost_active', scope: state.scope, meeting: 'active', lanes,
    simultaneous: 'off', allowance, intentId: state.intentId
  }
}

export function degradeBoost(
  state: MeetingProcessingState,
  reason: BoostDegradedReason,
  options: {
    readonly lanes?: CoreLaneSnapshot
    readonly recovery?: Extract<MeetingProcessingState, { kind: 'boost_degraded' }>['recovery']
    readonly scope?: MeetingScope
    readonly meeting?: 'idle' | 'active'
  } = {}
): MeetingProcessingState {
  if (state.kind === 'local' || state.kind === 'boost_admitting' || state.kind === 'boost_leaving') {
    return state
  }
  const meeting = options.meeting ?? state.meeting
  const defaultLanes = meeting === 'active' ? ACTIVE_LOCAL_LANES : IDLE_LOCAL_LANES
  return {
    kind: 'boost_degraded', scope: options.scope ?? state.scope, meeting, reason,
    lanes: options.lanes ?? defaultLanes,
    simultaneous: reason === 'minutes_unavailable'
      ? state.simultaneous
      : state.simultaneous === 'on' || state.simultaneous === 'starting'
        ? 'stopping'
        : 'recovery_required',
    recovery: options.recovery ?? recoveryForReason(reason),
    intentId: state.intentId
  }
}

export function recoverBoost(
  state: MeetingProcessingState,
  proof: AdmissionProof = { revision: `recovery-${state.scope.generation}`, checkedAt: isoNow() }
): MeetingProcessingState {
  if (state.kind !== 'boost_degraded') throw new Error('boost_not_degraded')
  return state.meeting === 'idle'
    ? {
        kind: 'boost_ready', scope: state.scope, meeting: 'idle', proof,
        intentId: state.intentId, lanes: IDLE_LOCAL_LANES, simultaneous: 'off'
      }
    : {
        kind: 'boost_starting', scope: state.scope, meeting: 'active', proof,
        intentId: state.intentId, lanes: ACTIVE_LOCAL_LANES, simultaneous: 'off'
      }
}

export function beginLeavingBoost(
  state: MeetingProcessingState,
  cause: Extract<MeetingProcessingState, { kind: 'boost_leaving' }>['cause'],
  pending: Extract<MeetingProcessingState, { kind: 'boost_leaving' }>['pending']
): MeetingProcessingState {
  if (!boostSelected(state)) throw new Error('boost_leave_invalid_state')
  return {
    kind: 'boost_leaving', scope: state.scope,
    meeting: cause === 'meeting_ended' ? 'ending' : state.meeting,
    cause, cleanup: 'pending', pending,
    lanes: Object.freeze({
      remoteStt: state.lanes.remoteStt === 'cloud' ? 'stopping' : state.lanes.remoteStt,
      myStt: state.lanes.myStt === 'cloud' ? 'stopping' : state.lanes.myStt,
      translation: state.lanes.translation === 'cloud' ? 'stopping' : state.lanes.translation,
      minutes: state.lanes.minutes === 'cloud' ? 'stopping' : state.lanes.minutes
    }),
    simultaneous: state.simultaneous === 'off' ? 'off' : 'stopping'
  }
}

export function markLeavingBoostRetryRequired(state: MeetingProcessingState): MeetingProcessingState {
  if (state.kind !== 'boost_leaving' || state.cleanup === 'retry_required') return state
  return { ...state, cleanup: 'retry_required' }
}

export function leaveBoost(
  state: MeetingProcessingState,
  entry: BoostEntry,
  scope: MeetingScope = state.scope,
  meeting: 'idle' | 'active' = state.meeting === 'ending' ? 'idle' : state.meeting
): MeetingProcessingState {
  return localProcessing(entry, scope, meeting)
}

export function withBoostEntry(state: MeetingProcessingState, entry: BoostEntry): MeetingProcessingState {
  return state.kind === 'local' ? localProcessing(entry, state.scope, state.meeting) : state
}

export function withSimultaneousRuntime(
  state: MeetingProcessingState,
  simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
): MeetingProcessingState {
  if (state.kind === 'boost_active') return { ...state, simultaneous }
  if (state.kind === 'boost_degraded') {
    if (state.reason === 'minutes_unavailable' &&
      coreAudioLanesRunning(state.lanes)) {
      return { ...state, simultaneous }
    }
    const degradedRuntime = simultaneous === 'starting' || simultaneous === 'on'
      ? 'recovery_required'
      : simultaneous
    return { ...state, simultaneous: degradedRuntime }
  }
  return state
}

export function withBoostAllowance(
  state: MeetingProcessingState,
  allowance: AllowancePresentation
): MeetingProcessingState {
  return state.kind === 'boost_active' ? { ...state, allowance } : state
}

/**
 * True while the same meeting-scoped Boost activation transaction still owns
 * the result. Unlike an admission/start guard, this deliberately remains true
 * after the transaction has committed boost_active: async callers must not
 * interpret their own successful commit as supersession.
 */
export function boostIntentIsCurrent(
  state: MeetingProcessingState,
  generation: number,
  intentId: string
): boolean {
  const eligible = state.kind === 'boost_starting' ||
    state.kind === 'boost_active' ||
    (state.kind === 'boost_degraded' && state.recovery !== 'none')
  return eligible && state.scope.generation === generation && state.intentId === intentId
}

export function boostCanEnter(state: MeetingProcessingState): boolean {
  return state.kind === 'local' && state.entry.kind === 'ready'
}

function recoveryForReason(
  reason: BoostDegradedReason
): Extract<MeetingProcessingState, { kind: 'boost_degraded' }>['recovery'] {
  if (reason === 'connection_failed' || reason === 'service_unavailable') return 'automatic_bounded'
  if (reason === 'minutes_unavailable') return 'automatic_bounded'
  // S66-3: the server emits degraded(recovered) when the reservation streak closes.
  if (reason === 'cost_ceiling' || reason === 'reserve_failed') return 'automatic_bounded'
  if (reason === 'quota_exhausted' || reason === 'consent_required') return 'after_user_action'
  if (reason === 'stt_forced_local') return 'next_meeting'
  return 'none'
}

function coreAudioLanesRunning(lanes: CoreLaneSnapshot): boolean {
  return [lanes.remoteStt, lanes.myStt, lanes.translation].every((lane) => lane === 'local' || lane === 'cloud')
}
