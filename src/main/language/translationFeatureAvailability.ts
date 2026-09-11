import type { LanguagePair } from '@shared/languagePreferences'
import type { ApplePairReadiness } from '../pipeline/translate/appleMt'

/** Cloud usage lanes. `listen` is Boost without AI voice delivery. */
export type TranslationFeature = 'listen' | 'simultaneous' | 'consecutive'
export type TranslationPath = 'local' | 'cloud'
export type TranslationGuardReason =
  | 'other_language_missing'
  | 'same_language_pair'
  | 'pair_unavailable'
  | 'credential_missing'
  | 'quota_exhausted'
  | 'grace'
  | 'recovery_pending'
  | 'quota_unavailable'
  | 'ninjamic_unavailable'
  | 'model_missing'
  | 'preferences_unreadable'
  | 'local_language_download_required'
  | 'local_language_status_unknown'

export type QuotaState =
  | { readonly kind: 'available' }
  | { readonly kind: 'warning' }
  | { readonly kind: 'exhausted' }
  | { readonly kind: 'grace'; readonly remainingMs: number }
  | { readonly kind: 'recovery_pending'; readonly deadlineAt: number }
  | { readonly kind: 'unknown' }

export interface TranslationFeatureContext {
  readonly hasPairCapability: boolean
  readonly path: TranslationPath
  readonly localPairReadiness: ApplePairReadiness
  readonly hasCredential: boolean
  readonly quotaState: QuotaState
  readonly ninjaMic: {
    readonly device: 'ready' | 'missing' | 'unavailable'
    readonly selfTest: 'ok' | 'no-signal' | 'no-device' | 'unavailable'
  }
  readonly whisperModel: 'ready' | 'missing'
  readonly appleSpeechReady?: boolean
  readonly preferencesReadable: boolean
}

type TranslationGuardAction =
  | 'select_other_language'
  | 'switch_path_or_language'
  | 'configure_api_key'
  | 'open_billing'
  | 'show_grace'
  | 'show_recovery_spinner'
  | 'suggest_local_fallback'
  | 'rerun_ninjamic_diagnostics'
  | 'download_model'
  | 'repair_preferences'
  | 'download_local_language'
  | 'retry_local_language_check'

export type TranslationFeatureAvailability =
  | { readonly available: true }
  | {
      readonly available: false
      readonly reason: TranslationGuardReason
      readonly action: TranslationGuardAction
    }

const unavailable = (
  reason: TranslationGuardReason,
  action: TranslationGuardAction
): TranslationFeatureAvailability => ({ available: false, reason, action })

export function assertNeverTranslationGuardReason(value: never): never {
  throw new Error(`unknown_translation_guard_reason:${String(value)}`)
}

export function resolveTranslationFeatureAvailability(
  feature: TranslationFeature,
  pair: LanguagePair,
  ctx: TranslationFeatureContext
): TranslationFeatureAvailability {
  if (feature !== 'listen' && feature !== 'simultaneous' && feature !== 'consecutive') {
    throw new Error('unknown_translation_feature')
  }
  if (!ctx.preferencesReadable) return unavailable('preferences_unreadable', 'repair_preferences')
  if (pair.otherLanguage === null) {
    return unavailable('other_language_missing', 'select_other_language')
  }
  // S46: 同一言語ペアは議事録モード(録音・書き起こしは動く)。通訳機能だけ対象外
  if (pair.otherLanguage === pair.selfLanguage) {
    return unavailable('same_language_pair', 'select_other_language')
  }
  if (!ctx.hasPairCapability) return unavailable('pair_unavailable', 'switch_path_or_language')
  if (ctx.path === 'local') {
    switch (ctx.localPairReadiness) {
      case 'installed':
        break
      case 'supported':
        return unavailable('local_language_download_required', 'download_local_language')
      case 'unsupported':
        return unavailable('pair_unavailable', 'switch_path_or_language')
      case 'unknown':
        return unavailable('local_language_status_unknown', 'retry_local_language_check')
      default:
        return assertNeverTranslationGuardReason(ctx.localPairReadiness)
    }
    if (ctx.whisperModel === 'missing' && !(feature === 'listen' && ctx.appleSpeechReady)) {
      return unavailable('model_missing', 'download_model')
    }
  } else {
    if (!ctx.hasCredential) return unavailable('credential_missing', 'configure_api_key')
    switch (ctx.quotaState.kind) {
      case 'available':
      case 'warning':
        break
      case 'exhausted':
        return unavailable('quota_exhausted', 'open_billing')
      case 'grace':
        return unavailable('grace', 'show_grace')
      case 'recovery_pending':
        return unavailable('recovery_pending', 'show_recovery_spinner')
      case 'unknown':
        return unavailable('quota_unavailable', 'suggest_local_fallback')
      default:
        return assertNeverTranslationGuardReason(ctx.quotaState)
    }
  }
  if (
    feature === 'consecutive' &&
    (ctx.ninjaMic.device !== 'ready' || ctx.ninjaMic.selfTest !== 'ok')
  ) {
    return unavailable('ninjamic_unavailable', 'rerun_ninjamic_diagnostics')
  }
  return { available: true }
}
