import WebSocket from 'ws'
import {
  RelaySequenceTracker,
  appendRelayQuery,
  buildClientAudio,
  decodeRelayServerEvent,
  decideRelayClose,
  validateRelayWsUrl,
  type RelayLane,
  type RelaySessionReference,
  type RelayUnavailableReason
} from './protocol'

export interface RelaySocketLike {
  readonly readyState: number
  readonly OPEN?: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: 'open', listener: () => void): this | void
  on(event: 'message', listener: (data: unknown) => void): this | void
  on(event: 'close', listener: (code: number, reason: Buffer) => void): this | void
  on(event: 'error', listener: (error: Error) => void): this | void
}

export interface RelayClientOptions {
  session: RelaySessionReference
  /** HTTP生成以外のclient注入でも同一origin検証できるようにする。 */
  apiUrl?: string
  allowedWsOrigins?: readonly string[]
  accessToken(forceRefresh: boolean): Promise<string | null>
  socketFactory?: (url: string, headers: Record<string, string>) => RelaySocketLike
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  readyTimeoutMs?: number
  maxQueuedAudioBytes?: number
  onAudioQueueGap?(gap: RelayAudioQueueGap): void
  onEvent(event: Record<string, unknown>): void
  onUnavailable(reason: RelayUnavailableReason): void
  onReady?(): void
  /** S39-11: upper bound on the stop-time challenge drain (default 1.5 s). */
  stopDrainMaxMs?: number
  /** S39-11: the socket is closed once it has been quiet this long (default 250 ms). */
  stopDrainSettleMs?: number
  onStopDrained?(summary: RelayStopDrainSummary): void
}

export interface RelayStopDrainSummary {
  /** delivery_acks sent after stop was requested (challenges that were in flight at stop). */
  readonly acked: number
  readonly waitedMs: number
  /** true when the drain hit stopDrainMaxMs while the socket was still busy. */
  readonly timedOut: boolean
}

export interface RelayAudioQueueGap {
  readonly type: 'relay_audio_queue_gap'
  readonly meetingId: string
  readonly fromAudioSeq: number
  readonly toAudioSeq: number
  readonly lanes: readonly RelayLane[]
  readonly droppedBytes: number
}

interface QueuedMessage {
  readonly wire: string
  readonly audio?: {
    readonly seq: number
    readonly lane: RelayLane
    readonly bytes: number
  }
}

/** PCM16/16kHz monoの10秒。呼び出し側はmaxQueuedAudioBytesで明示上書きできる。 */
const DEFAULT_MAX_QUEUED_AUDIO_BYTES = 16_000 * 2 * 10
/**
 * S39-11 (load-audit deviation 4): the server queues a tick's delivery_challenge behind an async
 * billing write after the final translation_result, so a stop issued right after a result closes the
 * socket while the challenge is still in flight and the platform books it as loss. Keep the socket
 * open for a short quiet window (bounded) so those challenges arrive and are acked before `stop`.
 */
const DEFAULT_STOP_DRAIN_MAX_MS = 1_500
const DEFAULT_STOP_DRAIN_SETTLE_MS = 250

const toMessage = (raw: unknown): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** AsyncAPI v1 WebSocket client。logical-sessionのseq/ACKは接続世代を跨いで保持する。 */
export class RelayClient {
  private readonly sequence = new RelaySequenceTracker()
  private readonly socketFactory: NonNullable<RelayClientOptions['socketFactory']>
  private socket: RelaySocketLike | null = null
  private connectionId = 0
  private ready = false
  private stopped = false
  private audioSeq = 0
  private reconnectFailures = 0
  private sessionEndedReason: string | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private readyTimer: ReturnType<typeof setTimeout> | null = null
  private readonly queued: QueuedMessage[] = []
  private readonly handledFinalResultSeqs = new Set<number>()
  private queuedAudioBytes = 0
  private readonly maxQueuedAudioBytes: number
  private initialResolve: (() => void) | null = null
  private initialReject: ((error: Error) => void) | null = null
  private drain: {
    readonly startedAt: number
    acked: number
    deadline: ReturnType<typeof setTimeout>
    settle: ReturnType<typeof setTimeout> | null
  } | null = null

