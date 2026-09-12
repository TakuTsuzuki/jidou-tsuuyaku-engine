import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttSession, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

/**
 * S32-1: クラウドSTT(OpenAI Realtime)の失敗をwhisperへ縮退させる**フェイルオープン機構**の検証。
 * S27-5(Apple→whisper縮退)の後継: エンジンは替わったが「STT主経路の失敗でListenを
 * 丸ごと止めない」という防御の性質は同じ(CORE-2に直結)。
 * ここが壊れると「オフライン・API障害・キー失効の端末でListenが丸ごと死ぬ」。
 * 症状が出るのはクラウドへ届かない環境だけなので、開発機では気づけない。
 */

const { openaiStart, appleStart, appleProbe, whisperStart, cloudActive, noteFailure, notify } = vi.hoisted(() => ({
  openaiStart: vi.fn(),
  appleStart: vi.fn(),
  appleProbe: vi.fn(),
  whisperStart: vi.fn(),
  cloudActive: vi.fn(),
  noteFailure: vi.fn(),
  notify: vi.fn()
}))

vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>()
  return {
    ...actual,
    probeAppleSpeechReadiness: appleProbe,
    AppleSpeechStt: class {
      readonly name = 'apple-speech'
      start = appleStart
    }
  }
})

vi.mock('../src/main/pipeline/stt/openaiSpeech', async (importOriginal) => {
  // decideSttEngine等の純関数は本物を使い、WSを張る部分だけ差し替える
  const actual = await importOriginal<typeof import('../src/main/pipeline/stt/openaiSpeech')>()
  return {
    ...actual,
    OpenAiRealtimeStt: class {
      readonly name = 'openai-realtime-stt'
      start = openaiStart
    }
  }
})

vi.mock('../src/main/pipeline/stt/localWhisper', () => ({
  LocalWhisperStt: class {
    readonly name = 'local-whisper'
    start = whisperStart
  },
  stopWhisperServer: vi.fn()
}))

vi.mock('../src/main/cloudHealth', () => ({
  isCloudSttActive: cloudActive,
  noteCloudSttFailure: noteFailure
}))

// stt/indexは実効処理モードも参照する(local=常にwhisper)。既定はcloudで固定する
const { modeRef } = vi.hoisted(() => ({ modeRef: { current: 'cloud' as 'cloud' | 'local' } }))
vi.mock('../src/main/pipeline/llm', () => ({
  getProcessingMode: () => modeRef.current
}))

import { createListenStt } from '../src/main/pipeline/stt'

const session = (label: string): SttSession => ({
  sendAudio: vi.fn(),
  close: vi.fn(async () => {}),
  // どちらのセッションが返ったかを識別するための目印
  ...({ label } as unknown as object)
})

const opts = (language: SttSessionOptions['language']): SttSessionOptions => ({
  language,
  sampleRate: 16000,
  channel: 'remote',
  onEvent: vi.fn(),
  onError: vi.fn()
})

