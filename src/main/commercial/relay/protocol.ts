import type { TranslationUpdate } from '@shared/types'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type { CommercialRunwaySnapshot } from '@shared/commercialLaunchProfile'
import {
  PRODUCT_TO_WIRE_V1,
  toWireV1,
  type WireLanguageCodeV1
} from '@shared/generated/languageCapabilities'
import type { SttEvent } from '../../pipeline/stt/SttProvider'
import type {
  CloudRelayAvailabilityState,
  CloudRelayMode,
  CloudRelayUnavailableReason
} from '../../cloudRelayContract'

export type RelayMode = CloudRelayMode
export type RelayUnavailableReason = CloudRelayUnavailableReason
export type RelayAvailabilityState = CloudRelayAvailabilityState
export type RelayLane = 'remote' | 'my'

export interface StartSessionInput {
  meetingId: string
  billingSource?: 'monthly' | 'prepaid'
  /** S11-6: POSTの唯一の認可元。current profile/settingsから再合成しない。 */
  cloudAttempt: RelayCloudAttemptEpoch
}

export interface StartSessionRequest {
  billing_source: 'monthly' | 'prepaid'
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
  const billingSource = input.billingSource === undefined ? 'monthly' : input.billingSource
  if (billingSource !== 'monthly' && billingSource !== 'prepaid') throw new Error('invalid_billing_source')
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
    billing_source: billingSource,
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

export type RelayQueueAdmission =
  | { readonly accepted: true; readonly queuedItems: number; readonly queuedBytes: number }
  | { readonly accepted: false; readonly reason: 'item_too_large' | 'capacity' | 'expired'; readonly queuedItems: number; readonly queuedBytes: number }

interface PendingRelayEpochPcm extends RelayEpochPcm {
  readonly enqueuedAt: number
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
  private readonly pending: PendingRelayEpochPcm[] = []
  private readonly emittedGaps = new Set<string>()
  private queuedBytes = 0

  constructor(private readonly limits: {
    maxItems: number
    maxBytes: number
    maxAgeMs: number
    now(): number
  } = { maxItems: 128, maxBytes: 1_048_576, maxAgeMs: 5_000, now: () => Date.now() }) {}

  push(item: RelayEpochPcm): RelayQueueAdmission {
    if (this.evictExpired()) {
      return { accepted: false, reason: 'expired', queuedItems: this.pending.length, queuedBytes: this.queuedBytes }
    }
    if (item.pcm.byteLength > this.limits.maxBytes) {
      return { accepted: false, reason: 'item_too_large', queuedItems: this.pending.length, queuedBytes: this.queuedBytes }
    }
    if (this.pending.length >= this.limits.maxItems || this.queuedBytes + item.pcm.byteLength > this.limits.maxBytes) {
      return { accepted: false, reason: 'capacity', queuedItems: this.pending.length, queuedBytes: this.queuedBytes }
    }
    const pcm = Buffer.from(item.pcm)
    this.pending.push({ ...item, pcm, enqueuedAt: this.limits.now() })
    this.queuedBytes += pcm.byteLength
    return { accepted: true, queuedItems: this.pending.length, queuedBytes: this.queuedBytes }
  }

  clear(): void {
    this.pending.length = 0
    this.queuedBytes = 0
    this.emittedGaps.clear()
  }

  drain(
    meetingId: string,
    fromActiveEpoch: number,
    toActiveEpoch: number
  ): { readonly items: RelayEpochPcm[]; readonly gaps: LanguageSwitchCloudGap[] } {
    const items: RelayEpochPcm[] = []
    const gapLanes = new Set<RelayLane>()
    const keep: PendingRelayEpochPcm[] = []
    const threshold = this.limits.now() - this.limits.maxAgeMs
    for (const item of this.pending) {
      if (item.enqueuedAt < threshold) gapLanes.add(item.lane)
      else if (item.activeEpoch === toActiveEpoch) items.push(item)
      else if (item.activeEpoch === fromActiveEpoch) gapLanes.add(item.lane)
      else if (item.activeEpoch > toActiveEpoch) keep.push(item)
    }
    this.pending.length = 0
    this.pending.push(...keep)
    this.queuedBytes = keep.reduce((total, item) => total + item.pcm.byteLength, 0)
    const gaps: LanguageSwitchCloudGap[] = []
    for (const lane of gapLanes) {
      const key = `${meetingId}\u0000${fromActiveEpoch}\u0000${toActiveEpoch}\u0000${lane}`
      if (this.emittedGaps.has(key)) continue
      this.emittedGaps.add(key)
      gaps.push({ type: 'language_switch_cloud_gap', meetingId, fromActiveEpoch, toActiveEpoch, lane })
    }
    return { items, gaps }
  }

