import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { TranscriptAssembler } from '../experimental/cloud-stt/transcriptAssembler'

const seg = (id: string, text: string, startMs: number, endMs: number): TranscriptSegment => ({
  id,
  speaker: 'S1',
  lang: 'ja',
  text,
  isFinal: true,
  startMs,
  endMs
})

afterEach(() => vi.useRealTimers())

describe('クラウド発話安定化', () => {
  it('逆順到着したcompletedを音声時刻へ戻し、近接断片を一発話として確定する', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const drafts: TranscriptSegment[][] = []
    const removals: string[][] = []
    const commits: TranscriptSegment[][] = []
    const assembler = new TranscriptAssembler({
      quietMs: 1_800,
      maxWaitMs: 4_000,
      onDrafts: (upserts, removeIds) => {
        drafts.push(upserts)
        removals.push(removeIds)
      },
      onCommit: (segments) => commits.push(segments)
    })

    assembler.add(seg('later', 'です。', 1_100, 1_500))
    assembler.add(seg('earlier', 'そう', 0, 900))
    expect(drafts.at(-1)?.map((s) => [s.id, s.text, s.isFinal])).toEqual([
      ['earlier', 'そうです。', false]
    ])
    expect(removals.at(-1)).toEqual(['later'])

    vi.advanceTimersByTime(1_800)
    expect(commits[0]).toEqual([
      expect.objectContaining({ id: 'earlier', text: 'そうです。', isFinal: true })
    ])
  })

  it('最大待ち時間で連続入力も必ず確定する', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const commits: TranscriptSegment[][] = []
    const assembler = new TranscriptAssembler({
      quietMs: 1_800,
      maxWaitMs: 4_000,
      onDrafts: () => {},
      onCommit: (segments) => commits.push(segments)
    })
    assembler.add(seg('a', 'a', 0, 100))
    for (let i = 1; i <= 4; i++) {
      vi.advanceTimersByTime(1_000)
      assembler.add(seg(String(i), String(i), i * 200, i * 200 + 100))
    }
    vi.runOnlyPendingTimers()
    expect(commits.length).toBeGreaterThan(0)
  })
})
