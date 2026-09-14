/**
 * S70: what 自動通訳くん owns around the onedari engine — the ledger's place, the payment facts (never money state,
 * just "when did this person last pay"), and the one-time migration from the S70 prototype record.
 * The engine (onedari) owns the cadence, the card state machine and the 図鑑; see docs/SPECS.md S70-1.
 */
import { freshLedger, type Ledger, type Paid, type Preference } from 'onedari'
import { localStorageStore, type LedgerStore } from 'onedari/react'

export const ONEDARI_LEDGER_KEY = 'jido.onedari.v1'
export const PAID_FACTS_KEY = 'jido.tipNudge.paid.v1'
/** Debug/capture only: force a pattern id at the next evaluation. Cleared after use. */
export const ONEDARI_FORCE_KEY = 'jido.onedari.force'
/** The S70 prototype record. Read once to migrate, never written again. */
export const LEGACY_KEY = 'jido.tipNudge.v1'

export interface PaidFacts extends Paid {
  readonly cumulativePaidJpy: number
}

export const NEVER_PAID: PaidFacts = { lastPaidAt: null, lastTicketAt: null, monthlyActive: false, cumulativePaidJpy: 0 }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Pure: the prototype record split into what the engine keeps (ledger) and what the host keeps (payment facts). Null = not a record. */
export function migrateLegacyRecord(raw: unknown, now: number): { ledger: Ledger; paid: PaidFacts } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const installedAt = num(r.installedAtMs)
  if (installedAt === null) return null
  const preference: Preference = r.optIn === 'on' || r.optIn === 'off' ? r.optIn : 'default'
  const ledger: Ledger = {
    ...freshLedger(now), installedAt, preference,
    valueEvents: num(r.completedMeetings) ?? 0, shownCount: num(r.shownCount) ?? 0,
    lastShownAt: num(r.lastShownAtMs), snoozedUntil: num(r.snoozedUntilMs)
    // nextAskAt stays null: the engine waits the range minimum from lastShownAt. History and the 図鑑 start empty (unknown ≠ unseen).
  }
  const paid: PaidFacts = { lastPaidAt: num(r.lastPaidAtMs), lastTicketAt: num(r.lastTicketAtMs), monthlyActive: r.monthlySupportActive === true, cumulativePaidJpy: num(r.cumulativePaidJpy) ?? 0 }
  return { ledger, paid }
}

function readJson(key: string): unknown {
  try { const raw = window.localStorage.getItem(key); return raw ? JSON.parse(raw) : null } catch { return null }
}
function writeJson(key: string, value: unknown): void {
  try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage unavailable */ }
}

/** Each key is filled from the legacy record only while it is absent: the ledger once the engine first reads, the payment facts once the host first reads. */
function migrateOnce(now: number): { ledger: Ledger; paid: PaidFacts } | null {
  const migrated = migrateLegacyRecord(readJson(LEGACY_KEY), now)
  if (!migrated) return null
  if (readJson(PAID_FACTS_KEY) === null) writeJson(PAID_FACTS_KEY, migrated.paid)
  if (readJson(ONEDARI_LEDGER_KEY) === null) writeJson(ONEDARI_LEDGER_KEY, migrated.ledger)
  return migrated
}

/** The engine's ledger store, with the legacy record folded in on the first read. */
export function onedariStore(now: () => number = Date.now): LedgerStore {
  const inner = localStorageStore(ONEDARI_LEDGER_KEY)
  return {
    read: () => inner.read() ?? migrateOnce(now())?.ledger ?? null,
    write: (ledger) => inner.write(ledger)
  }
}

export function readPaidFacts(): PaidFacts {
  const raw = readJson(PAID_FACTS_KEY)
  if (typeof raw === 'object' && raw !== null) {
    const r = raw as Record<string, unknown>
    return { lastPaidAt: num(r.lastPaidAt), lastTicketAt: num(r.lastTicketAt), monthlyActive: r.monthlyActive === true, cumulativePaidJpy: num(r.cumulativePaidJpy) ?? 0 }
  }
  return migrateOnce(Date.now())?.paid ?? NEVER_PAID
}

export function writePaidFacts(paid: PaidFacts): void {
  writeJson(PAID_FACTS_KEY, paid)
}

export function takeForcedPatternId(): string | null {
  try { const id = window.localStorage.getItem(ONEDARI_FORCE_KEY); if (id) window.localStorage.removeItem(ONEDARI_FORCE_KEY); return id } catch { return null }
}
