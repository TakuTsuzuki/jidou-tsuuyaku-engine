import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EMPTY_PROFILE, type SpeakerProfile } from './types'

const PROFILE_FILE = 'profile.json'

function isStringRecord(value: unknown, keys: string[]): value is Record<string, string> {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return keys.every((key) => typeof record[key] === 'string')
}

function isSpeakerProfile(value: unknown): value is SpeakerProfile {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>

  return (
    Array.isArray(record.glossary) &&
    record.glossary.every((entry) => isStringRecord(entry, ['term', 'translation'])) &&
    Array.isArray(record.stylePairs) &&
    // R23/CORE-5移行: 新形式{source,target}と旧形式{ja,en}の両方を受理する
    record.stylePairs.every(
      (entry) => isStringRecord(entry, ['source', 'target']) || isStringRecord(entry, ['ja', 'en'])
    ) &&
    Array.isArray(record.topics) &&
    record.topics.every((topic) => typeof topic === 'string') &&
    typeof record.updatedAt === 'number' &&
    Number.isFinite(record.updatedAt)
  )
}

/**
 * R23/CORE-5移行: 旧形式`{ja, en}`のペアを`{source, target}`へ読み替える。
 * 既定ペア(ja→en)で貯めた既存プロファイルを捨てずに移行するための一方向変換。
 */
function migrateStylePairs(profile: SpeakerProfile): SpeakerProfile {
  return {
    ...profile,
    stylePairs: profile.stylePairs.map((pair) => {
      const legacy = pair as unknown as { ja?: string; en?: string }
      if (typeof legacy.ja === 'string' && typeof legacy.en === 'string') {
        return { source: legacy.ja, target: legacy.en }
      }
      return pair
    })
  }
}

export function loadProfile(dir: string): SpeakerProfile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, PROFILE_FILE), 'utf8'))
    return isSpeakerProfile(parsed) ? migrateStylePairs(parsed) : EMPTY_PROFILE
  } catch {
    return EMPTY_PROFILE
  }
}

export function saveProfile(dir: string, p: SpeakerProfile): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, PROFILE_FILE), `${JSON.stringify(p, null, 2)}\n`, 'utf8')
}
