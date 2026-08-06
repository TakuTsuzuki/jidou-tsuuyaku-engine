import { vi } from 'vitest'
import type { ContextStore } from '../../src/main/pipeline/context/ContextStore'

/** SpeakController等へ注入する最小のContextStoreフェイク(5箇所コピペの一本化)。 */
export function fakeContextStore(
  over: Partial<Record<'compressedContext' | 'promptContext', () => string>> = {}
): ContextStore {
  return {
    compressedContext: over.compressedContext ?? ((): string => ''),
    promptContext: over.promptContext ?? ((): string => ''),
    styleExamples: (): [] => [],
    addStylePair: vi.fn()
  } as unknown as ContextStore
}
