import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { normalizeLang } from '@shared/langs'
import type { SttEvent, SttProvider, SttSession, SttSessionOptions } from './SttProvider'

export interface LocalWhisperOptions {
  serverBin: string // whisper-server(arm64+Metalビルド)のパス
  modelPath: string // ggml-large-v3-turbo.bin
  port: number
  threads: number
  /** 無音がこのms続いたら発話確定 */
  endpointSilenceMs: number
  /** partial推論の最短間隔ms(前回の推論完了後に次をスケジュール) */
  partialIntervalMs: number
  /** 1発話バッファの上限秒(超えたら強制final) */
  maxUtteranceSec: number
}

const DEFAULTS: Omit<LocalWhisperOptions, 'serverBin' | 'modelPath'> = {
  port: 8178,
  threads: 8,
  endpointSilenceMs: 700,
  partialIntervalMs: 400,
  maxUtteranceSec: 25
}

/**
 * whisper.cpp(whisper-server, Metal)によるローカル完結ストリーミングSTT。
 * ネットワーク往復ゼロ・API費用ゼロ・キー不要(docs/ARCHITECTURE.md §5a)。
 *
 * whisper-serverはファイル単位の推論しかできないため、擬似ストリーミングを行う:
 * - 音声フレームを発話バッファに蓄積(エネルギーVADで発話開始/終了を検出)
 * - 発話中は partialIntervalMs 毎にバッファ全体を /inference へ投げ partial を出す
 * - 無音 endpointSilenceMs で final を出しバッファをクリア
 */
export class LocalWhisperStt implements SttProvider {
  readonly name = 'local-whisper'
  private opts: LocalWhisperOptions

  constructor(opts: Partial<LocalWhisperOptions> & Pick<LocalWhisperOptions, 'serverBin' | 'modelPath'>) {
    this.opts = { ...DEFAULTS, ...opts }
  }

  async start(sessionOpts: SttSessionOptions): Promise<SttSession> {
    if (!existsSync(this.opts.serverBin)) {
      throw new Error(`whisper-server not found: ${this.opts.serverBin}(README「ローカルSTT」参照)`)
    }
    if (!existsSync(this.opts.modelPath)) {
      throw new Error(`whisperモデルがありません: ${this.opts.modelPath}(npm run setup:models)`)
    }
    await ensureSharedServer(this.opts)
    return new LocalWhisperSession(this.opts, sessionOpts)
  }
}

// whisper-serverはモデル常駐のプロセスを全セッション(Listen/Speak)で共有する。
// 推論はリクエスト毎にlanguage指定できるためステートレスに扱える。
let sharedServer: ChildProcess | null = null

