export interface MeetingScope {
  readonly generation: number
  readonly meetingId: string | null
}

export type BoostEntry =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready'; readonly proofRevision: string; readonly checkedAt: string }
  | {
      readonly kind: 'action_required'
      readonly action: 'login' | 'accept_consent' | 'configure_provider' | 'contact_support'
      readonly secondaryAction?: never
    }
  | {
      readonly kind: 'action_required'
      readonly action: 'add_time'
      readonly secondaryAction: 'view_plans'
    }
  | {
      readonly kind: 'unavailable'
      readonly reason: 'service_unavailable' | 'verification_failed'
      readonly retry: 'bounded' | 'manual'
    }

export type ProcessingLaneRuntime = 'idle' | 'local' | 'cloud' | 'unavailable' | 'stopping'

export interface CoreLaneSnapshot {
  readonly remoteStt: ProcessingLaneRuntime
  readonly myStt: ProcessingLaneRuntime
  readonly translation: ProcessingLaneRuntime
  readonly minutes: ProcessingLaneRuntime
}

export type SimultaneousRuntime =
  | 'hidden'
  | 'off'
  | 'starting'
  | 'on'
  | 'stopping'
  | 'recovery_required'

export interface AdmissionProof {
  readonly revision: string
  readonly checkedAt: string
}

export interface AllowancePresentation {
  readonly remainingSeconds: number | null
  readonly computedAt: string | null
}

export type BoostDegradedReason =
  | 'connection_failed'
  | 'service_unavailable'
  | 'quota_exhausted'
  | 'consent_required'
  | 'account_blocked'
  | 'provider_unavailable'
  | 'minutes_unavailable'
  | 'stt_forced_local'

export type MeetingProcessingState =
  | {
      readonly kind: 'local'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active'
      readonly entry: BoostEntry
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'hidden'
    }
  | {
      readonly kind: 'boost_admitting'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active'
      readonly stage: 'checking' | 'awaiting_confirmation' | 'resuming_intent'
      readonly intentId: string
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'hidden'
    }
  | {
      readonly kind: 'boost_ready'
      readonly scope: MeetingScope
      readonly meeting: 'idle'
      readonly proof: AdmissionProof
      readonly intentId: string
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'off'
    }
  | {
      readonly kind: 'boost_starting'
      readonly scope: MeetingScope
      readonly meeting: 'active'
      readonly proof: AdmissionProof
      readonly intentId: string
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'off'
    }
  | {
      readonly kind: 'boost_active'
      readonly scope: MeetingScope
      readonly meeting: 'active'
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
      readonly allowance: AllowancePresentation
      readonly intentId: string
    }
  | {
      readonly kind: 'boost_degraded'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active'
      readonly reason: BoostDegradedReason
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
      readonly recovery: 'automatic_bounded' | 'after_user_action' | 'next_meeting' | 'none'
      readonly intentId: string
    }
  | {
      readonly kind: 'boost_leaving'
      readonly scope: MeetingScope
      readonly meeting: 'idle' | 'active' | 'ending'
      readonly cause: 'user' | 'meeting_ended' | 'logout' | 'authority_lost'
      readonly cleanup: 'pending' | 'retry_required'
      readonly pending: ReadonlyArray<'audio_route' | 'simultaneous' | 'cloud_session' | 'retry' | 'account'>
      readonly lanes: CoreLaneSnapshot
      readonly simultaneous: 'off' | 'stopping'
    }

export interface ProcessingPresentation {
  readonly boostPressed: boolean
  readonly boostBusy: boolean
  readonly tone: 'neutral' | 'active' | 'warning'
  readonly status: string
  readonly boostDetail: string
  readonly boostAction:
    | 'enter'
    | 'login'
    | 'add_time'
    | 'accept_consent'
    | 'configure_provider'
    | 'contact_support'
    | 'retry'
    | 'leave'
    | 'none'
  readonly simultaneousVisible: boolean
  readonly simultaneousEnabled: boolean
  readonly simultaneousReason: string | null
}

