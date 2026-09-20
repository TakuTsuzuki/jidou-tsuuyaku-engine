import { execFile, spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Lang } from '@shared/types'
import { boundedSourceCandidates } from '@shared/translationSourceCandidates'
import type { TranslateRequest, Translator } from './Translator'
import { swiftHelperNeedsBuild } from '../../swiftHelper'

/**
 * S27-7/S30-3: Apple Translation.framework(macOS 26+)によるオンデバイス字幕翻訳。
 * 実体は scripts/translate-apple.swift(→vendor/bin/translate-apple)の常駐子プロセス。
 * localモードの字幕翻訳はこれ一本(LLM縮退は廃止)。失敗は同一要求をAppleで1回再試行し、
 * それでも失敗ならエラーを上げる(listenが翻訳エラーとして表示)。
 * sourceLang不明はヘルパー側のNLLanguageRecognizer(オンデバイス)で自動判定する。
 */

export interface AppleMtAttemptTiming {
  attempt: 1 | 2
  queueMs: number
  startupMs: number
  processingMs: number
  totalMs: number
  outcome: 'completed' | 'cancelled' | 'request-timeout' | 'ready-timeout' | 'helper-exited' | 'provider-error'
}

const nativeErrorCodes = ['not-installed', 'unsupported-source', 'unsupported-target', 'unsupported-pair',
  'unidentified-language', 'nothing-to-translate', 'cancelled', 'internal', 'unknown'] as const
export type AppleTranslationErrorCode = typeof nativeErrorCodes[number]
export type AppleTranslationErrorPhase = 'resolve' | 'prepare' | 'translate'

/** Closed metadata only: native localized errors can contain provider or input details. */
export class AppleTranslationError extends Error {
  readonly retryable: boolean
  constructor(readonly code: AppleTranslationErrorCode, readonly phase: AppleTranslationErrorPhase,
    readonly resolvedSource?: string, readonly target?: string) {
    super(`Apple translation failed: ${code} (${phase})`)
    this.name = 'AppleTranslationError'
    this.retryable = code === 'internal' || code === 'unknown'
  }
}

function nativeError(value: unknown, languages: Record<string, string>): AppleTranslationError {
  const data = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const code = nativeErrorCodes.includes(data.code as AppleTranslationErrorCode) ? data.code as AppleTranslationErrorCode : 'unknown'
  const phase = ['resolve', 'prepare', 'translate'].includes(data.phase as string) ? data.phase as AppleTranslationErrorPhase : 'translate'
  const language = (value: unknown) => typeof value === 'string' && Object.values(languages).includes(value) ? value : undefined
  return new AppleTranslationError(code, phase, language(data.resolvedSource), language(data.target))
}

export interface AppleMtOptions {
  /** Optional local diagnostic. No source, translation, error message, or identifier is emitted. */
  onAttemptTiming?(timing: AppleMtAttemptTiming): void
  helperSrc: string
  helperBin: string
  label: string
  /**
   * S30-9: レーン名(listen=相手ch字幕 / speak=自分の発話)。
   * レーンごとに**別プロセス**を持たせ、片方の翻訳がもう片方を待たせない
   * (S1-9のch別whisper-serverと同じ思想。単一プロセス共用は先着順の直列化になる)
   */
  lane?: string
  /** R23: 言語コード→Locale.Language識別子。言語追加はここだけで済ませる */
  languages: Record<string, string>
  requestTimeoutMs: number
  /**
   * S30-17: 無操作がこの時間続いたらレーンの常駐プロセスを終了する(次の要求で自動再起動)。
   * FMだけがアイドル停止を持ち翻訳/TTSは常駐し続けていた(CORE-0「片側だけ直した」状態)。
   * レーン分離でプロセス数が増えるため、使っていないレーンは必ず畳む
   */
  idleShutdownMs: number
  /** テストから注入可能。productionはElectronのapp.isPackagedで判定する。 */
  isPackaged?: boolean
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: AppleMtOptions): Promise<void> {
  if (!swiftHelperNeedsBuild({
    helperBin: opts.helperBin,
    helperSrc: opts.helperSrc,
    label: 'translate-apple',
    isPackaged: opts.isPackaged
  })) return
  buildPromise ??= new Promise<void>((resolve, reject) => {
    mkdirSync(dirname(opts.helperBin), { recursive: true })
    execFile('swiftc', ['-O', opts.helperSrc, '-o', opts.helperBin], (err) =>
      err ? reject(err) : resolve()
    )
  }).finally(() => {
    buildPromise = null
  })
  return buildPromise
}