describe('S32-1 STTのフェイルオープン(クラウド失敗→whisper縮退)', () => {
  beforeEach(() => {
    openaiStart.mockReset()
    appleStart.mockReset()
    appleProbe.mockReset().mockResolvedValue('unknown')
    whisperStart.mockReset()
    cloudActive.mockReset()
    noteFailure.mockReset()
    notify.mockReset()
    modeRef.current = 'cloud'
    cloudActive.mockReturnValue(true)
  })

  it.each(['zh', 'pt', 'ja'] as const)('S62-1/S69-2: Boostの%sはApple、失敗時WhisperでPCMを維持する', async (language) => {
    appleProbe.mockResolvedValue('installed')
    const apple = session('apple')
    const whisper = session('whisper')
    appleStart.mockResolvedValueOnce(apple).mockRejectedValueOnce(new Error('apple unavailable'))
    whisperStart.mockResolvedValue(whisper)
    const original = opts(language)
    const pcm = Buffer.alloc(320, 7)
    const first = await createListenStt().start(original)
    first.sendAudio(pcm)
    expect(apple.sendAudio).toHaveBeenCalledWith(pcm)
    const fallback = await createListenStt().start(original)
    fallback.sendAudio(pcm)
    expect(whisper.sendAudio).toHaveBeenCalledWith(pcm)
    expect(whisperStart).toHaveBeenCalledWith(original)
    expect(openaiStart).not.toHaveBeenCalled()
  })

  it('クラウドSTTの起動が失敗してもListenを止めず、whisperのセッションを返す+縮退を通知する', async () => {
    openaiStart.mockRejectedValue(new Error('websocket connect failed'))
    const fallback = session('whisper')
    whisperStart.mockResolvedValue(fallback)

    const returned = await createListenStt({ notify }).start(opts('hi'))

    // 例外を投げずにセッションが返ること(=Listenが継続できること)が本質
    expect(returned).toBe(fallback)
    expect(openaiStart).toHaveBeenCalledOnce()
    expect(whisperStart).toHaveBeenCalledOnce()
    // 失敗シグナルはクラウド活性の状態機械へ届く(S32-2)
    expect(noteFailure).toHaveBeenCalled()
    // ユーザーへの縮退通知(announceMessage経路)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('whisper'))
  })

  it('縮退時も元のセッション条件(言語・チャンネル)をそのまま引き継ぐ(zh=CORE-5)', async () => {
    openaiStart.mockRejectedValue(new Error('connect timeout'))
    whisperStart.mockResolvedValue(session('whisper'))

    const original = opts('zh')
    await createListenStt().start(original)

    expect(whisperStart).toHaveBeenCalledWith(original)
  })

  it('クラウドが成功する場合はwhisperを起動しない(無駄な二重起動をしない)', async () => {
    const cloudSession = session('openai')
    openaiStart.mockResolvedValue(cloudSession)

    const returned = await createListenStt().start(opts('hi'))

    expect(returned).toBe(cloudSession)
    expect(whisperStart).not.toHaveBeenCalled()
  })

  it('クラウド非活性(オフライン/キー無し)は最初からwhisper(クラウドへ一切当たらない)', async () => {
    cloudActive.mockReturnValue(false)
    whisperStart.mockResolvedValue(session('whisper'))

    await createListenStt().start(opts('hi'))

    expect(openaiStart).not.toHaveBeenCalled()
    expect(whisperStart).toHaveBeenCalledOnce()
  })

  it('ローカルモードでApple assetが不明/未導入ならwhisperで完結する', async () => {
    modeRef.current = 'local'
    whisperStart.mockResolvedValue(session('whisper'))

    await createListenStt().start(opts('auto'))

    expect(openaiStart).not.toHaveBeenCalled()
    expect(whisperStart).toHaveBeenCalledOnce()
  })

  it('ローカルモードで導入済み言語assetがあればAppleを優先する', async () => {
    modeRef.current = 'local'
    appleProbe.mockResolvedValue('installed')
    const appleSession = session('apple')
    appleStart.mockResolvedValue(appleSession)

    const returned = await createListenStt().start(opts('ja'))

    returned.sendAudio(Buffer.alloc(320))
    expect(appleSession.sendAudio).toHaveBeenCalledOnce()
    expect(appleStart).toHaveBeenCalledOnce()
    expect(whisperStart).not.toHaveBeenCalled()
    await returned.close()
    expect(appleSession.close).toHaveBeenCalledOnce()
  })

  it('セッション途中のWS断(onError)も失敗シグナルとして状態機械へ届く', async () => {
    const cloudSession = session('openai')
    openaiStart.mockResolvedValue(cloudSession)
    const original = opts('hi')

    await createListenStt().start(original)

    // AutoSelectはonErrorをラップしてクラウドへ渡している
    const wrapped = openaiStart.mock.calls[0][0] as SttSessionOptions
    const err = new Error('websocket closed unexpectedly')
    wrapped.onError(err)
    expect(noteFailure).toHaveBeenCalledWith(err)
    // 元のonErrorにも必ず伝播する(listen側の自動復帰S1-12の起点)
    expect(original.onError).toHaveBeenCalledWith(err)
  })

  it('whisperまで失敗したときは呼び出し側へ伝える(握り潰して無音で死なない)', async () => {
    openaiStart.mockRejectedValue(new Error('cloud down'))
    whisperStart.mockRejectedValue(new Error('whisper down'))

    await expect(createListenStt().start(opts('hi'))).rejects.toThrow(/whisper down/)
  })
})
