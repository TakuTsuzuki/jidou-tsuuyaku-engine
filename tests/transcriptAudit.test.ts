import { describe, expect, it } from 'vitest'
import { IPC } from '../src/shared/ipc'
import {
  auditTranscriptJournal,
  type TranscriptJournalEntry
} from '../src/shared/transcriptAudit'
import type { TranscriptSegment } from '../src/shared/types'

let seqCounter = 0
function entry(channel: string, payload: unknown): TranscriptJournalEntry {
  seqCounter += 1
  return { seq: seqCounter, atMs: seqCounter * 100, channel, payload }
}

function seg(partial: Partial<TranscriptSegment> & { id: string }): TranscriptSegment {
  return {
    speaker: 'S1',
    lang: 'en',
    text: 'hello',
    isFinal: false,
    startMs: 0,
    ...partial
  }
}

const T = IPC.M2R.TRANSCRIPT
const TR = IPC.M2R.TRANSLATION
const RM = IPC.M2R.TRANSCRIPT_REMOVE

describe('S9-8: 表示タイムライン監査(仕様内の変化と事故を区別する)', () => {
  it('partialの伸び縮み→final確定→訳doneの正常系は違反ゼロ(統計は記録)', () => {
    const { issues, stats } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'the quarterly', isFinal: false })),
      entry(T, seg({ id: 'u1', text: 'the quarter', isFinal: false })), // partial縮み=STT再解釈(仕様内)
      entry(T, seg({ id: 'u1', text: 'the quarterly budget review', isFinal: true })),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: '四半期予算', done: false, state: 'running' }),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: '四半期予算レビュー', done: true, state: 'done' })
    ])
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(stats.partialShrinks).toBe(1)
    expect(stats.finalsSeen).toBe(1)
  })

  it('AP-33類: 到着済みの確定訳が、原文が変わらないのに消えたら違反', () => {
    const { issues } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'hello world', isFinal: true })),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: 'こんにちは世界', done: true, state: 'done' }),
      // 原文不変のままtranslationsを持たない全量再送(own-property undefined→ジャーナルではnull)
      entry(T, seg({ id: 'u1', text: 'hello world', isFinal: true, translations: null as never }))
    ])
    expect(issues.some((i) => i.severity === 'violation' && i.kind === 'translation_lost')).toBe(true)
  })

  it('S42-1: 結合(原文が変わる)に伴う意図的クリアは違反ではない(noticeで記録)', () => {
    const { issues } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'hello world', isFinal: true })),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: 'こんにちは世界', done: true, state: 'done' }),
      entry(T, seg({
        id: 'u1',
        text: 'hello world and good morning',
        isFinal: true,
        translations: null as never
      })),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: 'こんにちは世界、おはよう', done: true, state: 'done' })
    ])
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(issues.some((i) => i.kind === 'translation_cleared_on_merge')).toBe(true)
  })

  it('同一IDの原文訂正は縮んでもnoticeとし、旧文を残さない', () => {
    const { issues, stats } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'the quarterly budget review', isFinal: true })),
      entry(T, seg({ id: 'u1', text: 'the quarterly budget review is scheduled', isFinal: true })), // 原文への追記訂正
      entry(T, seg({ id: 'u1', text: 'the budget', isFinal: true })) // 誤認識の訂正
    ])
    expect(stats.finalGrowths).toBe(1)
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(issues.some((i) => i.kind === 'final_source_corrected')).toBe(true)
  })

  it('meレーンの確定書き換えは送達補正(S4-6)がありうるのでnotice止まり', () => {
    const { issues } = auditTranscriptJournal([
      entry(T, seg({ id: 'me-u1', speaker: 'me', lang: 'ja', text: '来週の金曜日に予算のレビューを行います', isFinal: true })),
      entry(T, seg({ id: 'me-u1', speaker: 'me', lang: 'ja', text: '来週の金曜日に', isFinal: true }))
    ])
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(issues.some((i) => i.kind === 'final_rewritten_me')).toBe(true)
  })

  it('done後に原文不変のままrunningへ逆行したら違反', () => {
    const { issues } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'hello world', isFinal: true })),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: 'こんにちは世界', done: true, state: 'done' }),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: 'こんにちは', done: false, state: 'running' })
    ])
    expect(
      issues.some((i) => i.severity === 'violation' && i.kind === 'translation_state_regressed')
    ).toBe(true)
  })

  it('final確定後にpartialへ戻す送信はrendererが無視するがnoticeで検出する', () => {
    const { issues } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'hello world', isFinal: true })),
      entry(T, seg({ id: 'u1', text: 'hello', isFinal: false }))
    ])
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(issues.some((i) => i.kind === 'final_downgrade_attempt')).toBe(true)
  })

  it('S43-5: セッション境界(listening false→true)のクリアは違反ではない', () => {
    const { issues, stats } = auditTranscriptJournal([
      entry(IPC.M2R.STATUS, { listening: true }),
      entry(T, seg({ id: 'u1', text: 'hello world', isFinal: true })),
      entry(TR, { segmentId: 'u1', lang: 'ja', text: 'こんにちは世界', done: true, state: 'done' }),
      entry(IPC.M2R.STATUS, { listening: false }),
      entry(IPC.M2R.STATUS, { listening: true }) // 新セッション=ログ全消去
    ])
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(stats.sessionResets).toBe(1)
  })

  it('TRANSCRIPT_REMOVE(S19エコー抑制)は仕様内。確定行の削除はnoticeで記録', () => {
    const { issues, stats } = auditTranscriptJournal([
      entry(T, seg({ id: 'u1', text: 'echo echo', isFinal: true })),
      entry(RM, { id: 'u1' })
    ])
    expect(issues.filter((i) => i.severity === 'violation')).toEqual([])
    expect(issues.some((i) => i.kind === 'final_removed')).toBe(true)
    expect(stats.removes).toBe(1)
  })
})
