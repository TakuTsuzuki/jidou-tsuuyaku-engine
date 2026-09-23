import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { swiftHelperNeedsBuild } from '../../swiftHelper'
import { DualLocaleLane } from './dualLocale'
import type {
  SttEvent,
  SttProvider,
  SttSession,
  SttSessionCapabilities,
  SttSessionOptions
} from './SttProvider'

export type AppleSpeechReadiness = 'installed' | 'supported' | 'unsupported' | 'unknown'

export interface AppleSpeechOptions {
  helperSrc: string
  helperBin: string
  label: string
  locales: Record<string, string>
  readyTimeoutMs: number
  probeTimeoutMs: number
  assetTimeoutMs: number

  /** テスト注入用。productionはswiftHelperNeedsBuildがElectronから判定する。 */
  isPackaged?: boolean
}

export interface AppleHelperToken {
  text: string
  startMs: number
  endMs: number
  /** S62-5: Apple transcriptionConfidence(0..1)。accurate/secondary finalだけが持つ。 */
  confidence?: number
}

export interface AppleHelperEvent {
  type: 'ready' | 'partial' | 'final' | 'progress' | 'error' | 'metrics' | 'complete'
  /** S62-5: `secondary`=同じ音声を相手側の言語で認識したaccurate結果、`secondary-fast`=その速報 */
  stream?: 'fast' | 'accurate' | 'secondary' | 'secondary-fast'
  text?: string
  startMs?: number
  endMs?: number
  contentEndMs?: number
  finalizedThroughMs?: number
  message?: string
  inputFrames?: number
  /** S62-5: `ready`で、secondary localeのanalyzerが起動したか。 */
  secondary?: boolean
  tokens?: AppleHelperToken[]
}

const APPLE_CAPABILITIES: Readonly<SttSessionCapabilities> = Object.freeze({
  supportsAutoLanguage: false,
  ownsEndpointing: true,
  emitsVolatile: true,
  emitsAudioRange: true,
  requiresInstalledAsset: true,
  volatileTranslation: 'final-only',
  lowLatencyFinals: true
})

export function resolveAppleLocale(
  language: string,
  locales: Record<string, string>
): string | null {
  if (language === 'auto') return null
  return locales[language] ?? null
}

export function decideLocalSttEngine(input: {
  engine: 'auto' | 'appleSpeech' | 'localWhisper'
  language: string
  appleReadiness: AppleSpeechReadiness
}): 'appleSpeech' | 'localWhisper' {
  if (input.engine === 'appleSpeech') return 'appleSpeech'
  if (input.engine === 'localWhisper') return 'localWhisper'
  return input.language !== 'auto' && input.appleReadiness === 'installed'
    ? 'appleSpeech'
    : 'localWhisper'
}

export function parseAppleSpeechProbe(
  stdout: string,
  locale: string
): AppleSpeechReadiness {
  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
    if (parsed.available !== true) return 'unsupported'
    // SpeechAnalyzer is on-device; SFSpeechRecognizer's server-recognition
    // authorization does not apply. Capture permissions remain with audio input.
    const supported = parsed.supported
    const installed = parsed.installed
    if (!supported || typeof supported !== 'object' ||
        !installed || typeof installed !== 'object') return 'unknown'
    if ((supported as Record<string, unknown>)[locale] !== true) return 'unsupported'
    return (installed as Record<string, unknown>)[locale] === true ? 'installed' : 'supported'
  } catch {
    return 'unknown'
  }
}

export class AppleSttEventMapper {
  private sequence = 0
  private throughMs = 0
  private fastThroughMs = 0
  private accurateThroughMs = 0
  private fastCutMs = 0
  private fast: AppleHelperEvent[] = []
  private pending: AppleHelperEvent[] = []
  private lastDraft = ''
  private finished = false

  constructor(private readonly language: string) {}

