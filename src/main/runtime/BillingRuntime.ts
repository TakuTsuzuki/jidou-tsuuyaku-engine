import { boostCoreLanesReady } from '@shared/boostSttPolicy'
import { app, dialog, Notification } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { AppStatus, ProcessingMode, UserSettings } from '@shared/types'
import { uiText } from '@shared/uiLanguage'
import { createCommercialEdition, EDITION } from '@edition/main'
import {
  configureManagedCloudLlmProvider,
  getProcessingMode,
  setProcessingMode
} from '../pipeline/llm'
import { configureCloudSttAvailability, getCloudHealth } from '../cloudHealth'
import { config } from '../config'
import { configureOpenAiCredentials, getOpenAiApiKey, isOpenAiCredentialAccessBlocked } from '../credentials'
import {
  commercialProviderBootstrap,
  shouldAttachCommercialRelay
} from '../editionProviderBootstrap'
import type { CommercialRelayPort } from '../editionBridge'
import {
  coordinateMeetingModeSelection,
  SimultaneousIntentAuthority
} from '../meetingProcessingMode'
import {
  activateBoost,
  beginBoostAdmission,
  beginLeavingBoost,
  boostIntentIsCurrent,
  boostSelected,
  degradeBoost,
  leaveBoost,
  localProcessing,
  meetingScope,
  readyBoost,
  recoverBoost,
  startBoost,
  withSimultaneousRuntime,
  type AdmissionProof,
  type BoostDegradedReason,
  type BoostEntry,
  type CoreLaneSnapshot,
  type MeetingProcessingState
} from '@shared/processingState'
import {
  ProcessingStateOwner,
  type CloudEffectToken,
  type LeaveCleanupToken
} from '../processingStateOwner'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import {
  BillingNotificationDedupeStore,
  CreditExpiryNotificationDedupeStore,
  creditExpiryNotificationPresentation
} from '../billing/notificationStore'
import { boostDegradedReasonForRelay, type CloudCreditExpiryFact } from '../cloudRelayContract'
import { sendToWindow, withUsableWindow } from '../ipcSend'
import { loadSettings } from '../settings'
import {
  bumpMeetingModeIntentGeneration,
  cockpit,
  commercialEdition,
  commercialUiPreviewRun,
  currentUiLanguage,
  languageBootstrap,
  languageRuntime,
  languageUiParityRun,
  listen,
  meetingModeIntentGeneration,
  meetingRuntime,
  pendingProcessingMode,
  prepareFeatureStart,
  providerBootstrap,
  setCommercialEdition,
  setProviderBootstrap,
  speak
} from './compositionState'

/**
 * Phase 9 composition-root split (move-only): Billing runtime of the main process.
 *
 * Owns the commercialEdition wiring (creation, install, deep links, credential
 * hydration hand-off), the relay / provider bootstrap decision (S39/S52-7), the
 * cloudHealth / relay hook wiring (S32-2), LF-18〜20 boost admission
 * (`resolveBoostEntry` / `activateCommercialBoostForCurrentMeeting`), the whole
 * Boost / processing-mode state machine (`applyProcessingMode`, minutes recovery,
 * `stopCommercialCloudBundle`, `restoreDefaultProcessingMode`), billing
 * notifications with their dedupe stores, and purchase recovery. Function bodies
 * were moved verbatim from `src/main/index.ts`.
 *
 * Imports only `compositionState`; never `UiIpcRegistry` / `AudioRuntime`.
 */

/** Relay admitted for this process (S39). `null` = Personal/BYOK or unconfigured Commercial. */
export let relay: CommercialRelayPort | null = null
const setRelay = (value: CommercialRelayPort | null): void => {
  relay = value
}
/** Same value as `relay`, for functions that must capture it in closures. */
const relayNow = (): CommercialRelayPort | null => relay

let processingModeTransitionGeneration = 0
let processingStateOwner: ProcessingStateOwner | null = null
let processingModeTransition: Promise<void> = Promise.resolve()
let directBoostReadyTransition: {
  authority: MeetingProcessingState
  promise: Promise<boolean>
} | null = null
let commercialMinutesRecoveryTimer: ReturnType<typeof setTimeout> | null = null
let commercialMinutesRecoveryGeneration = 0
export const simultaneousIntent = new SimultaneousIntentAuthority()
let pendingCommercialDeepLink: string | null = null
let purchaseRecoveryFlight: Promise<void> | null = null
export let purchaseRecoveryStartedAt: number | null = null
let billingNotificationDedupe: BillingNotificationDedupeStore | null = null
let creditExpiryNotificationDedupe: CreditExpiryNotificationDedupeStore | null = null


export function recoverPurchaseSingleFlight(): Promise<void> {
  if (!commercialEdition) return Promise.resolve()
  if (purchaseRecoveryFlight) return purchaseRecoveryFlight
  // AP-94 (C-6): `recovery_pending`(=Boost 活性化を 15 秒拒む)は購入試行の復旧にだけ紐づける。
  // 汎用のアカウント再取得(window focus / 会議開始)まで含めると、飛行と重なった活性化が偽失敗する。
  purchaseRecoveryStartedAt = commercialEdition.hasPendingPurchase?.() === true ? Date.now() : null
  purchaseRecoveryFlight = commercialEdition.recoverPurchase().finally(() => {
    purchaseRecoveryFlight = null
    purchaseRecoveryStartedAt = null
  })
  return purchaseRecoveryFlight
}

export function showBillingNotification(kind: 'warning-10' | 'exhausted'): void {
  let cockpitFocused = false
  withUsableWindow(cockpit, (window) => {
    cockpitFocused = window.isFocused()
  })
  if (cockpitFocused || !Notification.isSupported()) return
  const meetingId = listen?.currentMeetingId()
  const cloudGeneration = languageBootstrap?.controller.currentCloudAttempt()?.activeEpoch ?? null
  if (!meetingId ||
    !billingNotificationDedupe?.claim({ meetingId, cloudGeneration, eventKind: kind })) return
  const language = currentUiLanguage()
  const notification = new Notification({
    title: kind === 'exhausted'
      ? uiText(language, '会議は続いています', 'Your meeting is continuing')
      : uiText(language, 'クラウド利用枠が少なくなっています', 'Cloud allowance is running low'),
    body: kind === 'exhausted'
      ? uiText(language, 'クラウド処理を停止し、利用可能なローカル処理で続行しています。', 'Cloud processing stopped. The meeting is continuing with available on-device processing.')
      : uiText(language, 'アプリで料金と利用状況をご確認ください。', 'Check plans and usage in the app.')
  })
  notification.on('click', () => {
    withUsableWindow(cockpit, (window) => {
      if (window.isMinimized()) window.restore()
      window.focus()
      sendToWindow(window, IPC.M2R.COMMERCIAL_RELAY_EVENT, {
        type: 'billing_notification_click',
        surface: kind === 'exhausted' ? 'open_recovery' : 'open_summary'
      })
    })
  })
  notification.show()
}

