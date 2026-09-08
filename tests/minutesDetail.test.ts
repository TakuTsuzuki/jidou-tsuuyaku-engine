import { describe, expect, it } from 'vitest'
import {
  EXPORTED_MINUTES_DETAIL,
  LIVE_MINUTES_DEFAULT_DETAIL,
  minutesDetailInstruction,
  minutesDocumentMaxCompletionTokens
} from '../src/shared/minutesDetail'

describe('S49-2 議事録の出力量制約', () => {
  it('Liveは簡潔、手動エクスポートは詳細を用途の正本とする', () => {
    expect(LIVE_MINUTES_DEFAULT_DETAIL).toBe('concise')
    expect(EXPORTED_MINUTES_DETAIL).toBe('detailed')
  })

  it('全話題を維持しながら簡潔・標準・詳細の説明を変える', () => {
    expect(minutesDetailInstruction('concise')).toContain('1文')
    expect(minutesDetailInstruction('standard')).toContain('背景と結論')
    expect(minutesDetailInstruction('detailed')).toContain('背景・対立点・根拠')
  })

  it('保存する全文議事録も粒度ごとに生成上限が変わる', () => {
    expect(minutesDocumentMaxCompletionTokens('concise')).toBeLessThan(
      minutesDocumentMaxCompletionTokens('standard')
    )
    expect(minutesDocumentMaxCompletionTokens('standard')).toBeLessThan(
      minutesDocumentMaxCompletionTokens('detailed')
    )
  })
})
