import { relayStopCopy, type RelayStopReason } from '@shared/billing/tokenBilling'
import { app, dialog, Notification } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { UserSettings } from '@shared/types'
import { uiText } from '@shared/uiLanguage'
import { createCommercialEdition, EDITION } from '@edition/main'
import { configureManagedCloudLlmProvider, setProcessingMode } from '../pipeline/llm'
import { configureCloudSttAvailability, getCloudHealth } from '../cloudHealth'
import { configureOpenAiCredentials } from '../credentials'
import {
  commercialProviderBootstrap,
  shouldAttachCommercialRelay
} from '../editionProviderBootstrap'
import type { CommercialRelayPort } from '../editionBridge'
import { SimultaneousIntentAuthority } from '../meetingProcessingMode'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import {
  BillingNotificationDedupeStore,
  CreditExpiryNotificationDedupeStore,
  creditExpiryNotificationPresentation
} from '../billing/notificationStore'
import type { CloudCreditExpiryFact } from '../cloudRelayContract'
import { sendToWindow, withUsableWindow } from '../ipcSend'
import {
  cockpit,
  commercialEdition,
  commercialUiPreviewRun,
  currentUiLanguage,
  languageBootstrap,
  languageUiParityRun,
  listen,
  meetingRuntime,
  providerBootstrap,
  setCommercialEdition,
  setProviderBootstrap,
  speak
} from './compositionState'
import {
  authorizesCloudEffect,
  bootBoostRuntime,
  captureCloudEffect,
  handleManagedLlmFailure,
  onAccountCleanupFailed,
  onAccountInvalidated,
  onAuthorityLossStarted,
  onRelayAttemptFailed,
  onRelayAttemptReady,
  onRelayLaneStopped,
  processingSnapshot,
  publishSimultaneousRuntime,
  reportEntryFact,
  reportPersonalCloudHealth,
  refreshBoostEntry,
  checkBoostEntry,
  setMeetingProcessingMode,
  startBoostRuntime
} from './BoostRuntime'

/**
 * Billing runtime of the main process.
 *
 * Owns the commercialEdition wiring (creation, install, deep links, credential
 * hydration hand-off), the relay / provider bootstrap decision (S39/S52-7), the
 * cloudHealth / relay hook wiring into the Boost reconciler (facts only),
 * billing notifications with their dedupe stores, and purchase recovery.
 *
 * The Boost / processing-mode state machine itself lives in `BoostRuntime`
 * (facts → derive → reconcile; docs/design/BOOST-RECONCILER-2026-09-17.md).
 * This module reports facts and never publishes a processing state.
 *
 * Imports only `compositionState` and `BoostRuntime`; never `UiIpcRegistry` / `AudioRuntime`.
 */

/** Relay admitted for this process (S39). `null` = Personal/BYOK or unconfigured Commercial. */
export let relay: CommercialRelayPort | null = null
const setRelay = (value: CommercialRelayPort | null): void => {
  relay = value
}
/** Same value as `relay`, for functions that must capture it in closures. */
const relayNow = (): CommercialRelayPort | null => relay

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

