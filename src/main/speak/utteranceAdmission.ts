import type { MeetingRuntimeCoordinator } from '../runtime/MeetingRuntimeCoordinator'
import { createEpochRegistry } from '../kernel/epoch'
import { UtteranceScope } from '../runtime/UtteranceScope'

/** Main-owned speech admission; no audio or provider is started here. */
export function admitSpeechUtterance(runtime: MeetingRuntimeCoordinator, id: string) {
  // A meeting owns its speech through Stop, including unsuccessful cleanup.
  if (runtime.currentToken() || runtime.hasPendingCleanup()) {
    const admitted = runtime.admitUtterance(id)
    return admitted.ok ? admitted.scope : null
  }
  // Standalone speech needs only a local cancellation scope, never Listen or
  // meeting/cloud admission. The registry lives for this utterance alone.
  const epochs = createEpochRegistry()
  const parent = epochs.openExpected({ kind: 'meeting', resourceId: 'standalone-speech' }, null)
  if (!parent.ok) return null
  const admitted = UtteranceScope.create(epochs, parent.token, id, null)
  return admitted.ok ? admitted.scope : null
}
