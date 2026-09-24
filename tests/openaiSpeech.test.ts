import { describe, expect, it, vi } from 'vitest'
import {
  OpenAiRealtimeSttSession,
  OpenAiSttEventMapper,
  buildAudioAppend,
  buildTranscriptionSessionUpdate,
  decideSttEngine,
  parseOpenAiSttEvent
} from '../experimental/cloud-stt/openaiSpeech'

describe('S32-1/S62-1/S69-2 decideSttEngine(クラウド主経路の選択純関数)', () => {
  it.each(['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt-BR', 'zh-Hans', 'zh', 'pt'])('Boost: %sは端末内選択', (language) => {
    expect(decideSttEngine({ language, engine: 'auto', mode: 'cloud', cloudActive: true })).toBe('localWhisper')
  })
  it('S69-2: openai指定でも対応言語のBoost STTを外部送信しない', () => {
    expect(decideSttEngine({ language: 'zh-Hans', engine: 'openai', mode: 'cloud', cloudActive: true })).toBe('localWhisper')
  })

  it.each(['hi', 'id', 'vi', 'ar', 'auto'])('Boost: %sはcloud、不能時は端末内', (language) => {
    expect(decideSttEngine({ language, engine: 'auto', mode: 'cloud', cloudActive: true })).toBe('openai')
    expect(decideSttEngine({ language, engine: 'auto', mode: 'cloud', cloudActive: false })).toBe('localWhisper')
  })

  it('auto: クラウドモードかつクラウド活性ならopenai', () => {
    expect(decideSttEngine({ language: 'hi', engine: 'auto', mode: 'cloud', cloudActive: true })).toBe('openai')
  })

  it('auto: クラウド非活性(オフライン/キー無し)ならlocalWhisperへ縮退', () => {
    expect(decideSttEngine({ language: 'hi', engine: 'auto', mode: 'cloud', cloudActive: false })).toBe(
      'localWhisper'
    )
  })

  it('auto: ローカルモードは活性でも常にlocalWhisper(ローカル=全処理オンデバイス)', () => {
    expect(decideSttEngine({ language: 'hi', engine: 'auto', mode: 'local', cloudActive: true })).toBe(
      'localWhisper'
    )
  })

  it('明示指定はそのまま従う(JIDO_STT_ENGINEの逃がし弁)', () => {
    expect(decideSttEngine({ language: 'hi', engine: 'localWhisper', mode: 'cloud', cloudActive: true })).toBe(
      'localWhisper'
    )
    expect(decideSttEngine({ language: 'hi', engine: 'openai', mode: 'local', cloudActive: false })).toBe('openai')
  })
})

describe('S32-1 buildTranscriptionSessionUpdate(CORE-4: languageは必ずこの関数を通す)', () => {
  it('具体言語はISO-639-1のままlanguageへ載せる(zh含む=CORE-5)', () => {
    for (const lang of ['ja', 'en', 'zh'] as const) {
      const msg = buildTranscriptionSessionUpdate('gpt-4o-mini-transcribe', lang) as {
        type: string
        session: {
          type: string
          audio: {
            input: {
              format: { type: string; rate: number }
              transcription: { model: string; language?: string }
              turn_detection: { type: string }
            }
          }
        }
      }
      expect(msg.type).toBe('session.update')
      expect(msg.session.type).toBe('transcription')
      expect(msg.session.audio.input.format).toEqual({ type: 'audio/pcm', rate: 24000 })
      expect(msg.session.audio.input.transcription.model).toBe('gpt-4o-mini-transcribe')
      expect(msg.session.audio.input.transcription.language).toBe(lang)
      // サーバVADで発話境界を確定させる(finalの供給源)
      expect(msg.session.audio.input.turn_detection.type).toBe('server_vad')
    }
  })

  it("'auto'だけがlanguageフィールドの省略=Realtimeの多言語自動判定(whisperの「省略=en固定」とは意味が違う)", () => {
    const msg = buildTranscriptionSessionUpdate('gpt-4o-transcribe', 'auto') as {
      session: { audio: { input: { transcription: Record<string, unknown> } } }
    }
    expect('language' in msg.session.audio.input.transcription).toBe(false)
    expect(msg.session.audio.input.transcription.model).toBe('gpt-4o-transcribe')
  })
})