function showCreditExpiryNotifications(facts: readonly CloudCreditExpiryFact[]): void {
  for (const fact of facts) {
    const language = currentUiLanguage()
    const presentation = creditExpiryNotificationPresentation(fact, language)
    if (!presentation) continue
    if (!creditExpiryNotificationDedupe?.claim(fact)) continue
    listen?.announceMessage(presentation.message)
    sendToWindow(cockpit, IPC.M2R.COMMERCIAL_RELAY_EVENT, {
      type: 'credit_expiry_notice', expiresAt: fact.expiresAt, daysBefore: presentation.daysBefore,
      delivery: fact.delivery
    })
    if (Notification.isSupported()) {
      new Notification({ title: presentation.title, body: presentation.message }).show()
    }
  }
}

/**
 * S20-1/S20-3(v2): 実効モードと稼働中STTの世代交代を1本の直列barrierにする。
 * 後着操作を最終正とし、「表示はLocalだが旧cloud sessionが課金継続」を防ぐ。
 */
export async function applyProcessingMode(
  mode: ProcessingMode,
  options: { suppressSuccess?: boolean; deferAudioUntilProcessingCommit?: boolean } = {}
): Promise<void> {
  const generation = ++processingModeTransitionGeneration
  processingModeTransition = processingModeTransition
    .catch(() => undefined)
    .then(async () => {
      if (generation !== processingModeTransitionGeneration) return
      if (mode === 'cloud' && options.deferAudioUntilProcessingCommit === true) {
        listen.holdProviderEffectsUntilProcessingCommit()
      }
      setProcessingMode(mode)
      await listen.refreshProviders()
      if (generation !== processingModeTransitionGeneration) return
      await listen.restartSttForProviderChange({
        forceLocal: mode === 'local',
        deferAudioUntilProcessingCommit:
          mode === 'cloud' && options.deferAudioUntilProcessingCommit === true,
        successMessage: options.suppressSuccess
          ? undefined
          : mode === 'local'
            ? '端末内処理に切り替えました'
            : "クラウドに切り替えました"
      })
    })
  try {
    await processingModeTransition
  } catch (error) {
    console.warn('[processing] provider transition failed', error)
    listen.announceMessage('処理モードを切り替えられませんでした。会議は現在の処理で継続しています。')
    throw new Error('processing_mode_transition_failed')
  }
}

/**
 * S32-4: 実効モード = cloud設定 かつ クラウド活性(オンライン+APIキー)。
 * オフライン・キー無しの間はcloud設定でも実効localへ倒す(UIは「クラウドなし」を表示)。
 * ユーザーが明示的にlocalを選んだ場合はそのまま。
 */
export function effectiveProcessingMode(saved: ProcessingMode): ProcessingMode {
  const relay = commercialEdition?.relay
  if (saved === 'cloud' && relay?.configured()) return relay.available() ? 'cloud' : 'local'
  return saved === 'cloud' && !getCloudHealth().isActive() ? 'local' : saved
}

const relayReasonToBoostDegraded = boostDegradedReasonForRelay

export function processingSnapshot(): MeetingProcessingState {
  return processingStateOwner?.snapshot() ?? listen?.getStatus().processingState ?? localProcessing({ kind: 'checking' })
}

export function publishProcessingState(state: MeetingProcessingState): void {
  if (processingStateOwner) {
    processingStateOwner.dispatch({ type: 'replace', state })
    return
  }
  listen.setProcessingState(state)
}

function publishLeaveCleanupCompleted(
  token: LeaveCleanupToken | null,
  state: Extract<MeetingProcessingState, { kind: 'local' }>
): void {
  if (processingStateOwner && token) {
    processingStateOwner.dispatch({ type: 'leave_cleanup_completed', token, state })
    return
  }
  // A concurrent cleanup owner (notably authority loss) keeps terminal
  // publication. Callers may still perform their local effects but cannot
  // complete someone else's leaving transaction.
  if (!processingStateOwner || processingStateOwner.snapshot().kind !== 'boost_leaving') {
    publishProcessingState(state)
  }
}

export function publishBoostEntry(entry: BoostEntry): void {
  if (processingStateOwner) {
    processingStateOwner.dispatch({ type: 'entry_resolved', entry })
    return
  }
  listen.setBoostEntry(entry)
}

export function publishBoostDegraded(reason: BoostDegradedReason): void {
  if (processingStateOwner) {
    processingStateOwner.dispatch({ type: 'cloud_degraded', reason })
    return
  }
  listen.setBoostDegraded(reason)
}

function relayCoreLanesReady(lanes: CoreLaneSnapshot): boolean {
  const pair = relay?.currentCloudAttempt()?.pair
  return !!pair && boostCoreLanesReady(lanes, pair)
}

function allCoreLanesReady(lanes: CoreLaneSnapshot): boolean {
  return relayCoreLanesReady(lanes) && lanes.minutes === 'cloud'
}

export function cancelCommercialMinutesRecovery(): void {
  commercialMinutesRecoveryGeneration += 1
  if (commercialMinutesRecoveryTimer) clearTimeout(commercialMinutesRecoveryTimer)
  commercialMinutesRecoveryTimer = null
}

function scheduleCommercialMinutesRecovery(
  authority: Extract<MeetingProcessingState, { kind: 'boost_degraded' }>,
  relayEpoch: number,
  accountGeneration: number,
  attempt = 0
): void {
  cancelCommercialMinutesRecovery()
  const recoveryGeneration = commercialMinutesRecoveryGeneration
  const delays = [2_000, 5_000, 15_000] as const
  const delay = delays[Math.min(attempt, delays.length - 1)]
  commercialMinutesRecoveryTimer = setTimeout(() => {
    commercialMinutesRecoveryTimer = null
    void (async () => {
      const current = processingSnapshot()
      const relay = commercialEdition?.relay
      if (recoveryGeneration !== commercialMinutesRecoveryGeneration ||
        current.kind !== 'boost_degraded' || current.reason !== 'minutes_unavailable' ||
        current.scope.generation !== authority.scope.generation ||
        current.scope.meetingId !== authority.scope.meetingId || current.intentId !== authority.intentId ||
        commercialEdition?.authorityGeneration?.() !== accountGeneration ||
        relay?.currentCloudAttempt()?.activeEpoch !== relayEpoch) return

      commercialEdition?.managedLlm?.retryAvailability()
      const minutesCloud = await listen.refreshMinutesProvider().catch(() => false)
      const afterRefresh = processingSnapshot()
      if (recoveryGeneration !== commercialMinutesRecoveryGeneration ||
        afterRefresh.kind !== 'boost_degraded' || afterRefresh.reason !== 'minutes_unavailable' ||
        afterRefresh.scope.generation !== authority.scope.generation ||
        afterRefresh.intentId !== authority.intentId ||
        commercialEdition?.authorityGeneration?.() !== accountGeneration ||
        relay?.currentCloudAttempt()?.activeEpoch !== relayEpoch) return

      const lanes = listen.processingLaneSnapshot()
      if (minutesCloud && allCoreLanesReady(lanes)) {
        const starting = recoverBoost(afterRefresh, {
          revision: `minutes-ready-${relayEpoch}-${attempt}`,
          checkedAt: new Date().toISOString()
        })
        if (starting.kind === 'boost_starting') {
          publishProcessingState(activateBoost(starting, undefined, lanes))
        }
        return
      }
      const boundedDone = attempt >= delays.length - 1
      const degraded = degradeBoost(afterRefresh, 'minutes_unavailable', {
        lanes,
        recovery: boundedDone ? 'after_user_action' : 'automatic_bounded'
      })
      publishProcessingState(degraded)
      if (!boundedDone && degraded.kind === 'boost_degraded') {
        scheduleCommercialMinutesRecovery(degraded, relayEpoch, accountGeneration, attempt + 1)
      }
    })()
  }, delay)
  commercialMinutesRecoveryTimer.unref?.()
}