  constructor(private readonly options: RelayClientOptions) {
    this.socketFactory =
      options.socketFactory ??
      ((url, headers) => new WebSocket(url, { headers }) as unknown as RelaySocketLike)
    this.maxQueuedAudioBytes =
      Number.isSafeInteger(options.maxQueuedAudioBytes) && (options.maxQueuedAudioBytes as number) >= 0
        ? options.maxQueuedAudioBytes as number
        : DEFAULT_MAX_QUEUED_AUDIO_BYTES
  }

  start(): Promise<void> {
    if (this.stopped) return Promise.reject(new Error('relay client stopped'))
    const promise = new Promise<void>((resolve, reject) => {
      this.initialResolve = resolve
      this.initialReject = reject
    })
    void this.connect(false)
    return promise
  }

  sendAudio(lane: RelayLane, pcm16: Buffer): void {
    if (this.stopped || this.drain || pcm16.byteLength === 0 || pcm16.byteLength % 2 !== 0) return
    const seq = this.audioSeq++
    this.sendOrQueue({
      wire: JSON.stringify(buildClientAudio(seq, lane, pcm16)),
      audio: { seq, lane, bytes: pcm16.byteLength }
    })
  }

  flush(lane: RelayLane): void {
    if (!this.stopped && !this.drain) this.sendOrQueue({ wire: JSON.stringify({ type: 'flush', lane }) })
  }

  /**
   * Returns synchronously; the caller's Local commit / device restoration never waits on it
   * (CORE-1/CORE-3). On a ready socket the actual `stop` + close happen after the bounded drain.
   */
  stop(): void {
    if (this.stopped || this.drain) return
    if (!this.ready || !this.isOpen()) {
      this.finishStop(null)
      return
    }
    const maxMs = this.options.stopDrainMaxMs ?? DEFAULT_STOP_DRAIN_MAX_MS
    this.drain = {
      startedAt: Date.now(),
      acked: 0,
      deadline: setTimeout(() => this.finishStop(true), maxMs),
      settle: null
    }
    this.armDrainSettle()
  }

  private armDrainSettle(): void {
    if (!this.drain) return
    if (this.drain.settle) clearTimeout(this.drain.settle)
    this.drain.settle = setTimeout(
      () => this.finishStop(false),
      this.options.stopDrainSettleMs ?? DEFAULT_STOP_DRAIN_SETTLE_MS
    )
  }

  /** timedOut=null: no drain happened (socket was not ready). */
  private finishStop(timedOut: boolean | null): void {
    if (this.stopped) return
    const drain = this.drain
    if (drain) {
      clearTimeout(drain.deadline)
      if (drain.settle) clearTimeout(drain.settle)
    }
    if (this.ready && this.isOpen()) {
      try { this.socket?.send(JSON.stringify({ type: 'stop' })) } catch { /* closing anyway */ }
    }
    this.stopped = true
    this.ready = false
    this.clearTimers()
    const socket = this.socket
    this.socket = null
    try {
      socket?.close(1000, 'normal')
    } catch {
      // already closed
    }
    this.initialReject?.(new Error('relay client stopped before ready'))
    this.clearInitial()
    if (drain && timedOut !== null) {
      this.drain = null
      try {
        this.options.onStopDrained?.({
          acked: drain.acked,
          waitedMs: Date.now() - drain.startedAt,
          timedOut
        })
      } catch {
        // observation hook must not fail the stop
      }
    }
  }

