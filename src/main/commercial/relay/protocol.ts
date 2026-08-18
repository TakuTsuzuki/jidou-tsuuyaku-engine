import type { ListenOptions, TranslationUpdate } from '@shared/types'
import type { SttEvent } from '../../pipeline/stt/SttProvider'

export type RelayMode = 'listen' | 'consecutive' | 'simul'
export type RelayLane = 'remote' | 'my'

export interface StartSessionInput {
  meetingId: string
  mode: RelayMode
  meetingLang: ListenOptions['meetingLang']
  myLang: ListenOptions['myLang']
}

export interface StartSessionRequest {
  meeting_id: string
  mode: RelayMode
  meeting_language: ListenOptions['meetingLang']
  my_language: ListenOptions['myLang']
  protocol_version: 1
  capability: {
    audio_input: { encoding: 'pcm_s16le'; sample_rate_hz: 16000; channels: 1 }
    normalized_events: ['stt', 'translation', 'usage_evidence']
  }
}

/** OpenAPI StartSessionRequest. CORE-4のlanguage必須はこの単一関数で構造的に固定する。 */
export function buildStartSessionRequest(input: StartSessionInput): StartSessionRequest {
  return {
    meeting_id: input.meetingId,
    mode: input.mode,
    meeting_language: input.meetingLang,
    my_language: input.myLang,
    protocol_version: 1,
    capability: {
      audio_input: { encoding: 'pcm_s16le', sample_rate_hz: 16_000, channels: 1 },
      normalized_events: ['stt', 'translation', 'usage_evidence']
    }
  }
}

export interface RelaySessionReference {
  session_id: string
  meeting_id: string
  ws_url: string
  protocol_version: 1
  session_generation: number
}

export interface RelayReconnectQuery {
  sessionId: string
  meetingId: string
  sessionGeneration: number
  lastAckedSeq: number
}

/** AsyncAPI query bindingの4項だけを付ける。Bearer tokenはUpgrade header専用。 */
export function appendRelayQuery(base: string, query: RelayReconnectQuery): string {
  const url = new URL(base)
  url.search = ''
  url.searchParams.set('session_id', query.sessionId)
  url.searchParams.set('meeting_id', query.meetingId)
  url.searchParams.set('session_generation', String(query.sessionGeneration))
  url.searchParams.set('last_acked_seq', String(query.lastAckedSeq))
  return url.toString()
}

export interface ClientAudioPayload {
  type: 'audio'
  seq: number
  lane: RelayLane
  data: string
}

/** 入力は既にPCM16/16kHz/mono。relay境界では再サンプルせず契約どおり送る。 */
export function buildClientAudio(seq: number, lane: RelayLane, pcm16: Buffer): ClientAudioPayload {
  return { type: 'audio', seq, lane, data: pcm16.toString('base64') }
}

export interface RelaySttResult {
  type: 'stt_result'
  seq: number
  session_generation: number
  utterance_id: string
  lane: RelayLane
  text: string
  is_final: boolean
  language?: string
  speaker?: string
  start_ms: number
  end_ms?: number
}

export interface RelayTranslationResult {
  type: 'translation_result'
  seq: number
  session_generation: number
  segment_id: string
  lane: RelayLane
  language: 'ja' | 'en' | 'zh'
  text: string
  done: boolean
}

export function mapRelaySttResult(event: RelaySttResult): SttEvent {
  return {
    utteranceId: event.utterance_id,
    text: event.text,
    isFinal: event.is_final,
    ...(event.language === undefined ? {} : { lang: event.language }),
    ...(event.speaker === undefined ? {} : { speaker: event.speaker }),
    startMs: event.start_ms,
    ...(event.end_ms === undefined ? {} : { endMs: event.end_ms })
  }
}

export function mapRelayTranslationResult(event: RelayTranslationResult): TranslationUpdate {
  return {
    segmentId: event.segment_id,
    lang: event.language,
    text: event.text,
    done: event.done
  }
}

