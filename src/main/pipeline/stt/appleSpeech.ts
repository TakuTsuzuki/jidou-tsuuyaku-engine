import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { SttEvent, SttProvider, SttSession, SttSessionOptions } from './SttProvider'

/**
 * S21: Apple SpeechAnalyzer/SpeechTranscriber(macOS 26+)によるオンデバイスSTT。
 * 実体は scripts/stt-apple.swift(→vendor/bin/stt-apple)の子プロセス。
 * プロトコル(NDJSON/制御fd)はヘルパー冒頭コメントが正。
 * 競合Kanary.appと同一のOS純正エンジンで、whisperのチャンク境界劣化がない
 * 真のストリーミング認識(単語単位のvolatile partial+句読点付きfinal)を得る。
 */

export interface AppleSpeechOptions {
  helperSrc: string
  helperBin: string
  /** UI表示用エンジン名 */
  label: string
  /** 言語コード→BCP47ロケール。R23: 対応言語の追加はここ(config)だけで済ませる */
  locales: Record<string, string>
  /** ready待ちタイムアウトms(資産DL中はassetイベントで延長される) */
  readyTimeoutMs: number
  /** モデル資産DL許容ms(初回のみ) */
  assetTimeoutMs: number
}

/** S21-2: 言語コード→ロケール解決(未定義言語・autoはnull=Apple経路対象外) */
export function resolveAppleLocale(
  language: string,
  locales: Record<string, string>
): string | null {
  if (language === 'auto') return null
  return locales[language] ?? null
}

/**
 * S21-3: エンジン自動選択の純関数。
 * 'auto'は「Apple利用可(OS/ロケール)ならApple、それ以外はwhisper」。
 * 明示指定はそのまま従う(appleSpeech指定で利用不可なら呼び出し側でエラーにする)。
 */
export function decideSttEngine(input: {
  engine: 'auto' | 'appleSpeech' | 'localWhisper'
  language: string
  appleSupported: boolean
}): 'appleSpeech' | 'localWhisper' {
  if (input.engine === 'localWhisper') return 'localWhisper'
  if (input.engine === 'appleSpeech') return 'appleSpeech'
  return input.appleSupported && input.language !== 'auto' ? 'appleSpeech' : 'localWhisper'
}

interface HelperEvent {
  type: 'ready' | 'partial' | 'final' | 'error' | 'asset'
  text?: string
  startMs?: number
  endMs?: number
  message?: string
  state?: string
}

/**
 * S21-4: ヘルパーNDJSON→SttEventの変換と発話ID採番(純ロジック、テスト対象)。
 * partialは現行発話IDを共有し、finalで確定して次のIDへ進む。
 */
export class AppleSttEventMapper {
  private seq = 0

  constructor(private readonly lang: string) {}

  map(event: HelperEvent): SttEvent | null {
    if (event.type !== 'partial' && event.type !== 'final') return null
    const text = (event.text ?? '').trim()
    if (text.length === 0) return null
    const utteranceId = `apple-${this.seq}`
    if (event.type === 'final') this.seq += 1
    return {
      utteranceId,
      text,
      isFinal: event.type === 'final',
      lang: this.lang,
      startMs: event.startMs ?? 0,
      endMs: event.endMs
    }
  }
}

/** NDJSON行バッファ(切れた行を跨いで復元する。純ロジック、テスト対象) */
export class NdjsonBuffer {
  private rest = ''

  push(chunk: string): HelperEvent[] {
    this.rest += chunk
    const lines = this.rest.split('\n')
    this.rest = lines.pop() ?? ''
    const events: HelperEvent[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        events.push(JSON.parse(trimmed) as HelperEvent)
      } catch {
        // 壊れた行は捨てる(ヘルパー再起動時の断片等)
      }
    }
    return events
  }
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: AppleSpeechOptions): Promise<void> {
  if (
    existsSync(opts.helperBin) &&
    statSync(opts.helperBin).mtimeMs >= statSync(opts.helperSrc).mtimeMs
  ) {
    return
  }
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

const probeCache = new Map<string, boolean>()

/** ロケール対応状況の照会(プロセス内キャッシュ)。ヘルパー不調はfalse=whisper縮退。 */
export async function probeAppleSupport(
  opts: AppleSpeechOptions,
  language: string
): Promise<boolean> {
  const locale = resolveAppleLocale(language, opts.locales)
  if (!locale) return false
  const cached = probeCache.get(locale)
  if (cached !== undefined) return cached
  try {
    await ensureHelper(opts)
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(opts.helperBin, ['probe', ...Object.values(opts.locales)], { timeout: 30_000 },
        (err, out) => (err ? reject(err) : resolve(out))
      )
    })
    const parsed = JSON.parse(stdout.trim()) as {
      available: boolean
      supported: Record<string, boolean>
    }
    for (const loc of Object.values(opts.locales)) {
      probeCache.set(loc, parsed.available && parsed.supported[loc] === true)
    }
    return probeCache.get(locale) ?? false
  } catch {
    probeCache.set(locale, false)
    return false
  }
}