export const IDLE_LOCAL_LANES: CoreLaneSnapshot = Object.freeze({
  remoteStt: 'idle', myStt: 'idle', translation: 'idle', minutes: 'idle'
})

export const ACTIVE_LOCAL_LANES: CoreLaneSnapshot = Object.freeze({
  remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local'
})

export const ACTIVE_CLOUD_LANES: CoreLaneSnapshot = Object.freeze({
  remoteStt: 'cloud', myStt: 'cloud', translation: 'cloud', minutes: 'cloud'
})

const isoNow = (): string => new Date().toISOString()

export function meetingScope(generation = 0, meetingId: string | null = null): MeetingScope {
  return { generation, meetingId }
}

export function localProcessing(
  entry: BoostEntry,
  scope: MeetingScope = meetingScope(),
  meeting: 'idle' | 'active' = scope.meetingId === null ? 'idle' : 'active'
): Extract<MeetingProcessingState, { kind: 'local' }> {
  return {
    kind: 'local', scope, meeting, entry,
    lanes: meeting === 'active' ? ACTIVE_LOCAL_LANES : IDLE_LOCAL_LANES,
    simultaneous: 'hidden'
  }
}

export function boostCanEnter(state: MeetingProcessingState): boolean {
  return state.kind === 'local' && state.entry.kind === 'ready'
}

export function boostSelected(state: MeetingProcessingState): boolean {
  return state.kind !== 'local' && state.kind !== 'boost_admitting'
}