  map(event: AppleHelperEvent): SttEvent[] {
    if (this.finished) return []
    if (event.stream === 'accurate' && event.type === 'final') {
      this.accurateThroughMs = Math.max(this.accurateThroughMs,
        event.finalizedThroughMs ?? event.endMs ?? 0)
      // Empty results still advance authoritative coverage. They do not create
      // utterances, and reissued finals cannot duplicate an already queued one.
      if (event.text?.trim() && (event.endMs ?? 0) >
          (this.pending.at(-1)?.endMs ?? this.throughMs)) this.pending.push(event)
    } else if (event.stream === 'fast' && (event.type === 'partial' || event.type === 'final')) {
      const priorThrough = this.fastThroughMs
      this.fastThroughMs = Math.max(priorThrough, event.finalizedThroughMs ??
        (event.type === 'final' ? event.endMs ?? 0 : 0))
      if (event.text?.trim() && (event.endMs ?? 0) > this.fastCutMs &&
          (event.startMs ?? 0) >= priorThrough) {
        // A phrase's volatile range can shrink at either end when finalized.
        // It is one evolving result, not a new phrase keyed by its start time.
        // A later result may also finalize an unchanged earlier phrase without
        // reissuing it. Preserve that disjoint phrase using Apple's watermark.
        this.fast = this.fast.filter(part => part.type === 'final' ||
          (part.endMs! <= (event.startMs ?? 0) && part.endMs! <= this.fastThroughMs))
        this.fast.push(event)
      }
      this.fast = this.fast.map(part => part.endMs! <= this.fastThroughMs && part.type !== 'final'
        ? { ...part, type: 'final' } : part)
    } else return []

    const emitted: SttEvent[] = []
    let readyCount = 0
    let readyCutMs = this.fastCutMs
    for (const [index, next] of this.pending.entries()) {
      if (this.fastThroughMs < (next.contentEndMs ?? next.endMs!)) break
      let boundary = Math.min(next.endMs!, this.fastThroughMs)
      // Both modules must rule out future text before treating a coarse suffix
      // as padding. A known next accurate utterance is never an empty gap.
      const gapThrough = Math.min(this.fastThroughMs, this.accurateThroughMs,
        this.pending[index + 1]?.startMs ?? Infinity)
      let blocked = false
      for (const part of this.fast) {
        if ((part.startMs ?? 0) < boundary && part.endMs! > boundary && !part.tokens?.length) {
          if (part.endMs! > gapThrough) { blocked = true; break }
          // Cut only the covered coarse suffix, not all the way to the watermark:
          // a new volatile result can begin inside that finalization gap.
          boundary = part.endMs!
        }
      }
      // An implicitly finalized coarse phrase may never receive token ranges.
      // Look ahead to accurate results covering the whole phrase, then publish
      // the ready prefix together. A coarse head must not block later finals.
      if (!blocked) { readyCount = index + 1; readyCutMs = boundary }
    }
    for (const [index, next] of this.pending.splice(0, readyCount).entries()) {
      if (next.endMs! <= this.throughMs) continue
      emitted.push(this.commit(next, index === readyCount - 1 ? readyCutMs : undefined))
    }
    const parts = this.fast.flatMap<Pick<AppleHelperEvent, 'text' | 'startMs' | 'endMs'>>(part => {
      if ((part.startMs ?? 0) >= this.fastCutMs) return [part]
      // 単語rangeは前の無音を抱える。発声(終端から最大400ms)が切れ目より前の単語は、
      // 確定済みの発話の尻尾(実測: "Okay, thank you." の後に "you." だけの行が残った)。
      const tokens = (part.tokens ?? []).filter(token =>
        token.endMs - Math.min(token.endMs - token.startMs, 400) >= this.fastCutMs)
      return tokens.length ? [{text:tokens.map(token => token.text).join(''),
        startMs:tokens[0].startMs, endMs:tokens.at(-1)?.endMs}] : []
    })
    const text = parts.map(part => (part.text ?? '').trim()).join(' ').trim()
    if (text && `${this.sequence}:${text}` !== this.lastDraft) {
      this.lastDraft = `${this.sequence}:${text}`
      emitted.push(this.event({text, startMs:parts[0].startMs, endMs:parts.at(-1)?.endMs}, false))
    }
    return emitted
  }

  finish(): SttEvent[] {
    if (this.finished) return []
    this.finished = true
    const emitted: SttEvent[] = []
    for (const event of this.pending) {
      if (event.endMs! > this.throughMs) emitted.push(this.commit(event))
    }
    this.pending = []
    this.fast = []
    return emitted
  }