async function degradeCommercialMinutes(
  reason: 'minutes_unavailable' | 'provider_unavailable' = 'minutes_unavailable'
): Promise<void> {
  const before = processingSnapshot()
  if (before.kind !== 'boost_active' &&
    !(before.kind === 'boost_degraded' && before.reason === reason)) return
  await listen.refreshMinutesProvider().catch(() => false)
  const current = processingSnapshot()
  if ((current.kind !== 'boost_active' &&
    !(current.kind === 'boost_degraded' && current.reason === reason)) ||
    current.scope.generation !== before.scope.generation || current.intentId !== before.intentId) return
  const lanes = listen.processingLaneSnapshot()
  const degraded = degradeBoost(current, reason, {
    lanes,
    recovery: reason === 'minutes_unavailable' ? 'automatic_bounded' : 'none'
  })
  publishProcessingState(degraded)
  if (reason !== 'minutes_unavailable') return
  const relayEpoch = commercialEdition?.relay?.currentCloudAttempt()?.activeEpoch
  const accountGeneration = commercialEdition?.authorityGeneration?.()
  if (degraded.kind === 'boost_degraded' && relayEpoch !== undefined && accountGeneration !== undefined) {
    scheduleCommercialMinutesRecovery(degraded, relayEpoch, accountGeneration)
  }
}

async function stopCommercialCloudBundle(
  reason: 'quota_exhausted' | 'account_blocked'
): Promise<void> {
  cancelCommercialMinutesRecovery()
  const before = processingSnapshot()
  if (before.kind !== 'boost_active' && before.kind !== 'boost_degraded') return
  const relay = commercialEdition?.relay

  // Revoke relay PCM/flush and user-requested outbound audio before awaiting
  // provider replacement. A minutes 402/403 is a bundle-wide authority fact,
  // not an isolated model outage.
  simultaneousIntent.requestOff()
  relay?.stopForExternalFailure(reason === 'quota_exhausted' ? 'quota_exhausted' : 'forbidden')
  const stopSimultaneous = speak.phaseNow() === 'live'
    ? speak.stopLive().catch(() => undefined)
    : Promise.resolve(speak.phaseNow() === 'idle' ? undefined : speak.cancel())
  await Promise.all([
    stopSimultaneous,
    // A quota stop keeps the selected attempt identity so the established
    // slow retry / credited wake path can obtain fresh server proof. Policy
    // revocation is terminal and therefore performs strict attempt cleanup.
    reason === 'account_blocked'
      ? languageRuntime?.deactivateCloudForLocal() ?? Promise.resolve()
      : Promise.resolve()
  ])
  await applyProcessingMode('local', { suppressSuccess: true }).catch(() => undefined)

  const current = processingSnapshot()
  if ((current.kind !== 'boost_active' && current.kind !== 'boost_degraded') ||
    current.scope.generation !== before.scope.generation || current.intentId !== before.intentId) return
  publishProcessingState(degradeBoost(current, reason, {
    lanes: listen.processingLaneSnapshot(),
    recovery: reason === 'quota_exhausted' ? 'after_user_action' : 'none'
  }))
  publishSimultaneousRuntime('recovery_required')
  if (reason === 'quota_exhausted') showBillingNotification('exhausted')
}

function handleManagedLlmFailure(
  reason: 'minutes_unavailable' | 'quota_exhausted' | 'account_blocked' | 'provider_unavailable'
): void {
  if (reason === 'quota_exhausted' || reason === 'account_blocked') {
    void stopCommercialCloudBundle(reason)
    return
  }
  void degradeCommercialMinutes(reason)
}

export function publishSimultaneousRuntime(
  simultaneous: 'starting' | 'on' | 'stopping' | 'off' | 'recovery_required'
): void {
  const current = processingSnapshot()
  const next = withSimultaneousRuntime(current, simultaneous)
  if (next !== current) publishProcessingState(next)
}

export function meetingScopeNow(generation = meetingModeIntentGeneration): ReturnType<typeof meetingScope> {
  return meetingScope(generation, listen.currentMeetingId())
}

export function cloudEffectsCommitted(): boolean {
  const state = processingSnapshot()
  return state.kind === 'boost_active' ||
    (state.kind === 'boost_degraded' && Object.values(state.lanes).some((lane) => lane === 'cloud'))
}

export function boostCloudActive(): boolean {
  const state = processingSnapshot()
  return state.kind === 'boost_active' ||
    (state.kind === 'boost_degraded' && relayCoreLanesReady(state.lanes))
}

function boostIntentCanStart(generation: number, intentId: string): boolean {
  const state = processingSnapshot()
  return state.kind !== 'boost_active' && boostIntentIsCurrent(state, generation, intentId)
}

export function boostIntentStillOwnsResult(generation: number, intentId: string): boolean {
  return boostIntentIsCurrent(processingSnapshot(), generation, intentId)
}

