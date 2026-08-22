import {
  isSelectableLanguageId,
  type SelectableLanguageId
} from '@shared/coreLanguages'
import type { LanguagePreferencesCommand } from '@shared/languagePreferences'
import type { WireLanguageCodeV1 } from '@shared/generated/languageCapabilities'

type LegacyListenLanguage = WireLanguageCodeV1

export interface LegacyListenOptionsPayload {
  readonly myLang: LegacyListenLanguage
  readonly meetingLang: LegacyListenLanguage | 'auto'
  readonly mode?: unknown
}

export type LegacyListenOptionsCommandResult =
  | LanguagePreferencesCommand
  | { readonly ok: false; readonly reason: 'invalid_command' | 'same_language' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function productFromLegacy(value: unknown): SelectableLanguageId | null {
  const product = value === 'zh' ? 'zh-Hans' : value
  return isSelectableLanguageId(product) ? product : null
}

export function legacyListenOptionsToPreferencesCommand(
  payload: unknown,
  expectedRevision: number
): LegacyListenOptionsCommandResult {
  if (!isRecord(payload) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    return { ok: false, reason: 'invalid_command' }
  }
  const selfLanguage = productFromLegacy(payload.myLang)
  if (!selfLanguage) return { ok: false, reason: 'invalid_command' }
  if (payload.meetingLang === 'auto') {
    return { kind: 'set_self_language', selfLanguage, expectedRevision }
  }
  const otherLanguage = productFromLegacy(payload.meetingLang)
  if (!otherLanguage) return { ok: false, reason: 'invalid_command' }
  if (selfLanguage === otherLanguage) return { ok: false, reason: 'same_language' }
  return {
    kind: 'set_pair',
    selfLanguage,
    otherLanguage,
    expectedRevision
  }
}