  private commit(event: AppleHelperEvent, cutMs?: number): SttEvent {
    const result = this.event(event, true)
    this.sequence++
    this.throughMs = event.endMs!
    this.fastCutMs = Math.max(this.fastCutMs, cutMs ?? Math.min(this.throughMs, this.fastThroughMs))
    this.fast = this.fast.filter(part => part.endMs! > this.fastCutMs)
    return result
  }

  private event(event: Pick<AppleHelperEvent, 'text' | 'startMs' | 'endMs'>, isFinal: boolean): SttEvent {
    return {
      utteranceId: `apple-${this.sequence}`,
      text: (event.text ?? '').trim(),
      isFinal,
      lang: this.language,
      startMs: Math.max(0, event.startMs ?? 0),
      endMs: event.endMs === undefined ? undefined : Math.max(0, event.endMs)
    }
  }
}

export class NdjsonBuffer {
  private remainder = ''

  push(chunk: string): AppleHelperEvent[] {
    this.remainder += chunk
    const lines = this.remainder.split('\n')
    this.remainder = lines.pop() ?? ''
    const events: AppleHelperEvent[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>
        if (typeof parsed.type !== 'string' ||
            !['ready', 'partial', 'final', 'progress', 'error', 'metrics', 'complete'].includes(parsed.type)) continue
        events.push(parsed as unknown as AppleHelperEvent)
      } catch {
        // helper再起動時の壊れた末尾行は無視し、次の正規イベントを処理する。
      }
    }
    return events
  }
}

let helperBuild: Promise<void> | null = null

