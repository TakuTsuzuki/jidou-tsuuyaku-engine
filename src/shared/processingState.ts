import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
export interface MeetingScope {
  readonly generation: number
  readonly meetingId: string | null
}

export type BoostEntry =
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready'; readonly proofRevision: string; readonly checkedAt: string }
  | {
      readonly kind: 'action_required'
      readonly action: 'login' | 'accept_consent' | 'contact_support'
      readonly secondaryAction?: never
      readonly cause?: never
    }
  | {
      readonly kind: 'action_required'
      readonly action: 'configure_provider'
      /** S66-1: missing credential and rejected credential need different sentences. Absent = missing. */
      readonly cause?: 'credential_missing' | 'credential_rejected'
      readonly secondaryAction?: never
    }
  | {
      readonly kind: 'action_required'
      readonly action: 'add_time'
      readonly secondaryAction: 'view_plans'
      readonly cause?: never
    }
  | {
      readonly kind: 'unavailable'
      /**
       * S66-1: `offline` = this machine has no network; `service_unavailable` = provider/relay unreachable.
       * S66-5(AP-91): `credential_locked` = 保存済みキーは在るがOSのキーチェーンから読み出せない
       * (許可ダイアログ未応答・ACL不一致)。「未設定」と混ぜると利用者が入れ直す無駄足になる。
       */
      readonly reason: 'offline' | 'service_unavailable' | 'verification_failed' | 'credential_locked'
      readonly retry: 'bounded' | 'manual'
    }

/**
 * S66-1: every reason Boost is not delivering cloud processing right now, as one closed union.
 * `entry` = refused before admission (local + entry), `degraded` = after fresh-proof admission,
 * `leaving` = shutdown could not be verified. The union is the only source for the sentence and
 * the single action shown next to the Boost control.
 */
export type BoostEntryBlockedReason =
  | 'provider_credential_missing'
  | 'provider_credential_rejected'
  /** S66-5: キーは保存済みだがキーチェーンから読み出せない(許可待ち/拒否)。 */
  | 'provider_credential_locked'
  | 'signed_out'
  | 'consent_required'
  | 'no_allowance'
  | 'account_blocked'
  | 'offline'
  | 'provider_unreachable'
  | 'verification_failed'

export type BoostBlocker =
  | { readonly stage: 'entry'; readonly reason: BoostEntryBlockedReason }
  | { readonly stage: 'degraded'; readonly reason: BoostDegradedReason }
  | { readonly stage: 'leaving'; readonly reason: 'cleanup_unverified' }

export type BoostAction =
  | 'enter'
  | 'login'
  | 'add_time'
  | 'accept_consent'
  | 'configure_provider'
  | 'contact_support'
  | 'retry'
  | 'leave'
  | 'none'

