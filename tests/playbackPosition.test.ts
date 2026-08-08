import { describe, expect, it } from 'vitest'
import {
  currentMarkerIndex,
  liveKaraokeWindow,
  playedInputBytes,
  takeCompleteSentences,
  type SpeakMarker
} from '../src/shared/playbackPosition'

describe('S15-2: 文分割(takeCompleteSentences)', () => {
  it('CJK句点・感嘆・疑問は即区切り、未確定の末尾はrestへ', () => {
    const r = takeCompleteSentences('予算を確定します。来週金曜に会いましょう!それでは次の')
    expect(r.sentences).toEqual(['予算を確定します。', '来週金曜に会いましょう!'])
    expect(r.rest).toBe('それでは次の')
  })

  it('ラテン語のピリオドは直後が空白のときだけ区切る(小数点3.5を守る=R23言語非依存)', () => {
    const r = takeCompleteSentences('The budget is 3.5 million. We will meet on Friday')
    expect(r.sentences).toEqual(['The budget is 3.5 million.'])
    expect(r.rest).toBe('We will meet on Friday')
  })

  it('文末が入力の終端にあるピリオドは未確定としてrestに残す(次deltaで確定)', () => {
    const r = takeCompleteSentences('We will finalize it.')
    expect(r.sentences).toEqual([])
    expect(r.rest).toBe('We will finalize it.')
  })
})

describe('S15-1/S15-2: 位置換算とマーカー解決', () => {
  it('出力レートのサンプル数を入力24k PCM16バイトへ換算する', () => {
    expect(playedInputBytes(48_000, 48_000)).toBe(48_000) // 1秒 = 24000サンプル×2B
    expect(playedInputBytes(0, 48_000)).toBe(0)
    expect(playedInputBytes(100, 0)).toBe(0) // 不正レートは0
  })

  it('再生バイト位置からいま再生中の文を解決する', () => {
    const markers: SpeakMarker[] = [
      { id: 0, text: 'First.', endByteOffset: 48_000 },
      { id: 1, text: 'Second.', endByteOffset: 96_000 },
      { id: 2, text: 'Third.', endByteOffset: 144_000 }
    ]
    expect(currentMarkerIndex(markers, 0)).toBe(0)
    expect(currentMarkerIndex(markers, 50_000)).toBe(1)
    expect(currentMarkerIndex(markers, 200_000)).toBe(2) // 超過は最後の文
    expect(currentMarkerIndex([], 0)).toBe(-1)
  })
})

describe('S18-1: liveカラオケ表示窓(liveKaraokeWindow)', () => {
  const markers: SpeakMarker[] = [
    { id: 0, text: '最初', endByteOffset: 10 },
    { id: 1, text: 'です。', endByteOffset: 20 },
    { id: 2, text: '次の', endByteOffset: 30 },
    { id: 3, text: '文です。', endByteOffset: 40 }
  ]

  it('全未送出なら現在文の先頭から全マーカーを表示する', () => {
    expect(liveKaraokeWindow(markers, 0)).toEqual({ markers, playedCount: 0 })
  })

  it('文の途中まで送出済みなら文頭を残して送出済み個数を返す', () => {
    expect(liveKaraokeWindow(markers, 10)).toEqual({ markers, playedCount: 1 })
  })

  it('送出済みの完結文を落とす(ラテン境界は直後空白で確定し、zhも同じ規則で扱う)', () => {
    const mixed: SpeakMarker[] = [
      { id: 10, text: 'Done.', endByteOffset: 10 },
      { id: 11, text: ' ', endByteOffset: 20 },
      { id: 12, text: '继续', endByteOffset: 30 },
      { id: 13, text: '。', endByteOffset: 40 }
    ]
    expect(liveKaraokeWindow(mixed, 20)).toEqual({
      markers: mixed.slice(2),
      playedCount: 0
    })
  })

  it('全マーカー送出済みでも空にせず最後の文だけ残す', () => {
    expect(liveKaraokeWindow(markers, 100)).toEqual({
      markers: markers.slice(2),
      playedCount: 2
    })
  })

  it('maxChars超過時はマーカー単位で古い側から丸める', () => {
    const long: SpeakMarker[] = [
      { id: 20, text: 'aaaa', endByteOffset: 10 },
      { id: 21, text: 'bbbb', endByteOffset: 20 },
      { id: 22, text: 'cccc', endByteOffset: 30 }
    ]
    expect(liveKaraokeWindow(long, 0, 8)).toEqual({
      markers: long.slice(1),
      playedCount: 0
    })
  })

  it('空マーカー列は空の表示を返す', () => {
    expect(liveKaraokeWindow([], 0)).toEqual({ markers: [], playedCount: 0 })
  })
})
