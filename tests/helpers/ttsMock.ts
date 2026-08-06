import { vi } from 'vitest'

/**
 * src/main/pipeline/tts のモック。
 * `vi.mock('../src/main/pipeline/tts', () => import('./helpers/ttsMock'))`
 */
export const synthesize = vi.fn()
export const cancel = vi.fn()

export function createTts(): { synthesize: typeof synthesize; cancel: typeof cancel } {
  return { synthesize, cancel }
}

export function resetTtsMock(wav: Buffer = Buffer.alloc(0)): void {
  synthesize.mockReset().mockResolvedValue(wav)
  cancel.mockReset()
}
