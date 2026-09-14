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

describe('Apple-only production recognizer', () => {
  beforeEach(() => { appleStart.mockReset(); whisperStart.mockReset(); openaiStart.mockReset() })
  it.each(['en','ja','zh','ko','es','fr','de','pt'] as const)('%s stays on Apple in Local and Boost', async language => {
    for (const mode of ['local','cloud'] as const) {
      modeRef.current=mode
      const expected=session('apple');appleStart.mockResolvedValueOnce(expected)
      const actual = await createListenStt().start(opts(language))
      actual.sendAudio(Buffer.alloc(2));expect(expected.sendAudio).toHaveBeenCalled()
    }
    expect(whisperStart).not.toHaveBeenCalled();expect(openaiStart).not.toHaveBeenCalled()
  })
  it('reports Apple startup errors instead of starting Whisper', async () => {
    appleStart.mockRejectedValue(new Error('asset unavailable'))
    await expect(createListenStt().start(opts('ja'))).rejects.toThrow('asset unavailable')
    expect(whisperStart).not.toHaveBeenCalled()
  })
})
