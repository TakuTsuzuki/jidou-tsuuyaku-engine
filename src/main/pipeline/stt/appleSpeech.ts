import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { swiftHelperNeedsBuild } from '../../swiftHelper'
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
  stability: {
    stabilityMs: number
    minimumTextLength: number
    minimumRangeMs: number
  }
  /** テスト注入用。productionはswiftHelperNeedsBuildがElectronから判定する。 */
  isPackaged?: boolean
}

export interface AppleHelperEvent {
  type: 'ready' | 'partial' | 'final' | 'error' | 'metrics'
  text?: string
  startMs?: number
  endMs?: number
  message?: string
  inputFrames?: number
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
    // Meeting start must neither trigger a TCC prompt nor choose a provider that
    // cannot consume audio. Authorization is acquired only by explicit prepare.
    if (parsed.authorization === 'denied' || parsed.authorization === 'restricted') {
      return 'unsupported'
    }
    if (parsed.authorization !== 'authorized') return 'unknown'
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

  constructor(private readonly language: string) {}

  map(event: AppleHelperEvent): SttEvent | null {
    if (event.type !== 'partial' && event.type !== 'final') return null
    const text = (event.text ?? '').trim()
    if (!text) return null
    const utteranceId = `apple-${this.sequence}`
    if (event.type === 'final') this.sequence++
    return {
      utteranceId,
      text,
      isFinal: event.type === 'final',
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
            !['ready', 'partial', 'final', 'error', 'metrics'].includes(parsed.type)) continue
        events.push(parsed as unknown as AppleHelperEvent)
      } catch {
        // helper再起動時の壊れた末尾行は無視し、次の正規イベントを処理する。
      }
    }
    return events
  }
}

export class VolatileFinalizeScheduler {
  private signature: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private fired = false

  constructor(
    private readonly config: AppleSpeechOptions['stability'],
    private readonly requestFinalize: (throughMs: number) => void
  ) {}

  observe(event: { text: string; startMs: number; endMs?: number }): void {
    const endMs = event.endMs ?? event.startMs
    const eligible =
      event.text.trim().length >= this.config.minimumTextLength &&
      endMs - event.startMs >= this.config.minimumRangeMs
    if (!eligible) {
      this.cancelPending()
      this.signature = null
      this.fired = false
      return
    }
    const next = `${event.startMs}:${endMs}:${event.text}`
    if (next === this.signature) return
    this.cancelPending()
    this.signature = next
    this.fired = false
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.fired || this.signature !== next) return
      this.fired = true
      this.requestFinalize(endMs)
    }, this.config.stabilityMs)
  }

  finalized(): void {
    this.cancelPending()
    this.signature = null
    this.fired = false
  }

  close(): void {
    this.finalized()
  }

  private cancelPending(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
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
  language: string
): Promise<AppleSpeechReadiness> {
  const locale = resolveAppleLocale(language, options.locales)
  if (!locale) return 'unsupported'
  try {
    await ensureHelper(options)
    const stdout = await execHelper(
      options.helperBin,
      ['prepare', '--locale', locale],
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
  private readonly stability: VolatileFinalizeScheduler
  private closed = false
  private ready = false

  constructor(
    private readonly child: HelperProcess,
    private readonly control: Writable | null,
    options: AppleSpeechOptions,
    private readonly session: SttSessionOptions,
    onReady: () => void,
    onReadyError: (error: Error) => void
  ) {
    this.mapper = new AppleSttEventMapper(session.language)
    this.stability = new VolatileFinalizeScheduler(options.stability, (throughMs) => {
      this.writeControl({ type: 'finalize', throughMs })
    })
    const timer = setTimeout(
      () => onReadyError(new Error('stt-apple ready timeout')),
      options.readyTimeoutMs
    )
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      for (const event of this.lines.push(chunk)) {
        if (event.type === 'ready') {
          if (this.ready) continue
          this.ready = true
          clearTimeout(timer)
          onReady()
          continue
        }
        if (event.type === 'error') {
          const error = new Error(event.message ?? 'stt-apple error')
          if (this.ready) this.session.onError(error)
          else {
            clearTimeout(timer)
            onReadyError(error)
          }
          continue
        }
        const mapped = this.mapper.map(event)
        if (!mapped) continue
        if (mapped.isFinal) this.stability.finalized()
        else this.stability.observe(mapped)
        this.session.onEvent(mapped)
      }
    })
    child.stderr.resume()
    child.on('error', (error) => {
      clearTimeout(timer)
      if (this.ready) this.session.onError(error)
      else onReadyError(error)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      if (this.closed) return
      const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
      const error = new Error(`stt-apple exited unexpectedly (${reason})`)
      if (this.ready) this.session.onError(error)
      else onReadyError(error)
    })
  }

  sendAudio(pcm16: Buffer): void {
    if (!this.closed && this.ready) this.child.stdin.write(pcm16)
  }

  flush(): void {
    if (!this.closed) this.writeControl({ type: 'finalize' })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.stability.close()
    try {
      this.child.stdin.end()
      this.control?.end()
    } catch {
      // 既にhelperが終了していてもcloseは冪等に完走する。
    }
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) return resolve()
      const timeout = setTimeout(() => {
        this.child.kill('SIGKILL')
        resolve()
      }, 3_000)
      this.child.once('exit', () => {
        clearTimeout(timeout)
        resolve()
      })
    })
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
    await ensureHelper(this.options)
    const child = spawn(
      this.options.helperBin,
      ['run', '--locale', locale, '--control-fd', '3'],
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
        sessionOptions,
        finishReady,
        failReady
      )
    })
  }
}