/** 逐次通訳がidleへ戻るのを有界で待つ。期限切れはfalse(=クラウド開始失敗)。 */
async function waitForSpeakIdle(timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([speak.waitUntilIdle().then(() => true), expired])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Personal/BYOK transport readiness is not cloud-effect authority. Hold both
 * STT journals until the exact processing revision is committed as active,
 * mirroring the relay cloudEffectEpoch gate.
 */
export function activateDirectBoostForCurrentMeeting(
  generation: number,
  intentId: string
): Promise<boolean> {
  const authority = processingSnapshot()
  if (!boostIntentCanStart(generation, intentId)) return Promise.resolve(false)
  if (directBoostReadyTransition?.authority === authority) {
    return directBoostReadyTransition.promise
  }
  // S66-4: この関数はrejectしない。呼び出し側はboost_startingを公開済みで、
  // 例外を投げ返すと「起動中のまま操作不能」で残る(AP-90)。失敗はfalseで返し、
  // 呼び出し側のterminal復帰経路に必ず通す。
  const promise = (async (): Promise<boolean> => {
    // 逐次通訳の完了待ちは有界。待ち続けるとboost_startingが終端しない。
    if (speak.phaseNow() !== 'idle' &&
      !await waitForSpeakIdle(config.boost.speakIdleWaitMs)) return false
    if (processingSnapshot() !== authority || !boostIntentCanStart(generation, intentId)) return false
    try {
      await applyProcessingMode('cloud', {
        deferAudioUntilProcessingCommit: true
      })
    } catch {
      return false
    }
    if (processingSnapshot() !== authority || !boostIntentCanStart(generation, intentId) ||
      !listen.cloudCoreReady()) return false
    const starting = authority.kind === 'boost_degraded'
      ? recoverBoost(authority, {
          revision: `direct-ready-${generation}`,
          checkedAt: new Date().toISOString()
        })
      : authority
    if (starting.kind !== 'boost_starting') return false
    publishProcessingState(activateBoost(starting, undefined, listen.processingLaneSnapshot()))
    const committed = processingSnapshot()
    const accepted = committed.kind === 'boost_active' &&
      committed.scope.generation === generation && committed.intentId === intentId
    if (accepted) listen.releaseProviderEffectsAfterProcessingCommit()
    return accepted
  })().catch(() => false)
  directBoostReadyTransition = { authority, promise }
  void promise.finally(() => {
    if (directBoostReadyTransition?.promise === promise) directBoostReadyTransition = null
  })
  return promise
}

function desiredProcessingMode(_savedDefault: ProcessingMode): ProcessingMode {
  return cloudEffectsCommitted() ? effectiveProcessingMode('cloud') : 'local'
}

export async function applyProcessingModeAtBoundary(
  mode: ProcessingMode,
  options: { suppressSuccess?: boolean; deferAudioUntilProcessingCommit?: boolean } = {}
): Promise<void> {
  // Explicit Local closes the cloud attempt/provider before publishing the
  // effective local STT generation. When queued for a consecutive utterance,
  // this entire operation runs only after that utterance reaches idle.
  if (mode === 'local') await languageRuntime?.deactivateCloudForLocal()
  if (mode === getProcessingMode()) return
  await applyProcessingMode(mode, options)
}

export async function applyOrQueueProcessingMode(
  mode: ProcessingMode,
  options: { suppressSuccess?: boolean; meetingIntentGeneration?: number } = {}
): Promise<void> {
  const intentGeneration = options.meetingIntentGeneration ?? meetingModeIntentGeneration
  if (process.env.JIDO_PROCESSING_MODE || (mode !== 'local' && mode === getProcessingMode())) return
  if (speak.phaseNow() === 'idle') {
    pendingProcessingMode.clear()
    await applyProcessingModeAtBoundary(mode, options)
  } else {
    pendingProcessingMode.queue({
      mode,
      meetingIntentGeneration: intentGeneration,
      suppressSuccess: options.suppressSuccess
    })
  }
}

export async function restoreDefaultProcessingMode(
  cause: 'meeting_ended' | 'authority_lost' = 'meeting_ended',
  entry: BoostEntry = { kind: 'checking' }
): Promise<void> {
  cancelCommercialMinutesRecovery()
  const previous = processingSnapshot()
  let leaveToken: LeaveCleanupToken | null = null
  // AP-94: 前回停止のcleanup失敗(retry_required)が残っていれば、同じcauseで再試行のleavingを作る
  const retryingLeave = previous.kind === 'boost_leaving' && previous.cleanup === 'retry_required'
  if (boostSelected(previous) && (previous.kind !== 'boost_leaving' || retryingLeave)) {
    const leaveCause = previous.kind === 'boost_leaving' ? previous.cause : cause
    const leaving = beginLeavingBoost(previous, leaveCause, [
      'audio_route', 'simultaneous', 'cloud_session', 'retry',
      ...(leaveCause === 'authority_lost' ? ['account' as const] : [])
    ])
    publishProcessingState(leaving)
    if (processingSnapshot() === leaving) {
      leaveToken = processingStateOwner?.captureLeaveCleanup() ?? null
    }
  }
  bumpMeetingModeIntentGeneration()
  simultaneousIntent.requestOff()
  try {
    await applyOrQueueProcessingMode('local')
  } catch (error) {
    if (leaveToken) {
      processingStateOwner?.dispatch({ type: 'leave_cleanup_failed', token: leaveToken })
    }
    throw error
  }
  publishLeaveCleanupCompleted(leaveToken, localProcessing(
    entry, meetingScopeNow(), 'idle'
  ))
  // S66-4(AP-93): `checking`は必ず終端させる。停止後の入場判定を誰も引き直さないと、
  // 待機画面のクラウドボタンはbusy(disabled)のまま残り、次の会議でBoostを選べない。
  // 明示Local(setMeetingProcessingMode('local'))と同じく、公開直後に非同期で再判定する。
  if (entry.kind === 'checking') void refreshBoostEntry()
}

export function applyPendingProcessingMode(): void {
  if (!speak || speak.phaseNow() !== 'idle') return
  const pending = pendingProcessingMode.takeIfCurrent(meetingModeIntentGeneration)
  if (!pending) return
  void applyProcessingModeAtBoundary(pending.mode, {
    suppressSuccess: pending.suppressSuccess
  })
}

/**
 * macOS delivers custom protocol invocations through open-url. Register before ready so the
 * callback is not lost while Electron is starting; the Commercial edition validates it later.
 */
export function registerCommercialDeepLinks(): void {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (commercialEdition) void commercialEdition.handleDeepLink(url)
    else pendingCommercialDeepLink = url
  })
}

/** Deliver a deep link that arrived before the edition existed (after the first window). */
export function flushPendingDeepLink(): void {
  if (pendingCommercialDeepLink) {
    void commercialEdition?.handleDeepLink(pendingCommercialDeepLink)
    pendingCommercialDeepLink = null
  }
}

/** Billing / credit-expiry notification dedupe stores (userData-backed). */
export function bootNotificationDedupe(): void {
  billingNotificationDedupe = new BillingNotificationDedupeStore(
    join(app.getPath('userData'), 'billing-notification-dedupe.json')
  )
  creditExpiryNotificationDedupe = new CreditExpiryNotificationDedupeStore(
    join(app.getPath('userData'), 'credit-expiry-notification-dedupe.json')
  )
}

