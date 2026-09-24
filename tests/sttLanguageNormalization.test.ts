import { describe, expect, it } from 'vitest'
import { OpenAiSttEventMapper } from '../experimental/cloud-stt/openaiSpeech'
import { mapWhisperResponse } from '../experimental/whisper/whisperClient'
import { gateSttEvent } from '@shared/langs'

describe('S1-4/S1-6/S1-8 STT provider境界の言語正規化', () => {
  it('whisper/OpenAIが同じ生langを同じ値へ正規化し、ゲート結果も一致する', () => {
    const whisper = mapWhisperResponse({ text: '予算を確認します。', language: 'ja-JP' })
    const openai = new OpenAiSttEventMapper('auto', () => 1_000).map({
      kind: 'completed',
      itemId: 'item-ja',
      transcript: '予算を確認します。',
      lang: 'ja-JP'
    })

    expect(whisper.lang).toBe('ja')
    expect(openai?.lang).toBe(whisper.lang)
    expect(
      gateSttEvent(
        { speaker: 'me', isFinal: true, text: whisper.text, lang: whisper.lang },
        'ja',
        'zh'
      )
    ).toBe(
      gateSttEvent(
        { speaker: 'me', isFinal: true, text: openai?.text ?? '', lang: openai?.lang },
        'ja',
        'zh'
      )
    )
  })
})
