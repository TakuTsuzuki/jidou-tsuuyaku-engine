import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { Lang } from '@shared/types'
import type { TranslateRequest, Translator } from './Translator'

/**
 * S27-7: Apple Translation.framework(macOS 26+)によるオンデバイス字幕翻訳。
 * 実体は scripts/translate-apple.swift(→vendor/bin/translate-apple)の常駐子プロセス。
 * 文脈・スタイル注入ができないため mode='subtitle' かつ sourceLang 既知の要求のみ担当し、
 * それ以外(speak整形・文脈依存)はLLM翻訳へ委譲する(AppleFirstTranslator)。
 */

export interface AppleMtOptions {
  helperSrc: string
  helperBin: string
  label: string
  /** R23: 言語コード→Locale.Language識別子。言語追加はここだけで済ませる */
  languages: Record<string, string>
  requestTimeoutMs: number
}

/**
 * S27-8: ルーティング純関数。Apple担当は「字幕・source既知・両言語対応・ペア導入済み」のみ。
 * 文脈(用語集・ローリング要約)を活かすべきspeak整形はLLMに残す。
 */
export function decideMtRoute(input: {
  mode: TranslateRequest['mode']
  sourceLang: string | undefined
  targetLang: string
  languages: Record<string, string>
  pairInstalled: boolean
}): 'apple' | 'llm' {
  if (input.mode !== 'subtitle') return 'llm'
  if (!input.sourceLang || input.sourceLang === input.targetLang) return 'llm'
  if (!input.languages[input.sourceLang] || !input.languages[input.targetLang]) return 'llm'
  return input.pairInstalled ? 'apple' : 'llm'
}

let buildPromise: Promise<void> | null = null

async function ensureHelper(opts: AppleMtOptions): Promise<void> {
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

const pairCache = new Map<string, boolean>()

/** ペア導入状況の照会(プロセス内キャッシュ)。不調はfalse=LLM縮退。 */
export async function probeApplePair(
  opts: AppleMtOptions,
  sourceLang: string,
  targetLang: string
): Promise<boolean> {
  const source = opts.languages[sourceLang]
  const target = opts.languages[targetLang]
  if (!source || !target) return false
  const key = `${source}:${target}`
  const cached = pairCache.get(key)
  if (cached !== undefined) return cached
  try {
    await ensureHelper(opts)
    const codes = Object.values(opts.languages)
    const pairs = codes.flatMap((a) => codes.filter((b) => b !== a).map((b) => `${a}:${b}`))
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(opts.helperBin, ['probe', ...pairs], { timeout: 30_000 }, (err, out) =>
        err ? reject(err) : resolve(out)
      )
    })
    const parsed = JSON.parse(stdout.trim()) as {
      available: boolean
      pairs: Record<string, string>
    }
    for (const pair of pairs) {
      pairCache.set(pair, parsed.available && parsed.pairs[pair] === 'installed')
    }
    return pairCache.get(key) ?? false
  } catch {
    pairCache.set(key, false)
    return false
  }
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

  constructor(private readonly opts: AppleMtOptions) {
    this.name = opts.label
  }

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

  /** 1要求=1応答の非ストリーミング(Apple MTは全文返し)。Translator互換で1チャンクyield */
  async *translateStream(req: TranslateRequest & { sourceLang?: Lang }): AsyncIterable<string> {
    const source = req.sourceLang ? this.opts.languages[req.sourceLang] : undefined
    const target = this.opts.languages[req.targetLang]
    if (!source || !target) throw new Error(`apple-mt unsupported pair: ${req.sourceLang}->${req.targetLang}`)
    await this.ensureChild()
    const id = this.nextId++
    const text = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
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
      this.child?.stdin.write(JSON.stringify({ id, source, target, text: req.text }) + '\n')
    })
    yield text
  }

  dispose(): void {
    this.child?.kill()
    this.child = null
  }
}

/**
 * S27-8: localモード字幕翻訳のApple優先+LLM縮退ラッパ。
 * ルート判定はdecideMtRoute(純関数)。Apple経路の失敗は同一要求をLLMで再実行する。
 */
export class AppleFirstTranslator implements Translator {
  readonly name: string

  constructor(
    private readonly apple: AppleTranslator,
    private readonly fallback: Translator,
    private readonly opts: AppleMtOptions
  ) {
    this.name = `${apple.name} + ${fallback.name}`
  }

  async *translateStream(req: TranslateRequest & { sourceLang?: Lang }): AsyncIterable<string> {
    const pairInstalled = req.sourceLang
      ? await probeApplePair(this.opts, req.sourceLang, req.targetLang)
      : false
    const route = decideMtRoute({
      mode: req.mode,
      sourceLang: req.sourceLang,
      targetLang: req.targetLang,
      languages: this.opts.languages,
      pairInstalled
    })
    if (route === 'apple') {
      try {
        for await (const chunk of this.apple.translateStream(req)) yield chunk
        return
      } catch {
        // S27-8: Apple経路失敗はLLMで再実行(フェイルオープン)
      }
    }
    for await (const chunk of this.fallback.translateStream(req)) yield chunk
  }
}