/**
 * commercialEdition creation + install, the relay/provider bootstrap decision
 * (S39, S52-7), and the initial effective processing mode (S20-1).
 */
export function bootCommercialEdition(settings: UserSettings): void {
  const edition = createCommercialEdition({
    uiPreviewFixture: commercialUiPreviewRun,
    currentLanguageCloudAttempt: () => {
      const attempt = languageBootstrap?.controller.currentCloudAttempt() ?? null
      return attempt?.path === 'relay' ? attempt as RelayCloudAttemptEpoch : null
    },
    stopActiveMeeting: async () => {
      const processing = processingSnapshot()
      if (processingStateOwner) {
        // This typed takeover invalidates any user/meeting cleanup lease. Only
        // the post-tombstone account_invalidated event may complete this leave.
        processingStateOwner.dispatch({ type: 'authority_loss_started' })
      } else if (boostSelected(processing) && processing.kind !== 'boost_leaving') {
        publishProcessingState(beginLeavingBoost(processing, 'authority_lost', [
          'audio_route', 'simultaneous', 'cloud_session', 'retry', 'account'
        ]))
      }
      simultaneousIntent.requestOff()
      const result = await meetingRuntime.stop('logout')
      if (result) {
        return result.artifact
      } else if (!listen?.getStatus().listening && !meetingRuntime.hasPendingCleanup()) {
        // AP-94: 会議が無いlogoutは「止めるものが無い=完了」。旧実装は古いlastMeetingOutcomeや
        // missing-meeting-finalizationを返し、会議を一度も完了していないprocessのlogout・
        // authority lossが必ず失敗してadmission sealed(revoking)が恒久化した。
        await speak?.stopForMeetingEnd().catch(() => undefined)
        return { kind: 'complete' as const, issues: [] }
      } else {
        const [, status] = await Promise.all([speak?.stopForMeetingEnd(), listen?.stop()])
        return status?.lastMeetingOutcome ?? {
          kind: 'failed' as const,
          issues: [{ stage: 'translation' as const, kind: 'error' as const, reason: 'missing-meeting-finalization' }]
        }
      }
    },
    onAccountCleanupFailed: () => {
      const token = processingStateOwner?.captureLeaveCleanup() ?? null
      if (token) processingStateOwner?.dispatch({ type: 'leave_cleanup_failed', token })
    },
    captureManagedLlmEffect: () => {
      const relay = commercialEdition?.relay
      const relayEpoch = relay?.currentCloudAttempt()?.activeEpoch
      const state = processingSnapshot()
      if (relayEpoch === undefined || state.lanes.minutes !== 'cloud') return null
      const token = processingStateOwner?.captureCloudEffect(relayEpoch) ?? null
      if (!token) return null
      return {
        isCurrent: () => processingSnapshot().lanes.minutes === 'cloud' &&
          processingStateOwner?.authorizesCloudEffect(
            token,
            relay?.currentCloudAttempt()?.activeEpoch ?? null
          ) === true,
        idempotencyScope: () => ({
          accountEpoch: token.accountEpoch,
          meetingGeneration: token.meetingGeneration,
          meetingId: token.meetingId,
          intentId: token.intentId,
          relayEpoch: token.relayEpoch
        })
      }
    },
    onManagedLlmUnavailable: handleManagedLlmFailure,
    onCreditExpiryFacts: showCreditExpiryNotifications
  })
  setCommercialEdition(edition)
  edition.install()
  const relayCandidate = edition.relay
  const relay = relayCandidate && shouldAttachCommercialRelay(
    relayCandidate.configured(),
    commercialUiPreviewRun
  ) ? relayCandidate : null
  setRelay(relay)
  const providerBootstrap = commercialProviderBootstrap(
    EDITION,
    relay ? () => relay.available() : null
  )
  setProviderBootstrap(providerBootstrap)
  // S52-7: commercial配布物が実行時構成(authority)なしで起動したら明示エラーにする。
  // 無言でBYOK(personal)の顔に縮退すると、支払済み顧客に「APIキー未設定」という
  // 意味不明の表示で全クラウド機能が沈黙する(リリース監査所見)。会議機能自体は
  // ローカルで続行できるためダイアログ表示のみで起動は止めない
  if (app.isPackaged && edition.relay && !relay) {
    dialog.showErrorBox(
      uiText(currentUiLanguage(), 'クラウド接続の設定が見つかりません', 'Cloud connection settings are missing'),
      uiText(currentUiLanguage(), 'この配布パッケージは不完全です。端末内処理で起動します。販売元へお問い合わせください。', 'This installation is incomplete. The app will use on-device processing. Contact your distributor.')
    )
  }
  // S39: provider keyとクラウド活性の構成差は単一境界へ配線する。relay構成では
  // 旧Personal設定/envが残っていても直結keyは常にnull、relay断はlocalへ縮退する。
  configureOpenAiCredentials({ relayConfigured: providerBootstrap.directProviderForbidden })
  configureCloudSttAvailability(providerBootstrap.cloudAvailabilitySource)
  configureManagedCloudLlmProvider(edition.managedLlm)
  // S20-1: JIDO_PROCESSING_MODEは検証用の逃がし弁(E2E localプロファイル等)。保存設定より優先
  const envMode = process.env.JIDO_PROCESSING_MODE
  setProcessingMode(
    envMode === 'local' || envMode === 'cloud'
      ? envMode
      : desiredProcessingMode(settings.processingMode)
  )
}

/** Processing-state authority over the just-created ListenPipeline (S61). */
export function bootProcessingStateOwner(): void {
  processingStateOwner = new ProcessingStateOwner(
    listen.getStatus().processingState,
    (state) => listen.setProcessingState(state),
    () => commercialEdition?.authorityGeneration?.() ?? 0
  )
}

export let cloudReadyTransition: Promise<boolean> = Promise.resolve(false)

export const resolveBoostEntry = async (
  options: { retryCredential?: boolean } = {}
): Promise<BoostEntry> => {
  if (relay) {
    return commercialEdition?.resolveBoostEntry?.() ?? {
      kind: 'unavailable', reason: 'verification_failed', retry: 'manual'
    }
  }
  // S66-5(AP-91): 保存済みキーを読み出せずに止まっている時、利用者の明示操作でだけ
  // キーチェーンを引き直す(自動経路で許可ダイアログを繰り返し出さない)。
  if (options.retryCredential && isOpenAiCredentialAccessBlocked()) {
    await commercialEdition?.hydrateCredential({ retry: true }).catch(() => undefined)
    // AP-94: 起動時probeはキー不在で `service` 失敗(online=false)として残っている。ここで
    // 未判定へ戻さないと、読めた直後の resolveEntry は再probeせず service_unavailable を返す
    // (起動hydration成功後の bootWindows と同じ形)。
    if (getOpenAiApiKey() !== null) getCloudHealth().refresh()
  }
  // S66-4: 未判定のままcheckingを返さない。返すとUIはbusy(操作不能)で止まる。
  return getCloudHealth().resolveEntry()
}

