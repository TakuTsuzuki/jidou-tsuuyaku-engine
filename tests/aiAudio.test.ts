// S35-8: aiチャンネル(送出AI音声)の会議フォルダ録音(docs/SPECS.md)
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AiAudioRecorder, type AiAudioTarget } from '../src/main/speak/aiAudio'
import { AudioLogWriter } from '../src/main/sessionLog'
import { foldAudioChunks, parseAudioEventLines } from '@shared/meetingLog'
import { buildWavHeader, wavDurationMs, parseWavPcm16 } from '@shared/wav'

describe('S35-8 AiAudioRecorder: 逐次発話=1ファイル+audio.jsonl連携', () => {
  let base: string
  let log: AudioLogWriter
  let target: AiAudioTarget

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'jido-ai-'))
    log = new AudioLogWriter(join(base, 'audio.jsonl'), 10)
    target = {
      audioDir: join(base, 'audio'),
      log,
      consentEpoch: 1,
      // 会議相対ms(S35-3): テストでは壁時計-1000の注入クロック
      relMs: (wallMs: number) => wallMs - 1_000
    }
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const readAudioLog = async (): Promise<ReturnType<typeof parseAudioEventLines>> => {
    await log.close()
    const path = join(base, 'audio.jsonl')
    // イベントゼロならファイル自体が作られない(追記専用)のが正
    return parseAudioEventLines(existsSync(path) ? readFileSync(path, 'utf8') : '')
  }

  it('ストリーム断片をai-<id>.wav(24k PCM16)へ1ファイル化し、open/closeイベントを記す', async () => {
    const rec = new AiAudioRecorder(() => target, 600_000)
    rec.pushStreamChunk(new ArrayBuffer(48_000)) // 1秒 @24k PCM16
    rec.pushStreamChunk(new ArrayBuffer(24_000)) // 0.5秒
    await rec.commitUtterance('me-u1')

    const wav = readFileSync(join(base, 'audio', 'ai-consent01-me-u1.wav'))
    expect(wavDurationMs(wav)).toBe(1500)
    expect(parseWavPcm16(wav)?.sampleRate).toBe(24_000)

    const { events, dropped } = await readAudioLog()
    expect(dropped).toBe(0)
    const chunks = foldAudioChunks(events)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toMatchObject({
      path: 'audio/ai-consent01-me-u1.wav',
      channel: 'ai',
      sampleRate: 24_000,
      durationMs: 1500,
      closed: true
    })
    expect(chunks[0].startMs).toBeGreaterThan(0) // relMs換算(壁時計-1000)が効いている
  })

  it('TTS一括WAVはそのまま1ファイルとして書く(sampleRate/実尺はWAVヘッダから)', async () => {
    const rec = new AiAudioRecorder(() => target, 600_000)
    const pcm = Buffer.alloc(22_050 * 2) // 1秒 @22.05k
    const wav = Buffer.concat([buildWavHeader(pcm.length, 22_050), pcm])
    rec.pushTtsWav(wav)
    await rec.commitUtterance('me-u2')

    const written = readFileSync(join(base, 'audio', 'ai-consent01-me-u2.wav'))
    expect(written.equals(wav)).toBe(true)

    const { events } = await readAudioLog()
    const chunks = foldAudioChunks(events)
    expect(chunks[0]).toMatchObject({
      path: 'audio/ai-consent01-me-u2.wav',
      channel: 'ai',
      sampleRate: 22_050,
      durationMs: 1000,
      closed: true
    })
  })

  it('discardUtterance()で断片を持ち越さない(次発話へ混入しない)', async () => {
    const rec = new AiAudioRecorder(() => target, 600_000)
    rec.pushStreamChunk(new ArrayBuffer(48_000))
    rec.discardUtterance()
    await rec.commitUtterance('me-u3') // バッファ空=何も書かない
    expect(existsSync(join(base, 'audio', 'ai-me-u3.wav'))).toBe(false)
    const { events } = await readAudioLog()
    expect(events).toHaveLength(0)
  })

  it('target無し(録音無効・会議フォルダ未開設)は安全に何もしない', async () => {
    const rec = new AiAudioRecorder(() => null, 600_000)
    rec.pushStreamChunk(new ArrayBuffer(48_000))
    rec.pushLiveChunk(new ArrayBuffer(48_000))
    await rec.commitUtterance('me-u1')
    await rec.closeLive()
    expect(existsSync(join(base, 'audio'))).toBe(false)
  })

  it('S52-15: live録音の書込失敗(broken遷移)はonBrokenコールバックで1回だけ通知される', async () => {
    mkdirSync(target.audioDir, { recursive: true })
    chmodSync(target.audioDir, 0o500) // 以後のWAV openを失敗させる
    const broken: unknown[] = []
    const rec = new AiAudioRecorder(() => target, 600_000, undefined, (error) => broken.push(error))
    try {
      rec.pushLiveChunk(new ArrayBuffer(48_000))
      rec.pushLiveChunk(new ArrayBuffer(48_000))
      await rec.closeLive()
    } finally {
      chmodSync(target.audioDir, 0o700)
    }
    expect(broken).toHaveLength(1)
  })

  it('liveストリームはai-liveNN.wavへ順次書き、closeLive()でclose行まで確定する', async () => {
    const rec = new AiAudioRecorder(() => target, 600_000)
    rec.pushLiveChunk(new ArrayBuffer(48_000)) // 1秒 @24k
    rec.pushLiveChunk(new ArrayBuffer(48_000)) // 1秒
    await rec.closeLive()
    // 2回目のliveセッションは別ファイル(同一会議内の再開で上書きしない)
    rec.pushLiveChunk(new ArrayBuffer(24_000)) // 0.5秒
    await rec.closeLive()

    const wav1 = readFileSync(join(base, 'audio', 'ai-consent01-live01.wav'))
    expect(wavDurationMs(wav1)).toBe(2000)
    const wav2 = readFileSync(join(base, 'audio', 'ai-consent01-live02.wav'))
    expect(wavDurationMs(wav2)).toBe(500)

    const { events, dropped } = await readAudioLog()
    expect(dropped).toBe(0)
    const chunks = foldAudioChunks(events)
    expect(chunks.map((c) => [c.path, c.channel, c.durationMs, c.closed])).toEqual([
      ['audio/ai-consent01-live01.wav', 'ai', 2000, true],
      ['audio/ai-consent01-live02.wav', 'ai', 500, true]
    ])
  })
})
