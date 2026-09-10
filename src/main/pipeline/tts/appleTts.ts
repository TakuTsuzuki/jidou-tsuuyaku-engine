import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { TtsOptions, TtsProvider } from './TtsProvider'
import { swiftHelperNeedsBuild } from '../../swiftHelper'

/**
 * S27-9/S30-4: Apple AVSpeechSynthesizer(macOS 26+)によるオンデバイスTTS。
 * 実体は scripts/tts-apple.swift(→vendor/bin/tts-apple)の常駐子プロセス。
 * ローカルTTSはこれ一本。ロケールごとに導入済み最良声(premium>enhanced>compact)を
 * probeで解決して使う。高品質声はOS設定からの手動DL(セットアップ画面が案内)。
 */

export type AppleVoiceQuality = 'default' | 'enhanced' | 'premium'

export interface AppleTtsOptions {
  helperSrc: string
  helperBin: string
  label: string
  /** R23: 言語コード→BCP47。言語追加はここだけで済ませる */
  locales: Record<string, string>
  requestTimeoutMs: number
  /** S30-17: 無操作がこの時間続いたら常駐プロセスを終了する(次の合成で自動再起動) */
  idleShutdownMs: number
  /** テストから注入可能。productionはElectronのapp.isPackagedで判定する。 */
  isPackaged?: boolean
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: AppleTtsOptions): Promise<void> {
  if (!swiftHelperNeedsBuild({
    helperBin: opts.helperBin,
    helperSrc: opts.helperSrc,
    label: 'tts-apple',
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
  private readyPromise: Promise<HelperProcess> | null = null
  private finishReady: ((error?: Error) => void) | null = null
  private generation = 0
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly inflight = new Set<number>()
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  /** テスト・診断用: 常駐プロセスが生きているか */
  isRunning(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null
  }

  constructor(private readonly opts: AppleTtsOptions) {}

  /** S30-17: 実行中の合成が無くなったらプロセスを畳む */
  private armIdleShutdown(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.inflight.size > 0 || !this.child) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.inflight.size === 0) this.dispose()
    }, this.opts.idleShutdownMs)
    this.idleTimer.unref?.()
  }

  /** アイドル停止・アプリ終了時の後始末 */
  dispose(): void {
    this.retire(new Error('tts-apple disposed'))
  }

  private retire(error: Error): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.generation++
    const child = this.child
    this.child = null
    this.readyPromise = null
    this.finishReady?.(error)
    this.finishReady = null
    const pending = [...this.pending.values()]
    this.pending.clear()
    for (const entry of pending) entry.reject(error)
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
  }

  private ensureChild(): Promise<HelperProcess> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.readyPromise) return this.readyPromise
    const generation = this.generation
    this.readyPromise = new Promise<HelperProcess>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      this.finishReady = error => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(this.child!)
      }
      const fail = (error: Error): void => {
        if (this.generation === generation) this.retire(error)
      }
      void ensureHelper(this.opts).then(() => {
        if (this.generation !== generation) return
        const child = spawn(this.opts.helperBin, ['serve'], {
          stdio: ['pipe', 'pipe', 'pipe']
        }) as HelperProcess
        this.child = child
        let rest = ''
        timer = setTimeout(() => fail(new Error('tts-apple ready timeout')), 30_000)
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
          if (this.child !== child) return
          rest += chunk
          const lines = rest.split('\n')
          rest = lines.pop() ?? ''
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
              this.finishReady?.()
              this.finishReady = null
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
        child.stderr.resume()
        child.stdin.on('error', fail)
        child.on('exit', () => fail(new Error('tts-apple exited')))
        child.on('error', fail)
      }).catch(fail)
    })
    return this.readyPromise
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    const generation = this.generation
    const lang = opts?.lang ?? 'en'
    const voice = opts?.voiceId ?? (await probeAppleVoice(this.opts, lang))?.id
    if (this.generation !== generation) throw new Error('tts-apple cancelled')
    if (!voice) throw new Error(`apple-tts: no voice for lang ${lang}`)
    const child = await this.ensureChild()
    if (this.child !== child) throw new Error('tts-apple exited')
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
        child.stdin.write(JSON.stringify({ id, voice, text }) + '\n')
      })
      const wav = await readFile(path)
      await unlink(path).catch(() => {})
      if (this.generation !== generation) throw new Error('tts-apple cancelled')
      return wav
    } finally {
      this.inflight.delete(id)
      this.armIdleShutdown()
    }
  }

  cancel(): void {
    this.retire(new Error('tts-apple cancelled'))
  }
}
