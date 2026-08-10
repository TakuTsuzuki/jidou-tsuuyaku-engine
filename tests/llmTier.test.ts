import { describe, expect, it } from 'vitest'
import { LLM_TIER_LABEL, llmTier } from '@shared/llmTier'

describe('S29-1: llmTier(処理系のユーザー向け表示区分)', () => {
  it('実プロバイダがローカルならsecure、クラウドならquality', () => {
    expect(llmTier(true)).toBe('secure')
    expect(llmTier(false)).toBe('quality')
  })

  it('LLM未検出はnone(セキュアともクラウドとも言わない)', () => {
    expect(llmTier(undefined)).toBe('none')
    expect(llmTier(null)).toBe('none')
  })

  it('表示文言にモデル名・ランタイム名を含めない(内部実装を出さない)', () => {
    const forbidden = /qwen|llama|gpt|openai|ollama|whisper|onnx|metal|kokoro/i
    for (const label of Object.values(LLM_TIER_LABEL)) {
      expect(label.badge).not.toMatch(forbidden)
      expect(label.title).not.toMatch(forbidden)
      expect(label.note).not.toMatch(forbidden)
    }
  })

  it('secureは無料・非送信、qualityは有料・精度を明示する(選択理由が伝わる)', () => {
    expect(LLM_TIER_LABEL.secure.note).toContain('無料')
    expect(LLM_TIER_LABEL.secure.note).toContain('端末外に出さない')
    expect(LLM_TIER_LABEL.quality.note).toContain('有料')
    expect(LLM_TIER_LABEL.quality.note).toContain('精度')
  })

  it('クラウド利用中にセキュア表記が出ない(機密性の誤約束を機構で防ぐ)', () => {
    expect(LLM_TIER_LABEL[llmTier(false)].badge).not.toContain('セキュア')
    expect(LLM_TIER_LABEL[llmTier(undefined)].badge).not.toContain('セキュア')
  })
})
