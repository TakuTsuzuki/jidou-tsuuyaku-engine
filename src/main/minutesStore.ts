import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { NoteRecord } from '@shared/minutesRecord'
import type { StructuredMinutes } from '@shared/minutesStructured'
import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import type { MinutesDetail } from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'

export interface MinutesFile {
  formatVersion: 1
  record: NoteRecord
  structured: StructuredMinutes | null
  generatedAt: string
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

export function minutesInputHash(
  segments: TranscriptSegment[],
  language: Lang,
  detail: MinutesDetail,
  brief: MeetingBrief
): string {
  const segmentIds = [...segments]
    .filter((segment) => segment.isFinal)
    .sort(compareTranscriptSegments)
    .map((segment) => segment.id)
  return sha256(JSON.stringify({ segmentIds, language, detail, briefSha256: sha256(JSON.stringify(brief)) }))
}

const states = new Set(['generated', 'editing', 'confirming', 'confirmed', 'linked'])

function validRecord(value: unknown): value is NoteRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return states.has(String(record.state)) && Number.isInteger(record.revision) && Number(record.revision) >= 1 &&
    typeof record.inputHash === 'string'
}

function validStructured(value: unknown): value is StructuredMinutes | null {
  if (value === null) return true
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return ['sections', 'actions', 'decisions', 'questions', 'participants', 'evidenceIds']
    .every((key) => Array.isArray(record[key]))
}

function validFile(value: unknown): value is MinutesFile {
  if (!value || typeof value !== 'object') return false
  const file = value as Record<string, unknown>
  return file.formatVersion === 1 && validRecord(file.record) && validStructured(file.structured) &&
    typeof file.generatedAt === 'string'
}

export async function readMinutes(sessionDir: string): Promise<MinutesFile | null> {
  try {
    const value: unknown = JSON.parse(await readFile(join(sessionDir, 'minutes.json'), 'utf8'))
    if (!validFile(value)) throw new TypeError('invalid minutes.json shape')
    return value
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.warn(`Could not read minutes.json: ${(error as Error).message}`)
    return null
  }
}

export async function writeMinutes(sessionDir: string, value: MinutesFile): Promise<void> {
  const path = join(sessionDir, 'minutes.json')
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}
