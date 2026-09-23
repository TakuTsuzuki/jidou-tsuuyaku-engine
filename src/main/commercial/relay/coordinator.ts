import { relayStopReason } from '@shared/billing/tokenBilling'
import { boostSttLanes, usesLocalBoostStt } from '@shared/boostSttPolicy'
import { downsample24to16 } from '@shared/pcm'
import type { Lang, ListenOptions, TranslationUpdate } from '@shared/types'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type { CommercialRunwaySnapshot } from '@shared/commercialLaunchProfile'
import type {
  CommercialRelayHooks,
  CommercialRelayPort,
  CommercialRelayUiEvent,
  RelayCleanupReceipt
} from '../../editionBridge'
import type { SttProvider, SttSession, SttSessionOptions } from '../../pipeline/stt/SttProvider'
import type { TranslationProvider } from '../../pipeline/translate/Translator'
import type {
  RealtimeCallbacks,
  RealtimeTranslationSession
} from '../../pipeline/translate/realtimeSpeech'
import type { CommercialController } from '../auth'
import { commercialRuntimeConfig, type CommercialRuntimeConfig } from '../config'
import { RelayClient, type RelayClientOptions } from './client'
import { RelaySessionApi, type RelaySessionApiOptions } from './http'
import {
  decideRelaySessionRetry,
  mapRelaySttResult,
  mapRelayTranslationResult,
  relayDegradedReasonToUnavailable,
  type RelayDegradedReason,
  decideRelaySessionEnded,
  relaySessionRetryDelayMs,
  RelayEpochPcmQueue,
  reduceRelayAvailability,
  type RelayAvailabilityState,
  type RelayLane,
  type RelayMode,
  type RelaySessionReference,
  type RelayStartedSessionReference,
  type RelaySttResult,
  type RelayTranslationResult,
  type RelayUnavailableReason
} from './protocol'

type RelayCoordinatorApi = {
  start(input: Parameters<RelaySessionApi['start']>[0]): Promise<RelayStartedSessionReference>
  active?(): Promise<RelaySessionReference | null>
  activeForCleanup?(): Promise<RelaySessionReference | null>
  end(sessionId: string): Promise<void>
  abortAll?(): void
}
type RelayCoordinatorClient = Pick<RelayClient, 'start' | 'stop' | 'sendAudio' | 'flush'>

export interface CommercialRelayCoordinatorDependencies {
  runtimeConfig(): CommercialRuntimeConfig | null
  createApi(options: RelaySessionApiOptions): RelayCoordinatorApi
  createClient(options: RelayClientOptions): RelayCoordinatorClient
}

const EFFECT_ZERO_PREVIEW_CONFIG: CommercialRuntimeConfig = Object.freeze({
  releaseTargetId: 'commercial-100',
  dependencyReleaseTargetId: 'commercial-live-initial',
  contractId: 'Commercial100',
  environmentAuthorityPointer: 'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100',
  relayOrigins: [],
  apiUrl: 'https://commercial-ui-preview.invalid',
  supabaseUrl: 'https://commercial-ui-preview.invalid',
  supabaseAnonKey: 'effect-zero-preview',
  environment: 'live',
  credentialIssuerId: 'effect-zero-preview',
  accountRef: 'effect-zero-preview',
  credentialMetadataSha256: '0'.repeat(64),
  endpointMetadataSha256: '0'.repeat(64)
})

const EFFECT_ZERO_PREVIEW_RUNWAY: CommercialRunwaySnapshot = Object.freeze({
  rateCardVersion: 'effect-zero-preview',
  inputWindowSeconds: 60,
  refillIntervalSeconds: 5,
  responseHolds: 2,
  maxTransferRealtimeMultiplier: 4,
  warningThresholds: Object.freeze({
    preSessionMinutes: 90,
    inSessionMinutes: Object.freeze([20, 10, 5] as const),
    purchasePrompt: Object.freeze({
      remainingMinutes: Object.freeze([10] as const),
      onExhaustion: true
    })
  })
})

interface SttRegistration {
  readonly id: number
  readonly lane: RelayLane
  readonly opts: SttSessionOptions
  readonly activeEpoch: number
  closed: boolean
  failed: boolean
}

const noopHooks: CommercialRelayHooks = {
  onMessage: () => undefined,
  onUiEvent: () => undefined,
  onAvailability: () => undefined,
  onCloudLaneStopped: () => undefined
}

/** Unavailable reasons announced by the server's `degraded` event (S66-3); only these are closed by `recovered`. */
const SERVER_DEGRADED_REASONS: ReadonlySet<string> = new Set(['cost_ceiling', 'exposure_gate', 'reserve_failed', 'backpressure'])

function sameCloudAttempt(
  left: RelayCloudAttemptEpoch | null,
  right: RelayCloudAttemptEpoch | null
): boolean {
  if (!left || !right) return left === right
  return (
    left.activeEpoch === right.activeEpoch &&
    left.catalog.catalogRevision === right.catalog.catalogRevision &&
    left.catalog.catalogManifestSha256 === right.catalog.catalogManifestSha256 &&
    left.pair.myLanguage === right.pair.myLanguage &&
    left.pair.meetingLanguage === right.pair.meetingLanguage &&
    left.mode === right.mode &&
    left.path === right.path &&
    left.directionalCapabilityIds[0] === right.directionalCapabilityIds[0] &&
    left.directionalCapabilityIds[1] === right.directionalCapabilityIds[1]
  )
}