describe('S32-1 parseOpenAiSttEvent(未知タイプ・壊れたJSONでセッションを止めない)', () => {
  it('commit acknowledgementをterminal drainのcorrelation eventとして読む', () => {
    expect(parseOpenAiSttEvent(JSON.stringify({
      type: 'input_audio_buffer.committed',
      item_id: 'item-terminal'
    }))).toEqual({ kind: 'committed', itemId: 'item-terminal' })
  })
  it('deltaイベント', () => {
    const ev = parseOpenAiSttEvent(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.delta',
        item_id: 'item_1',
        delta: 'こんに'
      })
    )
    expect(ev).toEqual({ kind: 'delta', itemId: 'item_1', delta: 'こんに' })
  })

  it('server VADの発話開始/停止から音声クロックを受け取る', () => {
    expect(
      parseOpenAiSttEvent(
        JSON.stringify({
          type: 'input_audio_buffer.speech_started',
          item_id: 'item_vad',
          audio_start_ms: 320
        })
      )
    ).toEqual({ kind: 'speechStarted', itemId: 'item_vad', audioStartMs: 320 })
    expect(
      parseOpenAiSttEvent(
        JSON.stringify({
          type: 'input_audio_buffer.speech_stopped',
          item_id: 'item_vad',
          audio_end_ms: 1840
        })
      )
    ).toEqual({ kind: 'speechStopped', itemId: 'item_vad', audioEndMs: 1840 })
  })

  it('completedイベント(言語判定つき/なし)', () => {
    const withLang = parseOpenAiSttEvent(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_2',
        transcript: '你好,世界。',
        language: 'zh'
      })
    )
    expect(withLang).toEqual({
      kind: 'completed',
      itemId: 'item_2',
      transcript: '你好,世界。',
      lang: 'zh'
    })
    const noLang = parseOpenAiSttEvent(
      JSON.stringify({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'item_3',
        transcript: 'Hello.'
      })
    )
    expect(noLang).toEqual({ kind: 'completed', itemId: 'item_3', transcript: 'Hello.', lang: undefined })
  })

  it('現行APIのlanguages配列から検出言語を受け取る', () => {
    expect(
      parseOpenAiSttEvent(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'item_4',
          transcript: 'こんにちは。',
          languages: [{ code: 'ja' }]
        })
      )
    ).toEqual({
      kind: 'completed',
      itemId: 'item_4',
      transcript: 'こんにちは。',
      lang: 'ja'
    })
  })

  it('errorイベントとノイズ', () => {
    expect(parseOpenAiSttEvent(JSON.stringify({ type: 'error', error: { message: 'boom' } }))).toEqual(
      { kind: 'error', message: 'boom' }
    )
    expect(parseOpenAiSttEvent(JSON.stringify({ type: 'session.updated' }))).toBeNull()
    expect(parseOpenAiSttEvent('{broken json')).toBeNull()
  })
})

describe('P20: OpenAI WS flush terminal barrier', () => {
  it('commit ackだけでは解決せず、同じitemのcompletedをconsumerへ渡した後に解決する', async () => {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
    const sent: string[] = []
    const ws = {
      readyState: 1,
      on: (name: string, handler: (...args: unknown[]) => void) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler])
      },
      send: (message: string) => sent.push(message),
      close: vi.fn()
    }
    const emit = (name: string, ...args: unknown[]) => {
      for (const handler of handlers.get(name) ?? []) handler(...args)
    }
    const events: string[] = []
    const session = new OpenAiRealtimeSttSession(
      ws as never,
      {
        language: 'ja', sampleRate: 16_000,
        onEvent: (event) => events.push(event.text),
        onError: vi.fn()
      },
      { type: 'session.update' },
      vi.fn(),
      vi.fn(),
      1_000
    )
    emit('open')
    session.sendAudio(Buffer.alloc(1_600))
    let resolved = false
    const flushPromise = session.flush().then(() => { resolved = true })
    expect(JSON.parse(sent.at(-1)!)).toEqual({ type: 'input_audio_buffer.commit' })

    emit('message', JSON.stringify({ type: 'input_audio_buffer.committed', item_id: 'terminal-1' }))
    await Promise.resolve()
    expect(resolved).toBe(false)

    emit('message', JSON.stringify({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'terminal-1',
      transcript: '最後の発話'
    }))
    await flushPromise
    expect(events).toEqual(['最後の発話'])
    expect(resolved).toBe(true)
    await session.close()
    expect(ws.close).toHaveBeenCalledOnce()
  })
})

