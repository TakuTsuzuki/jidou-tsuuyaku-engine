export interface AudioSettingsForRecordingStart {
  readonly systemAudioPermission: 'required'
  readonly tapReadyTimeoutMs: 10_000
}

export type RecordingStartInput = AudioSettingsForRecordingStart

export function buildRecordingStartInput(
  settings: AudioSettingsForRecordingStart
): RecordingStartInput {
  return { ...settings }
}
