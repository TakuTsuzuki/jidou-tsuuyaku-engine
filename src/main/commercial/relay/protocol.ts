import type { TranslationUpdate } from '@shared/types'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import { toWireV1, type WireLanguageCodeV1 } from '@shared/generated/languageCapabilities'
import type { SttEvent } from '../../pipeline/stt/SttProvider'

export type RelayMode = 'listen' | 'consecutive' | 'simul'
export type RelayLane = 'remote' | 'my'

export interface StartSessionInput {
  meetingId: string
  /** S11-6: POSTの唯一の認可元。current profile/settingsから再合成しない。 */
  cloudAttempt: RelayCloudAttemptEpoch
}

export interface StartSessionRequest {
  meeting_id: string
  mode: RelayMode
  meeting_language: WireLanguageCodeV1
  my_language: WireLanguageCodeV1
  protocol_version: 1
  capability: {
    audio_input: { encoding: 'pcm_s16le'; sample_rate_hz: 16000; channels: 1 }
    normalized_events: ['stt', 'translation', 'usage_evidence']
  }
}

/** OpenAPI StartSessionRequest. CORE-4のlanguage必須はこの単一関数で構造的に固定する。 */
export function buildStartSessionRequest(input: StartSessionInput): StartSessionRequest {
  const attempt = input.cloudAttempt
  if (attempt.path !== 'relay' || attempt.application !== 'cloud') throw new Error('relay_attempt_required')
  if (
    !Number.isSafeInteger(attempt.activeEpoch) ||
    attempt.activeEpoch < 1 ||
    !attempt.catalog.catalogRevision ||
    !attempt.catalog.catalogManifestSha256
  ) throw new Error('invalid_cloud_attempt')
  const ids = attempt.directionalCapabilityIds
  if (!Array.isArray(ids) || ids.length !== 2 || ids.some((id) => typeof id !== 'string' || id.length === 0)) {
    throw new Error('invalid_capability_ids')
  }
  const { myLanguage, meetingLanguage } = attempt.pair
  if (myLanguage === meetingLanguage || myLanguage === 'auto' as never || meetingLanguage === 'auto' as never) {
    throw new Error('invalid_runtime_language')
  }
  let meetingWire: WireLanguageCodeV1
  let myWire: WireLanguageCodeV1
  try {
    meetingWire = toWireV1(meetingLanguage as Parameters<typeof toWireV1>[0])
    myWire = toWireV1(myLanguage as Parameters<typeof toWireV1>[0])
    if (!meetingWire || !myWire) throw new Error('invalid_runtime_language')
  } catch {
    throw new Error('invalid_runtime_language')
  }
  const mode: RelayMode = attempt.mode === 'simultaneous' ? 'simul' : attempt.mode
  return {
    meeting_id: input.meetingId,
    mode,
    meeting_language: meetingWire,
    my_language: myWire,
    protocol_version: 1,
    capability: {
      audio_input: { encoding: 'pcm_s16le', sample_rate_hz: 16_000, channels: 1 },
      normalized_events: ['stt', 'translation', 'usage_evidence']
    }
  }
}

export interface RelayEpochPcm {
  readonly activeEpoch: number
  readonly lane: RelayLane
  readonly pcm: Buffer
}

export interface LanguageSwitchCloudGap {
  readonly type: 'language_switch_cloud_gap'
  readonly meetingId: string
  readonly fromActiveEpoch: number
  readonly toActiveEpoch: number
  readonly lane: RelayLane
}

/**
 * Relay交換中のPCMだけを所有する。AudioJournal/captureには一切触れない。
 * new clientへ流すのはexact activeEpochのみ。old backlogは送らずlocal gapを1回記録する。
 */
export class RelayEpochPcmQueue {
  private readonly pending: RelayEpochPcm[] = []
  private readonly emittedGaps = new Set<string>()

  push(item: RelayEpochPcm): void {
    this.pending.push({ ...item, pcm: Buffer.from(item.pcm) })
  }

  clear(): void {
    this.pending.length = 0
    this.emittedGaps.clear()
  }

  drain(
    meetingId: string,
    fromActiveEpoch: number,
    toActiveEpoch: number
  ): { readonly items: RelayEpochPcm[]; readonly gaps: LanguageSwitchCloudGap[] } {
    const items: RelayEpochPcm[] = []
    const gapLanes = new Set<RelayLane>()
    const keep: RelayEpochPcm[] = []
    for (const item of this.pending) {
      if (item.activeEpoch === toActiveEpoch) items.push(item)
      else if (item.activeEpoch === fromActiveEpoch) gapLanes.add(item.lane)
      else if (item.activeEpoch > toActiveEpoch) keep.push(item)
    }
    this.pending.length = 0
    this.pending.push(...keep)
    const gaps: LanguageSwitchCloudGap[] = []
    for (const lane of gapLanes) {
      const key = `${meetingId}\u0000${fromActiveEpoch}\u0000${toActiveEpoch}\u0000${lane}`
      if (this.emittedGaps.has(key)) continue
      this.emittedGaps.add(key)
      gaps.push({ type: 'language_switch_cloud_gap', meetingId, fromActiveEpoch, toActiveEpoch, lane })
    }
    return { items, gaps }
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
  language: 'ja' | 'en' | 'zh' | 'ko'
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
    ...(event.end_ms === undefined ? {} : { endMs: event.end_ms }),
    sessionGeneration: event.session_generation
  }
}

export function mapRelayTranslationResult(event: RelayTranslationResult): TranslationUpdate {
  return {
    segmentId: event.segment_id,
    lang: event.language,
    text: event.text,
    done: event.done,
    state: event.done ? 'done' : 'running',
    sessionGeneration: event.session_generation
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

export type RelaySessionRetryKind = 'connection' | 'quota' | 'stop'

/** logical session再作成の裁定。4403の接続再試行裁定とは分け、HTTP reasonにも共用する。 */
export function decideRelaySessionRetry(reason: string): RelaySessionRetryKind {
  if (reason === 'quota_exhausted' || reason === 'insufficient_balance') return 'quota'
  if (reason === 'connection_failed') return 'connection'
  return 'stop'
}

/** CORE-0b: 接続断は即時寄り、購入操作待ちの枯渇は30秒起点の別cadenceにする。 */
export function relaySessionRetryDelayMs(
  kind: Exclude<RelaySessionRetryKind, 'stop'>,
  failures: number
): number {
  const baseMs = kind === 'quota' ? 30_000 : 1_000
  const maxMs = kind === 'quota' ? 120_000 : 30_000
  return Math.min(baseMs * 2 ** failures, maxMs)
}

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