export const refreshBoostEntry = async (): Promise<BoostEntry> => {
  const entry = await resolveBoostEntry()
  publishBoostEntry(entry)
  return entry
}

export const activateCommercialBoostForCurrentMeeting = async (
  stillAuthorized: () => boolean = () => true
): Promise<boolean> => {
  if (!relay || !listen.currentMeetingId()) return true
  return prepareFeatureStart('listen', 'cloud', stillAuthorized)
}

// S32-2: クラウド活性(オンライン+APIキー)の監視。起動時は常にクラウド前提で、
// 最初のプローブ失敗から「クラウドなし」表示+whisper縮退+実効local化(idle境界)へ倒す
const onCloudAvailability = (active: boolean): void => {
  if (!relay) {
    const entry = getCloudHealth().boostEntry()
    publishBoostEntry(entry)
    // AP-94: refresh() 直後の `checking` は「再評価の開始」であり障害事実ではない。これを
    // connection_failed 縮退や実効Local化の入力にすると、設定保存のたびに進行中のBoost会議が
    // 縮退→Local STT再起動→数秒後にcloud再起動を繰り返す。判定はprobe完了の通知で行う。
    if (!active && entry.kind === 'checking') return
  }
  if (!active) publishBoostDegraded('connection_failed')
  // S20-1: 実効モードの反映はSpeak idle境界のみ。JIDO_PROCESSING_MODE(検証用の
  // 逃がし弁)使用時はクラウド活性でモードを動かさない(E2Eの決定性を守る)
  if (process.env.JIDO_PROCESSING_MODE) return
  const desired = desiredProcessingMode(loadSettings({
    deferOpenAiCredential: true
  }).processingMode)
  // Commercial relayのready側はonCloudAttemptReadyが、controllerのepoch確定と
  // provider世代交代を同じPromiseで所有する。availability通知と二重で走らせない。
  if (relay && active) return
  if (!relay && active) {
    const current = processingSnapshot()
    // AP-94: 待機中(idle)に縮退した boost_ready は、活性回復でも会議開始でも再入場しなかった。
    // fresh entry で boost_ready へ戻す(非readyなら理由付きLocalへ)。
    if (current.kind === 'boost_degraded' && current.meeting === 'idle' && current.recovery !== 'none') {
      void resolveBoostEntry().then((entry) => {
        if (processingSnapshot() !== current) return
        publishProcessingState(entry.kind === 'ready'
          ? recoverBoost(current, { revision: entry.proofRevision, checkedAt: entry.checkedAt })
          : leaveBoost(current, entry))
      }).catch(() => undefined)
      return
    }
    if ((current.kind === 'boost_starting' ||
      (current.kind === 'boost_degraded' && current.recovery !== 'none')) &&
      current.scope.meetingId !== null) {
      void activateDirectBoostForCurrentMeeting(
        current.scope.generation,
        current.intentId
      ).then(async (ready) => {
        if (!ready && processingSnapshot() === current) {
          await applyProcessingMode('local', { suppressSuccess: true }).catch(() => undefined)
        }
      })
      return
    }
    // Provider readiness is a fact, never cloud-effect authority. Local,
    // idle-ready, non-recoverable degraded, and leaving states stay local;
    // only the gated activation branch above may cross into direct cloud.
    return
  }
  if (desired === getProcessingMode()) return
  if (speak.phaseNow() === 'idle') {
    pendingProcessingMode.clear()
    void applyProcessingMode(desired)
  } else {
    pendingProcessingMode.queue({
      mode: desired,
      meetingIntentGeneration: meetingModeIntentGeneration
    })
  }
}

/**
 * S32-2 cloud authority: billing event sink, relay hooks (Commercial) or the
 * Personal cloud-health monitor. Runs after listen/speak/languageRuntime exist.
 */