const APPLE_HELPER_INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.takutsuzuki.jido-tsuyaku.stt-apple</string>
<key>CFBundleName</key><string>JidoSpeechAnalyzer</string>
<key>NSSpeechRecognitionUsageDescription</key>
<string>会議音声を端末上でリアルタイム文字起こしするため、音声認識を使用します。</string>
</dict></plist>`

async function ensureHelper(options: AppleSpeechOptions): Promise<void> {
  if (!swiftHelperNeedsBuild({
    helperSrc: options.helperSrc,
    helperBin: options.helperBin,
    label: 'stt-apple',
    isPackaged: options.isPackaged
  })) return
  helperBuild ??= new Promise<void>((resolve, reject) => {
    mkdirSync(dirname(options.helperBin), { recursive: true })
    const moduleCache = join(dirname(options.helperBin), '.stt-apple-module-cache')
    mkdirSync(moduleCache, { recursive: true })
    const infoPlist = join(moduleCache, 'Info.plist')
    writeFileSync(infoPlist, APPLE_HELPER_INFO_PLIST)
    execFile('xcrun', [
      'swiftc', '-module-cache-path', moduleCache, '-O', options.helperSrc,
      '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist',
      '-Xlinker', infoPlist,
      '-o', options.helperBin
    ], (error) => {
      if (error) return reject(error)
      execFile('codesign', ['--force', '--sign', '-', options.helperBin], (signError) => {
        if (signError) reject(signError)
        else resolve()
      })
    })
  }).finally(() => { helperBuild = null })
  await helperBuild
}

const readinessCache = new Map<string, AppleSpeechReadiness>()

export function clearAppleSpeechReadinessCache(): void {
  readinessCache.clear()
}

export async function probeAppleSpeechReadiness(
  options: AppleSpeechOptions,
  language: string,
  probeOptions: { force?: boolean } = {}
): Promise<AppleSpeechReadiness> {
  const locale = resolveAppleLocale(language, options.locales)
  if (!locale) return 'unsupported'
  const key = `${options.helperBin}\u0000${locale}`
  // Only a confirmed installed asset is safe to cache for the app lifetime.
  // Permission and installation can change in System Settings while the app is open.
  if (!probeOptions.force && readinessCache.get(key) === 'installed') return 'installed'
  try {
    await ensureHelper(options)
    const stdout = await execHelper(options.helperBin, ['probe', locale], options.probeTimeoutMs)
    const readiness = parseAppleSpeechProbe(stdout, locale)
    if (readiness === 'installed') readinessCache.set(key, readiness)
    else readinessCache.delete(key)
    return readiness
  } catch {
    readinessCache.delete(key)
    return 'unknown'
  }
}

export async function prepareAppleSpeechAsset(
  options: AppleSpeechOptions,
  language: string,
  keepLanguages?: readonly string[]
): Promise<AppleSpeechReadiness> {
  const locale = resolveAppleLocale(language, options.locales)
  if (!locale) return 'unsupported'
  try {
    await ensureHelper(options)
    const stdout = await execHelper(
      options.helperBin,
      ['prepare', '--locale', locale, ...(keepLanguages ? ['--keep-locales',
        [...new Set([locale, ...keepLanguages.map(language => resolveAppleLocale(language, options.locales)).filter(Boolean)])].join(',')] : [])],
      options.assetTimeoutMs
    )
    const readiness = parseAppleSpeechProbe(stdout, locale)
    const key = `${options.helperBin}\u0000${locale}`
    if (readiness === 'installed') readinessCache.set(key, readiness)
    else readinessCache.delete(key)
    return readiness
  } catch {
    readinessCache.delete(`${options.helperBin}\u0000${locale}`)
    return 'unknown'
  }
}

function execHelper(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

type HelperProcess = ChildProcessByStdio<Writable, Readable, Readable>

class AppleSpeechSession implements SttSession {
  readonly capabilities = APPLE_CAPABILITIES
  private readonly mapper: AppleSttEventMapper
  private readonly lines = new NdjsonBuffer()
  /** S62-5: helperが並走言語のanalyzerを起動したときだけ、mapperの代わりに使う。 */
  private dual: DualLocaleLane | null = null
  private dualTimer: ReturnType<typeof setTimeout> | null = null
  private secondaryRequestedMs = -1
  private closed = false
  private ready = false
  private processClosed = false
  private closing: Promise<void> | null = null
  private pendingError: Error | null = null

  constructor(
    private readonly child: HelperProcess,
    private readonly control: Writable | null,
    options: AppleSpeechOptions,
    private readonly session: SttSessionOptions,
    onReady: () => void,
    onReadyError: (error: Error) => void
  ) {
    this.mapper = new AppleSttEventMapper(session.language)
    const timer = setTimeout(
      () => onReadyError(new Error('stt-apple ready timeout')),
      options.readyTimeoutMs
    )
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      for (const event of this.lines.push(chunk)) {
        if (event.type === 'ready') {
          if (this.ready) continue
          if (event.secondary === true && session.secondaryLanguage) {
            this.dual = new DualLocaleLane(session.language, session.secondaryLanguage, session.showSecondaryDrafts === true)
          }
          this.ready = true
          clearTimeout(timer)
          onReady()
          continue
        }
        if (event.type === 'error') {
          const error = new Error(event.message ?? 'stt-apple error')
          if (this.ready) this.drainAfterError(error)
          else {
            clearTimeout(timer)
            onReadyError(error)
          }
          continue
        }
        if (event.type === 'complete') {
          this.finishResults()
          continue
        }
        if (!this.dual) {
          for (const result of this.mapper.map(event)) this.session.onEvent(result)
          continue
        }
        this.emitDual(this.dual.push(event, Date.now()))
      }
    })
    child.stderr.resume()
    child.on('error', (error) => {
      clearTimeout(timer)
      if (this.ready) this.drainAfterError(error)
      else onReadyError(error)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      if (this.closed) return
      const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
      const error = new Error(`stt-apple exited unexpectedly (${reason})`)
      // Node's exit event does not imply stdout has drained. Preserve later
      // accurate results before notifying the owner (which invalidates this lane).
      if (this.ready) this.drainAfterError(error)
      else onReadyError(error)
    })
    child.on('close', () => {
      this.processClosed = true
      this.finishResults()
    })
  }

  sendAudio(pcm16: Buffer): void {
    if (!this.closed && this.ready) this.child.stdin.write(pcm16)
  }

  flush(): void {
    if (!this.closed) this.writeControl({ type: 'finalize' })
  }

  close(): Promise<void> {
    return this.closing ??= this.drain()
  }

  /** S62-5: 並走レーンの出力を渡し、待たせている確定の期限とBの確定要求を整える。 */
  private emitDual(events: SttEvent[]): void {
    for (const event of events) this.session.onEvent(event)
    if (this.dualTimer) clearTimeout(this.dualTimer)
    this.dualTimer = null
    if (!this.dual || this.closed) return
    const deadline = this.dual.nextDeadline()
    if (deadline !== null) {
      this.dualTimer = setTimeout(() => {
        this.dualTimer = null
        if (this.dual && !this.closed) this.emitDual(this.dual.tick(Date.now()))
      }, Math.max(0, deadline - Date.now()))
    }
    const throughMs = this.dual.wants()
    if (throughMs !== null && throughMs > this.secondaryRequestedMs) {
      this.secondaryRequestedMs = throughMs
      this.writeControl({ type: 'finalize-secondary', throughMs })
    }
  }

  private async drain(): Promise<void> {
    this.closed = true
    if (this.dualTimer) clearTimeout(this.dualTimer)
    this.dualTimer = null
    try {
      this.child.stdin.end()
      this.control?.end()
    } catch {
      // 既にhelperが終了していてもcloseは冪等に完走する。
    }
    await new Promise<void>((resolve) => {
      if (this.processClosed) return resolve()
      const timeout = setTimeout(() => {
        this.pendingError ??= new Error('stt-apple drain timeout')
        this.finishResults()
        this.child.kill('SIGKILL')
        resolve()
      }, 3_000)
      this.child.once('close', () => {
        clearTimeout(timeout)
        resolve()
      })
    })
  }

  private drainAfterError(error: Error): void {
    this.pendingError ??= error
    void this.close()
  }

  private finishResults(): void {
    if (this.dual) for (const event of this.dual.finish(Date.now())) this.session.onEvent(event)
    else for (const final of this.mapper.finish()) this.session.onEvent(final)
    if (this.pendingError) {
      const error = this.pendingError
      this.pendingError = null
      this.session.onError(error)
    }
  }

  private writeControl(message: Record<string, unknown>): void {
    if (!this.control?.writable) return
    this.control.write(`${JSON.stringify(message)}\n`)
  }
}

export class AppleSpeechStt implements SttProvider {
  readonly name = 'apple-speech'

  constructor(private readonly options: AppleSpeechOptions) {}

  async start(sessionOptions: SttSessionOptions): Promise<SttSession> {
    const locale = resolveAppleLocale(sessionOptions.language, this.options.locales)
    if (!locale) throw new Error(`apple-speech unsupported language: ${sessionOptions.language}`)
    const readiness = await probeAppleSpeechReadiness(this.options, sessionOptions.language)
    if (readiness !== 'installed') {
      throw new Error(`apple-speech asset is not installed: ${locale} (${readiness})`)
    }
    const secondary = await this.resolveSecondaryLocale(sessionOptions, locale)
    await ensureHelper(this.options)
    const child = spawn(
      this.options.helperBin,
      ['run', '--locale', locale,
        ...(secondary ? ['--secondary-locale', secondary] : []),
        '--control-fd', '3'],
      { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }
    ) as unknown as HelperProcess
    const control = (child.stdio as unknown as Array<Writable | null>)[3] ?? null
    return new Promise<SttSession>((resolve, reject) => {
      let settled = false
      const finishReady = (): void => {
        if (settled) return
        settled = true
        resolve(session)
      }
      const failReady = (error: Error): void => {
        if (settled) return
        settled = true
        child.kill('SIGKILL')
        reject(error)
      }
      const session = new AppleSpeechSession(
        child,
        control,
        this.options,
        secondary ? sessionOptions : { ...sessionOptions, secondaryLanguage: undefined },
        finishReady,
        failReady
      )
    })
  }

  /**
   * S62-5: 相手側の言語を同じレーンで並走させるlocale。未導入・非対応・同一localeは
   * 単一言語へ戻す(レーンを失敗させない)。
   */
  private async resolveSecondaryLocale(options: SttSessionOptions, primary: string): Promise<string | null> {
    const language = options.secondaryLanguage
    if (!language || language === 'auto' || language === options.language) return null
    const locale = resolveAppleLocale(language, this.options.locales)
    if (!locale || locale === primary) return null
    return await probeAppleSpeechReadiness(this.options, language) === 'installed' ? locale : null
  }
}
