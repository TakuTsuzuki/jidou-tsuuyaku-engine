import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Counterpart, CounterpartLedger } from '@shared/counterparts'

const EMPTY_LEDGER: CounterpartLedger = { counterparts: [] }
const ledgerPath = (userData: string): string => join(userData, 'counterparts.json')

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isCounterpart(value: unknown): value is Counterpart {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Record<string, unknown>
  const defaults = item.briefDefaults as Record<string, unknown> | undefined
  return isString(item.id) && isString(item.name) &&
    Array.isArray(item.domains) && item.domains.every(isString) &&
    Array.isArray(item.people) && item.people.every((person) => {
      if (typeof person !== 'object' || person === null) return false
      const record = person as Record<string, unknown>
      return isString(record.name) && isString(record.email)
    }) &&
    Array.isArray(item.glossary) && item.glossary.every((entry) => {
      if (typeof entry !== 'object' || entry === null) return false
      const record = entry as Record<string, unknown>
      return isString(record.term) && isString(record.translation)
    }) &&
    typeof defaults === 'object' && defaults !== null &&
    (defaults.agenda === undefined || isString(defaults.agenda)) &&
    (defaults.myRole === undefined || isString(defaults.myRole))
}

export function loadCounterpartLedger(
  userData: string,
  warn: (message: string) => void = console.warn
): CounterpartLedger {
  const path = ledgerPath(userData)
  if (!existsSync(path)) return { counterparts: [] }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null ||
        !Array.isArray((parsed as Record<string, unknown>).counterparts) ||
        !(parsed as { counterparts: unknown[] }).counterparts.every(isCounterpart)) {
      throw new Error('invalid ledger shape')
    }
    return parsed as CounterpartLedger
  } catch (error) {
    warn(`[counterparts] counterparts.json の読み込みに失敗: ${(error as Error).message}`)
    return { ...EMPTY_LEDGER, counterparts: [] }
  }
}

export function saveCounterpartLedger(userData: string, ledger: CounterpartLedger): void {
  mkdirSync(userData, { recursive: true })
  const path = ledgerPath(userData)
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(ledger, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, path)
  } finally {
    try { unlinkSync(temporary) } catch { /* renamed or never created */ }
  }
}
