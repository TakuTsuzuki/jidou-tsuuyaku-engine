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
