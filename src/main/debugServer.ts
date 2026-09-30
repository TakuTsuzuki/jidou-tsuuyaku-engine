import { SELECTABLE_LANGUAGE_IDS } from '@shared/coreLanguages'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { PCM_FRAME_BYTES, PCM_SAMPLE_RATE, resample16to24, toArrayBuffer } from '@shared/pcm'
import type {
  AppStatus,
  ListenLang,
  ListenOptions,
  SpeakState,
  TranscriptSegment
} from '@shared/types'
import type { MeetingState } from './pipeline/context/meetingState'
import { estimateTokens } from './pipeline/profile/tokens'
import { transcriptJournalSnapshot } from './ipcSend'
import { contentFreeDebugErrorClass } from './debugPrivacy'
import type { AcousticEchoCounters } from './audio/acousticEcho'
import type { ListenMicFrames } from './audio/listenMicSignal'

export interface DebugListen {
  getStatus(): AppStatus
  getLangs(): ListenOptions
  getStore(): {
    finalSegments(): TranscriptSegment[]
    promptContext(): string
    getMeetingState(): MeetingState | null
  }
  start(opts?: ListenOptions): Promise<AppStatus>
  stop(): Promise<AppStatus>
  pushAudio(frame: ArrayBuffer): void
  pushMyRawAudio(frame: ArrayBuffer): void
  pushMyAudio(frame: ArrayBuffer): void
  /** S14-5: ch別流量カウンタ(V11がjournalDropped=0とfinalsEmitted>0を機械判定) */
  listenFlow(): {
    remote: ListenChannelFlow
    me: ListenChannelFlow
  }
}

export interface ListenChannelFlow {
  ingestFrames: number
  journalDropped: number
  sttConsumed: number
  finalsEmitted: number
}

export interface DebugSpeak {
  readonly rtAudioBytes: number
  /** S30-7: 逐次通訳TTSの送出バイト数(V3判定用。rtAudioBytesはrealtime受信専用) */
  readonly ttsAudioBytes: number
  /** S14-3: ホップ別流量カウンタ(V8の流量検証用。S33-4b: 再生側はネイティブ再生の観測値) */
  flowCounters(): {
    micFramesIn: number
    gateFramesOut: number
    rtAudioBytes: number
    playerChunksOut: number
    playedFrames: number
    underruns: number
    rebuffers: number
  }
  phaseNow(): SpeakState['phase']
  pushAudio(frames: Pick<ListenMicFrames, 'speakInput16' | 'realtimeInput24'>): void
  onHotkeyTap(): void
  startLive(engine?: 'simul' | 'realtime'): Promise<void | boolean>
  stopLive(): Promise<void>
  /** S16: 現在のliveエンジン(V8のエンジン別実行・診断用) */
  liveEngineNow(): 'simul' | 'realtime'
  /** S9-6拡張: 内部テキスト(認識ソース/送出訳)の観測 */
  debugTexts(): { source: string; spoken: string }
  debugForcePhase(phase: 'speaking' | 'recording' | 'idle'): void
}

export type DebugLanguagePairSetter = (pair: ListenOptions) => Promise<boolean>
/**
 * S9-2b: 画面の操作と同じ入口。E2E が本番と違う近道(listen.start / speak.startLive の直呼び)で
 * 検証しないよう、会議の開始・停止、「クラウド」ボタン、同時通訳スイッチの IPC と同じ関数を通す。
 * 入れなければ理由つきで throw する
 */
export interface DebugUiPorts {
  startMeeting(): Promise<unknown>
  stopMeeting(): Promise<unknown>
  setProcessingMode(mode: 'local' | 'cloud'): Promise<unknown>
  setSimultaneous(on: boolean): Promise<unknown>
}