/** S1-5: プロセスが生きていてもポートが死んでいれば再起動する(外部killや異常終了への耐性) */
async function ensureSharedServer(opts: LocalWhisperOptions): Promise<void> {
  if (sharedServer && sharedServer.exitCode === null) {
    if (await isPortAlive(opts.port)) return
    sharedServer.kill()
    sharedServer = null
  }
  sharedServer = spawn(
    opts.serverBin,
    [
      '-m', opts.modelPath,
      '--port', String(opts.port),
      '-t', String(opts.threads),
      '--no-fallback', // temperature fallback無効(レイテンシ優先)
      '-bs', '1' // greedy(レイテンシ優先)
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  sharedServer.stderr?.on('data', () => {}) // ログはM4で配線
  sharedServer.on('exit', () => (sharedServer = null))
  await waitForPort(opts.port, 30_000)
}

/** アプリ終了時に呼ぶ(main/index.tsのwill-quit) */
export function stopWhisperServer(): void {
  sharedServer?.kill()
  sharedServer = null
}

class LocalWhisperSession implements SttSession {
  private utterance: Int16Array[] = [] // 現在の発話バッファ(16kHz mono PCM16)
  private utteranceSamples = 0
  private inSpeech = false
  private silenceMs = 0
  private utteranceStartMs = 0
  private clockMs = 0 // 受信フレームから積算した音声時刻
  private inferBusy = false
  private pendingPartial = false
  private pendingFinal = false
  private partialTimer: ReturnType<typeof setInterval>
  private segSeq = 0
  private closed = false
  private lastPartialText = ''
  private lastPartialLang: 'ja' | 'en' | 'zh' | undefined

  constructor(
    private opts: LocalWhisperOptions,
    private session: SttSessionOptions
  ) {
    this.partialTimer = setInterval(() => {
      if (this.inSpeech && !this.inferBusy) void this.runInference(false)
    }, this.opts.partialIntervalMs)
  }

  sendAudio(pcm16: Buffer): void {
    if (this.closed) return
    const samples = new Int16Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength / 2)
    const frameMs = (samples.length / this.session.sampleRate) * 1000
    this.clockMs += frameMs

    const rms = rmsOf(samples)
    const isSpeech = rms > SPEECH_RMS_THRESHOLD

    if (isSpeech) {
      if (!this.inSpeech) {
        this.inSpeech = true
        this.utteranceStartMs = this.clockMs - frameMs
      }
      this.silenceMs = 0
    } else if (this.inSpeech) {
      this.silenceMs += frameMs
    }

    if (this.inSpeech) {
      this.utterance.push(samples.slice())
      this.utteranceSamples += samples.length

      const utteranceSec = this.utteranceSamples / this.session.sampleRate
      if (this.silenceMs >= this.opts.endpointSilenceMs || utteranceSec >= this.opts.maxUtteranceSec) {
        this.finalizeUtterance()
      }
    }
  }

  private finalizeUtterance(): void {
    this.inSpeech = false
    this.silenceMs = 0
    void this.runInference(true)
  }

  /** PTT停止時など、無音を待たず現在のバッファを即時確定する */
  flush(): void {
    if (this.utteranceSamples > 0) this.finalizeUtterance()
  }

  private async runInference(isFinal: boolean): Promise<void> {
    if (this.inferBusy) {
      // 実行中なら完了後に追走する(finalは絶対に落とさない)
      if (isFinal) this.pendingFinal = true
      else this.pendingPartial = true
      return
    }
    const buf = concat(this.utterance, this.utteranceSamples)
    if (isFinal) {
      this.utterance = []
      this.utteranceSamples = 0
    }
    if (buf.length < this.session.sampleRate * 0.3) return // 300ms未満は無視

    this.inferBusy = true
    try {
      const { text: raw, lang } = await this.infer(buf)
      const text = raw.trim()
      if (this.closed) return
      const noise = !text || NOISE_RE.test(text)
      if (isFinal) {
        if (!noise) {
          this.emit(text, true, lang)
          this.segSeq++
        } else if (this.lastPartialText) {
          // finalがノイズ判定でもpartialが出ていた場合は直前partialで確定
          this.emit(this.lastPartialText, true, this.lastPartialLang)
          this.segSeq++
        }
        this.lastPartialText = ''
      } else if (!noise) {
        this.lastPartialText = text
        this.lastPartialLang = lang
        this.emit(text, false, lang)
      }
    } catch (err) {
      this.session.onError(err as Error)
    } finally {
      this.inferBusy = false
      if (this.pendingFinal) {
        this.pendingFinal = false
        this.pendingPartial = false
        void this.runInference(true)
      } else if (this.pendingPartial && this.inSpeech) {
        this.pendingPartial = false
        void this.runInference(false)
      }
    }
  }

  private emit(text: string, isFinal: boolean, lang?: 'ja' | 'en' | 'zh'): void {
    const e: SttEvent = {
      utteranceId: `u${this.segSeq}`,
      text,
      isFinal,
      lang,
      startMs: this.utteranceStartMs,
      endMs: isFinal ? this.clockMs : undefined,
      speaker: 'S1' // ローカル版はdiarizationなし(docs/ARCHITECTURE.md §5a)
    }
    this.session.onEvent(e)
  }

  private async infer(pcm: Int16Array): Promise<{ text: string; lang?: 'ja' | 'en' | 'zh' }> {
    const wav = pcm16ToWav(pcm, this.session.sampleRate)
    const post = async (): Promise<Response> => {
      const form = new FormData()
      form.append('file', new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }), 'audio.wav')
      // verbose_jsonで検出言語も受け取る(実測+数ms。言語混在会議の要)
      form.append('response_format', 'verbose_json')
      form.append('temperature', '0')
      // 'auto'も明示送信する(languageパラメータ省略時、whisper-serverはenに固定するため)
      form.append('language', this.session.language)
      return fetch(`http://127.0.0.1:${this.opts.port}/inference`, { method: 'POST', body: form })
    }

    let res: Response
    try {
      res = await post()
    } catch {
      // S1-5: サーバーが死んでいたら自動再起動して1回だけリトライ
      await ensureSharedServer(this.opts)
      res = await post()
    }
    if (!res.ok) throw new Error(`whisper-server ${res.status}: ${await res.text()}`)
    const json = (await res.json()) as { text?: string; language?: string }
    return { text: json.text ?? '', lang: normalizeLang(json.language) }
  }

  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.partialTimer)
  }
}

/** 発話検出のRMS閾値(int16スケール)。会議音声はレベルが安定しているため固定値で開始 */
const SPEECH_RMS_THRESHOLD = 500

/** whisperが無音時に出す定型ノイズ("[BLANK_AUDIO]"等)の除去 */
const NOISE_RE = /^[\s([{♪.]*(\[?(BLANK_AUDIO|MUSIC|inaudible|silence)\]?|ご視聴ありがとうございました。?|Thank you\.?)?[\s)\]}♪.]*$/i

function rmsOf(samples: Int16Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

function concat(chunks: Int16Array[], total: number): Int16Array {
  const out = new Int16Array(total)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}

function pcm16ToWav(pcm: Int16Array, sampleRate: number): Uint8Array {
  const dataSize = pcm.length * 2
  const buf = new ArrayBuffer(44 + dataSize)
  const v = new DataView(buf)
  const writeStr = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  v.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  writeStr(36, 'data')
  v.setUint32(40, dataSize, true)
  new Int16Array(buf, 44).set(pcm)
  return new Uint8Array(buf)
}

async function isPortAlive(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, {
      method: 'GET',
      signal: AbortSignal.timeout(1000)
    })
    return true
  } catch {
    return false
  }
}

async function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isPortAlive(port)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`whisper-server did not start on port ${port} within ${timeoutMs}ms`)
}