function pinRunway(value: CommercialRunwaySnapshot): CommercialRunwaySnapshot {
  if (value.billingProfile === 'dedicated_input_audio_v1') return Object.freeze({ ...value })
  return Object.freeze({
    rateCardVersion: value.rateCardVersion,
    inputWindowSeconds: value.inputWindowSeconds,
    refillIntervalSeconds: value.refillIntervalSeconds,
    responseHolds: value.responseHolds,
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

function sameRunway(left: CommercialRunwaySnapshot, right: CommercialRunwaySnapshot): boolean {
  if (left.billingProfile === 'dedicated_input_audio_v1' || right.billingProfile === 'dedicated_input_audio_v1') {
    return left.billingProfile === 'dedicated_input_audio_v1' && right.billingProfile === 'dedicated_input_audio_v1' &&
      left.billingSource === right.billingSource && left.rateVersion === right.rateVersion &&
      left.meterUnit === right.meterUnit && left.inputWindowSeconds === right.inputWindowSeconds &&
      left.refillAtRemainingSeconds === right.refillAtRemainingSeconds &&
      left.maxTransferRealtimeMultiplier === right.maxTransferRealtimeMultiplier
  }
  return left.rateCardVersion === right.rateCardVersion &&
    left.inputWindowSeconds === right.inputWindowSeconds &&
    left.refillIntervalSeconds === right.refillIntervalSeconds &&
    left.responseHolds === right.responseHolds &&
    left.maxTransferRealtimeMultiplier === right.maxTransferRealtimeMultiplier &&
    left.warningThresholds.preSessionMinutes === right.warningThresholds.preSessionMinutes &&
    left.warningThresholds.inSessionMinutes.every((value, index) =>
      value === right.warningThresholds.inSessionMinutes[index]
    ) &&
    left.warningThresholds.purchasePrompt.remainingMinutes[0] ===
      right.warningThresholds.purchasePrompt.remainingMinutes[0] &&
    left.warningThresholds.purchasePrompt.onExhaustion ===
      right.warningThresholds.purchasePrompt.onExhaustion
}

async function bounded<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('relay_operation_deadline_exceeded')), milliseconds)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 1 meeting = 1 logical relay sessionの所有者。Listen/Speakのfacadeはsession再作成を跨いで残り、
 * mode/language変更時だけ同じmeeting_idでHTTP sessionを張り替える。
 */
export class CommercialRelayCoordinator implements CommercialRelayPort {
  readonly sttProvider: SttProvider
  readonly translationProvider: TranslationProvider
  readonly realtimeFactory = (
    _targetLang: Lang,
    callbacks: RealtimeCallbacks
  ): RealtimeTranslationSession => this.createRealtimeSession(callbacks)

  private hooks = noopHooks
  private state: RelayAvailabilityState
  private api: RelayCoordinatorApi | null = null
  private client: RelayCoordinatorClient | null = null
  private meetingId: string | null = null
  /** Q20: first accepted POST /sessions response owns the whole meeting's immutable rate/runway. */
  private meetingRunway: CommercialRunwaySnapshot | null = null
  private cloudAttempt: RelayCloudAttemptEpoch | null = null
  private mode: RelayMode = 'listen'
  private operation: Promise<boolean> = Promise.resolve(false)
  private operationPending = 0
  private registrationSeq = 0
  private readonly registrations = new Set<SttRegistration>()
  private readonly activeByLane = new Map<RelayLane, SttRegistration>()
  private readonly translationListeners = new Map<RelayLane, Set<(update: TranslationUpdate) => void>>()
  private realtime: RelayRealtimeSession | null = null
  private readonly queuedAudio = new RelayEpochPcmQueue()
  private readonly queuedFlush: Array<{ lane: RelayLane; activeEpoch: number }> = []
  private clientEpoch: number | null = null
  /** The attempt the current client was created for; recovery re-admission must use the same one. */
  private clientAttempt: RelayCloudAttemptEpoch | null = null
  private clientReady = false
  /** Audio/spend gate. Transport readiness alone never authorizes cloud effects. */
  private cloudEffectEpoch: number | null = null
  private lastReadyEpoch: number | null = null
  private sessionRetryTimer: ReturnType<typeof setTimeout> | null = null
  private sessionRetryFailures = 0
  private quotaRetryTimer: ReturnType<typeof setTimeout> | null = null
  private quotaRetryFailures = 0
  private readonly runtimeConfig: CommercialRelayCoordinatorDependencies['runtimeConfig']
  private readonly createApi: CommercialRelayCoordinatorDependencies['createApi']
  private readonly createClient: CommercialRelayCoordinatorDependencies['createClient']

  constructor(
    private readonly auth: CommercialController,
    dependencies: Partial<CommercialRelayCoordinatorDependencies> = {}
  ) {
    this.runtimeConfig = dependencies.runtimeConfig ?? commercialRuntimeConfig
    this.createApi = dependencies.createApi ?? ((options) => new RelaySessionApi(options))
    this.createClient = dependencies.createClient ?? ((options) => new RelayClient({
      ...options,
      onStopDrained: (summary) => {
        console.info(`[commercial-relay] stop drain: acked ${summary.acked} delivery challenge(s) in ${summary.waitedMs}ms${summary.timedOut ? ' (deadline)' : ''}`)
      }
    }))
    const configured = this.runtimeConfig() !== null
    this.state = reduceRelayAvailability(undefined, configured ? { type: 'configured' } : { type: 'disabled' })
    this.sttProvider = {
      name: 'commercial-relay-stt',
      start: (opts) => this.startStt(opts)
    }
    this.translationProvider = {
      name: 'commercial-relay-translation',
      subscribe: (lane, listener) => {
        const listeners = this.translationListeners.get(lane) ?? new Set()
        listeners.add(listener)
        this.translationListeners.set(lane, listeners)
        return () => listeners.delete(listener)
      }
    }
  }

  configured(): boolean {
    return this.state.configured
  }

  available(): boolean {
    return this.state.available && this.clientReady &&
      (this.client !== null || this.localSttOnly())
  }

  /** No relay reservation is needed for listen when both STT lanes stay on-device. */
  private localSttOnly(): boolean {
    if (!this.cloudAttempt || this.mode !== 'listen') return false
    const lanes = boostSttLanes(this.cloudAttempt.pair)
    return lanes.remoteStt === 'local' && lanes.myStt === 'local'
  }

  setHooks(hooks: CommercialRelayHooks): void {
    this.hooks = hooks
    hooks.onAvailability(this.state)
  }

  /** Source is immutable for a logical operation, including WS reconnection. */
  operationFunding: Readonly<{ source: 'monthly' | 'prepaid' }> = { source: 'monthly' }

  startMeeting(meetingId: string, cloudAttempt: RelayCloudAttemptEpoch, funding: { readonly source: 'monthly' | 'prepaid' } = { source: 'monthly' }): Promise<boolean> {
    this.operationFunding = Object.freeze({ source: funding.source })
    this.resetSessionRetries()
    if (this.dedicated() || this.meetingId !== meetingId) this.meetingRunway = null
    this.meetingId = meetingId
    this.cloudAttempt = cloudAttempt
    this.mode = cloudAttempt.mode === 'simultaneous' ? 'simul' : cloudAttempt.mode
    return this.replaceSession()
  }

  async setCloudAttempt(cloudAttempt: RelayCloudAttemptEpoch | null): Promise<boolean> {
    if (!cloudAttempt) {
      await this.revokeCloudAttemptStrict()
      return false
    }
    const changed = !sameCloudAttempt(this.cloudAttempt, cloudAttempt)
    this.cloudAttempt = cloudAttempt
    this.mode = cloudAttempt.mode === 'simultaneous' ? 'simul' : cloudAttempt.mode
    if (!changed) return Promise.resolve(this.available())
    if (!this.meetingId || !this.configured()) return Promise.resolve(false)
    // quota待ちの30秒cadenceは前倒ししない。timer発火時にcurrent attemptを取る。
    if (this.state.reason === 'quota_exhausted') return Promise.resolve(false)
    return this.replaceSession()
  }

  currentCloudAttempt(): RelayCloudAttemptEpoch | null {
    return this.cloudAttempt
  }

  stopForExternalFailure(reason: 'quota_exhausted' | 'forbidden'): void {
    // A failure from another required Boost lane (currently metered minutes)
    // revokes this relay's PCM/flush authority synchronously. Session DELETE
    // remains owned by the normal strict Local cleanup boundary.
    this.client?.stop()
    this.queuedAudio.clear()
    this.queuedFlush.length = 0
    this.degrade(reason, reason === 'quota_exhausted' && !this.dedicated() ? 'automatic' : 'none')
    // A quota fact retains the selected attempt and uses the same bounded
    // cadence/credited wake as relay-originated exhaustion. Forbidden is a
    // terminal account-policy fact; its caller performs strict cleanup.
    if (reason === 'quota_exhausted') this.scheduleQuotaRetry()
  }

  /** T103 consumer passes the single lock-snapshot it obtained for this credited wake. */
  wakeQuotaRecovery(cloudAttempt: RelayCloudAttemptEpoch | null): Promise<boolean> {
    if (this.dedicated() || !cloudAttempt ||
      !this.meetingId ||
      this.state.reason !== 'quota_exhausted' ||
      this.operationPending > 0 ||
      !sameCloudAttempt(this.cloudAttempt, cloudAttempt)) {
      return Promise.resolve(false)
    }
    if (this.quotaRetryTimer) clearTimeout(this.quotaRetryTimer)
    this.quotaRetryTimer = null
    return this.replaceSession()
  }

  setMode(mode: RelayMode): Promise<boolean> {
    if (!this.configured() || !this.meetingId) return Promise.resolve(false)
    if (mode === this.mode && this.available()) return Promise.resolve(true)
    // mode-only変更も新application ID/epochが必要。旧のmode単独経路でtupleを再合成しない。
    return Promise.resolve(false)
  }

  setLanguages(langs: ListenOptions): Promise<boolean> {
    const attempt = this.cloudAttempt
    if (!attempt) return Promise.resolve(false)
    const meeting = attempt.pair.meetingLanguage === 'zh-Hans' ? 'zh' : attempt.pair.meetingLanguage
    const mine = attempt.pair.myLanguage === 'zh-Hans' ? 'zh' : attempt.pair.myLanguage
    return Promise.resolve(langs.meetingLang === meeting && langs.myLang === mine && this.available())
  }

  async stopMeeting(): Promise<RelayCleanupReceipt> {
    const receipt = await this.revokeCloudAttemptStrict()
    this.meetingId = null
    this.meetingRunway = null
    this.lastReadyEpoch = null
    return receipt
  }

  dispose(): void {
    this.resetSessionRetries()
    this.api?.abortAll?.()
    this.client?.stop()
    this.client = null
    this.clientAttempt = null
    this.currentSessionId = null
    this.hooks.onUiEvent({ type: 'runway_unavailable' })
    this.meetingId = null
    this.meetingRunway = null
    this.registrations.clear()
    this.activeByLane.clear()
    this.translationListeners.clear()
    this.realtime = null
    this.cloudAttempt = null
    this.clientEpoch = null
    this.clientReady = false
    this.cloudEffectEpoch = null
    this.lastReadyEpoch = null
    this.queuedAudio.clear()
    this.queuedFlush.length = 0
  }

  private currentSessionId: string | null = null

  /**
   * Privacy/spend commit barrier shared by explicit Local, meeting end and
   * account teardown. It retains reconciliation identity on failure so the
   * same leaving transaction can retry; process disposal has a separate
   * best-effort path in dispose().
   */
  private async revokeCloudAttemptStrict(): Promise<RelayCleanupReceipt> {
    this.resetSessionRetries()
    const api = this.api
    const meetingId = this.meetingId
    const knownSessionId = this.currentSessionId
    const pendingOperation = this.operation
    const endedSessionIds = new Set<string>()

    // Invalidate attempt authority before waiting so a late 201 cannot attach
    // a client or publish a new ready epoch.
    this.cloudAttempt = null
    api?.abortAll?.()
    this.client?.stop()
    this.client = null
    this.clientAttempt = null
    this.clientEpoch = null
    this.clientReady = false
    this.cloudEffectEpoch = null
    this.queuedAudio.clear()
    this.queuedFlush.length = 0
    this.hooks.onUiEvent({ type: 'runway_unavailable' })

    try {
      await bounded(pendingOperation, 10_000)
    } catch (error) {
      // A settled rejected operation must not poison every later cleanup
      // retry. Server reconciliation below remains possible because meeting
      // and session identity are retained until a successful receipt.
      if (this.operation === pendingOperation) this.operation = Promise.resolve(false)
      throw error
    }

    const end = async (sessionId: string): Promise<void> => {
      if (!api || endedSessionIds.has(sessionId)) return
      await api.end(sessionId)
      endedSessionIds.add(sessionId)
    }
    if (knownSessionId) await end(knownSessionId)

    // Abort can cross a server commit after the client loses the 201. The
    // server-authoritative active lookup is therefore part of the receipt,
    // not an optional diagnostic.
    if (api && meetingId && (api.activeForCleanup || api.active)) {
      const active = api.activeForCleanup
        ? await api.activeForCleanup()
        : await api.active!()
      if (active?.meeting_id === meetingId) await end(active.session_id)
    }

    this.currentSessionId = null
    return {
      kind: 'relay_cleanup_verified',
      meetingId,
      endedSessionIds: Object.freeze([...endedSessionIds])
    }
  }

  private dedicated(): boolean { return this.runtimeConfig()?.relayUrl !== undefined }

  private replaceSession(): Promise<boolean> {
    const funding = this.operationFunding
    const run = async (): Promise<boolean> => {
      this.clearSessionRetryTimers()
      const config = this.runtimeConfig()
      const meetingId = this.meetingId
      const attempt = this.cloudAttempt
      if (!config || !meetingId || !attempt) return false
      this.api ??= this.createApi({
        apiUrl: config.relayUrl ?? config.apiUrl,
        dedicated: config.relayUrl !== undefined,
        allowedWsOrigins: config.relayOrigins,
        accessToken: (refresh) => this.auth.relayAccessToken(refresh),
        cleanupAccessToken: () => this.auth.relayCleanupAccessToken()
      })
      const previousClient = this.client
      const previousId = this.currentSessionId
      this.client = null
      this.clientAttempt = null
      this.clientEpoch = null
      this.clientReady = false
      this.currentSessionId = null
      this.hooks.onUiEvent({ type: 'runway_unavailable' })
      previousClient?.stop()
      if (previousId) await this.api.end(previousId).catch(() => undefined)
      if (this.meetingId !== meetingId || !sameCloudAttempt(this.cloudAttempt, attempt)) return false

      if (this.localSttOnly()) {
        // Retain the real processing-owner admission/epoch checks, with no HTTP reservation or WS.
        this.clientAttempt = attempt
        this.admitReadyClient(null, attempt)
        return true
      }

      let session: RelayStartedSessionReference
      try {
        session = await this.api.start({
          meetingId,
          cloudAttempt: attempt,
          billingSource: funding.source
        })
      } catch (error) {
        // Explicit Local/OFF owns this cancellation. Do not turn an expected
        // abort into a degraded/retry fact that can revive the old attempt.
        if (this.meetingId !== meetingId || !sameCloudAttempt(this.cloudAttempt, attempt)) return false
        const reason = this.httpReason(error)
        const recoveringQuota = this.state.reason === 'quota_exhausted'
        if (config.relayUrl && reason === 'quota_exhausted') {
          this.hooks.onUiEvent({ type: 'quota_exhausted',
            reason: relayStopReason(error instanceof Error ? error.message : error) ?? 'quota_exhausted',
            billingSource: funding.source })
        }
        const retry = config.relayUrl ? 'stop' : decideRelaySessionRetry(reason)
        this.degrade(reason, retry === 'connection' || retry === 'quota' ? 'automatic' : 'none')
        if (retry === 'connection' && recoveringQuota) this.scheduleQuotaRetry()
        else if (retry === 'connection') this.scheduleSessionRetry()
        else if (retry === 'quota') this.scheduleQuotaRetry()
        return false
      }
      if (this.meetingId !== meetingId || !sameCloudAttempt(this.cloudAttempt, attempt)) {
        // A late 201 is still an owned reservation. Failure to revoke it must
        // fail the Local commit barrier instead of being hidden.
        await this.api.end(session.session_id)
        return false
      }
      if (this.meetingRunway && !sameRunway(this.meetingRunway, session.runway)) {
        await this.api.end(session.session_id).catch(() => undefined)
        this.degrade('protocol_error')
        return false
      }
      this.meetingRunway ??= pinRunway(session.runway)
      this.currentSessionId = session.session_id
      this.hooks.onUiEvent({ type: 'runway_snapshot', runway: this.meetingRunway })
      let client: RelayCoordinatorClient
      client = this.createClient({
        session,
        apiUrl: config.relayUrl ?? config.apiUrl,
        allowedWsOrigins: config.relayOrigins,
        accessToken: (refresh) => this.auth.relayAccessToken(refresh),
        onEvent: (event) => {
          if (this.client === client) this.handleEvent(event)
        },
        onUnavailable: (reason) => {
          if (this.client === client) this.degrade(reason,
            this.dedicated() && (reason === 'connection_failed' || reason === 'stale_token') ? 'automatic' : 'none')
        },
        onReady: () => this.admitReadyClient(client, attempt)
      })
      this.client = client
      this.clientAttempt = attempt
      this.clientEpoch = attempt.activeEpoch
      this.clientReady = false
      try {
        await bounded(client.start(), 8_000)
        this.sessionRetryFailures = 0
        this.quotaRetryFailures = 0
        return true
      } catch {
        // RelayClientはlogical sessionの再接続を継続する。会議開始側だけlocalへ即時縮退する。
        if (this.client === client && sameCloudAttempt(this.cloudAttempt, attempt)) {
          this.degrade('connection_failed', this.dedicated() ? 'automatic' : 'none')
        }
        return false
      }
    }
    this.operationPending += 1
    this.operation = this.operation.then(run, run).finally(() => {
      this.operationPending -= 1
    })
    return this.operation
  }

  private async startStt(opts: SttSessionOptions): Promise<SttSession> {
    if (usesLocalBoostStt(opts.language)) throw new Error('STT language requires on-device processing')
    if (!this.available()) throw new Error('Commercial relay is unavailable')
    if (opts.sampleRate !== 16_000) throw new Error(`relay requires PCM16/16kHz mono (received ${opts.sampleRate})`)
    const registration: SttRegistration = {
      id: ++this.registrationSeq,
      lane: opts.channel ?? 'remote',
      opts,
      activeEpoch: this.cloudAttempt?.activeEpoch ?? 0,
      closed: false,
      failed: false
    }
    this.registrations.add(registration)
    return {
      providesTranslations: true,
      sendAudio: (pcm16) => {
        if (registration.closed) return
        this.activeByLane.set(registration.lane, registration)
        this.sendAudio(registration.lane, pcm16, registration.activeEpoch)
      },
      flush: () => this.flush(registration.lane, registration.activeEpoch),
      close: async () => {
        registration.closed = true
        this.registrations.delete(registration)
        if (this.activeByLane.get(registration.lane) === registration) {
          this.activeByLane.delete(registration.lane)
        }
      }
    }
  }

  private createRealtimeSession(callbacks: RealtimeCallbacks): RelayRealtimeSession {
    if (!this.available()) throw new Error('Commercial relay is unavailable')
    const session = new RelayRealtimeSession(this, callbacks, this.cloudAttempt?.activeEpoch ?? 0)
    this.realtime = session
    return session
  }

  sendRealtime(pcm24: ArrayBuffer, owner: RelayRealtimeSession): void {
    if (this.realtime !== owner) return
    const input = new Int16Array(pcm24)
    const pcm16 = downsample24to16(input)
    this.sendAudio('my', Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength), owner.activeEpoch)
  }

  flushRealtime(owner: RelayRealtimeSession): void {
    if (this.realtime === owner) this.flush('my', owner.activeEpoch)
  }

  closeRealtime(owner: RelayRealtimeSession): void {
    if (this.realtime === owner) this.realtime = null
  }

  private sendAudio(lane: RelayLane, pcm: Buffer, activeEpoch: number): void {
    if (this.client && this.state.available && this.clientEpoch === activeEpoch && this.cloudEffectEpoch === activeEpoch) {
      this.client.sendAudio(lane, pcm)
    }
    else {
      const admission = this.queuedAudio.push({ activeEpoch, lane, pcm })
      if (!admission.accepted) {
        this.queuedAudio.clear()
        this.queuedFlush.length = 0
        this.degrade('backpressure')
      }
    }
  }

  /**
   * Transport-ready admission shared by the socket's session_ready and by the server's
   * degraded(recovered) (S66-3): the processing owner re-verifies the same attempt/epoch and only
   * then re-authorizes cloud effect. Never lends an older epoch's proof.
   */
  private admitReadyClient(client: RelayCoordinatorClient | null, attempt: RelayCloudAttemptEpoch): void {
    if (this.client !== client || !sameCloudAttempt(this.cloudAttempt, attempt)) return
    this.clientEpoch = attempt.activeEpoch
    this.clientReady = true
    this.setAvailability({ type: 'ready' })
    this.cloudEffectEpoch = null
    void Promise.resolve(this.hooks.onCloudAttemptReady?.(attempt.activeEpoch) ?? false)
      .then((accepted) => {
        // Local-only admissions have no client identity: the attempt must also still own the result.
        if (this.client !== client || !sameCloudAttempt(this.cloudAttempt, attempt) ||
          this.clientEpoch !== attempt.activeEpoch) return
        if (!accepted || !this.clientReady) {
          client?.stop()
          this.degrade('connection_failed')
          this.cloudEffectEpoch = null
          this.queuedAudio.clear()
          this.queuedFlush.length = 0
          return
        }
        this.cloudEffectEpoch = attempt.activeEpoch
        this.flushQueuedAudio(attempt.activeEpoch)
        this.lastReadyEpoch = attempt.activeEpoch
      })
      .catch((error) => {
        if (this.client !== client || !sameCloudAttempt(this.cloudAttempt, attempt) ||
          this.clientEpoch !== attempt.activeEpoch) return
        console.warn('[commercial-relay] processing owner rejected ready with an error', error)
        client?.stop()
        this.degrade('connection_failed')
        this.cloudEffectEpoch = null
        this.queuedAudio.clear()
        this.queuedFlush.length = 0
      })
  }

  /**
   * S66-3 AsyncAPI `degraded`: the server could not extend the forwarding reservation. The logical
   * session stays alive (already reserved runway keeps flowing), so the client is NOT stopped and no
   * session retry timer starts; the lanes fail over to on-device (S61) and the Boost blocker shows the
   * reason. `recovered` closes the streak and re-admits the same client/attempt.
   */
  private handleDegraded(reason: RelayDegradedReason): void {
    const client = this.client
    const attempt = this.clientAttempt
    if (!client || !attempt) return
    if (reason === 'recovered') {
      if (!SERVER_DEGRADED_REASONS.has(this.state.reason ?? '')) return
      this.admitReadyClient(client, attempt)
      return
    }
    this.degrade(relayDegradedReasonToUnavailable(reason))
  }

  private flush(lane: RelayLane, activeEpoch: number): void {
    if (this.client && this.state.available && this.clientEpoch === activeEpoch && this.cloudEffectEpoch === activeEpoch) {
      this.client.flush(lane)
    }
    else if (!this.queuedFlush.some((item) => item.lane === lane && item.activeEpoch === activeEpoch)) {
      if (this.queuedFlush.length >= 32) {
        this.queuedAudio.clear()
        this.queuedFlush.length = 0
        this.degrade('backpressure')
      } else {
        this.queuedFlush.push({ lane, activeEpoch })
      }
    }
  }

  private flushQueuedAudio(activeEpoch: number): void {
    const client = this.client
    const meetingId = this.meetingId
    if (!client || !meetingId || !this.state.available || this.clientEpoch !== activeEpoch ||
      this.cloudEffectEpoch !== activeEpoch) return
    const from = this.lastReadyEpoch ?? activeEpoch
    const drained = this.queuedAudio.drain(meetingId, from, activeEpoch)
    for (const item of drained.items) client.sendAudio(item.lane, item.pcm)
    for (const gap of drained.gaps) {
      this.hooks.onLanguageSwitchCloudGap?.(gap)
    }
    const flushes = this.queuedFlush.splice(0)
    for (const item of flushes) if (item.activeEpoch === activeEpoch) client.flush(item.lane)
  }

  private handleEvent(event: Record<string, unknown>): void {
    switch (event.type) {
      case 'stt_result': {
        const wire = event as unknown as RelaySttResult
        if (this.realtime && wire.lane === 'my' && this.mode !== 'listen') {
          this.realtime.onStt(wire)
        } else {
          const registration = this.activeByLane.get(wire.lane)
          if (registration && !registration.closed && !registration.failed &&
            registration.activeEpoch === this.cloudAttempt?.activeEpoch &&
            !usesLocalBoostStt(registration.opts.language)) {
            registration.opts.onEvent(mapRelaySttResult(wire))
          }
        }
        return
      }
      case 'translation_result': {
        const wire = event as unknown as RelayTranslationResult
        const update = mapRelayTranslationResult(wire)
        if (this.realtime && wire.lane === 'my' && this.mode !== 'listen') {
          this.realtime.onTranslation(wire)
        } else {
          const registration = this.activeByLane.get(wire.lane)
          if (!registration || registration.closed || registration.failed ||
            registration.activeEpoch !== this.cloudAttempt?.activeEpoch) return
          for (const listener of this.translationListeners.get(wire.lane) ?? []) listener(update)
        }
        return
      }
      case 'audio_out': {
        if (!this.realtime || event.lane !== 'my' || typeof event.data !== 'string') return
        if (event.encoding !== 'pcm_s16le' || event.sample_rate_hz !== 24_000 || event.channels !== 1) return
        this.realtime.onAudio(Buffer.from(event.data, 'base64'))
        return
      }
      case 'quota_warning':
        if (this.dedicated()) return
        this.uiEvent(event, `クラウド利用枠の残りは約${Math.ceil(Number(event.remaining_seconds) / 60)}分です`)
        return
      case 'purchase_prompt':
        if (this.dedicated()) return
        this.uiEvent(event, 'クラウド利用枠が少なくなりました。Commercialアカウントからpackを購入できます')
        return
      case 'usage_evidence':
        this.hooks.onUiEvent({ type: 'usage_evidence' })
        return
      case 'degraded':
        this.handleDegraded(event.reason as RelayDegradedReason)
        return
      case 'translation_gap':
        this.hooks.onUiEvent({ type: 'translation_gap' })
        this.hooks.onMessage('⚠ relay再接続中に復元できない通訳音声区間がありました')
        return
      case 'quota_exhausted':
        this.hooks.onUiEvent({ type: 'quota_exhausted',
          ...(this.dedicated() ? { reason: relayStopReason(event.reason) ?? 'quota_exhausted', billingSource: this.operationFunding.source } : {}) })
        this.client?.stop()
        this.degrade('quota_exhausted', this.dedicated() ? 'none' : 'automatic')
        this.scheduleQuotaRetry()
        return
      case 'session_ended':
        if (typeof event.reason !== 'string') return
        switch (decideRelaySessionEnded(event.reason)) {
          case 'connection_replaced':
            // 同一logical sessionは生存。RelayClientが1000 close後にbackoff再接続する。
            return
          case 'quota_exhausted':
            this.client?.stop()
            this.degrade('quota_exhausted', this.dedicated() ? 'none' : 'automatic')
            this.scheduleQuotaRetry()
            return
          case 'retry_session':
            this.client?.stop()
            this.degrade('connection_failed', this.dedicated() ? 'none' : 'automatic')
            this.scheduleSessionRetry()
            return
          case 'stop':
            this.client?.stop()
            this.degrade(event.reason === 'frozen' ? 'forbidden' : 'connection_failed')
            return
        }
        return
      default:
        return
    }
  }

  private uiEvent(event: Record<string, unknown>, message: string): void {
    const payload: CommercialRelayUiEvent = {
      type: event.type as 'quota_warning' | 'purchase_prompt',
      ...(typeof event.remaining_seconds === 'number' ? { remainingSeconds: event.remaining_seconds } : {}),
      ...(typeof event.level === 'number' ? { level: event.level } : {})
    }
    this.hooks.onUiEvent(payload)
    this.hooks.onMessage(message)
  }

  private degrade(reason: RelayUnavailableReason, retry: 'automatic' | 'none' = 'none'): void {
    // quota回復試行中の一時的な接続失敗は縮退理由を上書きしない。readyだけが回復させる。
    if (
      this.state.reason === 'quota_exhausted' &&
      (reason === 'connection_failed' || reason === 'stale_token')
    ) {
      reason = 'quota_exhausted'
    }
    const wasAvailable = this.state.available
    const previousReason = this.state.reason
    this.clientReady = false
    this.cloudEffectEpoch = null
    this.setAvailability({ type: 'unavailable', reason })
    const activeEpoch = this.cloudAttempt?.activeEpoch
    if (activeEpoch !== undefined) {
      this.hooks.onCloudAttemptFailed?.(
        activeEpoch,
        reason,
        (reason === 'connection_failed' || reason === 'stale_token' || reason === 'quota_exhausted' ||
          SERVER_DEGRADED_REASONS.has(reason)) &&
          (!this.dedicated() || retry === 'automatic' || SERVER_DEGRADED_REASONS.has(reason))
      )
    }
    if (wasAvailable) {
      for (const registration of this.registrations) {
        if (registration.closed || registration.failed) continue
        registration.failed = true
        registration.opts.onError(new Error(`relay unavailable: ${reason}`))
      }
      this.activeByLane.clear()
      this.realtime?.onError(`relay unavailable: ${reason}`)
      const copy =
        reason === 'quota_exhausted'
          ? '⚠ クラウド利用枠を使い切ったためクラウド処理を停止し、ローカル処理で会議を継続します'
          : SERVER_DEGRADED_REASONS.has(reason)
            ? '⚠ クラウド処理の上限に達したため端末内処理で会議を継続します。回復すると自動で戻ります'
            : '⚠ relayへ接続できないためクラウド処理を停止し、ローカル処理で会議を継続します'
      this.hooks.onMessage(copy)
    }
    // Stop authorization follows reason transitions, not only the coarse
    // available→unavailable edge. A quota/policy stop that arrives during an
    // outage must still revoke an older connection auto-resume token.
    // AP-94 (C-3): 再試行の有無を hook へ渡す。SERVER_DEGRADED は server が recovered を出すので automatic。
    const retryPolicy = SERVER_DEGRADED_REASONS.has(reason) ? 'automatic' : retry
    if (wasAvailable || previousReason !== reason) this.hooks.onCloudLaneStopped(reason, retryPolicy)
  }

  private setAvailability(event: Parameters<typeof reduceRelayAvailability>[1]): void {
    const next = reduceRelayAvailability(this.state, event)
    if (
      next.configured === this.state.configured &&
      next.available === this.state.available &&
      next.reason === this.state.reason
    ) return
    this.state = next
    this.hooks.onAvailability(next)
  }

  private httpReason(error: unknown): RelayUnavailableReason {
    const code = error instanceof Error ? error.message : String(error)
    if (relayStopReason(code)) return 'quota_exhausted'
    if (code === 'protocol_error') return 'protocol_error'
    if (code === 'stale_token') return 'stale_token'
    if (code === 'forbidden' || code === 'frozen') return 'forbidden'
    // S67-2: both wait for a user action (accept terms / buy a plan), mirroring boostEntryFromCommercialError.
    if (code === 'consent_required') return 'consent_required'
    if (code === 'quota_exhausted' || code === 'insufficient_balance' || code === 'not_entitled') return 'quota_exhausted'
    // supplier_paused (402 v2-draft): the supply cannot be extended on the server side; same bounded automatic degrade as cost_ceiling, no purchase prompt.
    if (code === 'supplier_paused') return 'cost_ceiling'
    return 'connection_failed'
  }

  private scheduleSessionRetry(): void {
    if (this.dedicated() || !this.meetingId || this.sessionRetryTimer) return
    const delay = relaySessionRetryDelayMs('connection', this.sessionRetryFailures)
    this.sessionRetryFailures += 1
    this.sessionRetryTimer = setTimeout(() => {
      this.sessionRetryTimer = null
      void this.replaceSession()
    }, delay)
    this.sessionRetryTimer.unref?.()
  }

  private scheduleQuotaRetry(): void {
    if (this.dedicated() || !this.meetingId || this.quotaRetryTimer) return
    const delay = relaySessionRetryDelayMs('quota', this.quotaRetryFailures)
    this.quotaRetryFailures += 1
    this.quotaRetryTimer = setTimeout(() => {
      this.quotaRetryTimer = null
      void this.replaceSession()
    }, delay)
    this.quotaRetryTimer.unref?.()
  }

  private clearSessionRetryTimers(): void {
    if (this.sessionRetryTimer) clearTimeout(this.sessionRetryTimer)
    this.sessionRetryTimer = null
    if (this.quotaRetryTimer) clearTimeout(this.quotaRetryTimer)
    this.quotaRetryTimer = null
  }

  private resetSessionRetries(): void {
    this.clearSessionRetryTimers()
    this.sessionRetryFailures = 0
    this.quotaRetryFailures = 0
  }
}