export function bootCloudAuthority(): void {
  const relay = relayNow()
  commercialEdition?.setBillingEventSink((event) => {
    if (event.type === 'account_invalidated') {
      bumpMeetingModeIntentGeneration()
      simultaneousIntent.requestOff()
      pendingProcessingMode.clear()
      const processing = processingSnapshot()
      const leaveToken = processing.kind === 'boost_leaving' &&
        processing.cause === 'authority_lost'
        ? processingStateOwner?.captureLeaveCleanup() ?? null
        : null
      publishLeaveCleanupCompleted(leaveToken, localProcessing(
        { kind: 'action_required', action: 'login' },
        meetingScopeNow(),
        listen.getStatus().listening ? 'active' : 'idle'
      ))
    }
    sendToWindow(cockpit, IPC.M2R.COMMERCIAL_RELAY_EVENT, event)
  })
  if (relay) {
    let relayWasUnavailable = false
    relay.setHooks({
      onMessage: (message) => listen.announceMessage(message),
      onUiEvent: (event) => {
        sendToWindow(cockpit, IPC.M2R.COMMERCIAL_RELAY_EVENT, event)
        if (event.type === 'quota_exhausted') showBillingNotification('exhausted')
        if (event.type === 'quota_warning' && event.level === 10) showBillingNotification('warning-10')
      },
      onAvailability: (state) => {
        relayWasUnavailable ||= !state.available && state.reason !== null
        onCloudAvailability(state.available)
        if (state.available && relayWasUnavailable) relayWasUnavailable = false
      },
      onCloudLaneStopped: (reason, retry = 'none') => {
        cancelCommercialMinutesRecovery()
        const degradedReason = relayReasonToBoostDegraded(reason)
        const current = processingSnapshot()
        if (retry === 'none' && boostSelected(current) &&
          current.kind !== 'boost_leaving' && current.kind !== 'boost_admitting') {
          // AP-94 (C-3): relay 側に再試行 timer が無い停止(session_ended:stop / owner 拒否 / protocol_error /
          // local backpressure)を「自動回復中」と投影しない。利用者操作(再接続)で再入場する縮退として公開する。
          publishProcessingState(degradeBoost(current, degradedReason, {
            lanes: listen.processingLaneSnapshot(), recovery: 'after_user_action'
          }))
        } else {
          publishBoostDegraded(degradedReason)
        }
        if (speak.phaseNow() === 'live') {
          // S52-5(v2): Boost本体の復帰と、相手への音声送出再開は分ける。
          // reasonにかかわらず同時通訳は明示ONまで停止を保つ。
          void speak.stopLive()
            .then(() => publishSimultaneousRuntime('recovery_required'))
            .catch(() => {
              publishSimultaneousRuntime('recovery_required')
              listen.announceMessage('同時通訳を停止しましたが、音声入力の復元を確認できません。音声セットアップを確認してください。')
            })
        } else {
          if (speak.phaseNow() !== 'idle') speak.cancel()
          publishSimultaneousRuntime('recovery_required')
        }
      },
      onCloudAttemptReady: (activeEpoch) => {
        const token = processingStateOwner?.captureCloudEffect(activeEpoch) ?? null
        cloudReadyTransition = (async (): Promise<boolean> => {
          if (!token || !processingStateOwner?.authorizesCloudEffect(
            token,
            relay.currentCloudAttempt()?.activeEpoch ?? null
          )) return false
          if (languageRuntime && !languageRuntime.cloudReady(activeEpoch)) return false
          // A previous meeting or relay epoch must not lend its model proof to
          // this admission. The recheck is non-billable and provider-effect 0.
          commercialEdition?.managedLlm?.retryAvailability()
          await applyProcessingMode('cloud')
          if (!processingStateOwner.authorizesCloudEffect(
            token,
            relay.currentCloudAttempt()?.activeEpoch ?? null
          )) {
            await abandonRelayReadyTransition(token)
            return false
          }
          const current = processingSnapshot()
          const starting = current.kind === 'boost_degraded'
            ? recoverBoost(current, {
                revision: `relay-ready-${activeEpoch}`,
                checkedAt: new Date().toISOString()
              })
            : current
          const lanes = listen.processingLaneSnapshot()
          if (!relayCoreLanesReady(lanes)) {
            await abandonRelayReadyTransition(token)
            return false
          }
          if (starting.kind === 'boost_starting') {
            if (allCoreLanesReady(lanes)) {
              cancelCommercialMinutesRecovery()
              publishProcessingState(activateBoost(starting, undefined, lanes))
            } else {
              const degraded = degradeBoost(starting, 'minutes_unavailable', {
                lanes,
                recovery: 'automatic_bounded'
              })
              publishProcessingState(degraded)
              const accountGeneration = commercialEdition?.authorityGeneration?.()
              if (degraded.kind === 'boost_degraded' && accountGeneration !== undefined) {
                scheduleCommercialMinutesRecovery(degraded, activeEpoch, accountGeneration)
              }
            }
          }
          const accepted = processingSnapshot()
          const committed = (accepted.kind === 'boost_active' ||
            (accepted.kind === 'boost_degraded' && relayCoreLanesReady(accepted.lanes))) &&
            accepted.scope.generation === token.meetingGeneration &&
            accepted.scope.meetingId === token.meetingId &&
            accepted.intentId === token.intentId
          if (!committed) {
            await abandonRelayReadyTransition(token)
          }
          return committed
        })()
        return cloudReadyTransition
      },
      onCloudAttemptFailed: (activeEpoch, reason, retryable) => {
        languageRuntime?.cloudFailed(
          activeEpoch,
          reason === 'forbidden' ? 'forbidden' : reason,
          retryable
        )
        const state = processingSnapshot()
        if (state.kind === 'boost_active' || state.kind === 'boost_ready') {
          publishBoostDegraded(relayReasonToBoostDegraded(reason))
        }
      },
      onLanguageSwitchCloudGap: (gap) => {
        listen.logMeetingMeta({ event: 'language_switch_cloud_gap', ...gap })
        listen.announceMessage('言語切り替え中にクラウドへ送れなかった音声区間がありました。文字起こしと議事録は継続しています。')
      }
    })
  } else if (providerBootstrap.usePersonalCloudMonitor && !languageUiParityRun) {
    const cloudHealth = getCloudHealth()
    cloudHealth.onChange(onCloudAvailability)
    cloudHealth.start()
  } else if (!languageUiParityRun) {
    // A Commercial build without an admitted relay must not resurrect Personal
    // BYOK/cloud-health state. Keep every cloud lane visibly and operationally off.
    onCloudAvailability(false)
  }
}

/**
 * AP-94 (C-2): relay ready を受理できなかったときの終端。旧実装の `applyProcessingModeAtBoundary('local')`
 * は attempt を strict revoke し、recovery 経路(利用枠回復・再接続)では誰も終端状態を公開しなかった。
 * attempt は残して relay 側の再試行/再入場に任せ、provider は Local へ、処理状態は理由+「再接続」で公開する。
 */
async function abandonRelayReadyTransition(token: CloudEffectToken): Promise<void> {
  await applyProcessingMode('local', { suppressSuccess: true }).catch(() => undefined)
  if (!boostIntentStillOwnsResult(token.meetingGeneration, token.intentId)) return
  const current = processingSnapshot()
  if (current.kind !== 'boost_starting' && current.kind !== 'boost_active' && current.kind !== 'boost_degraded') return
  publishProcessingState(degradeBoost(current, 'connection_failed', {
    lanes: listen.processingLaneSnapshot(), recovery: 'after_user_action'
  }))
}

/**
 * S66-4: 自分が公開したbusy状態(boost_admitting/boost_starting)がまだ残っているか。
 * 残っているのに誰も終端させないと、クラウドボタンは無効(待機カーソル)のままになり、
 * 利用者に復帰操作が一つも残らない(AP-90)。
 */
function ownsBoostTransaction(intentId: string): boolean {
  const state = processingSnapshot()
  return (state.kind === 'boost_admitting' || state.kind === 'boost_starting') &&
    state.intentId === intentId
}

/**
 * S66-4: 中断・例外・世代交代でBoost投入を諦めるときの唯一の出口。
 * 自分のbusy状態が残っている場合だけ、理由と再試行を持つterminalなLocalを公開する。
 */
