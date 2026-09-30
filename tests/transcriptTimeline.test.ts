import { describe, expect, it } from 'vitest'
import { CLOCK_REANCHOR_LIMIT_MS, nextClockAnchorMs } from '../src/shared/transcriptClock'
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
  // S1-13(v2)①(owner 2026-09-17): 確定した行は確定した順に並び、後から確定した行を確定済みの行の上へ差し込まない。
  // 監査 2026-09-29: 旧版は音声時刻(終了時刻)順で、遅れて届いた確定行を既に読まれた確定行の上へ差し込んでいた
  it('確定した行は確定した順に並び、後から確定した行を確定済みの行の上へ差し込まない。同じidだけを更新する', () => {
    let timeline: TranscriptSegment[] = []
    timeline = upsertTranscriptSegment(timeline, seg('late', 2_000))
    timeline = upsertTranscriptSegment(timeline, seg('early', 1_000))
    timeline = upsertTranscriptSegment(timeline, seg('late', 2_000, 'updated'))
    expect(timeline.map((s) => `${s.id}:${s.text}`)).toEqual(['late:updated', 'early:early'])
  })

  it('未確定の行は確定列の後ろで開始時刻順に並び、確定した瞬間に確定列の末尾へ移る', () => {
    let timeline: TranscriptSegment[] = []
    timeline = upsertTranscriptSegment(timeline, seg('p2', 2_000, '後の途中', false))
    timeline = upsertTranscriptSegment(timeline, seg('p1', 1_000, '先の途中', false))
    timeline = upsertTranscriptSegment(timeline, seg('f', 500))
    expect(timeline.map((s) => s.id)).toEqual(['f', 'p1', 'p2'])
    timeline = upsertTranscriptSegment(timeline, { ...seg('p2', 2_000, '後の確定'), isFinal: true })
    expect(timeline.map((s) => s.id)).toEqual(['f', 'p2', 'p1'])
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

describe('速報更新の不要処理を避ける', () => {
  it('同じpartialと同じ翻訳通知は同じ配列を返す', () => {
    const partial = seg('u1', 0, '速報です', false)
    const rows = [partial]
    expect(upsertTranscriptSegment(rows, { ...partial })).toBe(rows)
    const translated = applyTranslationUpdate(rows, { segmentId:'u1', lang:'en', text:'Live text', done:true })
    expect(applyTranslationUpdate(translated, { segmentId:'u1', lang:'en', text:'Live text', done:true })).toBe(translated)
    expect(applyTranslationUpdate(rows, { segmentId:'missing', lang:'en', text:'', done:false })).toBe(rows)
  })
  it('partial更新でも時刻訂正でも順序を保ち、確定済みの他行を作り直さない', () => {
    const early=seg('a',0), late=seg('b',2000), partial=seg('c',3000,'途中',false)
    const rows=[early,late,partial]
    const updated=upsertTranscriptSegment(rows,{...partial,text:'途中の発話'})
    expect(updated.slice(0,2)).toEqual([early,late])
    expect(updated[0]).toBe(early)
    expect(updated[1]).toBe(late)
    const corrected=upsertTranscriptSegment(updated,{...partial,isFinal:true,startMs:1000,endMs:1900})
    // S1-13(v2)①: 後から確定した c は、時刻が早くても確定済みの b の上へ入らない
    expect(corrected.map(row=>row.id)).toEqual(['a','b','c'])
    // 確定済みの行の時刻訂正でも位置を動かさない(読んだ行が跳ねない)
    const retimed=upsertTranscriptSegment(corrected,{...late,startMs:0,endMs:10})
    expect(retimed.map(row=>row.id)).toEqual(['a','b','c'])
    expect(rows).toEqual([early,late,partial])
  })
})

describe('S1-13(v2): 音声クロック→壁時計アンカーの維持', () => {
  it('遅れが上限内なら provider の前後関係をそのまま使う', () => {
    // 束で届いた 3 件(同じ壁時計)。候補は小さくなるだけなので取り直さない = 順序が保たれる
    let anchor = nextClockAnchorMs(null, 300_000, 0)
    expect(anchor).toBe(300_000)
    anchor = nextClockAnchorMs(anchor, 300_000, 5_000)
    anchor = nextClockAnchorMs(anchor, 300_000, 10_000)
    expect(anchor).toBe(300_000)
  })

  it('壁時計から上限を超えて遅れたら取り直す(取り直しは単調増加)', () => {
    const first = nextClockAnchorMs(null, 310_000, 50_000)
    expect(first).toBe(260_000)
    // 音声クロックは +1s しか進まないのに壁時計は +20s → 19s の遅れ
    const reanchored = nextClockAnchorMs(first, 330_000, 51_000)
    expect(reanchored).toBe(279_000)
    expect(reanchored).toBeGreaterThan(first)
  })

  it('上限は設定で変えられる(既定 1 秒)', () => {
    expect(CLOCK_REANCHOR_LIMIT_MS).toBe(1_000)
    expect(nextClockAnchorMs(100, 1_500, 0, 10_000)).toBe(100)
  })
})
