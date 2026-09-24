import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttSession, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

/**
 * S62-1/R25-3: 本番の認識器は Local/Boost とも Apple だけ。Apple の起動失敗は別エンジン
 * (旧 Whisper・cloud STT。いずれも experimental/)へ切り替えず、失敗として呼び出し元へ返す
 * (Listen は録音と journal を続け、有界再試行する=S1-12)。旧 S32-1 のフェイルオープン縮退の後継。
 */

const { appleStart, appleProbe, cloudActive, noteFailure, notify } = vi.hoisted(() => ({
  appleStart: vi.fn(),
  appleProbe: vi.fn(),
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
  beforeEach(() => { appleStart.mockReset() })
  it.each(['en','ja','zh','ko','es','fr','de','pt'] as const)('%s stays on Apple in Local and Boost', async language => {
    for (const mode of ['local','cloud'] as const) {
      modeRef.current=mode
      const expected=session('apple');appleStart.mockResolvedValueOnce(expected)
      const actual = await createListenStt().start(opts(language))
      actual.sendAudio(Buffer.alloc(2));expect(expected.sendAudio).toHaveBeenCalled()
    }
    expect(appleStart).toHaveBeenCalledTimes(2)
  })
  it('reports Apple startup errors instead of starting Whisper', async () => {
    appleStart.mockRejectedValue(new Error('asset unavailable'))
    await expect(createListenStt().start(opts('ja'))).rejects.toThrow('asset unavailable')
  })
})
