import { describe, expect, it } from 'vitest'
import { LLM_TIER_LABEL, llmTier } from '@shared/llmTier'

describe('S30-2: llmTier(処理系のユーザー向け表示区分)', () => {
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

  it('端末内の普段使いとcloudの高性能・利用枠消費を明示する', () => {
    expect(LLM_TIER_LABEL.local.note).toContain('端末内')
    expect(LLM_TIER_LABEL.local.note).toContain('オフライン')
    expect(LLM_TIER_LABEL.cloud.note).toContain('高性能')
    expect(LLM_TIER_LABEL.cloud.note).toContain('利用枠を消費')
    expect(LLM_TIER_LABEL.cloud.note).not.toContain('有料')
  })
})