describe('S32-1 OpenAiSttEventMapper(item_id→発話ID、deltaの累積、finalはtranscriptが正)', () => {
  it('同一item_idのdeltaは累積したpartialになり、completedでfinal確定する', () => {
    let clock = 1000
    const mapper = new OpenAiSttEventMapper('ja', () => clock)
    const p1 = mapper.map({ kind: 'delta', itemId: 'a', delta: 'こんに' })
    clock = 1400
    const p2 = mapper.map({ kind: 'delta', itemId: 'a', delta: 'ちは。' })
    expect(p1).toMatchObject({ text: 'こんに', isFinal: false, lang: 'ja', startMs: 1000 })
    expect(p2).toMatchObject({ text: 'こんにちは。', isFinal: false, startMs: 1000 })
    expect(p1?.utteranceId).toBe(p2?.utteranceId)

    clock = 1900
    const f = mapper.map({ kind: 'completed', itemId: 'a', transcript: 'こんにちは!' })
    // finalはサーバのtranscript(句読点補正済み)を正とし、delta累積で上書きしない
    expect(f).toMatchObject({ text: 'こんにちは!', isFinal: true, endMs: 1900 })
    expect(f?.utteranceId).toBe(p1?.utteranceId)
  })

  it('delta到着が遅くてもserver VADの全発話区間をfinalへ載せる', () => {
    let clock = 2_000
    const mapper = new OpenAiSttEventMapper('ja', () => clock)
    expect(mapper.map({ kind: 'speechStarted', itemId: 'vad', audioStartMs: 200 })).toBeNull()
    clock = 1_600
    const partial = mapper.map({ kind: 'delta', itemId: 'vad', delta: '遅く届く' })
    expect(partial).toMatchObject({ startMs: 200 })
    expect(mapper.map({ kind: 'speechStopped', itemId: 'vad', audioEndMs: 1_400 })).toBeNull()
    clock = 2_200
    const final = mapper.map({ kind: 'completed', itemId: 'vad', transcript: '遅く届く。' })
    expect(final).toMatchObject({ startMs: 200, endMs: 1_400 })
  })

  it('別item_idは別発話IDになる(発話跨ぎの結合破壊を防ぐ)', () => {
    const mapper = new OpenAiSttEventMapper('en', () => 0)
    const a = mapper.map({ kind: 'delta', itemId: 'a', delta: 'Hi' })
    mapper.map({ kind: 'completed', itemId: 'a', transcript: 'Hi.' })
    const b = mapper.map({ kind: 'delta', itemId: 'b', delta: 'There' })
    expect(a?.utteranceId).not.toBe(b?.utteranceId)
  })

  it("セッション言語'auto'はlang未確定のまま、completedの言語判定があれば載せる(zh=CORE-5)", () => {
    const mapper = new OpenAiSttEventMapper('auto', () => 0)
    const p = mapper.map({ kind: 'delta', itemId: 'a', delta: '你' })
    expect(p?.lang).toBeUndefined()
    const f = mapper.map({ kind: 'completed', itemId: 'a', transcript: '你好。', lang: 'zh' })
    expect(f?.lang).toBe('zh')
  })

  it('deltaなしでcompletedだけが来ても発話として成立する(取りこぼさない)', () => {
    const mapper = new OpenAiSttEventMapper('en', () => 500)
    const f = mapper.map({ kind: 'completed', itemId: 'x', transcript: 'Sure.' })
    expect(f).toMatchObject({ text: 'Sure.', isFinal: true, startMs: 500 })
  })

  it('空テキストのdelta/completedはイベントにしない', () => {
    const mapper = new OpenAiSttEventMapper('ja', () => 0)
    expect(mapper.map({ kind: 'delta', itemId: 'a', delta: '' })).toBeNull()
    expect(mapper.map({ kind: 'completed', itemId: 'a', transcript: '  ' })).toBeNull()
  })
})

describe('S32-1 buildAudioAppend(16k→24k変換とbase64)', () => {
  it('16kHz PCM16を24kHzへ変換してappendメッセージにする(CORE-4: 入力は16k正規形)', () => {
    // 800サンプル(50ms@16k) → 1200サンプル(50ms@24k)
    const pcm = Buffer.alloc(1600)
    for (let i = 0; i < 800; i++) pcm.writeInt16LE(1000, i * 2)
    const msg = JSON.parse(buildAudioAppend(pcm)) as { type: string; audio: string }
    expect(msg.type).toBe('input_audio_buffer.append')
    const decoded = Buffer.from(msg.audio, 'base64')
    expect(decoded.byteLength).toBe(1200 * 2)
    // 一定値の信号はリサンプル後も同じ値(線形補間の恒等性)
    expect(decoded.readInt16LE(0)).toBe(1000)
    expect(decoded.readInt16LE(1198 * 2)).toBe(1000)
  })
})
