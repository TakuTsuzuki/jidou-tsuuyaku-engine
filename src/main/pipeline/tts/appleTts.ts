import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { TtsOptions, TtsProvider } from './TtsProvider'

/**
 * S27-9: Apple AVSpeechSynthesizer(macOS 26+)によるオンデバイスTTS。
 * 実体は scripts/tts-apple.swift(→vendor/bin/tts-apple)の常駐子プロセス。
 * enhanced/premium声はOS設定からの手動DLが必要なため、導入済み品質をprobeで確認し、
 * minQuality未満(compact声=ロボ声)のロケールはKokoro/sayへ縮退する(LocalTtsRouter)。
 */

export type AppleVoiceQuality = 'default' | 'enhanced' | 'premium'

export interface AppleTtsOptions {
  helperSrc: string
  helperBin: string
  label: string
  /** R23: 言語コード→BCP47。言語追加はここだけで済ませる */
  locales: Record<string, string>
  /** この品質以上の声が導入済みの言語のみAppleを使う */
  minQuality: AppleVoiceQuality
  requestTimeoutMs: number
}

const QUALITY_RANK: Record<AppleVoiceQuality, number> = { default: 0, enhanced: 1, premium: 2 }

/** S27-10: Apple声の採用判定(純関数)。品質がminQuality未満なら縮退 */
export function appleVoiceUsable(
  quality: AppleVoiceQuality | null,
  minQuality: AppleVoiceQuality
): boolean {
  if (quality === null) return false
  return QUALITY_RANK[quality] >= QUALITY_RANK[minQuality]
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: AppleTtsOptions): Promise<void> {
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

export interface AppleVoiceInfo {
  id: string
  name: string
  quality: AppleVoiceQuality
}

const voiceCache = new Map<string, AppleVoiceInfo | null>()

/** 導入済み最高品質の声をロケール別に照会(プロセス内キャッシュ)。不調はnull=縮退 */
export async function probeAppleVoice(
  opts: AppleTtsOptions,
  lang: string
): Promise<AppleVoiceInfo | null> {
  const locale = opts.locales[lang]
  if (!locale) return null
  const cached = voiceCache.get(locale)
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
      voices: Record<string, AppleVoiceInfo | null>
    }
    for (const loc of Object.values(opts.locales)) {
      voiceCache.set(loc, parsed.available ? (parsed.voices[loc] ?? null) : null)
    }
    return voiceCache.get(locale) ?? null
  } catch {
    voiceCache.set(locale, null)
    return null
  }
}

type HelperProcess = ChildProcessByStdio<Writable, Readable, Readable>

interface Pending {
  resolve: (path: string) => void
  reject: (err: Error) => void
}

export class AppleTts implements TtsProvider {
  readonly name = 'apple-tts'
  private child: HelperProcess | null = null
  private readyPromise: Promise<void> | null = null
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly inflight = new Set<number>()
  private rest = ''

  constructor(private readonly opts: AppleTtsOptions) {}

  private async ensureChild(): Promise<void> {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      return this.readyPromise ?? undefined
    }
    await ensureHelper(this.opts)
    const child = spawn(this.opts.helperBin, ['serve'], {
      stdio: ['pipe', 'pipe', 'pipe']
    }) as unknown as HelperProcess
    this.child = child
    this.rest = ''
    this.readyPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('tts-apple ready timeout')), 30_000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.rest += chunk
        const lines = this.rest.split('\n')
        this.rest = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed) continue
          let parsed: { type?: string; id?: number; path?: string; error?: string }
          try {
            parsed = JSON.parse(trimmed)
          } catch {
            continue
          }
          if (parsed.type === 'ready') {
            clearTimeout(timer)
            resolve()
            continue
          }
          if (typeof parsed.id === 'number') {
            const entry = this.pending.get(parsed.id)
            if (!entry) continue
            this.pending.delete(parsed.id)
            if (parsed.error !== undefined || parsed.path === undefined) {
              entry.reject(new Error(parsed.error ?? 'tts-apple: no path'))
            } else {
              entry.resolve(parsed.path)
            }
          }
        }
      })
      child.on('exit', () => {
        clearTimeout(timer)
        const err = new Error('tts-apple exited')
        for (const entry of this.pending.values()) entry.reject(err)
        this.pending.clear()
        reject(err)
      })
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    return this.readyPromise
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    const lang = opts?.lang ?? 'en'
    const voice = opts?.voiceId ?? (await probeAppleVoice(this.opts, lang))?.id
    if (!voice) throw new Error(`apple-tts: no voice for lang ${lang}`)
    await this.ensureChild()
    const id = this.nextId++
    this.inflight.add(id)
    try {
      const path = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error('apple-tts request timeout'))
        }, this.opts.requestTimeoutMs)
        this.pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer)
            resolve(value)
          },
          reject: (err) => {
            clearTimeout(timer)
            reject(err)
          }
        })
        this.child?.stdin.write(JSON.stringify({ id, voice, text }) + '\n')
      })
      const wav = await readFile(path)
      await unlink(path).catch(() => {})
      return wav
    } finally {
      this.inflight.delete(id)
    }
  }

  cancel(): void {
    for (const id of this.inflight) {
      this.child?.stdin.write(JSON.stringify({ id, cancel: true }) + '\n')
    }
  }
}

/**
 * S27-10: local TTSのルータ。言語ごとにApple声の品質を確認し、
 * minQuality以上ならApple、未満・失敗はfallback(Kokoro/say)へ。
 * cancel()は両方へ伝える(どちらが処理中でも止まるように)。
 */
export class LocalTtsRouter implements TtsProvider {
  readonly name: string

  constructor(
    private readonly apple: AppleTts,
    private readonly fallback: TtsProvider,
    private readonly opts: AppleTtsOptions
  ) {
    this.name = `apple-tts→${fallback.name}`
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    const lang = opts?.lang ?? 'en'
    const voice = await probeAppleVoice(this.opts, lang)
    if (appleVoiceUsable(voice?.quality ?? null, this.opts.minQuality)) {
      try {
        return await this.apple.synthesize(text, opts)
      } catch {
        // S27-10: Apple経路失敗はfallbackで再実行(フェイルオープン)
      }
    }
    return this.fallback.synthesize(text, opts)
  }

  cancel(): void {
    this.apple.cancel()
    this.fallback.cancel()
  }
}
