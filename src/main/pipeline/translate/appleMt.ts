import { execFile, spawn, type ChildProcess, type ChildProcessByStdio } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Lang } from '@shared/types'
import type { TranslateRequest, Translator } from './Translator'
import { swiftHelperNeedsBuild } from '../../swiftHelper'

/**
 * S27-7/S30-3: Apple Translation.framework(macOS 26+)によるオンデバイス字幕翻訳。
 * 実体は scripts/translate-apple.swift(→vendor/bin/translate-apple)の常駐子プロセス。
 * localモードの字幕翻訳はこれ一本(LLM縮退は廃止)。失敗は同一要求をAppleで1回再試行し、
 * それでも失敗ならエラーを上げる(listenが翻訳エラーとして表示)。
 * sourceLang不明はヘルパー側のNLLanguageRecognizer(オンデバイス)で自動判定する。
 */

export interface AppleMtOptions {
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
  resolve: (text: string) => void
  reject: (err: Error) => void
}

export class AppleTranslator implements Translator {
  readonly name: string
  private child: HelperProcess | null = null
  private readyPromise: Promise<void> | null = null
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private rest = ''
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  /** テスト・診断用: レーンの常駐プロセスが生きているか */
  isRunning(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null
  }

  /** OWNER端末回帰gateが、自分の起動したhelperの終了だけを照合するためのPID。 */
  processId(): number | null {
    return this.child?.pid ?? null
  }

  /** PID番号の再利用を跨がずに、runner所有の子processだけを待つ。 */
  ownedProcess(): ChildProcess | null {
    return this.child
  }

  constructor(private readonly opts: AppleMtOptions) {
    this.name = opts.lane ? `${opts.label}[${opts.lane}]` : opts.label
  }

  /** S30-17: 実行中の要求が無くなったらレーンのプロセスを畳む */
  private armIdleShutdown(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.pending.size > 0 || !this.child) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.pending.size === 0) this.dispose()
    }, this.opts.idleShutdownMs)
    this.idleTimer.unref?.()
  }

  private async ensureChild(): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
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
      const timer = setTimeout(() => reject(new Error('translate-apple ready timeout')), 30_000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.rest += chunk
        const lines = this.rest.split('\n')
        this.rest = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed) continue
          let parsed: { type?: string; id?: number; text?: string; error?: string }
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
            if (parsed.error !== undefined) entry.reject(new Error(parsed.error))
            else entry.resolve(parsed.text ?? '')
          }
        }
      })
      child.on('exit', () => {
        clearTimeout(timer)
        const err = new Error('translate-apple exited')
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

  /**
   * S43-6: ヘルパー(translate-apple serve)はstdinを1件ずつ処理する完全直列ループなので、
   * Node側も1-in-flightで流し、requestTimeoutMsは**処理開始(dispatch)起算**で計る。
   * 旧実装は投入時に全要求のタイマーを起動していたため、先頭の長文1件で後続の
   * キュー待ちが全滅し、失敗時の同文再投入(translateStream)が渋滞をさらに太らせた。
   */
  private dispatchChain: Promise<void> = Promise.resolve()

  private translateOnce(req: TranslateRequest & { sourceLang?: Lang }): Promise<string> {
    // S30-3: source不明はヘルパー側で自動判定(candidates=サポート言語に制約)
    const source = req.sourceLang ? this.opts.languages[req.sourceLang] : 'auto'
    const target = this.opts.languages[req.targetLang]
    if (!source || !target) {
      return Promise.reject(
        new Error(`apple-mt unsupported pair: ${req.sourceLang}->${req.targetLang}`)
      )
    }
    const run = this.dispatchChain.then(() => this.dispatchRequest(source, target, req.text))
    // 個々の失敗でチェーンを止めない(次の要求は通常どおり流す)
    this.dispatchChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async dispatchRequest(source: string, target: string, text: string): Promise<string> {
    await this.ensureChild()
    const id = this.nextId++
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        // S52-13: pendingを消すだけではハング(応答停止したまま生存)から戻れない。
        // 再起動契機はexitのみなので、プロセスごと破棄して既存のensureChild再spawnに
        // 復旧を任せる(新しい復旧機構は作らない)。タイムアウトはdispatch起算(S43-6)
        // なのでspawn→timeout→killの周期は要求周期で有界=killループにならない
        this.dispose()
        reject(new Error('apple-mt request timeout'))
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
      this.child?.stdin.write(
        JSON.stringify({
          id,
          source,
          target,
          text,
          ...(source === 'auto' ? { candidates: Object.values(this.opts.languages) } : {})
        }) + '\n'
      )
    })
  }

  /**
   * 1要求=1応答の非ストリーミング(Apple MTは全文返し)。Translator互換で1チャンクyield。
   * S30-3: 失敗(ヘルパー死亡・一時エラー)は同一要求をAppleで1回だけ再試行する。
   * 再試行前のensureChildで死んだ常駐プロセスは再起動される
   */
  async *translateStream(req: TranslateRequest & { sourceLang?: Lang }): AsyncIterable<string> {
    try {
      try {
        yield await this.translateOnce(req)
      } catch {
        yield await this.translateOnce(req)
      }
    } finally {
      this.armIdleShutdown()
    }
  }

  dispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.child?.kill()
    this.child = null
    this.readyPromise = null
  }
}
