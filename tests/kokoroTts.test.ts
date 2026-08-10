import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { config } from '../src/main/config'
import { createStreamingTts } from '../src/main/pipeline/simul'
import { createTts } from '../src/main/pipeline/tts'
import {
  KokoroTts,
  type KokoroTtsConfig,
  type KokoroTtsDependencies
} from '../src/main/pipeline/tts/kokoro/KokoroTts'
import { kokoroModelReady } from '../src/main/pipeline/tts/kokoro'
import { tokenizePhonemes } from '../src/main/pipeline/tts/kokoro/tokenize'
import type { TtsProvider } from '../src/main/pipeline/tts/TtsProvider'

const temporaryDirs: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('S20-6 Kokoro tokenize', () => {
  it('vocab外音素を除去してdebugを1回だけ出し、前後を0でパディングする', () => {
    const debug = vi.fn()
    expect(tokenizePhonemes('ab☃☂', { a: 11, b: 12 }, 510, debug)).toEqual([0, 11, 12, 0])
    expect(debug).toHaveBeenCalledTimes(1)
  })

  it('前後パディング込みで最大510トークンへ切り詰める', () => {
    const ids = tokenizePhonemes('a'.repeat(600), { a: 7 }, 510)
    expect(ids).toHaveLength(510)
    expect(ids[0]).toBe(0)
    expect(ids.at(-1)).toBe(0)
    expect(ids.slice(1, -1).every((id) => id === 7)).toBe(true)
  })
})

describe('S20-6 KokoroTts ONNX合成', () => {
  function fixture(overrides: Partial<KokoroTtsDependencies> = {}): {
    tts: KokoroTts
    createSession: ReturnType<typeof vi.fn>
    run: ReturnType<typeof vi.fn>
    fallback: TtsProvider
  } {
    const cfg: KokoroTtsConfig = {
      modelPath: '/models/model.onnx',
      vocabPath: '/models/tokenizer.json',
      voicesDir: '/models/voices',
      voice: { ja: 'ja_voice', en: 'en_voice', zh: 'zh_voice' },
      speed: 1,
      sampleRate: 24000,
      maxTokens: 510,
      label: 'Kokoro test'
    }
    const styles = new Float32Array(510 * 256)
    for (let row = 0; row < 510; row++) styles.fill(row, row * 256, (row + 1) * 256)
    const run = vi.fn(async () => ({ waveform: { data: new Float32Array([-1, -0.5, 0, 0.5, 1]) } }))
    const createSession = vi.fn(async () => ({ run }))
    const fallback: TtsProvider = {
      name: 'fallback',
      synthesize: vi.fn(async () => Buffer.from('fallback')),
      cancel: vi.fn()
    }
    const deps: KokoroTtsDependencies = {
      createSession,
      createTensor: (type, data, dims) => ({ type, data, dims }),
      readFile: vi.fn(async (path: string) =>
        path.endsWith('tokenizer.json')
          ? Buffer.from(JSON.stringify({ model: { vocab: { a: 1, b: 2 } } }))
          : Buffer.from(styles.buffer)
      ),
      phonemize: vi.fn(async () => 'ab'),
      fallback,
      warn: vi.fn(),
      ...overrides
    }
    return { tts: new KokoroTts(cfg, deps), createSession, run, fallback }
  }

  it('初期化Promiseを並行呼び出しで共有し、指定shapeで推論してPCM16 WAVを返す', async () => {
    const { tts, createSession, run } = fixture()
    const [a, b] = await Promise.all([
      tts.synthesize('first', { lang: 'zh' }),
      tts.synthesize('second', { lang: 'zh' })
    ])

    expect(createSession).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledTimes(2)
    const feeds = run.mock.calls[0][0]
    expect(feeds.input_ids.dims).toEqual([1, 4])
    expect(feeds.input_ids.data).toEqual(new BigInt64Array([0n, 1n, 2n, 0n]))
    expect(feeds.style.dims).toEqual([1, 256])
    expect(feeds.style.data[0]).toBe(4)
    expect(feeds.speed.dims).toEqual([1])
    expect(a.toString('ascii', 0, 4)).toBe('RIFF')
    expect(a.readUInt32LE(24)).toBe(24000)
    expect(a.readInt16LE(44)).toBe(-32768)
    expect(a.readInt16LE(52)).toBe(32767)
    expect(b.equals(a)).toBe(true)
  })

  it('ONNX初期化失敗は警告1回でsayへ内部フォールバックする', async () => {
    const warn = vi.fn()
    const { tts, fallback } = fixture({
      createSession: vi.fn(async () => {
        throw new Error('broken model')
      }),
      warn
    })

    expect(await tts.synthesize('one', { lang: 'ja' })).toEqual(Buffer.from('fallback'))
    expect(await tts.synthesize('two', { lang: 'ja' })).toEqual(Buffer.from('fallback'))
    expect(fallback.synthesize).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('cancel後に完了したONNX結果を破棄する', async () => {
    let finish: ((value: { waveform: { data: Float32Array } }) => void) | undefined
    const { tts } = fixture({
      createSession: vi.fn(async () => ({
        run: () =>
          new Promise<{ waveform: { data: Float32Array } }>((resolve) => {
            finish = resolve
          })
      }))
    })
    const pending = tts.synthesize('cancel me', { lang: 'en' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    tts.cancel()
    finish?.({ waveform: { data: new Float32Array([0.5]) } })
    expect(await pending).toEqual(Buffer.alloc(0))
  })
})

describe('S20-6 Kokoro選択とsay縮退', () => {
  async function modelTree(complete: boolean): Promise<KokoroTtsConfig> {
    const root = await mkdtemp(join(tmpdir(), 'kokoro-ready-'))
    temporaryDirs.push(root)
    const voicesDir = join(root, 'voices')
    await mkdir(voicesDir)
    const paths: KokoroTtsConfig = {
      ...config.kokoro,
      modelPath: join(root, 'model.onnx'),
      vocabPath: join(root, 'tokenizer.json'),
      voicesDir
    }
    if (complete) {
      await writeFile(paths.modelPath, 'model')
      await writeFile(paths.vocabPath, '{}')
      await Promise.all(
        Object.values(paths.voice).map((voice) => writeFile(join(voicesDir, `${voice}.bin`), 'voice'))
      )
    }
    return paths
  }

  it('モデル・vocab・全設定voiceが揃った場合だけreadyになる', async () => {
    expect(kokoroModelReady(await modelTree(false))).toBe(false)
    expect(kokoroModelReady(await modelTree(true))).toBe(true)
  })

  it('localはAppleルータ配下でKokoro可用ならKokoro、不可なら逐次/liveともsayへ縮退する(S21-10)', async () => {
    const original = { ...config.kokoro }
    try {
      Object.assign(config.kokoro, await modelTree(true))
      expect(createTts('local').name).toBe('apple-tts→kokoro')
      expect(createStreamingTts('auto', 'local').name).toBe('apple-tts→kokoro-stream')

      Object.assign(config.kokoro, await modelTree(false))
      expect(createTts('local').name).toBe('apple-tts→say')
      expect(createStreamingTts('auto', 'local').name).toBe('apple-tts→say-stream')
    } finally {
      Object.assign(config.kokoro, original)
    }
  })
})
