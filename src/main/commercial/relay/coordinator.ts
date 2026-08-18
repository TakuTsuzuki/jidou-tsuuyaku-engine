import { downsample24to16 } from '@shared/pcm'
import type { Lang, ListenOptions, TranslationUpdate } from '@shared/types'
import type {
  CommercialRelayHooks,
  CommercialRelayPort,
  CommercialRelayUiEvent
} from '../../editionBridge'
import type { SttProvider, SttSession, SttSessionOptions } from '../../pipeline/stt/SttProvider'
import type { TranslationProvider } from '../../pipeline/translate/Translator'
import type {
  RealtimeCallbacks,
  RealtimeTranslationSession
} from '../../pipeline/translate/realtimeSpeech'
import type { CommercialController } from '../auth'
import { commercialRuntimeConfig } from '../config'
import { RelayClient } from './client'
import { RelaySessionApi } from './http'
import {
  mapRelaySttResult,
  mapRelayTranslationResult,
  decideRelaySessionEnded,
  reduceRelayAvailability,
  type RelayAvailabilityState,
  type RelayLane,
  type RelayMode,
  type RelaySessionReference,
  type RelaySttResult,
  type RelayTranslationResult,
  type RelayUnavailableReason
} from './protocol'

interface SttRegistration {
  readonly id: number
  readonly lane: RelayLane
  readonly opts: SttSessionOptions
  closed: boolean
  failed: boolean
}

