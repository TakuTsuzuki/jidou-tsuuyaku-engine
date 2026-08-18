import type { ListenOptions } from '@shared/types'
import type { SttProvider } from './pipeline/stt/SttProvider'
import type { TranslationProvider } from './pipeline/translate/Translator'
import type { RealtimeTranslationFactory } from './pipeline/translate/realtimeSpeech'
import type {
  RelayAvailabilityState,
  RelayMode,
  RelayUnavailableReason
} from './commercial/relay/protocol'

export interface CommercialRelayUiEvent {
  type: 'quota_warning' | 'purchase_prompt' | 'quota_exhausted' | 'usage_evidence' | 'translation_gap'
  remainingSeconds?: number
  level?: number
}

export interface CommercialRelayHooks {
  onMessage(message: string): void
  onUiEvent(event: CommercialRelayUiEvent): void
  onAvailability(state: RelayAvailabilityState): void
  onCloudLaneStopped(reason: RelayUnavailableReason): void
}

/** edition-neutralな注入口。実装コードはCommercial directoryから出さない。 */
export interface CommercialRelayPort {
  readonly sttProvider: SttProvider
  readonly translationProvider: TranslationProvider
  readonly realtimeFactory: RealtimeTranslationFactory
  configured(): boolean
  available(): boolean
  setHooks(hooks: CommercialRelayHooks): void
  startMeeting(meetingId: string, langs: ListenOptions): Promise<boolean>
  setMode(mode: RelayMode): Promise<boolean>
  setLanguages(langs: ListenOptions): Promise<boolean>
  stopMeeting(): Promise<void>
  dispose(): void
}

export interface EditionRuntime {
  readonly relay: CommercialRelayPort | null
  install(): void
  handleDeepLink(url: string): Promise<void>
}
