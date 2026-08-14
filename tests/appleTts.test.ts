import { describe, expect, it } from 'vitest'
import { createLocalTts, createTts } from '../src/main/pipeline/tts'
import { createStreamingTts } from '../src/main/pipeline/simul'

/**
 * S30-4: TTSはApple AVSpeech一本(旧Kokoro/sayルータは削除)。
 * local・cloudキー無しの両方がAppleへ解決されることを固定する。
 * S33-2でlaneが必須引数になった(取得は単一マネージャ経由)が、
 * このテストが守るもの=「プロバイダ解決の分岐」は変えていない。
 */
describe('S30-4 TTS選択(Apple一本)', () => {
  it('localはAppleTts直結(ルータなし)', () => {
    expect(createLocalTts('speak').name).toBe('apple-tts')
    expect(createTts('speak', 'local').name).toBe('apple-tts')
  })

  it('live(simul)のlocalストリームもApple文単位合成になる', () => {
    expect(createStreamingTts('auto', 'local').name).toBe('apple-tts-stream')
  })

  it('S33-2: speakレーンとliveレーンは別インスタンス=別プロセス(CORE-1)', () => {
    expect(createLocalTts('speak')).not.toBe(createLocalTts('live'))
    expect(createLocalTts('speak')).toBe(createLocalTts('speak'))
  })

  it('cloudはOpenAIキーの有無でOpenAI/Appleへ解決する', () => {
    const original = process.env.OPENAI_API_KEY
    try {
      process.env.OPENAI_API_KEY = 'sk-test'
      expect(createTts('speak', 'cloud').name).not.toBe('apple-tts')
      delete process.env.OPENAI_API_KEY
      expect(createTts('speak', 'cloud').name).toBe('apple-tts')
    } finally {
      if (original === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = original
    }
  })
})
