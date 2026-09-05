import { describe, expect, it } from 'vitest'
import {
  minutesDocumentMaxItems,
  minutesDetailInstruction
} from '../src/shared/minutesDetail'

describe('S49-2 議事録の出力量制約', () => {
  it('簡潔・標準は表示上限を持ち、詳細保存には固定件数上限を指示しない', () => {
    expect(minutesDetailInstruction('concise')).toContain('最大3件')
    expect(minutesDetailInstruction('standard')).toContain('最大6件')
    expect(minutesDetailInstruction('detailed')).toContain('固定件数上限を設けず')
  })

  it('保存用詳細だけは固定件数上限を持たない', () => {
    expect(minutesDocumentMaxItems('concise')).toBe(3)
    expect(minutesDocumentMaxItems('standard')).toBe(12)
    expect(minutesDocumentMaxItems('detailed')).toBe(Number.POSITIVE_INFINITY)
  })
})
