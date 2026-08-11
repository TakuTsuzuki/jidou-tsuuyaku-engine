import { describe, expect, it } from 'vitest'
import { LLM_TIER_LABEL, llmTier } from '@shared/llmTier'

describe('S29-1(v2): llmTier(処理系のユーザー向け表示区分)', () => {
  it('実プロバイダがローカルならlocal、クラウドならcloud', () => {
    expect(llmTier(true)).toBe('local')
    expect(llmTier(false)).toBe('cloud')
  })

  it('LLM未検出はnone(ローカルともクラウドとも言わない)', () => {
    expect(llmTier(undefined)).toBe('none')
    expect(llmTier(null)).toBe('none')
  })

  it('表示文言にモデル名・ランタイム名を含めない(内部実装を出さない)', () => {
    const forbidden = /qwen|llama|gpt|openai|ollama|whisper|onnx|metal|kokoro|foundation/i
    for (const label of Object.values(LLM_TIER_LABEL)) {
      expect(label.badge).not.toMatch(forbidden)
      expect(label.title).not.toMatch(forbidden)
      expect(label.note).not.toMatch(forbidden)
    }
  })

  it('v2: セキュア対比の表記を含まない(クラウド=非セキュアの含意を避ける。ユーザー指摘)', () => {
    for (const label of Object.values(LLM_TIER_LABEL)) {
      expect(label.badge).not.toContain('セキュア')
      expect(label.title).not.toContain('セキュア')
      expect(label.note).not.toContain('セキュア')
      expect(label.note).not.toContain('機密')
    }
  })

  it('localは無料、cloudは有料・品質を明示する(選択理由が伝わる)', () => {
    expect(LLM_TIER_LABEL.local.note).toContain('無料')
    expect(LLM_TIER_LABEL.cloud.note).toContain('有料')
    expect(LLM_TIER_LABEL.cloud.note).toContain('品質')
  })
})
