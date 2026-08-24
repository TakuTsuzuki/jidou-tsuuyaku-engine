import { isCoreLanguageId, type CoreLanguageId } from './coreLanguages'

export type LocalTranslationReadiness = 'installed' | 'supported' | 'unsupported' | 'unknown'

export interface LocalTranslationPair {
  readonly source: CoreLanguageId
  readonly target: CoreLanguageId
}

export type LocalTranslationReadinessResult =
  | {
      readonly ok: true
      readonly pair: LocalTranslationPair
      readonly readiness: LocalTranslationReadiness
    }
  | { readonly ok: false; readonly reason: 'invalid_pair' | 'deadline_exceeded' }

export function parseLocalTranslationPair(value: unknown): LocalTranslationPair | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as { source?: unknown; target?: unknown }
  if (
    !isCoreLanguageId(candidate.source) ||
    !isCoreLanguageId(candidate.target) ||
    candidate.source === candidate.target
  ) return null
  return { source: candidate.source, target: candidate.target }
}