  private async connect(forceRefresh: boolean): Promise<void> {
    if (this.stopped) return
    const id = ++this.connectionId
    const apiUrl = this.options.apiUrl ?? this.options.session.apiOrigin
    if (!validateRelayWsUrl(this.options.session.ws_url, apiUrl, this.options.allowedWsOrigins)) {
      this.stopped = true
      this.options.onUnavailable('protocol_error')
      this.failInitial(new Error('invalid_relay_ws_url'))
      return
    }
    let token: string | null
    try {
      token = await this.options.accessToken(forceRefresh)
    } catch {
      token = null
    }
    if (id !== this.connectionId || this.stopped) return
    if (!token) {
      this.failInitial(new Error('stale_token'))
      this.options.onUnavailable('stale_token')
      return
    }
    const url = appendRelayQuery(this.options.session.ws_url, {
      sessionId: this.options.session.session_id,
      meetingId: this.options.session.meeting_id,
      sessionGeneration: this.options.session.session_generation,
      lastAckedSeq: this.sequence.lastAckedSeq
    })
    const socket = this.socketFactory(url, { Authorization: `Bearer ${token}` })
    this.socket = socket
    this.ready = false
    socket.on('open', () => {
      if (id !== this.connectionId || this.stopped) return
      this.readyTimer = setTimeout(() => {
        if (id !== this.connectionId || this.ready || this.stopped) return
        this.options.onUnavailable('connection_failed')
        this.failInitial(new Error('relay ready timeout'))
        try { socket.close(1012, 'ready_timeout') } catch { /* close handler retries */ }
      }, this.options.readyTimeoutMs ?? 5_000)
    })
    socket.on('message', (raw) => this.onMessage(id, raw))
    socket.on('error', () => undefined)
    socket.on('close', (code, rawReason) => {
      if (id !== this.connectionId || this.stopped) return
      this.onClose(code, rawReason.toString('utf8'))
    })
  }

  private onMessage(id: number, raw: unknown): void {
    if (id !== this.connectionId || this.stopped) return
    if (this.drain) this.armDrainSettle()
    const parsed = toMessage(raw)
    if (!parsed) {
      this.protocolFailure()
      return
    }
    let event: Record<string, unknown> | null
    try {
      event = decodeRelayServerEvent(parsed)
    } catch {
      this.protocolFailure()
      return
    }
    if (!event) return
    if (event.type === 'session_ready') {
      if (
        event.protocol_version !== 1 ||
        event.session_id !== this.options.session.session_id ||
        event.meeting_id !== this.options.session.meeting_id ||
        !Number.isSafeInteger(event.session_generation)
      ) {
        this.protocolFailure()
        return
      }
      this.options.session.session_generation = event.session_generation as number
      this.sessionEndedReason = null
      this.ready = true
      this.reconnectFailures = 0
      if (this.readyTimer) clearTimeout(this.readyTimer)
      this.readyTimer = null
      this.startHeartbeat()
      const pending = this.queued.splice(0)
      this.queuedAudioBytes = 0
      for (const message of pending) this.safeSend(message)
      this.initialResolve?.()
      this.clearInitial()
      this.options.onReady?.()
      return
    }
    if (event.type === 'session_ended' && typeof event.reason === 'string') {
      this.sessionEndedReason = event.reason
    }
    let accepted: ReturnType<RelaySequenceTracker['accept']>
    try {
      accepted = this.sequence.accept(event)
    } catch {
      this.protocolFailure()
      return
    }
    if (event.type === 'delivery_challenge') {
      if (this.handledFinalResultSeqs.has(event.applies_to_seq as number)) {
        this.safeSend({ wire: JSON.stringify({
          type: 'delivery_ack',
          usage_event_id: event.usage_event_id,
          usage_generation: event.usage_generation,
          seq: event.applies_to_seq,
          provided_duration_ms: event.provided_duration_ms
        }) })
        if (this.drain) this.drain.acked += 1
      }
      this.safeSend({ wire: JSON.stringify({ type: 'ack', seq: accepted.ackSeq }) })
      return
    }
    try {
      this.options.onEvent(event)
    } catch {
      this.protocolFailure()
      return
    }
    // A final result delivered after stop was requested has no guaranteed consumer any more, so it
    // never becomes evidence for a delivery_ack (the customer is not charged for it).
    if (event.type === 'translation_result' && event.done === true && 'seq' in event && !this.drain) {
      this.handledFinalResultSeqs.add(event.seq as number)
      while (this.handledFinalResultSeqs.size > 256) {
        const oldest = this.handledFinalResultSeqs.values().next().value
        if (oldest === undefined) break
        this.handledFinalResultSeqs.delete(oldest)
      }
    }
    if ('seq' in event) this.safeSend({ wire: JSON.stringify({ type: 'ack', seq: accepted.ackSeq }) })
  }

