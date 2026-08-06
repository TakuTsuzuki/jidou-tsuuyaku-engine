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
    record.stylePairs.every((entry) => isStringRecord(entry, ['ja', 'en'])) &&
    Array.isArray(record.topics) &&
    record.topics.every((topic) => typeof topic === 'string') &&
    typeof record.updatedAt === 'number' &&
    Number.isFinite(record.updatedAt)
  )
}

export function loadProfile(dir: string): SpeakerProfile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, PROFILE_FILE), 'utf8'))
    return isSpeakerProfile(parsed) ? parsed : EMPTY_PROFILE
  } catch {
    return EMPTY_PROFILE
  }
}

export function saveProfile(dir: string, p: SpeakerProfile): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, PROFILE_FILE), `${JSON.stringify(p, null, 2)}\n`, 'utf8')
}
