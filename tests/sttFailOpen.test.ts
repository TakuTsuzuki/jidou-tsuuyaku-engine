import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttSession, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

/**
 * S27-5: Apple STTの失敗をwhisperへ縮退させる**フェイルオープン機構**の検証。
 *
 * これは CORE-2(キャプチャ〜STTを堰き止め得る部品はフェイルオープン必須)に直接対応する
 * 安全機構でありながら、**テストが存在しなかった**(SPECSのテスト列に書かれていたのは
 * テスト名ではなく実装名`AutoSelectStt`だった)。
 * ここが壊れると「Appleヘルパーが起動できない端末でListenが丸ごと死ぬ」。
 * 症状が出るのは非対応端末だけなので、開発機では永久に気づけない。
 */

const { appleStart, whisperStart, probeSupport } = vi.hoisted(() => ({
  appleStart: vi.fn(),
  whisperStart: vi.fn(),
  probeSupport: vi.fn()
}))

vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => {
  // decideSttEngine等の純関数は本物を使い、プロセスを起こす部分だけ差し替える
  const actual = await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>()
  return {
    ...actual,
    probeAppleSupport: probeSupport,
    AppleSpeechStt: class {
      readonly name = 'apple-speech'
      start = appleStart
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

describe('S27-5 STTのフェイルオープン(Apple失敗→whisper縮退)', () => {
  beforeEach(() => {
    appleStart.mockReset()
    whisperStart.mockReset()
    probeSupport.mockReset()
  })

  it('Appleの起動が失敗してもListenを止めず、whisperのセッションを返す', async () => {
    probeSupport.mockResolvedValue(true)
    appleStart.mockRejectedValue(new Error('stt-apple ready timeout'))
    const fallback = session('whisper')
    whisperStart.mockResolvedValue(fallback)

    const returned = await createListenStt().start(opts('en'))

    // 例外を投げずにセッションが返ること(=Listenが継続できること)が本質
    expect(returned).toBe(fallback)
    expect(appleStart).toHaveBeenCalledOnce()
    expect(whisperStart).toHaveBeenCalledOnce()
  })

  it('縮退時も元のセッション条件(言語・チャンネル)をそのまま引き継ぐ', async () => {
    probeSupport.mockResolvedValue(true)
    appleStart.mockRejectedValue(new Error('helper spawn failed'))
    whisperStart.mockResolvedValue(session('whisper'))

    const original = opts('zh')
    await createListenStt().start(original)

    expect(whisperStart).toHaveBeenCalledWith(original)
  })

  it('Appleが成功する場合はwhisperを起動しない(無駄な二重起動をしない)', async () => {
    probeSupport.mockResolvedValue(true)
    const appleSession = session('apple')
    appleStart.mockResolvedValue(appleSession)

    const returned = await createListenStt().start(opts('ja'))

    expect(returned).toBe(appleSession)
    expect(whisperStart).not.toHaveBeenCalled()
  })

  it('言語autoは最初からwhisper(Appleはlocale必須。AP-06/AP-14の構造)', async () => {
    probeSupport.mockResolvedValue(true)
    whisperStart.mockResolvedValue(session('whisper'))

    await createListenStt().start(opts('auto'))

    expect(appleStart).not.toHaveBeenCalled()
    expect(whisperStart).toHaveBeenCalledOnce()
  })

  it('Apple非対応の端末でもwhisperで動く(probeがfalseを返す経路)', async () => {
    probeSupport.mockResolvedValue(false)
    whisperStart.mockResolvedValue(session('whisper'))

    await createListenStt().start(opts('en'))

    expect(appleStart).not.toHaveBeenCalled()
    expect(whisperStart).toHaveBeenCalledOnce()
  })

  it('whisperまで失敗したときは呼び出し側へ伝える(握り潰して無音で死なない)', async () => {
    probeSupport.mockResolvedValue(true)
    appleStart.mockRejectedValue(new Error('apple down'))
    whisperStart.mockRejectedValue(new Error('whisper down'))

    await expect(createListenStt().start(opts('en'))).rejects.toThrow(/whisper down/)
  })
})