export function showBillingNotification(kind: 'warning-10' | 'exhausted', reason?: RelayStopReason): void {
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
      ? reason
        ? relayStopCopy(reason) + ' 利用可能なローカル処理で続行しています。料金と利用状況をご確認ください。'
        : uiText(language, 'クラウド処理を停止し、利用可能なローカル処理で続行しています。', 'Cloud processing stopped. The meeting is continuing with available on-device processing.')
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
      // 認可失効: 意図を失効させ、account cleanup の完了(account_invalidated)まで leaving を保つ
      onAuthorityLossStarted()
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
    onAccountCleanupFailed,
    captureManagedLlmEffect: () => {
      const relay = commercialEdition?.relay
      const relayEpoch = relay?.currentCloudAttempt()?.activeEpoch
      const state = processingSnapshot()
      if (relayEpoch === undefined || state.lanes.minutes !== 'cloud') return null
      const token = captureCloudEffect(relayEpoch)
      if (!token) return null
      return {
        isCurrent: () => processingSnapshot().lanes.minutes === 'cloud' &&
          authorizesCloudEffect(token, relay?.currentCloudAttempt()?.activeEpoch ?? null),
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
  // S20-1: JIDO_PROCESSING_MODEは検証用の逃がし弁(E2E localプロファイル等)。保存設定より優先。
  // 起動時の実効モードは常に端末内(S61: Boost は会議単位の意図で、保存値 processingMode は使わない)
  const envMode = process.env.JIDO_PROCESSING_MODE
  void settings
  setProcessingMode(envMode === 'local' || envMode === 'cloud' ? envMode : 'local')
}

/** Boost 調停 runtime(旧 ProcessingStateOwner の位置)。ListenPipeline 生成後、speak 生成前に呼ぶ。 */
export function bootProcessingStateOwner(options: { personalSessionSettleMs?: number } = {}): void {
  bootBoostRuntime({ relay: relayNow, simultaneousIntent, ...options })
}

/**
 * S32-2 cloud authority: billing event sink, relay hooks (Commercial) or the
 * Personal cloud-health monitor. All of them report *facts* to the Boost reconciler.
 * Runs after listen/speak/languageRuntime exist.
 */
export function bootCloudAuthority(): void {
  const relay = relayNow()
  commercialEdition?.setBillingEventSink((event) => {
    if (event.type === 'account_invalidated') onAccountInvalidated()
    sendToWindow(cockpit, IPC.M2R.COMMERCIAL_RELAY_EVENT, event)
  })
  if (relay) {
    relay.setHooks({
      onMessage: (message) => listen.announceMessage(message),
      onUiEvent: (event) => {
        commercialEdition?.onRelayUiEvent?.(event)
        sendToWindow(cockpit, IPC.M2R.COMMERCIAL_RELAY_EVENT, event)
        if (event.type === 'quota_exhausted') showBillingNotification('exhausted', event.reason)
        if (event.type === 'quota_warning' && event.level === 10) showBillingNotification('warning-10')
      },
      onAvailability: () => { /* relay の availability は lane 停止/ready の事実として届く */ },
      onCloudLaneStopped: (reason, retry = 'none') => {
        onRelayLaneStopped(reason, retry)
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
      onCloudAttemptReady: (activeEpoch) => onRelayAttemptReady(activeEpoch),
      onCloudAttemptFailed: (activeEpoch, reason, retryable) => onRelayAttemptFailed(activeEpoch, reason, retryable),
      onLanguageSwitchCloudGap: (gap) => {
        listen.logMeetingMeta({ event: 'language_switch_cloud_gap', ...gap })
        listen.announceMessage('言語切り替え中にクラウドへ送れなかった音声区間がありました。文字起こしと議事録は継続しています。')
      }
    })
  } else if (providerBootstrap.usePersonalCloudMonitor && !languageUiParityRun) {
    const cloudHealth = getCloudHealth()
    // Personal: 活性の変化は入場証拠の事実としてだけ届ける。縮退や provider 切替は調停が導く
    cloudHealth.onChange((active) => reportPersonalCloudHealth(cloudHealth.boostEntry(), active))
    cloudHealth.start()
  } else if (!languageUiParityRun) {
    // A Commercial build without an admitted relay must not resurrect Personal
    // BYOK/cloud-health state. Keep every cloud lane visibly and operationally off.
    reportEntryFact({ kind: 'unavailable', reason: 'service_unavailable', retry: 'manual' })
  }
  // 事実の供給元が配線された後に最初の調停を走らせる(entry=checking → resolve_entry)
  startBoostRuntime()
}

/** Collaborators UiIpcRegistry binds at module init (see index.ts). */
export const uiRegistryDeps = {
  recoverPurchaseSingleFlight,
  refreshBoostEntry
}

/** IPC bodies UiIpcRegistry registers on their channel. */
export const ipcPorts = { checkBoostEntry, setMeetingProcessingMode }

export {
  applyPendingProcessingMode,
  applyProcessingMode,
  boostCloudActive,
  checkBoostEntry,
  refreshBoostEntry,
  setMeetingProcessingMode,
  boostIntentStillOwnsResult,
  boostJournal,
  cloudEffectsCommitted,
  cloudReadyTransition,
  currentGeneration,
  meetingScopeNow,
  meetingStartedForBoost,
  processingSnapshot,
  publishSimultaneousRuntime,
  reportSessionFailure,
  restoreDefaultProcessingMode,
  setBoostAllowance,
  startBoostRuntime
} from './BoostRuntime'
