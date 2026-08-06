import { vi } from 'vitest'

/**
 * src/main/pipeline/llm のモック。
 * `vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))`
 */
export const getLlm = vi.fn()
export const warmUp = vi.fn()
export const openAiUnavailableReason = vi.fn(() => undefined)

export function resetLlmMock(llm: unknown = null): void {
  getLlm.mockReset().mockResolvedValue(llm)
  warmUp.mockReset()
  openAiUnavailableReason.mockReset().mockReturnValue(undefined)
}