/**
 * Real coordinator/owner handshake with inert ports for the explicit UI preview.
 * This proves the same configured → session → transport-ready → cloud-effect
 * capability chain as production without network, audio transfer, or billing.
 */
export function createEffectZeroCommercialRelay(
  auth: CommercialController
): CommercialRelayCoordinator {
  let active: RelaySessionReference | null = null
  return new CommercialRelayCoordinator(auth, {
    runtimeConfig: () => EFFECT_ZERO_PREVIEW_CONFIG,
    createApi: () => ({
      start: async (input) => {
        const generation = input.cloudAttempt.activeEpoch
        const session: RelayStartedSessionReference = {
          session_id: `00000000-0000-4000-8000-${String(generation).padStart(12, '0').slice(-12)}`,
          meeting_id: input.meetingId,
          ws_url: 'wss://commercial-ui-preview.invalid/relay',
          protocol_version: 1,
          session_generation: generation,
          runway: EFFECT_ZERO_PREVIEW_RUNWAY
        }
        active = session
        return session
      },
      active: async () => active,
      end: async (sessionId) => {
        if (active?.session_id === sessionId) active = null
      },
      abortAll: () => undefined
    }),
    createClient: (options) => ({
      start: async () => { options.onReady?.() },
      stop: () => undefined,
      sendAudio: () => undefined,
      flush: () => undefined
    })
  })
}