  private evictExpired(): boolean {
    const threshold = this.limits.now() - this.limits.maxAgeMs
    if (this.pending.length === 0 || this.pending[0].enqueuedAt >= threshold) return false
    const before = this.pending.length
    const keep = this.pending.filter((item) => item.enqueuedAt >= threshold)
    this.pending.length = 0
    this.pending.push(...keep)
    this.queuedBytes = keep.reduce((total, item) => total + item.pcm.byteLength, 0)
    return keep.length !== before
  }
}

export interface RelaySessionReference {
  session_id: string
  meeting_id: string
  ws_url: string
  protocol_version: 1
  session_generation: number
  /** engine内部だけで保持するHTTP API origin。wire DTOには含めない。 */
  apiOrigin?: string
}

/** Immutable reservation policy returned only by POST /api/sessions. */
export interface RelayStartedSessionReference extends RelaySessionReference {
  readonly runway: CommercialRunwaySnapshot
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'
const isNonEmptyString = (value: unknown): value is string => isString(value) && value.length > 0
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isNonNegativeNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
const isNonNegativeInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0
const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1
const isOneOf = <T extends string | number>(value: unknown, allowed: readonly T[]): value is T =>
  allowed.includes(value as T)
const relayWireLanguages: ReadonlySet<string> = new Set(Object.values(PRODUCT_TO_WIRE_V1))
const isRelayWireLanguage = (value: unknown): value is WireLanguageCodeV1 =>
  isString(value) && relayWireLanguages.has(value)

const secureWebSocketOrigin = (value: string): string | null => {
  try {
    const url = new URL(value)
    if (
      (url.protocol !== 'wss:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== '' ||
      url.search !== '' ||
      url.hash !== ''
    ) return null
    url.protocol = 'https:'
    return url.origin
  } catch {
    return null
  }
}

/** Bearerを付けるrelay URLはHTTPS相当かつAPI origin/明示allowlist内だけを許可する。 */
export function validateRelayWsUrl(
  value: unknown,
  apiUrl?: string,
  allowedOrigins: readonly string[] = []
): value is string {
  if (!isString(value)) return false
  const wsOrigin = secureWebSocketOrigin(value)
  if (!wsOrigin) return false
  const allowed = new Set<string>()
  if (apiUrl) {
    try {
      const api = new URL(apiUrl)
      if (api.protocol !== 'https:' || api.username !== '' || api.password !== '') return false
      allowed.add(api.origin)
    } catch {
      return false
    }
  }
  for (const origin of allowedOrigins) {
    const normalized = secureWebSocketOrigin(origin)
    if (normalized) allowed.add(normalized)
  }
  return allowed.size === 0 || allowed.has(wsOrigin)
}

/** OpenAPI SessionReference/Sessionの共通5項を検証し、余分な応答項目を落とす。 */
export function decodeRelaySessionReference(
  value: unknown,
  apiUrl?: string,
  allowedWsOrigins: readonly string[] = []
): RelaySessionReference {
  if (
    !isRecord(value) ||
    !isString(value.session_id) ||
    !UUID.test(value.session_id) ||
    !isNonEmptyString(value.meeting_id) ||
    !validateRelayWsUrl(value.ws_url, apiUrl, allowedWsOrigins) ||
    value.protocol_version !== 1 ||
    !isNonNegativeInteger(value.session_generation)
  ) throw new Error('protocol_error')
  return {
    session_id: value.session_id,
    meeting_id: value.meeting_id,
    ws_url: value.ws_url,
    protocol_version: 1,
    session_generation: value.session_generation,
    ...(apiUrl === undefined ? {} : { apiOrigin: new URL(apiUrl).origin })
  }
}

export function decodeRelayStartedSessionReference(
  value: unknown,
  apiUrl?: string,
  allowedWsOrigins: readonly string[] = [],
  dedicated = false
): RelayStartedSessionReference {
  const session = decodeRelaySessionReference(value, apiUrl, allowedWsOrigins)
  if (isRecord(value) && value.billing_profile === 'dedicated_input_audio_v1') {
    if (!isOneOf(value.billing_source, ['monthly', 'prepaid'] as const) ||
      !isNonEmptyString(value.rate_version) || !/^[A-Za-z0-9_-]{1,80}$/.test(value.rate_version) ||
      value.meter_unit !== 'audio_ms' || !isRecord(value.runway) ||
      !isPositiveInteger(value.runway.input_window_seconds) ||
      !isPositiveInteger(value.runway.refill_at_remaining_seconds) ||
      value.runway.refill_at_remaining_seconds >= value.runway.input_window_seconds ||
      value.runway.max_transfer_realtime_multiplier !== 4) throw new Error('protocol_error')
    return { ...session, runway: Object.freeze({
      billingProfile: 'dedicated_input_audio_v1', billingSource: value.billing_source,
      rateVersion: value.rate_version, meterUnit: 'audio_ms',
      inputWindowSeconds: value.runway.input_window_seconds,
      refillAtRemainingSeconds: value.runway.refill_at_remaining_seconds,
      maxTransferRealtimeMultiplier: 4
    }) }
  }
  if (dedicated || (isRecord(value) && value.billing_profile !== undefined)) throw new Error('protocol_error')
  if (!isRecord(value) || !isNonEmptyString(value.rate_card_version) || !isRecord(value.runway) ||
    !isPositiveInteger(value.runway.input_window_seconds) ||
    !isPositiveInteger(value.runway.refill_interval_seconds) ||
    !isPositiveInteger(value.runway.response_holds) ||
    value.runway.max_transfer_realtime_multiplier !== 4 ||
    !isRecord(value.warning_thresholds) ||
    value.warning_thresholds.pre_session_minutes !== 90 ||
    !Array.isArray(value.warning_thresholds.in_session_minutes) ||
    value.warning_thresholds.in_session_minutes.length !== 3 ||
    value.warning_thresholds.in_session_minutes[0] !== 20 ||
    value.warning_thresholds.in_session_minutes[1] !== 10 ||
    value.warning_thresholds.in_session_minutes[2] !== 5 ||
    !isRecord(value.warning_thresholds.purchase_prompt) ||
    !Array.isArray(value.warning_thresholds.purchase_prompt.remaining_minutes) ||
    value.warning_thresholds.purchase_prompt.remaining_minutes.length !== 1 ||
    value.warning_thresholds.purchase_prompt.remaining_minutes[0] !== 10 ||
    value.warning_thresholds.purchase_prompt.on_exhaustion !== true
  ) throw new Error('protocol_error')
  return {
    ...session,
    runway: Object.freeze({
      rateCardVersion: value.rate_card_version,
      inputWindowSeconds: value.runway.input_window_seconds,
      refillIntervalSeconds: value.runway.refill_interval_seconds,
      responseHolds: value.runway.response_holds,
      maxTransferRealtimeMultiplier: 4,
      warningThresholds: Object.freeze({
        preSessionMinutes: 90,
        inSessionMinutes: Object.freeze([20, 10, 5] as const),
        purchasePrompt: Object.freeze({
          remainingMinutes: Object.freeze([10] as const),
          onExhaustion: true as const
        })
      })
    })
  }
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
  language: WireLanguageCodeV1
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

/** AsyncAPI `DegradedPayload.reason`; `recovered` closes a failure streak. */
export const RELAY_DEGRADED_REASONS = ['ceiling', 'exposure_gate', 'reserve_failed', 'backpressure', 'recovered'] as const
export type RelayDegradedReason = (typeof RELAY_DEGRADED_REASONS)[number]

/**
 * S66-3: a server-side reservation failure is an unavailable reason, not a connection loss.
 * S67-1: `backpressure` (server queue over soft max) is the same class: transient, server announces `recovered`.
 */
export function relayDegradedReasonToUnavailable(
  reason: Exclude<RelayDegradedReason, 'recovered'>
): Extract<RelayUnavailableReason, 'cost_ceiling' | 'exposure_gate' | 'reserve_failed' | 'backpressure'> {
  if (reason === 'ceiling') return 'cost_ceiling'
  return reason
}

const replayEnvelope = (event: Record<string, unknown>): boolean =>
  isPositiveInteger(event.seq) && isNonNegativeInteger(event.session_generation)

const lane = (value: unknown): value is RelayLane => isOneOf(value, ['remote', 'my'] as const)

const base64 = (value: unknown): value is string => {
  if (!isString(value) || value.length % 4 !== 0) return false
  return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)
}

const usageKeys = new Set([
  'input_audio_seconds',
  'output_audio_seconds',
  'input_text_tokens',
  'input_text_tokens_cached',
  'input_audio_tokens',
  'input_audio_tokens_cached',
  'output_text_tokens',
  'output_audio_tokens',
  'total_tokens'
])

const validUsage = (value: unknown): boolean => {
  if (!isRecord(value) || Object.keys(value).some((key) => !usageKeys.has(key))) return false
  for (const [key, item] of Object.entries(value)) {
    if (key.endsWith('_seconds')) {
      if (!isNonNegativeNumber(item)) return false
    } else if (!isNonNegativeInteger(item)) return false
  }
  return true
}

const validUsageEvidence = (event: Record<string, unknown>): boolean => {
  if (
    !replayEnvelope(event) ||
    !isString(event.usage_event_id) ||
    !UUID.test(event.usage_event_id) ||
    !isOneOf(event.meter_kind, ['tick', 'response'] as const) ||
    !isOneOf(event.meter_basis, [
      'input_audio_seconds',
      'output_audio_seconds',
      'sum_input_output_audio_seconds',
      'provider_reported_billable_seconds'
    ] as const) ||
    !isOneOf(event.evidence_state, ['actual', 'unavailable'] as const) ||
    !isOneOf(event.charge_basis, ['actual', 'est_fallback', 'dr_replay', 'dr_provider_estimate'] as const) ||
    !validUsage(event.usage)
  ) return false
  return event.meter_kind === 'response'
    ? isPositiveInteger(event.applies_to_seq)
    : isNonNegativeInteger(event.audio_from_ms) && isNonNegativeInteger(event.audio_to_ms)
}

const serverEventValidators: Record<string, (event: Record<string, unknown>) => boolean> = {
  session_ready: (event) =>
    event.protocol_version === 1 &&
    isString(event.session_id) && UUID.test(event.session_id) &&
    isNonEmptyString(event.meeting_id) &&
    isNonNegativeInteger(event.session_generation) &&
    isNonNegativeInteger(event.last_acked_seq) &&
    isPositiveInteger(event.replay_from_seq) &&
    isPositiveInteger(event.lease_ttl_seconds) &&
    isPositiveInteger(event.heartbeat_timeout_seconds),
  stt_result: (event) =>
    replayEnvelope(event) &&
    isString(event.utterance_id) &&
    lane(event.lane) &&
    isString(event.text) &&
    isBoolean(event.is_final) &&
    (event.language === undefined || isString(event.language)) &&
    (event.speaker === undefined || isString(event.speaker)) &&
    isNonNegativeNumber(event.start_ms) &&
    (event.end_ms === undefined || isNonNegativeNumber(event.end_ms)),
  translation_result: (event) =>
    replayEnvelope(event) &&
    isString(event.segment_id) &&
    lane(event.lane) &&
    isRelayWireLanguage(event.language) &&
    isString(event.text) &&
    isBoolean(event.done),
  audio_out: (event) =>
    isNonNegativeInteger(event.session_generation) &&
    event.lane === 'my' &&
    isNonEmptyString(event.response_id) &&
    base64(event.data) &&
    event.encoding === 'pcm_s16le' &&
    event.sample_rate_hz === 24_000 &&
    event.channels === 1,
  usage_evidence: validUsageEvidence,
  quota_warning: (event) =>
    replayEnvelope(event) &&
    isNonNegativeInteger(event.remaining_seconds) &&
    isOneOf(event.level, [20, 10, 5] as const),
  purchase_prompt: (event) =>
    replayEnvelope(event) &&
    isNonNegativeInteger(event.remaining_seconds) &&
    isOneOf(event.level, [10, 0] as const) &&
    event.checkout_hint === 'pack',
  quota_exhausted: (event) => replayEnvelope(event) && (event.reason === undefined || isNonEmptyString(event.reason)),
  session_ended: (event) =>
    isNonNegativeInteger(event.session_generation) &&
    isOneOf(event.reason, [
      'normal',
      'quota_exhausted',
      'frozen',
      'heartbeat_lost',
      'idle_timeout',
      'max_duration',
      'error',
      'replaced',
      'superseded'
    ] as const),
  translation_gap: (event) =>
    replayEnvelope(event) &&
    isNonNegativeInteger(event.from_ms) &&
    isNonNegativeInteger(event.to_ms) &&
    event.reason === 'watermark_recovery_unavailable',
  degraded: (event) =>
    replayEnvelope(event) &&
    isOneOf(event.reason, RELAY_DEGRADED_REASONS),
  delivery_challenge: (event) =>
    replayEnvelope(event) &&
    isString(event.usage_event_id) && UUID.test(event.usage_event_id) &&
    isNonNegativeInteger(event.usage_generation) &&
    isPositiveInteger(event.applies_to_seq) &&
    isNonNegativeInteger(event.provided_duration_ms) &&
    (event.provided_duration_ms as number) <= 21_600_000
}

/** unknown typeは前方互換のためnull、既知typeの契約違反はprotocol_error。 */
export function decodeRelayServerEvent(event: Record<string, unknown>): Record<string, unknown> | null {
  if (!isString(event.type)) throw new Error('protocol_error')
  const validate = serverEventValidators[event.type]
  if (!validate) return null
  if (!validate(event)) throw new Error('protocol_error')
  return event
}

const replayableTypes = new Set([
  'stt_result',
  'translation_result',
  'usage_evidence',
  'quota_warning',
  'purchase_prompt',
  'quota_exhausted',
  'translation_gap',
  'delivery_challenge',
  'degraded'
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

/** logical sessionを跨いで受信最大seqと、直近再送窓の完全payloadを保持する。 */
export class RelaySequenceTracker {
  private maxReceived = 0
  private readonly payloadBySeq = new Map<number, string>()

  constructor(private readonly maxRetainedPayloads = 256) {
    if (!Number.isSafeInteger(maxRetainedPayloads) || maxRetainedPayloads < 1) {
      throw new Error('invalid_relay_replay_window')
    }
  }

  get lastAckedSeq(): number {
    return this.maxReceived
  }

  get retainedPayloadCount(): number {
    return this.payloadBySeq.size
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
    if (previous === undefined && numericSeq <= this.maxReceived) throw new Error('seq_integrity')
    this.payloadBySeq.set(numericSeq, payload)
    this.maxReceived = Math.max(this.maxReceived, numericSeq)
    while (this.payloadBySeq.size > this.maxRetainedPayloads) {
      const oldest = this.payloadBySeq.keys().next().value as number | undefined
      if (oldest === undefined) break
      this.payloadBySeq.delete(oldest)
    }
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

export type RelayAvailabilityEvent =
  | { type: 'configured' }
  | { type: 'disabled' }
  | { type: 'ready' }
  | { type: 'unavailable'; reason: RelayUnavailableReason }

/** S32型フェイルオープンの純状態機械。configuredは接続済みの証明ではない。 */
export function reduceRelayAvailability(
  state: RelayAvailabilityState = { configured: false, available: false, reason: null },
  event: RelayAvailabilityEvent
): RelayAvailabilityState {
  switch (event.type) {
    case 'configured':
      return { configured: true, available: false, reason: null }
    case 'disabled':
      return { configured: false, available: false, reason: null }
    case 'ready':
      return state.configured ? { configured: true, available: true, reason: null } : state
    case 'unavailable':
      return { ...state, available: false, reason: event.reason }
  }
}
