import { describe, expect, it } from 'vitest'
import {
  createTranscriptState,
  flushTranscriptState,
  pushTranscriptDelta
} from '../src/main/speak/transcriptAgent'

describe('S17-5 TranscriptAgent pure state machine', () => {
  it('emits every delta immediately as a partial and finalizes at source sentence end', () => {
    const first = pushTranscriptDelta(createTranscriptState(), 'source', '今日は', 100)
    expect(first.emissions).toEqual([
      expect.objectContaining({ source: '今日は', spoken: '', isFinal: false })
    ])

    const second = pushTranscriptDelta(first.state, 'source', '晴れです。', 200)
    expect(second.emissions).toEqual([
      expect.objectContaining({
        id: first.emissions[0].id,
        source: '今日は晴れです。',
        spoken: '',
        isFinal: false
      }),
      expect.objectContaining({
        id: first.emissions[0].id,
        source: '今日は晴れです。',
        spoken: '',
        isFinal: true
      })
    ])
  })

  it('finalizes the active source/spoken pair after three seconds without a delta', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '明日確認します', 1_000)
    const spoken = pushTranscriptDelta(source.state, 'spoken', 'I will check tomorrow', 1_200)

    expect(flushTranscriptState(spoken.state, 4_199).emissions).toEqual([])
    const flushed = flushTranscriptState(spoken.state, 4_200)
    expect(flushed.emissions).toEqual([
      expect.objectContaining({
        id: source.emissions[0].id,
        source: '明日確認します',
        spoken: 'I will check tomorrow',
        isFinal: true
      })
    ])
  })

  it('pairs a nearby spoken stream with the source segment and updates the same final id', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '予算を確認します。', 100)
    const final = source.emissions.at(-1)!
    expect(final).toMatchObject({ source: '予算を確認します。', spoken: '', isFinal: true })

    const spoken = pushTranscriptDelta(source.state, 'spoken', 'I will review the budget.', 500)
    expect(spoken.emissions).toEqual([
      expect.objectContaining({
        id: final.id,
        source: '予算を確認します。',
        spoken: 'I will review the budget.',
        isFinal: true
      })
    ])
  })

  it('does not attach a spoken delta outside the three-second pairing window', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '先に確定します。', 100)
    const spoken = pushTranscriptDelta(source.state, 'spoken', 'A later sentence', 3_101)

    expect(spoken.emissions).toEqual([
      expect.objectContaining({ source: '', spoken: 'A later sentence', isFinal: false })
    ])
    expect(spoken.emissions[0].id).not.toBe(source.emissions[0].id)
  })
})

describe('S17-9: 訳出バックログ(spoken-only)のfinalを直前finalへマージする', () => {
  it('発話終了後に流れ続けるspokenは、flush時に直前finalへ同一IDで追記される(英語がsourceに化けない)', () => {
    // 実地2026-08-08: sourceは24分で停止、spokenは+3分流れ続けた。
    // 旧実装はspoken-only activeのflushでspokenをsourceへ昇格し、meが英語で話した扱いになった
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '最後の文です。', 1_000)
    const finalId = source.emissions.at(-1)!.id

    // ペアリング窓(3s)の外にspokenバックログが到着し、source無しのactiveができる
    const backlog1 = pushTranscriptDelta(source.state, 'spoken', ' The final sentence', 10_000)
    expect(backlog1.emissions[0].isFinal).toBe(false)
    const backlog2 = pushTranscriptDelta(backlog1.state, 'spoken', ' continues here', 10_500)

    const flushed = flushTranscriptState(backlog2.state, 14_000)
    expect(flushed.emissions).toEqual([
      expect.objectContaining({
        id: finalId,
        source: '最後の文です。',
        spoken: 'The final sentence continues here',
        isFinal: true
      })
    ])
  })

  it('マージ後もさらに続くバックログは同じfinalへ追記し続ける', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '文です。', 1_000)
    const finalId = source.emissions.at(-1)!.id
    const b1 = pushTranscriptDelta(source.state, 'spoken', ' First chunk.', 10_000)
    const f1 = flushTranscriptState(b1.state, 14_000)
    const b2 = pushTranscriptDelta(f1.state, 'spoken', ' Second chunk.', 20_000)
    const f2 = flushTranscriptState(b2.state, 24_000)

    expect(f2.emissions).toEqual([
      expect.objectContaining({
        id: finalId,
        source: '文です。',
        spoken: 'First chunk. Second chunk.',
        isFinal: true
      })
    ])
  })

  it('先行finalがまったく無い場合のみ従来のspokenフォールバックを維持する', () => {
    const spoken = pushTranscriptDelta(createTranscriptState(), 'spoken', 'Orphan sentence', 1_000)
    const flushed = flushTranscriptState(spoken.state, 4_000)
    expect(flushed.emissions).toEqual([
      expect.objectContaining({ source: 'Orphan sentence', spoken: 'Orphan sentence', isFinal: true })
    ])
  })

  it('source確定(文末)によるspoken-only救済はしない: sourceがあるactiveは通常どおり新規finalになる', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '一文目。', 1_000)
    const firstId = source.emissions.at(-1)!.id
    const late = pushTranscriptDelta(source.state, 'spoken', ' Late text', 10_000)
    const src2 = pushTranscriptDelta(late.state, 'source', '二文目。', 10_500)

    const final2 = src2.emissions.at(-1)!
    expect(final2.isFinal).toBe(true)
    expect(final2.id).not.toBe(firstId)
    expect(final2).toMatchObject({ source: '二文目。', spoken: 'Late text' })
  })
})