const replayableTypes = new Set([
  'stt_result',
  'translation_result',
  'usage_evidence',
  'quota_warning',
  'purchase_prompt',
  'quota_exhausted',
  'translation_gap'
])

const stablePayload = (value: Record<string, unknown>): string => {
  const sorted = Object.keys(value)
    .sort()
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = value[key]
      return acc
    }, {})
  return JSON.stringify(sorted)
}

/** logical sessionを跨いで受信最大seqと同一seqの完全payloadを保持する。 */
export class RelaySequenceTracker {
  private maxReceived = 0
  private readonly payloadBySeq = new Map<number, string>()

  get lastAckedSeq(): number {
    return this.maxReceived
  }

  accept(event: Record<string, unknown>): {
    accepted: boolean
    ackSeq: number
    duplicate: boolean
  } {
    if (!replayableTypes.has(String(event.type))) {
      return { accepted: true, ackSeq: this.maxReceived, duplicate: false }
    }
    const seq = event.seq
    if (!Number.isSafeInteger(seq) || (seq as number) < 1) throw new Error('seq_integrity')
    const numericSeq = seq as number
    const payload = stablePayload(event)
    const previous = this.payloadBySeq.get(numericSeq)
    if (previous !== undefined && previous !== payload) throw new Error('seq_integrity')
    this.payloadBySeq.set(numericSeq, payload)
    this.maxReceived = Math.max(this.maxReceived, numericSeq)
    return { accepted: true, ackSeq: this.maxReceived, duplicate: previous !== undefined }
  }
}

export type RelayCloseAction = 'refresh_token_then_reconnect' | 'backoff_reconnect' | 'stop'

export function decideRelayClose(
  code: number,
  reason: string,
  sessionEndedReason?: string
): RelayCloseAction {
  if (code === 4403) {
    if (reason === 'stale_token') return 'refresh_token_then_reconnect'
    return reason === 'takeover_limited' ? 'backoff_reconnect' : 'stop'
  }
  if (code === 1000 && sessionEndedReason === 'replaced') return 'backoff_reconnect'
  return code === 1000 ? 'stop' : 'backoff_reconnect'
}

export type RelaySessionEndedAction =
  | 'connection_replaced'
  | 'quota_exhausted'
  | 'retry_session'
  | 'stop'

/** transientなconnection交換と、再作成が必要なlogical-session終端を分離する。 */
export function decideRelaySessionEnded(reason: string): RelaySessionEndedAction {
  if (reason === 'replaced') return 'connection_replaced'
  if (reason === 'quota_exhausted') return 'quota_exhausted'
  if (['heartbeat_lost', 'idle_timeout', 'max_duration', 'error'].includes(reason)) {
    return 'retry_session'
  }
  return 'stop'
}

export type RelayUnavailableReason =
  | 'connection_failed'
  | 'stale_token'
  | 'quota_exhausted'
  | 'forbidden'
  | 'protocol_error'

export interface RelayAvailabilityState {
  configured: boolean
  available: boolean
  reason: RelayUnavailableReason | null
}

export type RelayAvailabilityEvent =
  | { type: 'configured' }
  | { type: 'disabled' }
  | { type: 'ready' }
  | { type: 'unavailable'; reason: RelayUnavailableReason }

/** S32型フェイルオープンの純状態機械。falseはクラウドだけを止める信号。 */
export function reduceRelayAvailability(
  state: RelayAvailabilityState = { configured: false, available: false, reason: null },
  event: RelayAvailabilityEvent
): RelayAvailabilityState {
  switch (event.type) {
    case 'configured':
      return { configured: true, available: true, reason: null }
    case 'disabled':
      return { configured: false, available: false, reason: null }
    case 'ready':
      return state.configured ? { configured: true, available: true, reason: null } : state
    case 'unavailable':
      return { ...state, available: false, reason: event.reason }
  }
}
