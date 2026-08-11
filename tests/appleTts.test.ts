import { describe, expect, it } from 'vitest'
import { createLocalTts, createTts } from '../src/main/pipeline/tts'
import { createStreamingTts } from '../src/main/pipeline/simul'

/**
 * S30-4: TTSはApple AVSpeech一本(旧Kokoro/sayルータは削除)。
 * local・cloudキー無しの両方がAppleへ解決されることを固定する。
 */
describe('S30-4 TTS選択(Apple一本)', () => {
  it('localはAppleTts直結(ルータなし)', () => {
    expect(createLocalTts().name).toBe('apple-tts')
    expect(createTts('local').name).toBe('apple-tts')
  })

  it('live(simul)のlocalストリームもApple文単位合成になる', () => {
    expect(createStreamingTts('auto', 'local').name).toBe('apple-tts-stream')
  })

  it('cloudはOpenAIキーの有無でOpenAI/Appleへ解決する', () => {
    const original = process.env.OPENAI_API_KEY
    try {
      process.env.OPENAI_API_KEY = 'sk-test'
      expect(createTts('cloud').name).not.toBe('apple-tts')
      delete process.env.OPENAI_API_KEY
      expect(createTts('cloud').name).toBe('apple-tts')
    } finally {
      if (original === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = original
    }
  })
})