const noopHooks: CommercialRelayHooks = {
  onMessage: () => undefined,
  onUiEvent: () => undefined,
  onAvailability: () => undefined,
  onCloudLaneStopped: () => undefined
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
  private api: RelaySessionApi | null = null
  private client: RelayClient | null = null
  private meetingId: string | null = null
  private langs: ListenOptions = { meetingLang: 'auto', myLang: 'ja' }
  private mode: RelayMode = 'listen'
  private operation: Promise<boolean> = Promise.resolve(false)
  private registrationSeq = 0
  private readonly registrations = new Set<SttRegistration>()
  private readonly activeByLane = new Map<RelayLane, SttRegistration>()
  private readonly translationListeners = new Map<RelayLane, Set<(update: TranslationUpdate) => void>>()
  private realtime: RelayRealtimeSession | null = null
  private readonly queuedAudio: Array<{ lane: RelayLane; pcm: Buffer }> = []
  private queuedFlush: RelayLane | null = null
  private sessionRetryTimer: ReturnType<typeof setTimeout> | null = null
  private sessionRetryFailures = 0

  constructor(private readonly auth: CommercialController) {
    const configured = commercialRuntimeConfig() !== null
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
    return this.state.available && this.client !== null
  }

  setHooks(hooks: CommercialRelayHooks): void {
    this.hooks = hooks
    hooks.onAvailability(this.state)
  }

  startMeeting(meetingId: string, langs: ListenOptions): Promise<boolean> {
    this.meetingId = meetingId
    this.langs = { ...langs }
    this.mode = 'listen'
    return this.replaceSession()
  }

  setMode(mode: RelayMode): Promise<boolean> {
    if (!this.configured() || !this.meetingId) return Promise.resolve(false)
    if (mode === this.mode && this.available()) return Promise.resolve(true)
    this.mode = mode
    return this.replaceSession()
  }

  setLanguages(langs: ListenOptions): Promise<boolean> {
    const changed = langs.meetingLang !== this.langs.meetingLang || langs.myLang !== this.langs.myLang
    this.langs = { ...langs }
    if (!changed || !this.meetingId || !this.configured()) return Promise.resolve(this.available())
    return this.replaceSession()
  }

  async stopMeeting(): Promise<void> {
    this.clearSessionRetry()
    await this.operation.catch(() => false)
    const client = this.client
    const api = this.api
    const sessionId = this.currentSessionId
    this.client = null
    this.currentSessionId = null
    client?.stop()
    if (api && sessionId) await api.end(sessionId).catch(() => undefined)
    this.meetingId = null
    this.queuedAudio.length = 0
    this.queuedFlush = null
  }

  dispose(): void {
    this.clearSessionRetry()
    this.client?.stop()
    this.client = null
    this.currentSessionId = null
    this.meetingId = null
    this.registrations.clear()
    this.activeByLane.clear()
    this.translationListeners.clear()
    this.realtime = null
    this.queuedAudio.length = 0
  }

  private currentSessionId: string | null = null

  private replaceSession(): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      this.clearSessionRetry()
      const config = commercialRuntimeConfig()
      const meetingId = this.meetingId
      if (!config || !meetingId) return false
      this.api ??= new RelaySessionApi({
        apiUrl: config.apiUrl,
        accessToken: (refresh) => this.auth.relayAccessToken(refresh)
      })
      const previousClient = this.client
      const previousId = this.currentSessionId
      this.client = null
      this.currentSessionId = null
      previousClient?.stop()
      if (previousId) await this.api.end(previousId).catch(() => undefined)

      let session: RelaySessionReference
      try {
        session = await this.api.start({
          meetingId,
          mode: this.mode,
          meetingLang: this.langs.meetingLang,
          myLang: this.langs.myLang
        })
      } catch (error) {
        const reason = this.httpReason(error)
        this.degrade(reason)
        if (reason === 'connection_failed') this.scheduleSessionRetry()
        return false
      }
      this.currentSessionId = session.session_id
      let client: RelayClient
      client = new RelayClient({
        session,
        accessToken: (refresh) => this.auth.relayAccessToken(refresh),
        onEvent: (event) => {
          if (this.client === client) this.handleEvent(event)
        },
        onUnavailable: (reason) => {
          if (this.client === client) this.degrade(reason)
        },
        onReady: () => {
          if (this.client !== client) return
          this.setAvailability({ type: 'ready' })
          this.flushQueuedAudio()
        }
      })
      this.client = client
      try {
        await client.start()
        this.sessionRetryFailures = 0
        return true
      } catch {
        // RelayClientはlogical sessionの再接続を継続する。会議開始側だけlocalへ即時縮退する。
        this.degrade('connection_failed')
        return false
      }
    }
    this.operation = this.operation.then(run, run)
    return this.operation
  }

  private async startStt(opts: SttSessionOptions): Promise<SttSession> {
    if (!this.available()) throw new Error('Commercial relay is unavailable')
    if (opts.sampleRate !== 16_000) throw new Error(`relay requires PCM16/16kHz mono (received ${opts.sampleRate})`)
    const registration: SttRegistration = {
      id: ++this.registrationSeq,
      lane: opts.channel ?? 'remote',
      opts,
      closed: false,
      failed: false
    }
    this.registrations.add(registration)
    return {
      providesTranslations: true,
      sendAudio: (pcm16) => {
        if (registration.closed) return
        this.activeByLane.set(registration.lane, registration)
        this.sendAudio(registration.lane, pcm16)
      },
      flush: () => this.flush(registration.lane),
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
    const session = new RelayRealtimeSession(this, callbacks)
    this.realtime = session
    return session
  }

  sendRealtime(pcm24: ArrayBuffer, owner: RelayRealtimeSession): void {
    if (this.realtime !== owner) return
    const input = new Int16Array(pcm24)
    const pcm16 = downsample24to16(input)
    this.sendAudio('my', Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength))
  }

  flushRealtime(owner: RelayRealtimeSession): void {
    if (this.realtime === owner) this.flush('my')
  }

  closeRealtime(owner: RelayRealtimeSession): void {
    if (this.realtime === owner) this.realtime = null
  }

  private sendAudio(lane: RelayLane, pcm: Buffer): void {
    if (this.client && this.state.available) this.client.sendAudio(lane, pcm)
    else this.queuedAudio.push({ lane, pcm: Buffer.from(pcm) })
  }

  private flush(lane: RelayLane): void {
    if (this.client && this.state.available) this.client.flush(lane)
    else this.queuedFlush = lane
  }

  private flushQueuedAudio(): void {
    const client = this.client
    if (!client || !this.state.available) return
    for (const item of this.queuedAudio.splice(0)) client.sendAudio(item.lane, item.pcm)
    if (this.queuedFlush) client.flush(this.queuedFlush)
    this.queuedFlush = null
  }

  private handleEvent(event: Record<string, unknown>): void {
    switch (event.type) {
      case 'stt_result': {
        const wire = event as unknown as RelaySttResult
        if (this.realtime && wire.lane === 'my' && this.mode !== 'listen') {
          this.realtime.onStt(wire)
        } else {
          this.activeByLane.get(wire.lane)?.opts.onEvent(mapRelaySttResult(wire))
        }
        return
      }
      case 'translation_result': {
        const wire = event as unknown as RelayTranslationResult
        const update = mapRelayTranslationResult(wire)
        if (this.realtime && wire.lane === 'my' && this.mode !== 'listen') {
          this.realtime.onTranslation(wire)
        } else {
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
        this.uiEvent(event, `クラウド利用枠の残りは約${Math.ceil(Number(event.remaining_seconds) / 60)}分です`)
        return
      case 'purchase_prompt':
        this.uiEvent(event, 'クラウド利用枠が少なくなりました。Commercialアカウントからpackを購入できます')
        return
      case 'usage_evidence':
        this.hooks.onUiEvent({ type: 'usage_evidence' })
        return
      case 'translation_gap':
        this.hooks.onUiEvent({ type: 'translation_gap' })
        this.hooks.onMessage('⚠ relay再接続中に復元できない通訳音声区間がありました')
        return
      case 'quota_exhausted':
        this.hooks.onUiEvent({ type: 'quota_exhausted' })
        this.client?.stop()
        this.degrade('quota_exhausted')
        return
      case 'session_ended':
        if (typeof event.reason !== 'string') return
        switch (decideRelaySessionEnded(event.reason)) {
          case 'connection_replaced':
            // 同一logical sessionは生存。RelayClientが1000 close後にbackoff再接続する。
            return
          case 'quota_exhausted':
            this.client?.stop()
            this.degrade('quota_exhausted')
            return
          case 'retry_session':
            this.client?.stop()
            this.degrade('connection_failed')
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

  private degrade(reason: RelayUnavailableReason): void {
    const wasAvailable = this.state.available
    this.setAvailability({ type: 'unavailable', reason })
    if (wasAvailable) {
      for (const registration of this.registrations) {
        if (registration.closed || registration.failed) continue
        registration.failed = true
        registration.opts.onError(new Error(`relay unavailable: ${reason}`))
      }
      this.activeByLane.clear()
      this.realtime?.onError(`relay unavailable: ${reason}`)
      this.hooks.onCloudLaneStopped(reason)
    }
    const copy =
      reason === 'quota_exhausted'
        ? '⚠ クラウド利用枠を使い切ったためクラウド処理を停止し、ローカル処理で会議を継続します'
        : '⚠ relayへ接続できないためクラウド処理を停止し、ローカル処理で会議を継続します'
    this.hooks.onMessage(copy)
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
    if (code === 'stale_token') return 'stale_token'
    if (code === 'forbidden' || code === 'not_entitled' || code === 'frozen') return 'forbidden'
    if (code === 'quota_exhausted' || code === 'insufficient_balance') return 'quota_exhausted'
    return 'connection_failed'
  }

  private scheduleSessionRetry(): void {
    if (!this.meetingId || this.sessionRetryTimer) return
    const delay = Math.min(1_000 * 2 ** this.sessionRetryFailures, 30_000)
    this.sessionRetryFailures += 1
    this.sessionRetryTimer = setTimeout(() => {
      this.sessionRetryTimer = null
      void this.replaceSession()
    }, delay)
    this.sessionRetryTimer.unref?.()
  }

  private clearSessionRetry(): void {
    if (this.sessionRetryTimer) clearTimeout(this.sessionRetryTimer)
    this.sessionRetryTimer = null
  }
}

class RelayRealtimeSession implements RealtimeTranslationSession {
  private readonly sttText = new Map<string, string>()
  private readonly translatedText = new Map<string, string>()
  private closed = false

  constructor(
    private readonly owner: CommercialRelayCoordinator,
    private readonly callbacks: RealtimeCallbacks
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
