import type { ListenOptions } from '@shared/types'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type { CommercialRunwaySnapshot } from '@shared/commercialLaunchProfile'
import type { MoneySnapshot } from '../renderer/src/billing/types'
import type { SttProvider } from './pipeline/stt/SttProvider'
import type { TranslationProvider } from './pipeline/translate/Translator'
import type { RealtimeTranslationFactory } from './pipeline/translate/realtimeSpeech'
import type {
  CloudRelayAvailabilityState,
  CloudRelayMode,
  CloudRelayUnavailableReason
} from './cloudRelayContract'
import type {
  QuotaState,
  TranslationFeature
} from './language/translationFeatureAvailability'
import type { BoostEntry } from '@shared/processingState'
import type { AllowancePresentation } from '@shared/processingState'
import type { ManagedCloudLlmProvider } from './pipeline/llm'

export interface FeatureQuotaResolution {
  readonly state: QuotaState
  /** Same authoritative snapshot as `state`; null when allowance is unverified. */
  readonly allowance: AllowancePresentation | null
}

export interface CommercialRelayUiEvent {
  type: 'quota_warning' | 'purchase_prompt' | 'quota_exhausted' | 'usage_evidence' | 'translation_gap' | 'runway_snapshot' | 'runway_unavailable'
  reason?: import('@shared/billing/tokenBilling').RelayStopReason
  billingSource?: import('@shared/billing/tokenBilling').BillingSource
  remainingSeconds?: number
  level?: number
  runway?: CommercialRunwaySnapshot
}

export interface RelayCleanupReceipt {
  readonly kind: 'relay_cleanup_verified'
  readonly meetingId: string | null
  readonly endedSessionIds: readonly string[]
}

export interface CommercialRelayHooks {
  onMessage(message: string): void
  onUiEvent(event: CommercialRelayUiEvent): void
  onAvailability(state: CloudRelayAvailabilityState): void
  /** `retry`: relay 側に自動再試行(timer/再接続/server recovered)が有るか。無ければ利用者操作で再入場する(AP-94 C-3)。 */
  onCloudLaneStopped(reason: CloudRelayUnavailableReason, retry?: 'automatic' | 'none'): void
  /** Accepts a transport-ready attempt only after processing SSoT commits it. */
  onCloudAttemptReady?(activeEpoch: number): boolean | Promise<boolean>
  onCloudAttemptFailed?(activeEpoch: number, reason: CloudRelayUnavailableReason, retryable: boolean): void
  onLanguageSwitchCloudGap?(gap: {
    readonly type: 'language_switch_cloud_gap'
    readonly meetingId: string
    readonly fromActiveEpoch: number
    readonly toActiveEpoch: number
    readonly lane: 'remote' | 'my'
  }): void
}

/** edition-neutralな注入口。実装コードはCommercial directoryから出さない。 */
export interface CommercialRelayPort {
  readonly sttProvider: SttProvider
  readonly translationProvider: TranslationProvider
  readonly realtimeFactory: RealtimeTranslationFactory
  configured(): boolean
  available(): boolean
  setHooks(hooks: CommercialRelayHooks): void
  startMeeting(meetingId: string, cloudAttempt: RelayCloudAttemptEpoch, funding?: { readonly source: 'monthly' | 'prepaid' }): Promise<boolean>
  setCloudAttempt(cloudAttempt: RelayCloudAttemptEpoch | null): Promise<boolean>
  currentCloudAttempt(): RelayCloudAttemptEpoch | null
  /** Revoke PCM/flush authority immediately for an external bundle failure. */
  stopForExternalFailure(reason: 'quota_exhausted' | 'forbidden'): void
  wakeQuotaRecovery(cloudAttempt: RelayCloudAttemptEpoch | null): Promise<boolean>
  setMode(mode: CloudRelayMode): Promise<boolean>
  setLanguages(langs: ListenOptions): Promise<boolean>
  /** Strict DELETE/reconciliation barrier used before publishing Local. */
  stopMeeting(): Promise<RelayCleanupReceipt>
  dispose(): void
}

export interface EditionRuntime {
  readonly relay: CommercialRelayPort | null
  readonly managedLlm: ManagedCloudLlmProvider | null
  install(): void
  hydrateCredential(options?: { retry?: boolean }): Promise<void>
  /** Personal/BYOK only. Keychain write stays outside the main process. */
  replaceDirectProviderCredential?(apiKey: string): Promise<void>
  handleDeepLink(url: string): Promise<void>
  recoverPurchase(): Promise<void>
  /** LF-18: Commercial-only. Personal composition must not call or implement this port. */
  resolveQuotaState?(feature: TranslationFeature, recovery: {
    readonly purchaseRecoveryStartedAt: number | null
    readonly now: number
  }): Promise<FeatureQuotaResolution>
  /** S61: renderer-independent Boost admission projection. */
  resolveBoostEntry?(): Promise<BoostEntry>
  /** Monotonic account authority epoch used to fence cloud effects. */
  authorityGeneration?(): number
  /** AP-94 (C-9): 認可失効の後始末(logout)を利用者操作で再実行する。Commercial のみ。 */
  retryAccountCleanup?(): Promise<void>
  /** AP-94 (C-6): 復旧待ちの購入試行が存在するか。Commercial のみ。 */
  hasPendingPurchase?(): boolean
  onRelayUiEvent?(event: CommercialRelayUiEvent): void
  setBillingEventSink(sink: (event:
    | { type: 'purchase_status'; purchase: unknown }
    | { type: 'money_snapshot'; money: MoneySnapshot }
    | { type: 'token_billing'; snapshot: import('@shared/billing/tokenBilling').TokenBillingSnapshot }
    | { type: 'account_invalidated' }
  ) => void): void
}