export type ApplePairReadiness = 'installed' | 'supported' | 'unsupported' | 'unknown'

const pairCache = new Map<string, ApplePairReadiness>()

const cacheKey = (opts: AppleMtOptions, source: string, target: string): string =>
  `${opts.helperBin}\u0000${source}:${target}`

const parseReadiness = (value: unknown): ApplePairReadiness =>
  value === 'installed' || value === 'supported' || value === 'unsupported' ? value : 'unknown'

/**
 * Apple Translationの端末別pair状態。通常呼出しは表示高速化用cacheを使い、
 * Settings表示時とfeature開始直前はforce=trueで端末を再照会する。
 */
export async function probeApplePairReadiness(
  opts: AppleMtOptions,
  sourceLang: string,
  targetLang: string,
  options: { readonly force?: boolean } = {}
): Promise<ApplePairReadiness> {
  const source = opts.languages[sourceLang]
  const target = opts.languages[targetLang]
  if (!source || !target || source === target) return 'unknown'
  const key = cacheKey(opts, source, target)
  if (!options.force) {
    const cached = pairCache.get(key)
    if (cached !== undefined) return cached
  }
  try {
    await ensureHelper(opts)
    const pair = `${source}:${target}`
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(opts.helperBin, ['probe', pair], { timeout: opts.requestTimeoutMs }, (err, out) =>
        err ? reject(err) : resolve(out)
      )
    })
    const parsed = JSON.parse(stdout.trim()) as {
      available?: boolean
      pairs?: Record<string, unknown>
    }
    const readiness = parsed.available ? parseReadiness(parsed.pairs?.[pair]) : 'unknown'
    pairCache.set(key, readiness)
    return readiness
  } catch {
    pairCache.set(key, 'unknown')
    return 'unknown'
  }
}

/** ユーザー操作でsupported pairのApple言語資産を準備する。 */
export async function prepareApplePair(
  opts: AppleMtOptions,
  sourceLang: string,
  targetLang: string
): Promise<ApplePairReadiness> {
  const source = opts.languages[sourceLang]
  const target = opts.languages[targetLang]
  if (!source || !target || source === target) return 'unknown'
  const key = cacheKey(opts, source, target)
  try {
    await ensureHelper(opts)
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(opts.helperBin, ['prepare', source, target], { timeout: 120_000 }, (err, out) =>
        err ? reject(err) : resolve(out)
      )
    })
    const parsed = JSON.parse(stdout.trim()) as { status?: unknown }
    const readiness = parseReadiness(parsed.status)
    pairCache.set(key, readiness)
    return readiness
  } catch {
    pairCache.set(key, 'unknown')
    return 'unknown'
  }
}

/** ペア導入状況の照会(プロセス内キャッシュ)。不調はfalse=LLM縮退。 */
export async function probeApplePair(
  opts: AppleMtOptions,
  sourceLang: string,
  targetLang: string
): Promise<boolean> {
  return (await probeApplePairReadiness(opts, sourceLang, targetLang)) === 'installed'
}

type HelperProcess = ChildProcessByStdio<Writable, Readable, Readable>

interface Pending {
  id: number
  resolve: (text: string) => void
  reject: (err: Error) => void
}