class RelayRealtimeSession implements RealtimeTranslationSession {
  private readonly sttText = new Map<string, string>()
  private readonly translatedText = new Map<string, string>()
  private closed = false

  constructor(
    private readonly owner: CommercialRelayCoordinator,
    private readonly callbacks: RealtimeCallbacks,
    readonly activeEpoch: number
  ) {}

  updateContext(_context: string): void {}
  setTargetLang(_lang: Lang): void {}

  sendAudio24(pcm24: ArrayBuffer): void {
    if (!this.closed) this.owner.sendRealtime(pcm24, this)
  }

  flush(): void {
    if (!this.closed) this.owner.flushRealtime(this)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.owner.closeRealtime(this)
  }

  onStt(event: RelaySttResult): void {
    if (this.closed) return
    const previous = this.sttText.get(event.utterance_id) ?? ''
    const delta = event.text.startsWith(previous) ? event.text.slice(previous.length) : event.text
    this.sttText.set(event.utterance_id, event.text)
    if (delta) this.callbacks.onEvent({ kind: 'inputTranscript', delta })
    if (event.is_final) this.sttText.delete(event.utterance_id)
  }

  onTranslation(event: RelayTranslationResult): void {
    if (this.closed) return
    const previous = this.translatedText.get(event.segment_id) ?? ''
    const delta = event.text.startsWith(previous) ? event.text.slice(previous.length) : event.text
    this.translatedText.set(event.segment_id, event.text)
    if (delta) this.callbacks.onEvent({ kind: 'outputTranscript', delta })
    if (event.done) this.translatedText.delete(event.segment_id)
  }

  onAudio(pcm: Buffer): void {
    if (!this.closed) this.callbacks.onEvent({ kind: 'audio', pcm })
  }

  onError(message: string): void {
    if (!this.closed) this.callbacks.onEvent({ kind: 'error', message })
  }
}