type HelperProcess = ChildProcessByStdio<Writable, Readable, Readable>

class AppleSpeechSession implements SttSession {
  private readonly mapper: AppleSttEventMapper
  private readonly ndjson = new NdjsonBuffer()
  private ready = false
  private closed = false
  private readonly preReady: Buffer[] = []

  constructor(
    private readonly child: HelperProcess,
    private readonly control: Writable | null,
    private readonly opts: SttSessionOptions,
    onReady: () => void,
    onReadyError: (err: Error) => void,
    assetTimeoutMs: number,
    readyTimeoutMs: number
  ) {
    this.mapper = new AppleSttEventMapper(opts.language)
    let timer = setTimeout(() => onReadyError(new Error('stt-apple ready timeout')), readyTimeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      for (const event of this.ndjson.push(chunk)) {
        if (event.type === 'ready') {
          this.ready = true
          clearTimeout(timer)
          for (const pending of this.preReady.splice(0)) this.child.stdin.write(pending)
          onReady()
          continue
        }
        if (event.type === 'asset') {
          // モデル資産DL中はready期限を延長(初回のみ)
          clearTimeout(timer)
          timer = setTimeout(
            () => onReadyError(new Error('stt-apple asset download timeout')),
            assetTimeoutMs
          )
          continue
        }
        if (event.type === 'error') {
          const err = new Error(event.message ?? 'stt-apple error')
          if (!this.ready) onReadyError(err)
          else this.opts.onError(err)
          continue
        }
        const mapped = this.mapper.map(event)
        if (mapped) this.opts.onEvent(mapped)
      }
    })
    child.stderr.on('data', () => {})
    child.on('exit', (code, signal) => {
      if (this.closed) return
      const reason = signal ? `signal ${signal}` : `code ${code}`
      const err = new Error(`stt-apple exited unexpectedly (${reason})`)
      if (!this.ready) onReadyError(err)
      else this.opts.onError(err)
    })
    child.on('error', (err) => (this.ready ? this.opts.onError(err) : onReadyError(err)))
  }

  sendAudio(pcm16: Buffer): void {
    if (this.closed) return
    if (!this.ready) {
      this.preReady.push(Buffer.from(pcm16))
      return
    }
    this.child.stdin.write(pcm16)
  }

  flush(): void {
    if (this.closed) return
    this.control?.write('flush\n')
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      this.control?.write('quit\n')
      this.child.stdin.end()
    } catch {
      // 既に死んでいる場合は無視
    }
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        this.child.kill('SIGKILL')
        resolve()
      }, 3_000)
      this.child.once('exit', () => {
        clearTimeout(killTimer)
        resolve()
      })
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        clearTimeout(killTimer)
        resolve()
      }
    })
  }
}

export class AppleSpeechStt implements SttProvider {
  readonly name = 'apple-speech'

  constructor(private readonly opts: AppleSpeechOptions) {}

  async start(sessionOpts: SttSessionOptions): Promise<SttSession> {
    const locale = resolveAppleLocale(sessionOpts.language, this.opts.locales)
    if (!locale) {
      throw new Error(`apple-speech does not support language: ${sessionOpts.language}`)
    }
    await ensureHelper(this.opts)
    const child = spawn(
      this.opts.helperBin,
      ['run', '--locale', locale, '--control-fd', '3'],
      { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] }
    ) as unknown as HelperProcess
    const control = (child.stdio as unknown as Array<Writable | null>)[3] ?? null
    return new Promise<SttSession>((resolve, reject) => {
      let settled = false
      const session = new AppleSpeechSession(
        child,
        control,
        sessionOpts,
        () => {
          if (!settled) {
            settled = true
            resolve(session)
          }
        },
        (err) => {
          if (!settled) {
            settled = true
            child.kill('SIGKILL')
            reject(err)
          }
        },
        this.opts.assetTimeoutMs,
        this.opts.readyTimeoutMs
      )
    })
  }
}