interface HelperConnection {
  child: HelperProcess
  ready: Promise<void>
  finishReady: (error?: Error) => void
  pending: Pending | null
  rest: string
  closed: boolean
}

/** Keep the underlying operation observed even when its caller stops waiting. */
function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export class AppleTranslator implements Translator {
  readonly name: string
  private connection: HelperConnection | null = null
  private lifetime = new AbortController()
  private nextId = 1
  private requests = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private dispatchChain: Promise<void> = Promise.resolve()

  isRunning(): boolean {
    const child = this.connection?.child
    return !!child && child.exitCode === null && child.signalCode === null
  }

  /** OWNER回帰gateはPIDの再利用を跨がず、所有する子だけを監視する。 */
  processId(): number | null { return this.connection?.child.pid ?? null }
  ownedProcess(): ChildProcess | null { return this.connection?.child ?? null }

  constructor(private readonly opts: AppleMtOptions) {
    this.name = opts.lane ? `${opts.label}[${opts.lane}]` : opts.label
  }

  private armIdleShutdown(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.requests > 0 || !this.connection) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.requests === 0) this.dispose()
    }, this.opts.idleShutdownMs)
    this.idleTimer.unref?.()
  }

  private retire(connection: HelperConnection, error: Error): void {
    if (connection.closed) return
    connection.closed = true
    if (this.connection === connection) this.connection = null
    connection.finishReady(error)
    connection.pending?.reject(error)
    connection.pending = null
    const child = connection.child
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      // A child that ignores TERM must not remain alive after its owner has retired it.
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 1_000)
      timer.unref?.()
      child.once('exit', () => clearTimeout(timer))
    }
  }

  private async ensureChild(signal: AbortSignal): Promise<HelperConnection> {
    signal.throwIfAborted()
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (!this.connection) {
      await ensureHelper(this.opts)
      signal.throwIfAborted()
      this.connection = this.spawnHelper()
    }
    const connection = this.connection
    const abort = () => this.retire(connection, new DOMException('Translation cancelled', 'AbortError'))
    signal.addEventListener('abort', abort, { once: true })
    try {
      await connection.ready
      signal.throwIfAborted()
      return connection
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  private spawnHelper(): HelperConnection {
    const child = spawn(this.opts.helperBin, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] }) as HelperProcess
    let finishReady!: HelperConnection['finishReady']
    const ready = new Promise<void>((resolve, reject) => {
      finishReady = error => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
    })
    const connection: HelperConnection = { child, ready, finishReady, pending: null, rest: '', closed: false }
    const timer = setTimeout(() => this.retire(connection, new Error('translate-apple ready timeout')), 30_000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (connection.closed) return
      connection.rest += chunk
      const lines = connection.rest.split('\n')
      connection.rest = lines.pop() ?? ''
      for (const line of lines) {
        let parsed: { type?: string; id?: number; text?: string; error?: unknown }
        try { parsed = JSON.parse(line) } catch { continue }
        if (parsed.type === 'ready') {
          connection.finishReady()
        } else if (connection.pending && parsed.id === connection.pending.id) {
          const pending = connection.pending
          connection.pending = null
          if (parsed.error !== undefined) pending.reject(nativeError(parsed.error, this.opts.languages))
          else pending.resolve(parsed.text ?? '')
        }
      }
    })
    // Native diagnostics must not fill the pipe and stall translation. Never log their content.
    child.stderr.resume()
    child.stdin.on('error', error => this.retire(connection, error))
    child.on('error', error => this.retire(connection, error))
    child.on('exit', () => this.retire(connection, new Error('translate-apple exited')))
    return connection
  }

  /** S43-6: 1-in-flight、timeoutはdispatch起算。キュー中の取消は先行要求を止めない。 */
  private async translateOnce(req: TranslateRequest, signal: AbortSignal, attempt: 1 | 2): Promise<string> {
    const source = req.sourceLang ? this.opts.languages[req.sourceLang] : 'auto'
    const target = this.opts.languages[req.targetLang]
    if (!source || !target) throw new Error(`apple-mt unsupported pair: ${req.sourceLang}->${req.targetLang}`)
    const queuedAt = performance.now()
    let dispatchedAt: number | undefined
    let readyAt: number | undefined
    let outcome: AppleMtAttemptTiming['outcome'] = 'completed'
    // S49-6: auto判定は「この文が取りうる言語」へ限定する。限定できないときだけ全対応言語。
    const bounded = req.sourceLang
      ? null
      : boundedSourceCandidates(req.targetLang, req.sourceCandidates ?? [], Object.keys(this.opts.languages) as Lang[])
    const candidates = bounded
      ? bounded.map((lang) => this.opts.languages[lang])
      : Object.values(this.opts.languages)
    const run = this.dispatchChain.then(() => {
      signal.throwIfAborted()
      dispatchedAt = performance.now()
      return this.dispatchRequest(source, target, req.text, signal, () => { readyAt = performance.now() }, req.languageContext, candidates)
    })
    this.dispatchChain = run.then(() => undefined, () => undefined)
    try {
      return await untilAborted(run, signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      outcome = signal.aborted ? 'cancelled'
        : message === 'apple-mt request timeout' ? 'request-timeout'
        : message === 'translate-apple ready timeout' ? 'ready-timeout'
        : message === 'translate-apple exited' ? 'helper-exited' : 'provider-error'
      throw error
    } finally {
      const endedAt = performance.now()
      try {
        this.opts.onAttemptTiming?.({
          attempt, outcome,
          queueMs: (dispatchedAt ?? endedAt) - queuedAt,
          startupMs: dispatchedAt === undefined ? 0 : (readyAt ?? endedAt) - dispatchedAt,
          processingMs: readyAt === undefined ? 0 : endedAt - readyAt,
          totalMs: endedAt - queuedAt
        })
      } catch { /* Diagnostics cannot change translation or recovery. */ }
    }
  }

  private async dispatchRequest(source: string, target: string, text: string, signal: AbortSignal, onReady: () => void, languageContext?: string, candidates: string[] = Object.values(this.opts.languages)): Promise<string> {
    const connection = await this.ensureChild(signal)
    signal.throwIfAborted()
    if (connection.closed) throw new Error('translate-apple exited')
    onReady()
    const id = this.nextId++
    return new Promise<string>((resolve, reject) => {
      const abort = () => this.retire(connection, new DOMException('Translation cancelled', 'AbortError'))
      const timer = setTimeout(() => this.retire(connection, new Error('apple-mt request timeout')), this.opts.requestTimeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
      }
      connection.pending = {
        id,
        resolve: value => { cleanup(); resolve(value) },
        reject: error => { cleanup(); reject(error) }
      }
      signal.addEventListener('abort', abort, { once: true })
      connection.child.stdin.write(JSON.stringify({
        id, source, target, text,
        ...(source === 'auto' ? { candidates, ...(languageContext ? { languageContext } : {}) } : {})
      }) + '\n')
    })
  }

  /** 一時失敗はAppleで1回再試行する。取消・disposeされた要求は再投入しない。 */
  async *translateStream(req: TranslateRequest & { sourceLang?: Lang }): AsyncIterable<string> {
    const signal = req.signal ? AbortSignal.any([req.signal, this.lifetime.signal]) : this.lifetime.signal
    this.requests++
    try {
      signal.throwIfAborted()
      try {
        yield await this.translateOnce(req, signal, 1)
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof AppleTranslationError && !error.retryable) throw error
        yield await this.translateOnce(req, signal, 2)
      }
    } finally {
      this.requests--
      this.armIdleShutdown()
    }
  }

  dispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const lifetime = this.lifetime
    this.lifetime = new AbortController()
    lifetime.abort()
    if (this.connection) this.retire(this.connection, new DOMException('Translation disposed', 'AbortError'))
  }
}