async function releaseAbandonedBoostTransaction(
  intentId: string,
  meeting: 'idle' | 'active'
): Promise<void> {
  const state = processingSnapshot()
  if (!ownsBoostTransaction(intentId)) return
  if (state.kind === 'boost_starting') {
    // 起動途中のproviderをcloudのまま残さない(表示だけLocalに戻さない)
    bumpMeetingModeIntentGeneration()
    await applyProcessingMode('local', { suppressSuccess: true }).catch(() => undefined)
  }
  publishProcessingState(localProcessing(
    { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' },
    meetingScopeNow(), meeting
  ))
}

/** IPC BOOST_ENTRY_CHECK body. */
export async function checkBoostEntry(): Promise<AppStatus> {
  const current = processingSnapshot()
  if (current.kind !== 'local') return listen.getStatus()
  const intentId = `boost-check-${meetingModeIntentGeneration}-${Date.now()}`
  publishProcessingState(beginBoostAdmission(current, 'checking', intentId))
  const entry = await resolveBoostEntry({ retryCredential: true }).catch((): BoostEntry => ({
    kind: 'unavailable', reason: 'verification_failed', retry: 'manual'
  }))
  // 世代が進んでいても、自分のadmittingが残っているなら必ず終端させてから返す。
  if (!ownsBoostTransaction(intentId)) return listen.getStatus()
  publishProcessingState(localProcessing(entry, current.scope, current.meeting))
  return listen.getStatus()
}

/** IPC MEETING_PROCESSING_MODE_SET body. */
export async function setMeetingProcessingMode(value: unknown): Promise<AppStatus> {
  if (value !== 'local' && value !== 'cloud') throw new Error('ipc_payload_invalid')
  if (value === 'local') {
    cancelCommercialMinutesRecovery()
    const previous = processingSnapshot()
    if (previous.kind === 'local') return listen.getStatus()
    if (previous.kind === 'boost_leaving' && previous.cause === 'authority_lost' &&
      previous.cleanup === 'retry_required' && commercialEdition?.retryAccountCleanup) {
      // AP-94 (C-9): 認可失効の後始末失敗は account 側の logout を再実行する。
      // 完了は account_invalidated event が leave_cleanup_completed として公開する(owner の takeover 規則)。
      await commercialEdition.retryAccountCleanup()
      return listen.getStatus()
    }
    const intentGeneration = bumpMeetingModeIntentGeneration()
    let leaveToken: LeaveCleanupToken | null = null
    simultaneousIntent.requestOff()
    pendingProcessingMode.clear()
    if (boostSelected(previous)) {
      // AP-94: cleanup失敗後(boost_leaving{retry_required})の再押下は「停止を再試行」。ownerは
      // 同一causeのleavingだけを再試行として受理するため、causeを引き継ぐ(userで上書きすると
      // 黙って捨てられ、UIから二度と抜けられない)。
      const leaveCause = previous.kind === 'boost_leaving' ? previous.cause : 'user'
      const leaving = beginLeavingBoost(previous, leaveCause, [
        'audio_route', 'simultaneous', 'cloud_session', 'retry',
        ...(leaveCause === 'authority_lost' ? ['account' as const] : [])
      ])
      publishProcessingState(leaving)
      if (processingSnapshot() === leaving) {
        leaveToken = processingStateOwner?.captureLeaveCleanup() ?? null
      }
    } else {
      publishProcessingState(localProcessing(
        { kind: 'checking' }, meetingScopeNow(intentGeneration),
        listen.getStatus().listening ? 'active' : 'idle'
      ))
    }
    try {
      await coordinateMeetingModeSelection('local', {
        phaseNow: () => speak.phaseNow(),
        stopSpeak: () => speak.stopForLocalMode(),
        applyOrQueue: (mode, options) => applyOrQueueProcessingMode(mode, {
          ...options,
          meetingIntentGeneration: intentGeneration
        })
      })
    } catch (error) {
      // route/cloud cleanupが未完ならLocal成功を先取りしない。停止中の
      // disabled dead-endにもせず、同じLocal操作で再試行できる状態を公開する。
      if (leaveToken) {
        processingStateOwner?.dispatch({ type: 'leave_cleanup_failed', token: leaveToken })
      }
      throw error
    }
    publishLeaveCleanupCompleted(leaveToken, localProcessing(
      { kind: 'checking' }, meetingScopeNow(intentGeneration),
      listen.getStatus().listening ? 'active' : 'idle'
    ))
    void refreshBoostEntry()
    return listen.getStatus()
  }

  const current = processingSnapshot()
  if (current.kind === 'boost_active' || current.kind === 'boost_ready' || current.kind === 'boost_starting') {
    return listen.getStatus()
  }
  if (current.kind === 'boost_leaving') throw new Error('boost_transition_busy')
  const requestGeneration = meetingModeIntentGeneration
  const intentId = `boost-${requestGeneration + 1}-${Date.now()}`
  const meeting = listen.getStatus().listening ? 'active' as const : 'idle' as const
  const base = current.kind === 'local'
    ? current
    : localProcessing({ kind: 'checking' }, meetingScopeNow(requestGeneration), meeting)
  publishProcessingState(beginBoostAdmission(base, 'checking', intentId))
  // S66-4: ここから先で中断・例外・世代交代が起きても、自分のbusy状態を残したまま
  // 抜けない。残すとクラウドボタンは無効(待機カーソル)のままで復帰操作が消える(AP-90)。
  try {
    const entry = await resolveBoostEntry({ retryCredential: true })
    if (requestGeneration !== meetingModeIntentGeneration) throw new Error('boost_superseded')
    if (entry.kind !== 'ready') {
      publishProcessingState(localProcessing(entry, meetingScopeNow(requestGeneration), meeting))
      throw new Error(entry.kind === 'action_required' ? `boost_${entry.action}_required` : 'boost_unavailable')
    }
    pendingProcessingMode.clear()
    const intentGeneration = bumpMeetingModeIntentGeneration()
    const admittedBase = localProcessing(entry, meetingScopeNow(intentGeneration), meeting)
    const admitted = beginBoostAdmission(admittedBase, 'checking', intentId)
    const proof: AdmissionProof = { revision: entry.proofRevision, checkedAt: entry.checkedAt }
    if (!listen.getStatus().listening) {
      publishProcessingState(readyBoost(admitted, proof))
      return listen.getStatus()
    }
    publishProcessingState(startBoost(admitted, proof))
    if (relay) {
      const ready = await activateCommercialBoostForCurrentMeeting(
        () => boostIntentStillOwnsResult(intentGeneration, intentId)
      )
      if (intentGeneration !== meetingModeIntentGeneration) throw new Error('boost_superseded')
      if (!ready) {
        bumpMeetingModeIntentGeneration()
        await languageRuntime?.deactivateCloudForLocal()
        await relay.setCloudAttempt(null)
        await applyProcessingMode('local')
        publishProcessingState(localProcessing(
          { kind: 'unavailable', reason: 'service_unavailable', retry: 'manual' },
          meetingScopeNow(), 'active'
        ))
        throw new Error('boost_unavailable')
      }
      return listen.getStatus()
    }

    const ready = await activateDirectBoostForCurrentMeeting(intentGeneration, intentId)
    if (intentGeneration !== meetingModeIntentGeneration) throw new Error('boost_superseded')
    if (!ready) {
      await releaseAbandonedBoostTransaction(intentId, meeting)
      throw new Error('boost_unavailable')
    }
    return listen.getStatus()
  } catch (error) {
    await releaseAbandonedBoostTransaction(intentId, meeting)
    throw error
  }
}

/** Collaborators UiIpcRegistry binds at module init (see index.ts). */
export const uiRegistryDeps = {
  recoverPurchaseSingleFlight,
  refreshBoostEntry,
  applyProcessingMode,
  cloudEffectsCommitted,
  effectiveProcessingMode
}

/** IPC bodies UiIpcRegistry registers on their channel. */
export const ipcPorts = { checkBoostEntry, setMeetingProcessingMode }
