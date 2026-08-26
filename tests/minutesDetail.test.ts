import { describe, expect, it } from 'vitest'
import {
  minutesDetailInstruction,
  minutesDocumentMaxCompletionTokens
} from '../src/shared/minutesDetail'

describe('S49-2 議事録の出力量制約', () => {
  it('簡潔・標準・詳細で別の上限指示を返す', () => {
    expect(minutesDetailInstruction('concise')).toContain('最大3件')
    expect(minutesDetailInstruction('standard')).toContain('最大6件')
    expect(minutesDetailInstruction('detailed')).toContain('最大12件')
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