export type BoostAvailability =
  | { readonly kind: 'checking' }
  | { readonly kind: 'available' }
  | { readonly kind: 'transitioning' }
  | {
      readonly kind: 'blocked'
      readonly blocker: BoostBlocker
      /** One plain sentence: what is wrong. */
      readonly message: string
      /** The single action that resolves it, dispatched through the Boost control. */
      readonly action: Exclude<BoostAction, 'none' | 'enter'>
      readonly actionLabel: string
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
  /** S66-3: the platform cannot extend the forwarding reservation (cost ceiling / exposure gate). */
  | 'cost_ceiling'
  /** S66-3: transient reservation failure on the server; it announces recovery itself. */
  | 'reserve_failed'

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
  readonly boostAction: BoostAction
  /** S66-1: non-null exactly when Boost is blocked; same sentence/action as `boostDetail`/`boostAction`. */
  readonly boostReason: Extract<BoostAvailability, { kind: 'blocked' }> | null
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

function coreAudioLanesRunning(lanes: CoreLaneSnapshot): boolean {
  return [lanes.remoteStt, lanes.myStt, lanes.translation].every((lane) => lane === 'local' || lane === 'cloud')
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

type Language = UiLanguage
type BlockedAvailability = Extract<BoostAvailability, { kind: 'blocked' }>

const localized = (language: Language) => uiText.bind(null, language)

function entryBlocker(entry: BoostEntry): BoostEntryBlockedReason | null {
  if (entry.kind === 'checking' || entry.kind === 'ready') return null
  if (entry.kind === 'unavailable') {
    if (entry.reason === 'offline') return 'offline'
    if (entry.reason === 'service_unavailable') return 'provider_unreachable'
    if (entry.reason === 'credential_locked') return 'provider_credential_locked'
    return 'verification_failed'
  }
  switch (entry.action) {
    case 'configure_provider':
      return entry.cause === 'credential_rejected' ? 'provider_credential_rejected' : 'provider_credential_missing'
    case 'login': return 'signed_out'
    case 'accept_consent': return 'consent_required'
    case 'add_time': return 'no_allowance'
    case 'contact_support': return 'account_blocked'
  }
}

function entryBlockedCopy(
  reason: BoostEntryBlockedReason,
  language: Language
): Pick<BlockedAvailability, 'message' | 'action' | 'actionLabel'> {
  const t = localized(language)
  switch (reason) {
    case 'provider_credential_missing':
      return { message: t('APIキーが未設定です', 'No API key is set'), action: 'configure_provider', actionLabel: t('設定を開く', 'Open settings') }
    case 'provider_credential_rejected':
      return { message: t('APIキーが受け付けられません', 'The API key was rejected'), action: 'configure_provider', actionLabel: t('設定を開く', 'Open settings') }
    case 'provider_credential_locked':
      // 入れ直しても直らない。必要なのはキーチェーンの許可(「常に許可」)だけ。
      return {
        message: t('APIキーをキーチェーンから読み出せません(アクセス許可が必要です)', 'The API key cannot be read from the keychain (access must be allowed)'),
        action: 'retry',
        actionLabel: t('もう一度読み出す', 'Try again')
      }
    case 'signed_out':
      return { message: t('ログインしていません', 'You are signed out'), action: 'login', actionLabel: t('ログイン', 'Sign in') }
    case 'consent_required':
      return { message: t('利用条件の確認が必要です', 'The current terms must be accepted'), action: 'accept_consent', actionLabel: t('条件を確認', 'Review terms') }
    case 'no_allowance':
      return { message: t('利用時間が残っていません', "No Cloud time remains"), action: 'add_time', actionLabel: t('利用時間を追加', 'Add time') }
    case 'account_blocked':
      return { message: t('アカウントの確認が必要です', 'Your account needs attention'), action: 'contact_support', actionLabel: t('サポートへ', 'Contact support') }
    case 'offline':
      return { message: t('ネットワークに接続できません', 'No network connection'), action: 'retry', actionLabel: t('再確認', 'Check again') }
    case 'provider_unreachable':
      return { message: t('クラウドに接続できません', 'The cloud service is unreachable'), action: 'retry', actionLabel: t('再確認', 'Check again') }
    case 'verification_failed':
      return { message: t('利用可否を確認できませんでした', "Cloud access could not be verified"), action: 'retry', actionLabel: t('再確認', 'Check again') }
  }
}

function degradedBlockedCopy(
  state: Extract<MeetingProcessingState, { kind: 'boost_degraded' }>,
  language: Language
): Pick<BlockedAvailability, 'message' | 'action' | 'actionLabel'> {
  const t = localized(language)
  const leave = { action: 'leave' as const, actionLabel: t('端末内処理へ戻す', 'Return to on-device') }
  const retry = { action: 'retry' as const, actionLabel: t('再接続', 'Reconnect') }
  switch (state.reason) {
    case 'quota_exhausted':
      return { message: t('利用枠がありません', 'No cloud allowance remains'), action: 'add_time', actionLabel: t('利用時間を追加', 'Add time') }
    case 'consent_required':
      return { message: t('現在の利用条件への同意が必要です', 'The current terms must be accepted'), action: 'retry', actionLabel: t('条件を確認', 'Review terms') }
    case 'account_blocked':
      return { message: t('アカウントの確認が必要です', 'Your account needs attention'), action: 'contact_support', actionLabel: t('サポートへ', 'Contact support') }
    case 'stt_forced_local':
      return { message: t('クラウド文字起こしをこの会議では停止しました', 'Cloud transcription is disabled for this meeting'), ...leave }
    case 'provider_unavailable':
      return { message: t('クラウド処理を利用できません', 'The cloud provider is unavailable'), ...(state.recovery === 'none' ? { action: 'contact_support', actionLabel: t('サポートへ', 'Contact support') } : leave) }
    case 'minutes_unavailable':
      return { message: t('クラウド議事録の利用可否を再確認しています', 'Rechecking cloud minutes availability'), ...leave }
    case 'connection_failed':
      return { message: t('接続を確認しています', 'Checking the connection'), ...(state.recovery === 'after_user_action' ? retry : leave) }
    case 'service_unavailable':
      // S66-1: distinct from connection_failed (a reachable relay that refused or broke the protocol).
      return { message: t('クラウドサービスを利用できず端末内処理で続けています', 'The cloud service is unavailable; continuing on-device'), ...(state.recovery === 'after_user_action' ? retry : leave) }
    case 'cost_ceiling':
      return { message: t('クラウド処理が上限に達したため端末内処理で続けています', 'Cloud processing hit its capacity limit; continuing on-device'), ...leave }
    case 'reserve_failed':
      return { message: t('クラウド利用枠を確保できないため端末内処理で続けています', 'Cloud allowance could not be reserved; continuing on-device'), ...leave }
  }
}

/**
 * S66-1: the one pure selector that turns the processing snapshot into "can Boost be used, and if not,
 * which closed reason, which sentence, which action". Header, settings, and status derive from this.
 */
export function boostAvailability(state: MeetingProcessingState, language: Language = 'ja'): BoostAvailability {
  const t = localized(language)
  if (state.kind === 'local') {
    if (state.entry.kind === 'checking') return { kind: 'checking' }
    const reason = entryBlocker(state.entry)
    if (reason === null) return { kind: 'available' }
    return { kind: 'blocked', blocker: { stage: 'entry', reason }, ...entryBlockedCopy(reason, language) }
  }
  if (state.kind === 'boost_admitting') return { kind: 'transitioning' }
  if (state.kind === 'boost_degraded') {
    return {
      kind: 'blocked', blocker: { stage: 'degraded', reason: state.reason },
      ...degradedBlockedCopy(state, language)
    }
  }
  if (state.kind === 'boost_leaving') {
    if (state.cleanup !== 'retry_required') return { kind: 'transitioning' }
    return {
      kind: 'blocked', blocker: { stage: 'leaving', reason: 'cleanup_unverified' },
      message: t("クラウドの停止確認が完了していません", "Cloud shutdown could not be verified"),
      action: 'leave', actionLabel: t('停止を再試行', 'Retry shutdown')
    }
  }
  return { kind: 'available' }
}

export function processingPresentation(
  state: MeetingProcessingState,
  language: Language = 'ja'
): ProcessingPresentation {
  const t = localized(language)
  const availability = boostAvailability(state, language)
  const boostReason = availability.kind === 'blocked' ? availability : null
  if (state.kind === 'local') {
    return {
      boostPressed: false, boostBusy: state.entry.kind === 'checking', tone: 'neutral',
      status: state.entry.kind === 'unavailable'
        ? state.meeting === 'active'
          ? t("クラウドの利用可否を確認できません・ローカルで継続中", "Cloud access could not be verified; continuing on-device")
          : t("クラウドは現在利用できません", "Cloud is currently unavailable")
        : state.meeting === 'active'
          ? t('ローカル処理', 'On-device processing')
          : t('開始すると端末内で処理します', 'Starts with on-device processing'),
      boostDetail: boostReason
        ? boostReason.message
        : state.entry.kind === 'checking'
          ? t('利用可否を確認中', "Checking Cloud availability")
          : t('この会議だけ高性能クラウドを利用', 'Use high-performance cloud processing for this meeting'),
      boostAction: boostReason ? boostReason.action : state.entry.kind === 'checking' ? 'none' : 'enter',
      boostReason,
      simultaneousVisible: false, simultaneousEnabled: false, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_admitting') {
    return {
      boostPressed: false, boostBusy: true, tone: 'neutral',
      status: state.stage === 'awaiting_confirmation'
        ? t("クラウドの確認待ち・ローカルのままです", "Waiting for Cloud confirmation; still on-device")
        : state.meeting === 'active'
          ? t("クラウドの利用可否を確認中・ローカルで継続中", "Checking Cloud access; continuing on-device")
          : t("クラウドの利用可否を確認しています", "Checking Cloud access"),
      boostDetail: t('確認が終わるまでクラウド処理は開始しません', 'Cloud processing will not start until checks finish'),
      boostAction: 'none', boostReason: null,
      simultaneousVisible: false, simultaneousEnabled: false, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_ready') {
    return {
      boostPressed: true, boostBusy: false, tone: 'active',
      status: t("クラウド準備済み・会議開始後にクラウド処理", "Cloud ready; cloud processing starts with the meeting"),
      boostDetail: t('まだ利用枠は使用していません', 'Allowance is not being used yet'),
      boostAction: 'leave', boostReason: null, simultaneousVisible: true, simultaneousEnabled: false,
      simultaneousReason: t('会議を開始すると利用できます', 'Available after the meeting starts')
    }
  }
  if (state.kind === 'boost_starting') {
    return {
      boostPressed: true, boostBusy: true, tone: 'active',
      status: t("クラウドを開始しています・クラウド処理はまだ開始していません", "Starting Cloud; cloud processing has not started yet"),
      boostDetail: t('接続完了までローカルで処理します', 'Processing remains on-device until connected'),
      boostAction: 'leave', boostReason: null, simultaneousVisible: true, simultaneousEnabled: false,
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
        : t("残り約{0}分", "About {0} min left", { 0: minutes }),
      boostAction: 'leave', boostReason: null,
      simultaneousVisible: true, simultaneousEnabled: true, simultaneousReason: null
    }
  }
  if (state.kind === 'boost_degraded') {
    const allCloudStopped = Object.values(state.lanes).every((lane) => lane !== 'cloud')
    const minutesLaneOnlyDegraded = state.reason === 'minutes_unavailable' &&
      coreAudioLanesRunning(state.lanes) && state.lanes.minutes !== 'cloud'
    const minutesOnDeviceFallback = minutesLaneOnlyDegraded && state.lanes.minutes === 'local'
    return {
      boostPressed: true, boostBusy: false, tone: 'warning',
      status: state.meeting === 'idle'
        ? state.recovery === 'automatic_bounded'
          ? t("クラウドの準備をやり直しています", "Retrying Cloud preparation")
          : t("クラウドは現在利用できません", "Cloud is currently unavailable")
        : minutesOnDeviceFallback
          ? t("クラウドに問題があります・議事録を端末内処理で継続中", "Cloud has an issue; minutes continue on-device")
          : minutesLaneOnlyDegraded
            ? t("クラウドに問題があります・議事録を現在利用できません", "Cloud has an issue; minutes are currently unavailable")
          : allCloudStopped
          ? t("クラウド一時停止・クラウド処理停止・ローカルで継続中", "Cloud paused; cloud processing stopped; continuing on-device")
          : t("クラウドに問題があります・一部を端末内処理で継続中", "Cloud has an issue; some processing continues on-device"),
      boostDetail: boostReason?.message ?? '',
      boostAction: boostReason?.action ?? 'leave',
      boostReason,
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
      ? t("クラウドの停止確認が完了していません", "Cloud shutdown could not be verified")
      : t("クラウドを停止中・クラウド処理を終了しています", "Stopping Cloud and ending cloud processing"),
    boostDetail: retryRequired
      ? t('もう一度押して停止を再試行してください', 'Press again to retry shutdown')
      : t('完了後にローカル処理へ戻ります', 'Returns to on-device processing after cleanup'),
    boostAction: retryRequired ? 'leave' : 'none',
    boostReason,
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
  // S66-3: the server emits degraded(recovered) when the reservation streak closes.
  if (reason === 'cost_ceiling' || reason === 'reserve_failed') return 'automatic_bounded'
  if (reason === 'quota_exhausted' || reason === 'consent_required') return 'after_user_action'
  if (reason === 'stt_forced_local') return 'next_meeting'
  return 'none'
}