interface DebugServerOptions {
  /** テストでのみ使う差し替え。実アプリは必ず8299。 */
  port?: number
  /** テストでのみ使う差し替え。実アプリは5ms。 */
  frameDelayMs?: number
  /**
   * S52-16: パッケージ配布物では注入・全文読み出し(JIDO_E2E)を無効化する
   * (parityフィクスチャのpackedガード(index.ts)と同クラス)。読み取り専用の
   * JIDO_DEBUG(/stateのみ・content-free)は顧客診断用に残す。
   */
  packaged?: boolean
  /** S64: 本文を含まないAECの入出力・fail-open件数。 */
  acousticEchoCounters?: () => AcousticEchoCounters | null
  /**
   * S4-7: E2E の言語の組を、画面のヘッダーと同じ言語設定コマンド(set_pair)で保存する。逐次通訳の開始ゲートは
   * 保存された言語設定から判定するので、認識の言語だけを渡すと本番と違う状態で検証してしまう
   */
  setLanguagePair?: DebugLanguagePairSetter
  /**
   * S9-2b: 画面と同じ入口(会議の開始・停止、Boost、同時通訳スイッチ)。起動時の実効モードは常に端末内(S61)で
   * Boost は会議ごとに画面から入れるので、これが無いと同時通訳(クラウド専用)の E2E は開始できない
   */
  ui?: DebugUiPorts
}

export const DEBUG_SERVER_HOST = '127.0.0.1'
export const DEBUG_SERVER_PORT = 8299
/**
 * finalize時に付ける無音(発話終端をSTTに確定させる)。
 *
 * S62/AP-91: Apple SpeechAnalyzerの終端判定は「解析器へ届く音声クロック」で進む。
 * 注入E2Eは実タップと違いバースト供給後に給餌が止まるため、旧値(1秒)では発話が
 * 開いたままになり、次の注入かsession停止まで確定が出なかった(実測: 3秒・5秒でも
 * 確定せず、10秒で約5秒後に確定)。Whisper時代はこの1秒で確定していたためAppleへの
 * 移行後にV2/V5/V11が赤のまま放置されていた。
 */
const FINALIZE_SILENCE_SECONDS = 10
const FINALIZE_SILENCE_BYTES = PCM_SAMPLE_RATE * 2 * FINALIZE_SILENCE_SECONDS
const MAX_BODY_BYTES = 64 * 1024 * 1024

/**
 * V1/V2/V5/V8用のローカルデバッグAPI。JIDO_E2E=1以外ではServer自体を作らない。
 * Listenは直接起動するため、meetingOnによる実デバイス切替は発生しない。
 */
export async function startDebugServer(
  listen: DebugListen,
  speak: DebugSpeak,
  options: DebugServerOptions = {}
): Promise<Server | null> {
  // S9-6: JIDO_DEBUG=1 は読み取り専用(/stateのみ)の観測口。注入・操作はE2E限定
  const e2eAllowed = process.env.JIDO_E2E === '1' && !(options.packaged ?? false)
  if (!e2eAllowed && process.env.JIDO_DEBUG !== '1') return null

  const frameDelayMs = options.frameDelayMs ?? 5
  const server = createServer((req, res) => {
    void handleRequest(
      req,
      res,
      listen,
      speak,
      frameDelayMs,
      e2eAllowed,
      options.acousticEchoCounters,
      options.setLanguagePair,
      options.ui
    )
  })
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err)
    server.once('error', onError)
    server.listen(options.port ?? DEBUG_SERVER_PORT, DEBUG_SERVER_HOST, () => {
      server.off('error', onError)
      resolve()
    })
  })
  return server
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  listen: DebugListen,
  speak: DebugSpeak,
  frameDelayMs: number,
  e2eAllowed: boolean,
  acousticEchoCounters?: () => AcousticEchoCounters | null,
  setLanguagePair?: DebugLanguagePairSetter,
  ui?: DebugUiPorts
): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', `http://${DEBUG_SERVER_HOST}`)
    const method = req.method ?? 'GET'
    const body = method === 'POST' ? await readBody(req) : Buffer.alloc(0)
    const result = await dispatchDebugRequest(
      method,
      url,
      body,
      listen,
      speak,
      frameDelayMs,
      e2eAllowed,
      acousticEchoCounters,
      setLanguagePair,
      ui
    )
    json(res, result.status, result.body)
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500
    const error = !e2eAllowed
      ? contentFreeDebugErrorClass(err)
      : (err as Error).message
    json(res, status, { error })
  }
}