export function boostBusy(state: MeetingProcessingState): boolean {
  return state.kind === 'boost_admitting' ||
    (state.kind === 'boost_leaving' && state.cleanup === 'pending')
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

export function effectiveProcessingMode(state: MeetingProcessingState): 'local' | 'cloud' {
  return state.kind === 'boost_active' ? 'cloud' : 'local'
}

export function withBoostAllowance(
  state: MeetingProcessingState,
  allowance: AllowancePresentation
): MeetingProcessingState {
  return state.kind === 'boost_active' ? { ...state, allowance } : state
}

export function withSimultaneousRuntime(
  state: MeetingProcessingState,
  simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
): MeetingProcessingState {
  if (state.kind === 'boost_active') return { ...state, simultaneous }
  if (state.kind === 'boost_degraded') {
    if (state.reason === 'minutes_unavailable' &&
      state.lanes.remoteStt === 'cloud' && state.lanes.myStt === 'cloud' &&
      state.lanes.translation === 'cloud') {
      return { ...state, simultaneous }
    }
    const degradedRuntime = simultaneous === 'starting' || simultaneous === 'on'
      ? 'recovery_required'
      : simultaneous
    return { ...state, simultaneous: degradedRuntime }
  }
  return state
}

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
  if (Object.values(lanes).some((lane) => lane !== 'cloud')) {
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

export function processingPresentation(
  state: MeetingProcessingState,
  language: 'ja' | 'en' = 'ja'
): ProcessingPresentation {
  const t = (ja: string, en: string): string => language === 'ja' ? ja : en
  if (state.kind === 'local') {
    const entryAction = state.entry.kind === 'action_required'
      ? state.entry.action
      : state.entry.kind === 'unavailable' ? 'retry' : 'enter'
    return {
      boostPressed: false, boostBusy: false, tone: 'neutral',
      status: state.entry.kind === 'unavailable'
        ? state.meeting === 'active'
          ? t('ブーストの利用可否を確認できません・ローカルで継続中', 'Boost access could not be verified; continuing on-device')
          : t('ブーストは現在利用できません', 'Boost is currently unavailable')
        : state.meeting === 'active'
          ? t('ローカル処理', 'On-device processing')
          : t('開始すると端末内で処理します', 'Starts with on-device processing'),
      boostDetail: localBoostDetail(state.entry, language), boostAction: entryAction,
      simultaneousVisible: false, simultaneousEnabled: false, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_admitting') {
    return {
      boostPressed: false, boostBusy: true, tone: 'neutral',
      status: state.stage === 'awaiting_confirmation'
        ? t('ブーストの確認待ち・ローカルのままです', 'Waiting for Boost confirmation; still on-device')
        : state.meeting === 'active'
          ? t('ブーストの利用可否を確認中・ローカルで継続中', 'Checking Boost access; continuing on-device')
          : t('ブーストの利用可否を確認しています', 'Checking Boost access'),
      boostDetail: t('確認が終わるまでクラウド処理は開始しません', 'Cloud processing will not start until checks finish'),
      boostAction: 'none', simultaneousVisible: false, simultaneousEnabled: false, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_ready') {
    return {
      boostPressed: true, boostBusy: false, tone: 'active',
      status: t('ブースト準備済み・会議開始後にクラウド処理', 'Boost ready; cloud processing starts with the meeting'),
      boostDetail: t('まだ利用枠は使用していません', 'Allowance is not being used yet'),
      boostAction: 'leave', simultaneousVisible: true, simultaneousEnabled: false,
      simultaneousReason: t('会議を開始すると利用できます', 'Available after the meeting starts')
    }
  }
  if (state.kind === 'boost_starting') {
    return {
      boostPressed: true, boostBusy: true, tone: 'active',
      status: t('ブーストを開始しています・クラウド処理はまだ開始していません', 'Starting Boost; cloud processing has not started yet'),
      boostDetail: t('接続完了までローカルで処理します', 'Processing remains on-device until connected'),
      boostAction: 'leave', simultaneousVisible: true, simultaneousEnabled: false,
      simultaneousReason: t('クラウド接続の完了を待っています', 'Waiting for the cloud connection')
    }
  }
  if (state.kind === 'boost_active') {
    const minutes = state.allowance.remainingSeconds === null
      ? null
      : Math.max(0, Math.floor(state.allowance.remainingSeconds / 60))
    return {
      boostPressed: true, boostBusy: false, tone: 'active', status: t('クラウド処理中', 'Cloud processing'),
      boostDetail: minutes === null
        ? t('利用枠を使用中', 'Using cloud allowance')
        : t(`残り約${minutes}分`, `About ${minutes} min left`),
      boostAction: 'leave', simultaneousVisible: true, simultaneousEnabled: true, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_degraded') {
    const allCloudStopped = Object.values(state.lanes).every((lane) => lane !== 'cloud')
    const minutesLaneOnlyDegraded = state.reason === 'minutes_unavailable' &&
      state.lanes.remoteStt === 'cloud' && state.lanes.myStt === 'cloud' &&
      state.lanes.translation === 'cloud' && state.lanes.minutes !== 'cloud'
    const minutesOnDeviceFallback = minutesLaneOnlyDegraded && state.lanes.minutes === 'local'
    return {
      boostPressed: true, boostBusy: false, tone: 'warning',
      status: state.meeting === 'idle'
        ? state.recovery === 'automatic_bounded'
          ? t('ブーストの準備をやり直しています', 'Retrying Boost preparation')
          : t('ブーストは現在利用できません', 'Boost is currently unavailable')
        : minutesOnDeviceFallback
          ? t('ブーストに問題があります・議事録を端末内処理で継続中', 'Boost has an issue; minutes continue on-device')
          : minutesLaneOnlyDegraded
            ? t('ブーストに問題があります・議事録を現在利用できません', 'Boost has an issue; minutes are currently unavailable')
          : allCloudStopped
          ? t('ブースト一時停止・クラウド処理停止・ローカルで継続中', 'Boost paused; cloud processing stopped; continuing on-device')
          : t('ブーストに問題があります・一部を端末内処理で継続中', 'Boost has an issue; some processing continues on-device'),
      boostDetail: degradedDetail(state.reason, language),
      boostAction: state.recovery === 'after_user_action'
        ? state.reason === 'quota_exhausted' ? 'add_time' : 'retry'
        : state.recovery === 'none' ? 'contact_support' : 'leave',
      simultaneousVisible: true, simultaneousEnabled: minutesLaneOnlyDegraded,
      simultaneousReason: minutesLaneOnlyDegraded
        ? null
        : t('復旧後も明示的にオンにしてください', 'Turn it on explicitly after recovery')
    }
  }
  const retryRequired = state.cleanup === 'retry_required'
  return {
    boostPressed: true, boostBusy: !retryRequired, tone: 'warning',
    status: retryRequired
      ? t('ブーストの停止確認が完了していません', 'Boost shutdown could not be verified')
      : t('ブーストを停止中・クラウド処理を終了しています', 'Stopping Boost and ending cloud processing'),
    boostDetail: retryRequired
      ? t('もう一度押して停止を再試行してください', 'Press again to retry shutdown')
      : t('完了後にローカル処理へ戻ります', 'Returns to on-device processing after cleanup'),
    boostAction: retryRequired ? 'leave' : 'none',
    simultaneousVisible: true, simultaneousEnabled: false,
    simultaneousReason: retryRequired
      ? t('停止確認が必要です', 'Shutdown must be verified')
      : t('停止処理中です', 'Stopping')
  }
}

function recoveryForReason(
  reason: BoostDegradedReason
): Extract<MeetingProcessingState, { kind: 'boost_degraded' }>['recovery'] {
  if (reason === 'connection_failed' || reason === 'service_unavailable') return 'automatic_bounded'
  if (reason === 'minutes_unavailable') return 'automatic_bounded'
  if (reason === 'quota_exhausted' || reason === 'consent_required') return 'after_user_action'
  if (reason === 'stt_forced_local') return 'next_meeting'
  return 'none'
}

function localBoostDetail(entry: BoostEntry, language: 'ja' | 'en'): string {
  const t = (ja: string, en: string): string => language === 'ja' ? ja : en
  if (entry.kind === 'checking') return t('利用可否は押したときに確認します', 'Access is checked when you press Boost')
  if (entry.kind === 'ready') return t('この会議だけ高性能クラウドを利用', 'Use high-performance cloud processing for this meeting')
  if (entry.kind === 'unavailable') return t('利用可否を確認できません', 'Boost access could not be verified')
  switch (entry.action) {
    case 'login': return t('ログインして利用可否を確認', 'Sign in to check Boost access')
    case 'add_time': return t('利用時間を追加すると使えます', 'Add Boost time to use it')
    case 'accept_consent': return t('利用条件の確認が必要です', 'Review and accept the current terms')
    case 'configure_provider': return t('API設定が必要です', 'API configuration is required')
    case 'contact_support': return t('アカウント状態を確認してください', 'Check your account status')
  }
}

function degradedDetail(reason: BoostDegradedReason, language: 'ja' | 'en'): string {
  const t = (ja: string, en: string): string => language === 'ja' ? ja : en
  switch (reason) {
    case 'quota_exhausted': return t('利用枠がありません', 'No cloud allowance remains')
    case 'consent_required': return t('現在の利用条件への同意が必要です', 'The current terms must be accepted')
    case 'account_blocked': return t('アカウントの確認が必要です', 'Your account needs attention')
    case 'stt_forced_local': return t('クラウド文字起こしをこの会議では停止しました', 'Cloud transcription is disabled for this meeting')
    case 'provider_unavailable': return t('クラウド処理を利用できません', 'The cloud provider is unavailable')
    case 'minutes_unavailable': return t('クラウド議事録の利用可否を再確認しています', 'Rechecking cloud minutes availability')
    case 'connection_failed':
    case 'service_unavailable': return t('接続を確認しています', 'Checking the connection')
  }
}
