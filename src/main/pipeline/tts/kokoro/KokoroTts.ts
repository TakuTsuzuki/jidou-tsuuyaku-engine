import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as ort from 'onnxruntime-node'
import type { Lang } from '@shared/types'
import { SayTts } from '../say'
import type { TtsOptions, TtsProvider } from '../TtsProvider'
import { tokenizePhonemes, type KokoroVocab } from './tokenize'

export interface KokoroTtsConfig {
  modelPath: string
  vocabPath: string
  voicesDir: string
  voice: Record<Lang, string>
  speed: number
  sampleRate: number
  maxTokens: number
  label: string
}

interface TensorLike {
  data: unknown
  dims?: readonly number[]
}

interface SessionLike {
  run(feeds: Record<string, unknown>): Promise<Record<string, TensorLike>>
}

export interface KokoroTtsDependencies {
  createSession(path: string): Promise<SessionLike>
  createTensor(type: 'int64' | 'float32', data: BigInt64Array | Float32Array, dims: number[]): unknown
  readFile(path: string): Promise<Buffer>
  phonemize(text: string, lang: Lang): Promise<string>
  fallback: TtsProvider
  warn(message: string, error?: unknown): void
  prepareG2p?: () => Promise<void>
}

interface InitializedKokoro {
  session: SessionLike
  vocab: KokoroVocab
}

async function defaultPhonemize(text: string, lang: Lang): Promise<string> {
  if (lang === 'ja') return (await import('./jaG2p')).jaG2p(text)
  if (lang === 'zh') return (await import('./zhG2p')).zhG2p(text)
  return (await import('./enG2p')).enG2p(text)
}

function defaultDependencies(): KokoroTtsDependencies {
  return {
    createSession: (path) => ort.InferenceSession.create(path, { executionProviders: ['cpu'] }),
    createTensor: (type, data, dims) => new ort.Tensor(type, data, dims),
    readFile,
    phonemize: defaultPhonemize,
    fallback: new SayTts(),
    warn: (message, error) => console.warn(message, error),
    prepareG2p: async () => {
      await (await import('./jaG2p')).prepareJaG2p()
    }
  }
}

function parseVocab(bytes: Buffer): KokoroVocab {
  const json = JSON.parse(bytes.toString('utf8')) as { model?: { vocab?: unknown } }
  if (!json.model?.vocab || typeof json.model.vocab !== 'object' || Array.isArray(json.model.vocab)) {
    throw new Error('Kokoro tokenizer.json model.vocab is missing')
  }
  return json.model.vocab as KokoroVocab
}

/** Float32波形をKokoro/Say共通のLEI16 mono WAVへ包む。 */
export function float32ToWav(samples: Float32Array, sampleRate: number): Buffer {
  const wav = Buffer.allocUnsafe(44 + samples.length * 2)
  wav.write('RIFF', 0, 'ascii')
  wav.writeUInt32LE(36 + samples.length * 2, 4)
  wav.write('WAVE', 8, 'ascii')
  wav.write('fmt ', 12, 'ascii')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'ascii')
  wav.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]))
    wav.writeInt16LE(value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), 44 + i * 2)
  }
  return wav
}

/** S20-6: Kokoro-82M ONNX TtsProvider。失敗時は内部でSayTtsへ縮退する。 */
export class KokoroTts implements TtsProvider {
  readonly name = 'kokoro'
  private readonly deps: KokoroTtsDependencies
  private initialization: Promise<InitializedKokoro> | null = null
  private readonly voiceCache = new Map<string, Promise<Float32Array>>()
  private warned = false
  private cancelGeneration = 0

  constructor(
    private readonly cfg: KokoroTtsConfig,
    dependencies: Partial<KokoroTtsDependencies> = {}
  ) {
    this.deps = { ...defaultDependencies(), ...dependencies }
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    const generation = this.cancelGeneration
    const lang = opts?.lang ?? 'en'
    const voiceName = opts?.voiceId ?? this.cfg.voice[lang]
    if (!voiceName) return this.fallback(text, lang, generation)

    try {
      const initialized = await this.initialize()
      const phonemes = await this.deps.phonemize(text, lang)
      const ids = tokenizePhonemes(phonemes, initialized.vocab, this.cfg.maxTokens)
      const voice = await this.loadVoice(voiceName)
      const styleIndex = Math.min(ids.length, 509)
      const style = voice.slice(styleIndex * 256, (styleIndex + 1) * 256)
      if (style.length !== 256) throw new Error(`Kokoro voice style row is missing: ${voiceName}[${styleIndex}]`)

      const feeds = {
        input_ids: this.deps.createTensor(
          'int64',
          BigInt64Array.from(ids, (id) => BigInt(id)),
          [1, ids.length]
        ),
        style: this.deps.createTensor('float32', style, [1, 256]),
        speed: this.deps.createTensor('float32', new Float32Array([this.cfg.speed]), [1])
      }
      const result = await initialized.session.run(feeds)
      if (generation !== this.cancelGeneration) return Buffer.alloc(0)
      const waveform = result.waveform?.data
      if (!(waveform instanceof Float32Array)) throw new Error('Kokoro ONNX output waveform is not float32')
      return float32ToWav(waveform, this.cfg.sampleRate)
    } catch (error) {
      if (generation !== this.cancelGeneration) return Buffer.alloc(0)
      this.warnOnce(error)
      return this.fallback(text, lang, generation)
    }
  }

  cancel(): void {
    this.cancelGeneration++
    this.deps.fallback.cancel()
  }

  /** 初期化だけを先行実行する(失敗は初回synthesize時と同じ縮退経路に委ねる) */
  prewarm(): void {
    void this.initialize().catch(() => {})
  }

  private initialize(): Promise<InitializedKokoro> {
    if (!this.initialization) {
      this.initialization = Promise.all([
        this.deps.createSession(this.cfg.modelPath),
        this.deps.readFile(this.cfg.vocabPath),
        this.deps.prepareG2p?.() ?? Promise.resolve()
      ]).then(([session, vocabBytes]) => ({ session, vocab: parseVocab(vocabBytes) }))
    }
    return this.initialization
  }

  private loadVoice(name: string): Promise<Float32Array> {
    let pending = this.voiceCache.get(name)
    if (!pending) {
      pending = this.deps.readFile(join(this.cfg.voicesDir, `${name}.bin`)).then((bytes) => {
        if (bytes.byteLength % 4 !== 0) throw new Error(`Kokoro voice is not float32-aligned: ${name}`)
        const copy = Buffer.from(bytes)
        const data = new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4)
        if (data.length < 510 * 256) throw new Error(`Kokoro voice has too few style rows: ${name}`)
        return data
      })
      this.voiceCache.set(name, pending)
    }
    return pending
  }

  private async fallback(text: string, lang: Lang, generation: number): Promise<Buffer> {
    const wav = await this.deps.fallback.synthesize(text, { lang })
    return generation === this.cancelGeneration ? wav : Buffer.alloc(0)
  }

  private warnOnce(error: unknown): void {
    if (this.warned) return
    this.warned = true
    this.deps.warn('[kokoro] 初期化または合成に失敗したためmacOS sayへ縮退します', error)
  }
}