/** HTTPと同じルーティングをソケットなしで検証するためのディスパッチ境界。 */
export async function dispatchDebugRequest(
  method: string,
  url: URL,
  body: Buffer,
  listen: DebugListen,
  speak: DebugSpeak,
  frameDelayMs = 5,
  e2eAllowed = process.env.JIDO_E2E === '1',
  acousticEchoCounters?: () => AcousticEchoCounters | null,
  setLanguagePair?: DebugLanguagePairSetter,
  ui?: DebugUiPorts
): Promise<{ status: number; body: unknown }> {
  if (!e2eAllowed && !(method === 'GET' && url.pathname === '/state')) {
    return { status: 403, body: { error: 'read-only debug mode (JIDO_DEBUG): only GET /state' } }
  }
  // S9-8: 表示タイムライン監査のイベントジャーナル(JIDO_E2E限定=上のゲートが弾く)
  if (method === 'GET' && url.pathname === '/transcript-journal') {
    return { status: 200, body: transcriptJournalSnapshot() }
  }
  if (method === 'GET' && url.pathname === '/state') {
    if (!e2eAllowed) {
      const status = listen.getStatus()
      const finalSegments = listen.getStore().finalSegments()
      const acceptedMe = finalSegments.filter((segment) => segment.speaker === 'me').length
      return {
        status: 200,
        body: {
          status: {
            listening: status.listening,
            recordingEnabled: status.recordingEnabled ?? false,
            sttReady: status.sttReady,
            translatorReady: status.translatorReady,
            processingState: status.processingState,
            pttReady: status.pttReady ?? null
          },
          speak: speak.phaseNow(),
          speakPhase: speak.phaseNow(),
          rtAudioBytes: speak.rtAudioBytes,
          ttsAudioBytes: speak.ttsAudioBytes,
          liveEngine: speak.liveEngineNow(),
          flow: speak.flowCounters(),
          listenFlow: listen.listenFlow(),
          acousticEcho: acousticEchoCounters?.() ?? null,
          segmentCount: finalSegments.length,
          // 本文は返さず、AEC後に永続採用されたlane別件数だけを返す。
          acceptedSegments: {
            remote: finalSegments.length - acceptedMe,
            me: acceptedMe
          }
        }
      }
    }
    return {
      status: 200,
      body: {
        status: listen.getStatus(),
        speak: speak.phaseNow(),
        speakPhase: speak.phaseNow(),
        rtAudioBytes: speak.rtAudioBytes,
        ttsAudioBytes: speak.ttsAudioBytes,
        liveEngine: speak.liveEngineNow(),
        speakText: speak.debugTexts(),
        flow: speak.flowCounters(),
        listenFlow: listen.listenFlow(),
        acousticEcho: acousticEchoCounters?.() ?? null,
        segments: listen.getStore().finalSegments()
      }
    }
  }

  if (method === 'GET' && url.pathname === '/context') {
    const store = listen.getStore()
    const context = store.promptContext()
    return {
      status: 200,
      body: {
        estTokens: estimateTokens(context),
        context,
        meetingState: store.getMeetingState()
      }
    }
  }

  if (method === 'POST' && url.pathname === '/listen-start') {
    const parsed = readJson(body)
    const current = listen.getLangs()
    const meetingLang = optionalLang(parsed.meetingLang, SELECTABLE_LANGUAGE_IDS.map(toWireV1))
    const myLang = optionalLang(parsed.myLang, SELECTABLE_LANGUAGE_IDS.map(toWireV1))
    const opts =
      meetingLang || myLang
        ? { meetingLang: meetingLang ?? current.meetingLang, myLang: myLang ?? current.myLang }
        : undefined
    // S4-7: 開始ゲートは保存された言語設定から判定するので、画面と同じ経路で先に保存する
    if (opts && setLanguagePair && !(await setLanguagePair(opts))) {
      return { status: 409, body: { error: 'language pair was not saved' } }
    }
    return { status: 200, body: await listen.start(opts) }
  }

  if (method === 'POST' && url.pathname.startsWith('/ui/')) {
    if (!ui) throw new HttpError(501, 'ui ports are not wired')
    const parsed = method === 'POST' && body.byteLength > 0 ? readJson(body) : {}
    let run: () => Promise<unknown>
    switch (url.pathname) {
      case '/ui/meeting-start': run = () => ui.startMeeting(); break
      case '/ui/meeting-stop': run = () => ui.stopMeeting(); break
      case '/ui/processing-mode':
        if (parsed.mode !== 'local' && parsed.mode !== 'cloud') throw new HttpError(400, 'mode must be local or cloud')
        run = () => ui.setProcessingMode(parsed.mode as 'local' | 'cloud'); break
      case '/ui/simultaneous':
        if (typeof parsed.on !== 'boolean') throw new HttpError(400, 'on must be boolean')
        run = () => ui.setSimultaneous(parsed.on as boolean); break
      default: throw new HttpError(404, 'not found')
    }
    try {
      await run()
    } catch (err) {
      return { status: 409, body: { error: (err as Error).message } }
    }
    return { status: 200, body: listen.getStatus() }
  }

  if (method === 'POST' && url.pathname === '/listen-stop') {
    return { status: 200, body: await listen.stop() }
  }

  if (method === 'POST' && url.pathname === '/inject/meeting') {
    await injectPcm(
      body,
      (frame) => listen.pushAudio(frame),
      url.searchParams.get('finalize') === '1',
      frameDelayMs
    )
    return { status: 200, body: { ok: true, bytes: body.byteLength } }
  }

  if (method === 'POST' && url.pathname === '/inject/mic') {
    await injectPcm(
      body,
      (frame) => {
        // E2E互換: 注入資産は16k固定。realtime用24kは線形アップサンプルで合成する
        // (実マイク経路はS7-19の48k整数比変換。ここはテスト専用の互換経路)
        speak.pushAudio({
          speakInput16: frame,
          get realtimeInput24() { return resample16to24(new Int16Array(frame)).buffer as ArrayBuffer }
        })
        listen.pushMyRawAudio(frame)
        listen.pushMyAudio(frame)
      },
      url.searchParams.get('finalize') === '1',
      frameDelayMs
    )
    return { status: 200, body: { ok: true, bytes: body.byteLength } }
  }

  if (method === 'POST' && url.pathname === '/speak/tap') {
    speak.onHotkeyTap()
    return { status: 200, body: { ok: true } }
  }

  if (method === 'POST' && url.pathname === '/speak/live') {
    const parsed = readJson(body)
    if (typeof parsed.on !== 'boolean') throw new HttpError(400, 'on must be boolean')
    // S16: エンジン指定つき起動(V8のsimul/realtime別実行用)。省略時はconfig解決
    const engine =
      parsed.engine === 'simul' || parsed.engine === 'realtime' ? parsed.engine : undefined
    if (parsed.on) await speak.startLive(engine)
    else await speak.stopLive()
    return { status: 200, body: { ok: true, on: parsed.on, engine: speak.liveEngineNow() } }
  }

  if (method === 'POST' && url.pathname === '/debug/force-phase') {
    const parsed = readJson(body)
    if (parsed.phase !== 'speaking' && parsed.phase !== 'recording' && parsed.phase !== 'idle') {
      throw new HttpError(400, 'phase must be speaking, recording, or idle')
    }
    speak.debugForcePhase(parsed.phase)
    return { status: 200, body: { ok: true, phase: parsed.phase } }
  }

  return { status: 404, body: { error: 'not found' } }
}

async function injectPcm(
  pcm: Buffer,
  push: (frame: ArrayBuffer) => void,
  finalize: boolean,
  frameDelayMs: number
): Promise<void> {
  const buffers = finalize ? [pcm, Buffer.alloc(FINALIZE_SILENCE_BYTES)] : [pcm]
  for (const buffer of buffers) {
    for (let offset = 0; offset < buffer.byteLength; offset += PCM_FRAME_BYTES) {
      const chunk = buffer.subarray(offset, Math.min(offset + PCM_FRAME_BYTES, buffer.byteLength))
      push(toArrayBuffer(chunk))
      if (frameDelayMs > 0) await delay(frameDelayMs)
    }
  }
}

function readJson(body: Buffer): Record<string, unknown> {
  if (body.byteLength === 0) return {}
  try {
    const value = JSON.parse(body.toString('utf8')) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value as Record<string, unknown>
  } catch {
    throw new HttpError(400, 'invalid JSON body')
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.byteLength
    if (bytes > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, bytes)
}

function optionalLang<T extends ListenLang>(value: unknown, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && allowed.includes(value as T)) return value as T
  throw new HttpError(400, `unsupported language: ${String(value)}`)
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const encoded = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(encoded)
  })
  res.end(encoded)
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
