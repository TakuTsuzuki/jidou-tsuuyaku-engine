import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { applyTranslationUpdate, upsertTranscriptSegment } from '@shared/transcriptTimeline'

const seg = (id: string, startMs: number, text = id, isFinal = true): TranscriptSegment => ({
  id,
  speaker: 'S1',
  lang: 'ja',
  text,
  isFinal,
  startMs
})

describe('発言ログの時系列reducer', () => {
  it('到着順ではなく音声時刻で並べ、同じidだけを更新する', () => {
    let timeline: TranscriptSegment[] = []
    timeline = upsertTranscriptSegment(timeline, seg('late', 2_000))
    timeline = upsertTranscriptSegment(timeline, seg('early', 1_000))
    timeline = upsertTranscriptSegment(timeline, seg('late', 2_000, 'updated'))
    expect(timeline.map((s) => `${s.id}:${s.text}`)).toEqual(['early:early', 'late:updated'])
  })

  it('確定行を遅れて届いたpartialへ戻さない', () => {
    const final = seg('u1', 0, 'complete', true)
    expect(upsertTranscriptSegment([final], seg('u1', 0, 'old partial', false))).toEqual([final])
  })

  it('翻訳中表示は実ジョブ状態と結び付く', () => {
    const updated = applyTranslationUpdate([seg('u1', 0)], {
      segmentId: 'u1',
      lang: 'en',
      text: '',
      done: false,
      state: 'running'
    })
    expect(updated[0].translations).toBeUndefined()
    expect(updated[0].translationStates).toEqual({ en: 'running' })
  })
})