describe('S17-9 v2: 直前final訳の焼き直しspoken-onlyバックログは追記せず破棄する', () => {
  it('実地再現(2026-08-10): エコー由来の同フレーズ再訳がfinal訳へ連結増殖しない', () => {
    // 実地: "Uh, test, test, mic check. Well, Test, test, mic check. Ah, ..." と
    // 同一フレーズが約7回連結された。焼き直し(n-gram containment高)は訳の続きではない
    const source = pushTranscriptDelta(
      createTranscriptState(),
      'source',
      'あーテストテストマイクテスト。',
      1_000
    )
    const paired = pushTranscriptDelta(source.state, 'spoken', 'Uh, test, test, mic check.', 1_500)
    const finalId = source.emissions.at(-1)!.id
    expect(paired.emissions.at(-1)).toMatchObject({
      id: finalId,
      spoken: 'Uh, test, test, mic check.'
    })

    const echo1 = pushTranscriptDelta(paired.state, 'spoken', ' Well, Test, test, mic check.', 10_000)
    const flushed1 = flushTranscriptState(echo1.state, 14_000)
    expect(flushed1.emissions).toEqual([])

    const echo2 = pushTranscriptDelta(flushed1.state, 'spoken', ' Ah, test, test, mic check.', 20_000)
    const flushed2 = flushTranscriptState(echo2.state, 24_000)
    expect(flushed2.emissions).toEqual([])
    expect(flushed2.state.lastFinal?.spoken).toBe('Uh, test, test, mic check.')
  })

  it('焼き直しでない新規内容のバックログは従来どおり追記する', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', '結論から言います。', 1_000)
    const paired = pushTranscriptDelta(source.state, 'spoken', 'Let me start with the conclusion.', 1_500)
    const finalId = source.emissions.at(-1)!.id

    const backlog = pushTranscriptDelta(
      paired.state,
      'spoken',
      ' The schedule moves to next week.',
      10_000
    )
    const flushed = flushTranscriptState(backlog.state, 14_000)
    expect(flushed.emissions).toEqual([
      expect.objectContaining({
        id: finalId,
        spoken: 'Let me start with the conclusion. The schedule moves to next week.',
        isFinal: true
      })
    ])
  })

  it('非既定ペア(zh): 中文訳の焼き直しバックログも破棄する', () => {
    const source = pushTranscriptDelta(createTranscriptState(), 'source', 'テストです。', 1_000)
    const paired = pushTranscriptDelta(source.state, 'spoken', '测试,测试,麦克风测试。', 1_500)

    const echo = pushTranscriptDelta(paired.state, 'spoken', ' 测试,麦克风测试。', 10_000)
    const flushed = flushTranscriptState(echo.state, 14_000)
    expect(flushed.emissions).toEqual([])
    expect(flushed.state.lastFinal?.spoken).toBe('测试,测试,麦克风测试。')
  })
})