  private onClose(code: number, reason: string): void {
    if (this.drain) {
      // The server ended the connection during the drain: nothing more can be acked or sent.
      this.ready = false
      this.finishStop(false)
      return
    }
    this.ready = false
    this.stopHeartbeat()
    const sessionEndedReason = this.sessionEndedReason
    this.sessionEndedReason = null
    const action = decideRelayClose(code, reason, sessionEndedReason ?? undefined)
    if (action === 'stop') {
      if (code !== 1000 || reason !== 'normal') {
        this.options.onUnavailable(
          reason === 'forbidden' ? 'forbidden' : reason === 'seq_integrity' ? 'protocol_error' : 'connection_failed'
        )
      }
      this.failInitial(new Error(`relay closed: ${code} ${reason}`))
      return
    }
    this.options.onUnavailable(action === 'refresh_token_then_reconnect' ? 'stale_token' : 'connection_failed')
    const delay = action === 'refresh_token_then_reconnect' ? 0 : this.nextBackoff()
    this.scheduleReconnect(delay, action === 'refresh_token_then_reconnect')
  }

  private protocolFailure(): void {
    this.options.onUnavailable('protocol_error')
    this.failInitial(new Error('seq_integrity'))
    this.stopped = true
    this.clearTimers()
    try { this.socket?.close(4403, 'seq_integrity') } catch { /* terminal */ }
  }

  private sendOrQueue(message: QueuedMessage): void {
    if (this.ready && this.isOpen()) this.safeSend(message)
    else this.enqueue(message)
  }

  private safeSend(message: QueuedMessage): void {
    if (!this.isOpen()) {
      this.enqueue(message)
      return
    }
    try {
      this.socket?.send(message.wire)
    } catch {
      this.enqueue(message)
    }
  }

  private enqueue(message: QueuedMessage): void {
    this.queued.push(message)
    if (message.audio) this.queuedAudioBytes += message.audio.bytes
    if (this.queuedAudioBytes <= this.maxQueuedAudioBytes) return
    const dropped: NonNullable<QueuedMessage['audio']>[] = []
    for (let index = 0; index < this.queued.length && this.queuedAudioBytes > this.maxQueuedAudioBytes;) {
      const audio = this.queued[index]!.audio
      if (!audio) {
        index += 1
        continue
      }
      this.queued.splice(index, 1)
      this.queuedAudioBytes -= audio.bytes
      dropped.push(audio)
    }
    if (dropped.length === 0) return
    const lanes = [...new Set(dropped.map((item) => item.lane))]
    try {
      this.options.onAudioQueueGap?.({
        type: 'relay_audio_queue_gap',
        meetingId: this.options.session.meeting_id,
        fromAudioSeq: dropped[0]!.seq,
        toAudioSeq: dropped.at(-1)!.seq,
        lanes,
        droppedBytes: dropped.reduce((sum, item) => sum + item.bytes, 0)
      })
    } catch {
      // 観測hookの失敗でaudio/control経路を止めない。
    }
  }

  private isOpen(): boolean {
    if (!this.socket) return false
    return this.socket.readyState === (this.socket.OPEN ?? WebSocket.OPEN)
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.ready) this.safeSend({ wire: JSON.stringify({ type: 'heartbeat' }) })
    }, 10_000)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  private nextBackoff(): number {
    const base = this.options.reconnectBaseMs ?? 1_000
    const max = this.options.reconnectMaxMs ?? 30_000
    const delay = Math.min(base * 2 ** this.reconnectFailures, max)
    this.reconnectFailures += 1
    return delay
  }

  private scheduleReconnect(delayMs: number, forceRefresh: boolean): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect(forceRefresh)
    }, delayMs)
  }

  private clearTimers(): void {
    this.stopHeartbeat()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.reconnectTimer = null
    this.readyTimer = null
  }

  private failInitial(error: Error): void {
    this.initialReject?.(error)
    this.clearInitial()
  }

  private clearInitial(): void {
    this.initialResolve = null
    this.initialReject = null
  }
}
