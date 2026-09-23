import { createApplicationSelection, type RelayCloudAttemptEpoch } from '../../src/shared/languageProfile'
import { catalogFixture } from '../fixtures/languageCatalog'
export const origin = 'https://dedicated.example'
export function dedicatedResponse(source = 'monthly') {
  return { session_id: '11111111-1111-4111-8111-111111111111', meeting_id: 'meeting-u3b',
    ws_url: origin.replace('https:', 'wss:') + '/ws/relay', protocol_version: 1, session_generation: 0,
    billing_profile: 'dedicated_input_audio_v1', billing_source: source, rate_version: 'audio-v1', meter_unit: 'audio_ms',
    runway: { input_window_seconds: 30, refill_at_remaining_seconds: 25, max_transfer_realtime_multiplier: 4 } }
}
export function attempt(): RelayCloudAttemptEpoch {
  const selection = createApplicationSelection({ myLanguage: 'ja', meetingLanguage: 'zh-Hans' }, 'simultaneous', 'relay', { local: true, cloud: 'relay' }, catalogFixture)
  if (selection.applications.cloud.kind !== 'required') throw Error('fixture')
  return { application: 'cloud', path: 'relay', activeEpoch: 1, catalog: selection.catalog, pair: selection.pair,
    mode: selection.mode, directionalCapabilityIds: selection.applications.cloud.directionalCapabilityIds }
}
