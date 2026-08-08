import { describe, expect, it } from 'vitest'
import {
  currentMarkerIndex,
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
