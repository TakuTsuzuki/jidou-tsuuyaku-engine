import type { ListenOptions } from '@shared/types'
import type OpenAI from 'openai'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type { CommercialRunwaySnapshot } from '@shared/commercialLaunchProfile'
import type { MoneySnapshot } from '../renderer/src/billing/types'
import type { SttProvider } from './pipeline/stt/SttProvider'
import type { TranslationProvider } from './pipeline/translate/Translator'
import type { RealtimeTranslationFactory } from './pipeline/translate/realtimeSpeech'
import type {
  RelayAvailabilityState,
  RelayMode,
  RelayUnavailableReason
} from './commercial/relay/protocol'
import type {
  QuotaState,
  TranslationFeature
} from './language/translationFeatureAvailability'

export interface CommercialRelayUiEvent {
  type: 'quota_warning' | 'purchase_prompt' | 'quota_exhausted' | 'usage_evidence' | 'translation_gap' | 'runway_snapshot' | 'runway_unavailable'
  remainingSeconds?: number
  level?: number
  runway?: CommercialRunwaySnapshot
}

export interface CommercialRelayHooks {
  onMessage(message: string): void
  onUiEvent(event: CommercialRelayUiEvent): void
  onAvailability(state: RelayAvailabilityState): void
  onCloudLaneStopped(reason: RelayUnavailableReason): void
  onCloudAttemptReady?(activeEpoch: number): void
  onCloudAttemptFailed?(activeEpoch: number, reason: RelayUnavailableReason, retryable: boolean): void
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
  startMeeting(meetingId: string, cloudAttempt: RelayCloudAttemptEpoch): Promise<boolean>
  setCloudAttempt(cloudAttempt: RelayCloudAttemptEpoch | null): Promise<boolean>
  currentCloudAttempt(): RelayCloudAttemptEpoch | null
  wakeQuotaRecovery(cloudAttempt: RelayCloudAttemptEpoch | null): Promise<boolean>
  setMode(mode: RelayMode): Promise<boolean>
  setLanguages(langs: ListenOptions): Promise<boolean>
  stopMeeting(): Promise<void>
  dispose(): void
}

export interface EditionRuntime {
  readonly relay: CommercialRelayPort | null
  /** Commercial: JWT-authenticated metered relay. Personal: null (BYOK stays direct). */
  readonly llmRelayClient: OpenAI | null
  install(): void
  hydrateCredential(): Promise<void>
  handleDeepLink(url: string): Promise<void>
  recoverPurchase(): Promise<void>
  /** LF-18: Commercial-only. Personal composition must not call or implement this port. */
  resolveQuotaState?(feature: TranslationFeature, recovery: {
    readonly purchaseRecoveryStartedAt: number | null
    readonly now: number
  }): Promise<QuotaState>
  setBillingEventSink(sink: (event:
    | { type: 'purchase_status'; purchase: unknown }
    | { type: 'money_snapshot'; money: MoneySnapshot }
  ) => void): void
}
