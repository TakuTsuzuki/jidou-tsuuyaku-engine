import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { StructuredMinutes } from '@shared/minutesStructured'

export interface MinutesFile {
  formatVersion: 2
  structured: StructuredMinutes | null
  generatedAt: string
}

function validStructured(value: unknown): value is StructuredMinutes | null {
  if (value === null) return true
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return ['sections', 'actions', 'decisions', 'questions', 'participants', 'evidenceIds']
    .every((key) => Array.isArray(record[key]))
}

function migratedFile(value: unknown): MinutesFile | null {
  if (!value || typeof value !== 'object') return null
  const file = value as Record<string, unknown>
  if ((file.formatVersion !== 1 && file.formatVersion !== 2) || !validStructured(file.structured) ||
    typeof file.generatedAt !== 'string') return null
  return { formatVersion: 2, structured: file.structured, generatedAt: file.generatedAt }
}

export async function readMinutes(sessionDir: string): Promise<MinutesFile | null> {
  try {
    const value = migratedFile(JSON.parse(await readFile(join(sessionDir, 'minutes.json'), 'utf8')))
    if (!value) throw new TypeError('invalid minutes.json shape')
    return value
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.warn(`Could not read minutes.json: ${(error as Error).message}`)
    return null
  }
}

export async function writeMinutes(sessionDir: string, value: MinutesFile): Promise<void> {
  const path = join(sessionDir, 'minutes.json')
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}
