import {
  isSelectableLanguageId,
  type SelectableLanguageId
} from '@shared/coreLanguages'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import { PRODUCT_TO_WHISPER_HINT } from '@shared/generated/languageCapabilities'

export interface AudioSettingsForRecordingStart {
  readonly systemAudioPermission: 'required'
  readonly tapReadyTimeoutMs: 10_000
}

export interface RecordingStartInput extends AudioSettingsForRecordingStart {
  readonly sttHint: SelectableLanguageId | 'auto'
}

export function buildRecordingStartInput(
  settings: AudioSettingsForRecordingStart,
  prefsState: LanguagePreferencesSnapshot
): RecordingStartInput {
  const self = prefsState.preferences.selfLanguage
  const sttHint =
    prefsState.hydration === 'ready' &&
    isSelectableLanguageId(self) &&
    Object.prototype.hasOwnProperty.call(PRODUCT_TO_WHISPER_HINT, self)
      ? self
      : 'auto'
  return { ...settings, sttHint }
}
